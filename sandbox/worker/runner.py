#!/usr/bin/env python3
"""
Ephemeral sandbox runner executed inside a locked-down Docker worker container:
- Read-only root filesystem, --network=none, non-root UID 65534, tmpfs /tmp
- Reads one bounded JSON payload from stdin
- Materializes writable workspace files in /tmp/work and read-only uploads in /tmp/work/uploads
- Executes python3 -I <scriptPath> with rlimits and process-group timeout kill
- Emits one nonce-framed JSON result on stdout
"""

import base64
import json
import math
import os
import resource
import signal
import stat
import subprocess
import sys

WORK_DIR = "/tmp/work"
MAX_INPUT_BYTES = 20 * 1024 * 1024
MAX_STDIO_BYTES = 64 * 1024
MAX_OUT_FILES = 50
MAX_OUT_BINARY_IMAGES = 4
ALLOWED_BINARY_IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp")
MAX_OUT_FILE_BYTES = 2 * 1024 * 1024
MAX_OUT_TOTAL_BYTES = 16 * 1024 * 1024
MAX_FSIZE_BYTES = 10 * 1024 * 1024
MAX_TIMEOUT_MS = 30_000


def validate_rel_path(raw: str, allow_uploads: bool = False) -> str:
    if not isinstance(raw, str) or not raw.strip():
        raise ValueError("Empty path")
    if any(ord(c) < 32 or ord(c) == 127 for c in raw):
        raise ValueError("Illegal control characters in path")
    norm = raw.strip().replace("\\", "/")
    if norm.startswith("/") or (len(norm) >= 2 and norm[1] == ":"):
        raise ValueError("Absolute paths are not allowed")
    parts = [p for p in norm.split("/") if p and p != "."]
    if not parts or len(parts) > 8:
        raise ValueError("Invalid path depth")
    for seg in parts:
        if seg in ("..", ".git"):
            raise ValueError(f"Disallowed segment: {seg}")
    if not allow_uploads and parts[0].lower() == "uploads":
        raise ValueError("uploads/ is read-only")
    return "/".join(parts)


def safe_join(base: str, rel: str) -> str:
    resolved_base = os.path.realpath(base)
    target = os.path.realpath(os.path.join(resolved_base, rel))
    if target != resolved_base and not target.startswith(resolved_base + os.sep):
        raise ValueError("Path escapes workspace")
    return target


def write_tree(base: str, mapping: dict, readonly: bool) -> dict:
    written = {}
    if not isinstance(mapping, dict):
        return written
    for raw_path, content in mapping.items():
        if not isinstance(content, str):
            continue
        rel = validate_rel_path(raw_path, allow_uploads=readonly)
        dest = safe_join(base, rel)
        parent = os.path.dirname(dest)
        os.makedirs(parent, exist_ok=True)
        with open(dest, "w", encoding="utf-8") as f:
            f.write(content)
        if readonly:
            os.chmod(dest, 0o444)
        written[rel] = content
    if readonly:
        uploads_dir = os.path.join(base, "uploads")
        if os.path.isdir(uploads_dir):
            for root, dirs, _ in os.walk(uploads_dir, topdown=False):
                for d in dirs:
                    try:
                        os.chmod(os.path.join(root, d), 0o555)
                    except OSError:
                        pass
            try:
                os.chmod(uploads_dir, 0o555)
            except OSError:
                pass
    return written


def truncate_bytes(raw: bytes, limit: int) -> tuple[str, bool]:
    if not raw:
        return "", False
    if len(raw) <= limit:
        return raw.decode("utf-8", errors="replace"), False
    return raw[:limit].decode("utf-8", errors="replace"), True


def emit_result(nonce: str, payload: dict) -> None:
    encoded = json.dumps(payload, ensure_ascii=False)
    out = f"\n__SANDBOX_RESULT_{nonce}__\n{encoded}\n__SANDBOX_END_{nonce}__\n"
    sys.stdout.buffer.write(out.encode("utf-8"))
    sys.stdout.buffer.flush()


def main() -> int:
    raw_in = sys.stdin.buffer.read(MAX_INPUT_BYTES + 1)
    if len(raw_in) > MAX_INPUT_BYTES:
        sys.stderr.write("Sandbox input exceeds maximum size\n")
        return 2

    try:
        req = json.loads(raw_in.decode("utf-8"))
    except Exception as exc:
        sys.stderr.write(f"Invalid sandbox JSON payload: {exc}\n")
        return 2

    nonce = str(req.get("nonce") or "default")
    warnings = []

    try:
        os.makedirs(WORK_DIR, exist_ok=True)
        initial_files = write_tree(WORK_DIR, req.get("files") or {}, readonly=False)
        write_tree(WORK_DIR, req.get("readOnlyFiles") or {}, readonly=True)

        script_rel = validate_rel_path(req.get("scriptPath") or "", allow_uploads=False)
        script_abs = safe_join(WORK_DIR, script_rel)
        if not os.path.isfile(script_abs):
            emit_result(
                nonce,
                {
                    "ok": False,
                    "exitCode": 2,
                    "timedOut": False,
                    "stdout": "",
                    "stderr": f'Script "{script_rel}" not found in workspace.',
                    "stdoutTruncated": False,
                    "stderrTruncated": False,
                    "files": {},
                    "deletedPaths": [],
                    "warnings": [],
                },
            )
            return 0

        raw_args = req.get("args") or []
        script_args = [str(a) for a in raw_args[:32]] if isinstance(raw_args, list) else []
        timeout_ms = int(req.get("timeoutMs") or 10_000)
        timeout_ms = max(500, min(MAX_TIMEOUT_MS, timeout_ms))
        timeout_sec = timeout_ms / 1000.0
        cpu_limit_sec = max(1, int(math.ceil(timeout_sec)) + 1)

        def apply_rlimits() -> None:
            try:
                resource.setrlimit(resource.RLIMIT_CPU, (cpu_limit_sec, cpu_limit_sec))
            except (ValueError, OSError):
                pass
            try:
                resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_FSIZE_BYTES, MAX_FSIZE_BYTES))
            except (ValueError, OSError):
                pass
            try:
                resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
            except (ValueError, OSError):
                pass

        child_env = {
            "PATH": "/usr/local/bin:/usr/bin:/bin",
            "HOME": WORK_DIR,
            "TMPDIR": WORK_DIR,
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONNOUSERSITE": "1",
            "PYTHONIOENCODING": "utf-8",
            "LANG": "C.UTF-8",
        }

        proc = subprocess.Popen(
            ["python3", "-I", script_abs, *script_args],
            cwd=WORK_DIR,
            env=child_env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=True,
            close_fds=True,
            preexec_fn=apply_rlimits,
        )

        timed_out = False
        try:
            stdout_raw, stderr_raw = proc.communicate(timeout=timeout_sec)
        except subprocess.TimeoutExpired:
            timed_out = True
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except OSError:
                try:
                    proc.kill()
                except OSError:
                    pass
            try:
                stdout_raw, stderr_raw = proc.communicate(timeout=2)
            except Exception:
                stdout_raw, stderr_raw = b"", b""

        exit_code = proc.returncode if proc.returncode is not None else -9
        stdout_text, stdout_trunc = truncate_bytes(stdout_raw, MAX_STDIO_BYTES)
        stderr_text, stderr_trunc = truncate_bytes(stderr_raw, MAX_STDIO_BYTES)

        # Collect modified / newly created files (skip uploads/, __pycache__/, symlinks)
        seen_paths = set()
        updated_files = {}
        binary_files = {}
        total_out_bytes = 0
        out_file_count = 0
        out_binary_count = 0

        for root, dirs, filenames in os.walk(WORK_DIR, followlinks=False):
            rel_root = os.path.relpath(root, WORK_DIR).replace("\\", "/")
            if rel_root == ".":
                rel_root = ""

            # Do not descend into uploads, __pycache__, or symlinked directories
            kept_dirs = []
            for d in list(dirs):
                d_abs = os.path.join(root, d)
                if os.path.islink(d_abs):
                    warnings.append(f"Ignored symlink directory: {d}")
                    continue
                if rel_root == "" and d.lower() == "uploads":
                    continue
                if d == "__pycache__" or d == ".git":
                    continue
                kept_dirs.append(d)
            dirs[:] = kept_dirs

            for fname in filenames:
                abs_file = os.path.join(root, fname)
                rel_file = f"{rel_root}/{fname}" if rel_root else fname

                try:
                    st = os.lstat(abs_file)
                except OSError:
                    continue

                if stat.S_ISLNK(st.st_mode):
                    warnings.append(f"Ignored symlink: {rel_file}")
                    continue
                if not stat.S_ISREG(st.st_mode):
                    continue

                try:
                    norm_rel = validate_rel_path(rel_file, allow_uploads=False)
                except ValueError:
                    warnings.append(f"Ignored disallowed path: {rel_file}")
                    continue

                seen_paths.add(norm_rel)
                if st.st_size > MAX_OUT_FILE_BYTES:
                    warnings.append(
                        f"Skipped oversized file {norm_rel} ({st.st_size} bytes > {MAX_OUT_FILE_BYTES})"
                    )
                    continue

                try:
                    with open(abs_file, "rb") as f:
                        raw_bytes = f.read(MAX_OUT_FILE_BYTES + 1)
                    if len(raw_bytes) > MAX_OUT_FILE_BYTES:
                        warnings.append(f"Skipped oversized file {norm_rel}")
                        continue
                    lower_rel = norm_rel.lower()
                    if lower_rel.endswith(ALLOWED_BINARY_IMAGE_EXTS):
                        if out_binary_count >= MAX_OUT_BINARY_IMAGES:
                            warnings.append(
                                f"Max generated image limit ({MAX_OUT_BINARY_IMAGES}) reached; skipped {norm_rel}"
                            )
                            continue
                        if total_out_bytes + len(raw_bytes) > MAX_OUT_TOTAL_BYTES:
                            warnings.append(f"Max output byte limit reached; skipped {norm_rel}")
                            continue
                        binary_files[norm_rel] = base64.b64encode(raw_bytes).decode("ascii")
                        out_binary_count += 1
                        total_out_bytes += len(raw_bytes)
                        continue
                    text_val = raw_bytes.decode("utf-8")
                except UnicodeDecodeError:
                    warnings.append(
                        f"Skipped non-UTF-8 binary file {norm_rel}; write UTF-8 text/CSV/JSON/MD/HTML/SVG or PNG/JPG/WEBP images."
                    )
                    continue
                except OSError:
                    continue

                if initial_files.get(norm_rel) == text_val:
                    continue

                if out_file_count >= MAX_OUT_FILES:
                    warnings.append(f"Max changed file limit ({MAX_OUT_FILES}) reached; skipped {norm_rel}")
                    continue
                if total_out_bytes + len(raw_bytes) > MAX_OUT_TOTAL_BYTES:
                    warnings.append(f"Max output byte limit reached; skipped {norm_rel}")
                    continue

                updated_files[norm_rel] = text_val
                out_file_count += 1
                total_out_bytes += len(raw_bytes)

        deleted_paths = [p for p in initial_files.keys() if p not in seen_paths]

        emit_result(
            nonce,
            {
                "ok": (exit_code == 0 and not timed_out),
                "exitCode": exit_code,
                "timedOut": timed_out,
                "stdout": stdout_text,
                "stderr": stderr_text,
                "stdoutTruncated": stdout_trunc,
                "stderrTruncated": stderr_trunc,
                "files": updated_files,
                "binaryFiles": binary_files,
                "deletedPaths": deleted_paths,
                "warnings": warnings[:20],
            },
        )
        return 0
    except Exception as exc:
        emit_result(
            nonce,
            {
                "ok": False,
                "exitCode": -1,
                "timedOut": False,
                "stdout": "",
                "stderr": f"Sandbox runner error: {exc}",
                "stdoutTruncated": False,
                "stderrTruncated": False,
                "files": {},
                "deletedPaths": [],
                "warnings": warnings[:20],
            },
        )
        return 0


if __name__ == "__main__":
    sys.exit(main())
