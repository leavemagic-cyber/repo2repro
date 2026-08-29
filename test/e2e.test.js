import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { runReproduction } from "../src/index.js";
import { runProcess } from "../src/process.js";

const execFile = promisify(execFileCallback);

async function write(root, relativePath, content) {
  const target = path.join(root, relativePath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content, "utf8");
}

async function createFixture(root) {
  await write(root, "package.json", `${JSON.stringify({
    name: "repo2repro-fixture",
    private: true,
    type: "module",
    dependencies: {
      "needed-local": "file:packages/needed",
      "unused-local": "file:packages/unused"
    }
  }, null, 2)}\n`);
  await write(root, ".gitignore", ".env\nnode_modules/\n");
  await write(root, ".env", "FAKE_FIXTURE_SECRET=never-copy-this\n");
  await write(root, "src/fail.js", [
    'import { reason } from "needed-local";',
    'console.error(`MAGIC_FAILURE: ${reason}`);',
    "process.exitCode = 7;",
    ""
  ].join("\n"));
  await write(root, "src/unused.js", 'export const unused = "delete me";\n');
  await write(root, "docs/notes.md", "Unrelated notes.\n");
  await write(root, "packages/needed/package.json", '{"name":"needed-local","version":"1.0.0","type":"module","exports":"./index.js"}\n');
  await write(root, "packages/needed/index.js", 'export const reason = "needed";\n');
  await write(root, "packages/unused/package.json", '{"name":"unused-local","version":"1.0.0","type":"module","exports":"./index.js"}\n');
  await write(root, "packages/unused/index.js", 'export const unused = true;\n');
  await write(root, "advisor.mjs", [
    "process.stdin.resume();",
    "process.stdin.on('end', () => {",
    "  console.log(JSON.stringify({ groups: [{ paths: ['docs', 'src/unused.js'], reason: 'not on the failing import path' }] }));",
    "});",
    ""
  ].join("\n"));

  await execFile("git", ["init", "-b", "main"], { cwd: root });
  await execFile("git", ["config", "user.name", "Fixture"], { cwd: root });
  await execFile("git", ["config", "user.email", "fixture@example.invalid"], { cwd: root });
  await execFile("git", ["add", "."], { cwd: root });
  await execFile("git", ["commit", "-m", "fixture"], { cwd: root });
}

test("reduces files and npm dependencies while preserving the source and exact failure", { timeout: 120_000 }, async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "repo2repro-e2e-"));
  const source = path.join(parent, "source");
  const output = path.join(parent, "output");
  await fs.mkdir(source);
  await createFixture(source);
  const sourceStatusBefore = (await execFile("git", ["status", "--short"], { cwd: source })).stdout;

  try {
    const { report } = await runReproduction({
      source,
      output,
      command: ["node", "src/fail.js"],
      match: /MAGIC_FAILURE: needed/m,
      matchSource: "MAGIC_FAILURE: needed",
      baselineRuns: 3,
      verifyRuns: 3,
      timeoutMs: 30_000,
      maxAttempts: 50,
      advisorCommand: "node advisor.mjs",
      skipDependencies: false,
      skipInstall: false,
      allowScripts: false
    });

    assert.equal((await execFile("git", ["status", "--short"], { cwd: source })).stdout, sourceStatusBefore);
    assert.equal(await fs.readFile(path.join(source, ".env"), "utf8"), "FAKE_FIXTURE_SECRET=never-copy-this\n");
    assert.equal(await fs.lstat(path.join(output, ".env")).catch(() => null), null);
    assert.equal(await fs.lstat(path.join(output, "src/unused.js")).catch(() => null), null);
    assert.equal(await fs.lstat(path.join(output, "packages/unused")).catch(() => null), null);

    const reducedPackage = JSON.parse(await fs.readFile(path.join(output, "package.json"), "utf8"));
    assert.equal(reducedPackage.dependencies["needed-local"], "file:packages/needed");
    assert.equal(reducedPackage.dependencies["unused-local"], undefined);
    assert.equal(report.safety.sourceRepositoryUnchanged, true);
    assert.equal(report.advisor.used, true);
    assert.equal(report.advisor.acceptedGroups, 1);
    assert.equal(report.oracle.cleanVerificationRuns, 3);

    const install = await runProcess({
      command: "npm",
      args: ["ci", "--ignore-scripts", "--no-audit", "--no-fund"],
      cwd: output,
      timeoutMs: 30_000
    });
    assert.equal(install.exitCode, 0, install.stderr);
    const failure = await runProcess({ command: "node", args: ["src/fail.js"], cwd: output, timeoutMs: 10_000 });
    assert.equal(failure.exitCode, 7);
    assert.match(failure.stderr, /MAGIC_FAILURE: needed/);
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});
