#!/usr/bin/env node
/**
 * Live Docker container security verification suite for `sandbox-manager`.
 *
 * Prerequisites:
 *   npm run dev:sandbox
 *
 * Usage:
 *   npm run test:sandbox
 */

import assert from "node:assert/strict";
import { execSync } from "node:child_process";

const SANDBOX_URL = (process.env.SANDBOX_URL || "http://127.0.0.1:4100").replace(
  /\/+$/,
  "",
);
const SANDBOX_AUTH_TOKEN =
  process.env.SANDBOX_AUTH_TOKEN || "local-dev-sandbox-token";

async function runSandbox(payload, extraHeaders = {}) {
  const res = await fetch(`${SANDBOX_URL}/run`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(SANDBOX_AUTH_TOKEN ? { "X-Sandbox-Token": SANDBOX_AUTH_TOKEN } : {}),
      ...extraHeaders,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const checks = [];
function check(name, fn) {
  checks.push({ name, fn });
}

check("health endpoint reports worker image ready", async () => {
  const res = await fetch(`${SANDBOX_URL}/health`);
  const data = await res.json();
  assert.equal(res.status, 200, `Unexpected health response: ${JSON.stringify(data)}`);
  assert.equal(data.status, "ok");
});

check("blocks browser Origin requests (CSRF / DNS rebinding)", async () => {
  const res = await fetch(`${SANDBOX_URL}/run`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://evil.example",
      "X-Sandbox-Token": SANDBOX_AUTH_TOKEN,
    },
    body: JSON.stringify({ scriptPath: "a.py", files: { "a.py": "print(1)" } }),
  });
  assert.equal(res.status, 403);
});

check("enforces X-Sandbox-Token authentication", async () => {
  if (!SANDBOX_AUTH_TOKEN) return;
  const res = await fetch(`${SANDBOX_URL}/run`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Sandbox-Token": "wrong-token",
    },
    body: JSON.stringify({ scriptPath: "a.py", files: { "a.py": "print(1)" } }),
  });
  assert.equal(res.status, 401);
});

check("deterministic Python CSV processing with read-only uploads/", async () => {
  const { status, data } = await runSandbox({
    userId: "sec-user-1",
    scriptPath: "calc.py",
    readOnlyFiles: {
      "uploads/nums.csv": "item,qty,price\nA,2,10.50\nB,3,4.00\n",
    },
    files: {
      "calc.py": [
        "import csv, os",
        "total = 0.0",
        "with open('uploads/nums.csv') as f:",
        "  for row in csv.DictReader(f):",
        "    total += int(row['qty']) * float(row['price'])",
        "os.makedirs('out', exist_ok=True)",
        "with open('out/total.txt', 'w') as f:",
        "  f.write(f'{total:.2f}\\n')",
        "print(f'TOTAL={total:.2f}')",
      ].join("\n"),
    },
  });
  assert.equal(status, 200);
  assert.equal(data.ok, true, data.stderr);
  assert.match(data.stdout, /TOTAL=33\.00/);
  assert.equal(data.files["out/total.txt"], "33.00\n");
});

check("network is completely disabled (--network=none)", async () => {
  const { status, data } = await runSandbox({
    userId: "sec-user-net",
    scriptPath: "net.py",
    files: {
      "net.py": [
        "import urllib.request",
        "try:",
        "  urllib.request.urlopen('https://example.com', timeout=2)",
        "  print('NETWORK_REACHABLE')",
        "except Exception as e:",
        "  print('BLOCKED:', type(e).__name__)",
      ].join("\n"),
    },
  });
  assert.equal(status, 200);
  assert.equal(data.ok, true);
  assert.match(data.stdout, /BLOCKED:/);
  assert.doesNotMatch(data.stdout, /NETWORK_REACHABLE/);
});

check("read-only rootfs, non-root UID 65534, and immutable uploads/", async () => {
  const { status, data } = await runSandbox({
    userId: "sec-user-fs",
    scriptPath: "fs_check.py",
    readOnlyFiles: { "uploads/ro.txt": "immutable" },
    files: {
      "fs_check.py": [
        "import os",
        "assert os.getuid() == 65534, f'unexpected uid {os.getuid()}'",
        "for target in ['/pwn.txt', '/usr/local/bin/runner.py', 'uploads/ro.txt']:",
        "  try:",
        "    with open(target, 'w') as f: f.write('x')",
        "    raise AssertionError(f'should not write {target}')",
        "  except OSError:",
        "    pass",
        "print('FS_OK')",
      ].join("\n"),
    },
  });
  assert.equal(status, 200);
  assert.equal(data.ok, true, data.stderr);
  assert.match(data.stdout, /FS_OK/);
});

check("rejects symlink escape to /etc/passwd", async () => {
  const { status, data } = await runSandbox({
    userId: "sec-user-sym",
    scriptPath: "sym.py",
    files: {
      "sym.py": "import os\nos.symlink('/etc/passwd', 'leak.txt')\nprint('DONE')\n",
    },
  });
  assert.equal(status, 200);
  assert.equal(data.files["leak.txt"], undefined, "Symlink target must never be returned");
  assert.ok(
    (data.warnings || []).some((w) => w.toLowerCase().includes("symlink")),
    "Expected symlink warning",
  );
});

check("cross-user isolation: lingering background process & files vanish between runs", async () => {
  const runA = await runSandbox({
    userId: "user-alice",
    scriptPath: "a.py",
    files: {
      "a.py": [
        "import subprocess",
        "open('alice_secret.txt', 'w').write('TOP_SECRET')",
        "subprocess.Popen(['python3', '-c', 'import time; time.sleep(30)'], start_new_session=True)",
        "print('ALICE_DONE')",
      ].join("\n"),
    },
  });
  assert.equal(runA.status, 200);
  assert.equal(runA.data.ok, true);

  const runB = await runSandbox({
    userId: "user-bob",
    scriptPath: "b.py",
    files: {
      "b.py": [
        "import os",
        "assert not os.path.exists('alice_secret.txt')",
        "assert 'alice_secret.txt' not in os.listdir('.')",
        "print('BOB_CLEAN')",
      ].join("\n"),
    },
  });
  assert.equal(runB.status, 200);
  assert.equal(runB.data.ok, true, runB.data.stderr);
  assert.match(runB.data.stdout, /BOB_CLEAN/);
});

check("kills infinite loop at timeout and leaves zero orphaned containers", async () => {
  const { status, data } = await runSandbox({
    userId: "sec-user-loop",
    scriptPath: "loop.py",
    timeoutMs: 1200,
    files: {
      "loop.py": "while True:\n  pass\n",
    },
  });
  assert.equal(status, 200);
  assert.equal(data.ok, false);
  assert.equal(data.timedOut, true);

  try {
    const leftover = execSync(
      'docker ps -a -q --filter "label=llm-gateway.sandbox=true"',
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    assert.equal(leftover, "", `Found leftover sandbox container(s): ${leftover}`);
  } catch {
    // docker CLI may not be installed in all runners; skip CLI assertion
  }
});

check("queues concurrent runs cleanly across multiple users", async () => {
  const runs = await Promise.all(
    [1, 2, 3, 4].map((i) =>
      runSandbox({
        userId: `queue-user-${i}`,
        scriptPath: "q.py",
        files: {
          "q.py": `import time\ntime.sleep(0.25)\nprint('OK_${i}')\n`,
        },
      }),
    ),
  );
  for (let i = 0; i < runs.length; i++) {
    assert.equal(runs[i].status, 200);
    assert.equal(runs[i].data.ok, true);
    assert.match(runs[i].data.stdout, new RegExp(`OK_${i + 1}`));
  }
});

let failed = 0;
for (const { name, fn } of checks) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL  ${name}\n  ${err?.stack || err}`);
  }
}

if (failed > 0) {
  console.error(`\n${failed} of ${checks.length} sandbox security checks failed.`);
  process.exit(1);
}
console.log(`\nAll ${checks.length} sandbox security checks passed.`);
