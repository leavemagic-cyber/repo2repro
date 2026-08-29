import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "../src/args.js";

test("parses a command only after the separator", () => {
  const options = parseArgs([
    "--source", ".",
    "--output", "../repro",
    "--baseline-runs", "4",
    "--match", "MAGIC_FAILURE",
    "--",
    "npm", "test", "--", "--run"
  ], "0.1.0");

  assert.equal(options.action, "run");
  assert.equal(options.baselineRuns, 4);
  assert.deepEqual(options.command, ["npm", "test", "--", "--run"]);
  assert.equal(options.match.test("MAGIC_FAILURE"), true);
});

test("requires a separate output directory", () => {
  assert.throws(
    () => parseArgs(["--", "npm", "test"], "0.1.0"),
    /--output is required/
  );
});

test("rejects malformed numeric options", () => {
  assert.throws(
    () => parseArgs(["--output", "../repro", "--timeout", "soon", "--", "npm", "test"], "0.1.0"),
    /--timeout must be an integer/
  );
});
