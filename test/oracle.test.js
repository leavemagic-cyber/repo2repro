import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createOracle, normalizeOutput } from "../src/oracle.js";

test("normalizes worktree paths and runner durations", () => {
  const root = process.platform === "win32" ? "C:\\tmp\\repro" : "/tmp/repro";
  const output = normalizeOutput(
    `Failure at ${root}/src/fail.js\nDuration 148ms`,
    "",
    [root]
  );

  assert.match(output, /<ROOT>\/src\/fail\.js/);
  assert.match(output, /Duration <DURATION>/);
  assert.doesNotMatch(output, /148ms/);
});

test("automatic fingerprint accepts the same failure and rejects a different one", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "repo2repro-oracle-"));
  const script = path.join(root, "fail.js");
  try {
    await fs.writeFile(script, 'console.error("FIRST_FAILURE"); process.exitCode = 3;\n');
    const oracle = await createOracle({
      root,
      command: ["node", "fail.js"],
      timeoutMs: 10_000,
      baselineRuns: 2,
      match: null
    });
    assert.equal((await oracle.check()).pass, true);

    await fs.writeFile(script, 'console.error("SECOND_FAILURE"); process.exitCode = 3;\n');
    const verdict = await oracle.check();
    assert.equal(verdict.pass, false);
    assert.equal(verdict.reason, "failure fingerprint changed");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("matches the normalized failure rather than ANSI-decorated output", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "repo2repro-ansi-"));
  try {
    await fs.writeFile(
      path.join(root, "fail.js"),
      'console.error("\\u001b[31mTARGET_FAILURE\\u001b[0m"); process.exitCode = 5;\n'
    );
    const oracle = await createOracle({
      root,
      command: ["node", "fail.js"],
      timeoutMs: 10_000,
      baselineRuns: 1,
      match: /^TARGET_FAILURE$/m
    });
    assert.equal((await oracle.check()).pass, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
