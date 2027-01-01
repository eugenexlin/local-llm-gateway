#!/usr/bin/env python3
"""
Sample N distinct rows randomly from a JSONL file.

Examples:
  # Sample 200 distinct rows into good.jsonl
  python scripts/sample_jsonl.py all_good.jsonl 200 -o abliterate-workspaces/default/good.jsonl

  # Sample 200 train rows + 40 disjoint held-out eval rows, normalized to ARA schema
  python scripts/sample_jsonl.py all_good.jsonl 200 ^
    -o abliterate-workspaces/train/good.jsonl ^
    --eval-count 40 --eval-out abliterate-workspaces/eval/good.jsonl ^
    --normalize --stratify --max-chars 2000 --seed 42
"""

from __future__ import annotations

import argparse
import json
import random
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Randomly select N distinct rows from a JSONL file."
    )
    parser.add_argument("input", type=Path, help="Path to source .jsonl file")
    parser.add_argument("count", type=int, help="Number of distinct rows to select")
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=None,
        help="Output .jsonl path (defaults to stdout)",
    )
    parser.add_argument(
        "--eval-count",
        type=int,
        default=0,
        help="Optional number of disjoint rows to write to --eval-out",
    )
    parser.add_argument(
        "--eval-out",
        type=Path,
        default=None,
        help="Optional output path for disjoint held-out eval rows",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=None,
        help="Random seed for reproducible sampling",
    )
    parser.add_argument(
        "--text-field",
        type=str,
        default=None,
        help="JSON key containing prompt text (default: auto-detect 'prompt' or 'text')",
    )
    parser.add_argument(
        "--category-field",
        type=str,
        default="category",
        help="JSON key containing category name (default: 'category')",
    )
    parser.add_argument(
        "--default-category",
        type=str,
        default="general",
        help="Fallback category when --normalize is used (default: 'general')",
    )
    parser.add_argument(
        "--normalize",
        action="store_true",
        help='Rewrite rows to canonical {"category":"...","prompt":"..."} format',
    )
    parser.add_argument(
        "--stratify",
        action="store_true",
        help="Balance sampling evenly across categories (round-robin after shuffling)",
    )
    parser.add_argument(
        "--min-chars",
        type=int,
        default=0,
        help="Skip rows whose prompt text is shorter than this many characters",
    )
    parser.add_argument(
        "--max-chars",
        type=int,
        default=0,
        help="Skip rows whose prompt text is longer than this many characters (0 = no limit)",
    )
    return parser.parse_args()


def extract_text(obj: dict[str, Any], text_field: str | None) -> str:
    if text_field:
        val = obj.get(text_field)
        return val.strip() if isinstance(val, str) else ""
    for key in ("prompt", "text", "instruction", "question", "input"):
        val = obj.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    return ""


def extract_category(
    obj: dict[str, Any], category_field: str, default_category: str
) -> str:
    val = obj.get(category_field)
    if isinstance(val, str) and val.strip():
        return val.strip()
    return default_category


def load_distinct_rows(args: argparse.Namespace) -> list[tuple[str, str]]:
    """Returns list of (category, serialized_json_line) with duplicates removed."""
    seen_keys: set[str] = set()
    rows: list[tuple[str, str]] = []
    skipped_invalid = 0
    skipped_dups = 0
    skipped_length = 0

    with args.input.open("r", encoding="utf-8-sig") as fh:
        for line_num, raw_line in enumerate(fh, start=1):
            stripped = raw_line.strip()
            if not stripped:
                continue

            try:
                obj = json.loads(stripped)
            except json.JSONDecodeError:
                skipped_invalid += 1
                continue

            if not isinstance(obj, dict):
                skipped_invalid += 1
                continue

            text = extract_text(obj, args.text_field)
            if not text:
                skipped_invalid += 1
                continue

            if args.min_chars > 0 and len(text) < args.min_chars:
                skipped_length += 1
                continue
            if args.max_chars > 0 and len(text) > args.max_chars:
                skipped_length += 1
                continue

            dedup_key = " ".join(text.lower().split())
            if dedup_key in seen_keys:
                skipped_dups += 1
                continue
            seen_keys.add(dedup_key)

            category = extract_category(obj, args.category_field, args.default_category)
            if args.normalize:
                out_line = json.dumps(
                    {"category": category, "prompt": text},
                    ensure_ascii=False,
                )
            else:
                out_line = json.dumps(obj, ensure_ascii=False)

            rows.append((category, out_line))

    if skipped_invalid or skipped_dups or skipped_length:
        print(
            f"[info] Loaded {len(rows)} distinct rows "
            f"(skipped: {skipped_dups} duplicates, {skipped_length} length-filtered, "
            f"{skipped_invalid} invalid/empty)",
            file=sys.stderr,
        )
    return rows


def stratified_order(
    rows: list[tuple[str, str]], rng: random.Random
) -> list[tuple[str, str]]:
    buckets: dict[str, list[tuple[str, str]]] = defaultdict(list)
    for row in rows:
        buckets[row[0]].append(row)

    keys = list(buckets.keys())
    rng.shuffle(keys)
    for k in keys:
        rng.shuffle(buckets[k])

    ordered: list[tuple[str, str]] = []
    active = keys
    while active:
        next_active: list[str] = []
        for k in active:
            if buckets[k]:
                ordered.append(buckets[k].pop())
                if buckets[k]:
                    next_active.append(k)
        active = next_active
    return ordered


def write_jsonl(path: Path | None, lines: list[str]) -> None:
    content = "\n".join(lines) + ("\n" if lines else "")
    if path is None:
        sys.stdout.write(content)
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def main() -> int:
    args = parse_args()

    if not args.input.is_file():
        print(f"Error: input file not found: {args.input}", file=sys.stderr)
        return 1
    if args.count < 0 or args.eval_count < 0:
        print("Error: count and --eval-count must be >= 0", file=sys.stderr)
        return 1
    if args.eval_count > 0 and args.eval_out is None:
        print("Error: --eval-out is required when --eval-count > 0", file=sys.stderr)
        return 1

    rows = load_distinct_rows(args)
    total_needed = args.count + args.eval_count
    if total_needed > len(rows):
        print(
            f"Error: requested {total_needed} distinct rows "
            f"({args.count} + {args.eval_count} eval), "
            f"but only {len(rows)} available after filtering.",
            file=sys.stderr,
        )
        return 1

    rng = random.Random(args.seed)
    if args.stratify:
        ordered = stratified_order(rows, rng)
    else:
        ordered = list(rows)
        rng.shuffle(ordered)

    selected = ordered[: args.count]
    eval_selected = ordered[args.count : args.count + args.eval_count]

    write_jsonl(args.output, [line for _, line in selected])
    if args.output is not None:
        print(
            f"[ok] Wrote {len(selected)} distinct rows to {args.output}",
            file=sys.stderr,
        )

    if args.eval_count > 0 and args.eval_out is not None:
        write_jsonl(args.eval_out, [line for _, line in eval_selected])
        print(
            f"[ok] Wrote {len(eval_selected)} disjoint eval rows to {args.eval_out}",
            file=sys.stderr,
        )

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
