import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { captureTree, discoverSource, restoreTree, walkProjectFiles } from "../src/project.js";

const execFile = promisify(execFileCallback);

test("excludes node_modules at every workspace depth", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "repo2repro-walk-"));
  try {
    await fs.mkdir(path.join(root, "node_modules", "root-dep"), { recursive: true });
    await fs.mkdir(path.join(root, "packages", "app", "node_modules", "nested-dep"), { recursive: true });
    await fs.mkdir(path.join(root, "packages", "app", "src"), { recursive: true });
    await fs.writeFile(path.join(root, "node_modules", "root-dep", "index.js"), "root\n");
    await fs.writeFile(path.join(root, "packages", "app", "node_modules", "nested-dep", "index.js"), "nested\n");
    await fs.writeFile(path.join(root, "packages", "app", "src", "index.js"), "kept\n");

    assert.deepEqual(await walkProjectFiles(root), ["packages/app/src/index.js"]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("restores timestamp-only mutations", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "repo2repro-restore-"));
  try {
    const file = path.join(root, "file.js");
    await fs.writeFile(file, "unchanged\n");
    const snapshot = await captureTree(root);
    const future = new Date(Date.now() + 60_000);
    await fs.utimes(file, future, future);

    const mutation = await restoreTree(root, snapshot);
    assert.deepEqual(mutation.changed, ["file.js"]);
    assert.ok(Math.abs((await fs.stat(file)).mtimeMs - snapshot.get("file.js").mtimeMs) < 5);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("treats a deleted tracked file as absent from the working snapshot", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "repo2repro-deleted-"));
  try {
    await fs.writeFile(path.join(root, "package.json"), '{"name":"deleted-fixture"}\n');
    await fs.writeFile(path.join(root, "deleted.js"), "tracked, then deleted\n");
    await execFile("git", ["init", "-b", "main"], { cwd: root });
    await execFile("git", ["config", "user.name", "Fixture"], { cwd: root });
    await execFile("git", ["config", "user.email", "fixture@example.invalid"], { cwd: root });
    await execFile("git", ["add", "."], { cwd: root });
    await execFile("git", ["commit", "-m", "fixture"], { cwd: root });
    await fs.rm(path.join(root, "deleted.js"));

    const source = await discoverSource(root, 10_000);
    assert.deepEqual(source.files, ["package.json"]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
