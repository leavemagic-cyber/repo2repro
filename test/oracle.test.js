import assert from "node:assert/strict";
import test from "node:test";
import { normalizeOutput } from "../src/oracle.js";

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
