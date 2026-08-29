import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { askAdvisor } from "./advisor.js";
import { createOracle } from "./oracle.js";
import {
  dependencyEntries,
  detectPackageManager,
  discoverSource,
  localDependencyPrefixes,
  manifestFingerprint,
  pathIsProtected,
  copyManifest,
  readPackageJson,
  validatePaths,
  walkProjectFiles
} from "./project.js";
import {
  createReductionState,
  npmInstall,
  reduceDependencies,
  reduceFiles
} from "./reducer.js";
import { VERSION } from "./version.js";

function commandDisplay(command) {
  return command.map((part) => /[\s"']/u.test(part) ? JSON.stringify(part) : part).join(" ");
}

function sameList(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function failureSignal(options, oracle) {
  if (options.matchSource) return { type: "regex", value: options.matchSource };
  return { type: "sha256", value: oracle.digest };
}

async function writeResultFiles(root, report, options) {
  await fs.writeFile(
    path.join(root, "repo2repro-report.json"),
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8"
  );
  const install = options.skipInstall
    ? "# No install step was used during reduction."
    : `npm ci${options.allowScripts ? "" : " --ignore-scripts"}`;
  const markdown = `# Reduced reproduction\n\nThis directory was produced by Repo2Repro ${VERSION}. It preserves the verified failure; it is not claimed to be mathematically minimal.\n\n## Run\n\n\`\`\`sh\n${install}\n${commandDisplay(options.command)}\n\`\`\`\n\nExpected exit code: \`${report.oracle.exitCode}\`  \nFailure check: \`${report.oracle.signal.type}\` = \`${report.oracle.signal.value.replaceAll("`", "\\`")}\`\n\nSee \`repo2repro-report.json\` for reduction and verification evidence.\n`;
  await fs.writeFile(path.join(root, "REPRO.md"), markdown, "utf8");
}

async function requireInstall(root, options, installOptions) {
  const outcome = await npmInstall(root, {
    allowScripts: options.allowScripts,
    timeoutMs: options.timeoutMs,
    ...installOptions
  });
  if (!outcome.ok) {
    const phase = installOptions.clean ? "clean install" : "npm install";
    throw new Error(`${phase} failed in the disposable copy (exit ${outcome.result.exitCode ?? "unknown"}).`);
  }
}

export async function runReproduction(options, log = () => {}) {
  validatePaths(options.source, options.output);
  if (await fs.lstat(options.output).catch(() => null)) {
    throw new Error(`Output already exists; refusing to overwrite it: ${options.output}`);
  }
  await fs.mkdir(path.dirname(options.output), { recursive: true });
  const workRoot = path.join(
    path.dirname(options.output),
    `.${path.basename(options.output)}.repo2repro-${randomUUID()}`
  );

  let workCreated = false;
  try {
    const sourceState = await discoverSource(options.source, options.timeoutMs);
    const sourceDigest = await manifestFingerprint(options.source, sourceState.files);
    await copyManifest(options.source, workRoot, sourceState.files);
    workCreated = true;
    log(`Copied ${sourceState.files.length} Git-visible files; excluded ${sourceState.skippedSensitive.length} sensitive-path file(s).`);

    const initialPackage = await readPackageJson(workRoot);
    const initialDependencies = dependencyEntries(initialPackage);
    const packageManager = detectPackageManager(initialPackage, sourceState.files);
    if (packageManager !== "npm" && !options.skipInstall) {
      throw new Error(`Detected ${packageManager}. v0.1 installs and reduces npm projects only; use --skip-install for dependency-free commands.`);
    }
    if (!options.skipInstall) {
      await requireInstall(workRoot, options, { packageLock: true });
      log("Installed dependencies in the disposable copy.");
    }

    const oracle = await createOracle({
      root: workRoot,
      command: options.command,
      timeoutMs: options.timeoutMs,
      baselineRuns: options.baselineRuns,
      match: options.match
    });
    log(`Captured ${options.baselineRuns} stable failing runs (exit ${oracle.exitCode}).`);

    const reductionState = createReductionState(options.maxAttempts);
    const localPrefixes = localDependencyPrefixes(initialPackage, workRoot);
    const advisorCandidates = (await walkProjectFiles(workRoot)).filter((relativePath) =>
      relativePath !== "package.json"
      && relativePath !== "package-lock.json"
      && !pathIsProtected(relativePath, localPrefixes)
    );
    const advisor = await askAdvisor({
      command: options.advisorCommand,
      root: workRoot,
      timeoutMs: options.timeoutMs,
      candidates: advisorCandidates,
      payload: {
        protocolVersion: 1,
        task: "suggest-removal-groups",
        command: options.command,
        failure: { exitCode: oracle.exitCode, excerpt: oracle.preview },
        files: advisorCandidates,
        dependencies: initialDependencies
      }
    });
    if (options.advisorCommand) log(`Advisor proposed ${advisor.proposedGroups} group(s); every group will still be verified.`);

    await reduceFiles({
      root: workRoot,
      oracle,
      state: reductionState,
      advisorGroups: advisor.groups,
      useAdvisor: Boolean(options.advisorCommand)
    });
    if (!options.skipDependencies && reductionState.attempts < reductionState.maxAttempts) {
      await reduceDependencies({
        root: workRoot,
        oracle,
        state: reductionState,
        allowScripts: options.allowScripts,
        timeoutMs: options.timeoutMs
      });
      await reduceFiles({ root: workRoot, oracle, state: reductionState });
    }
    log(`Accepted ${reductionState.acceptedAttempts} of ${reductionState.attempts} reduction attempt(s).`);

    if (!options.skipInstall) {
      await requireInstall(workRoot, options, { packageLock: true, lockOnly: true });
      await fs.rm(path.join(workRoot, "node_modules"), { recursive: true, force: true });
      await requireInstall(workRoot, options, { clean: true });
    }
    for (let run = 1; run <= options.verifyRuns; run += 1) {
      const verdict = await oracle.check();
      if (!verdict.pass) throw new Error(`Clean verification run ${run} failed: ${verdict.reason}.`);
    }
    log(`Verified the reduced failure ${options.verifyRuns} time(s) after a clean install.`);

    if (!options.skipInstall) {
      await fs.rm(path.join(workRoot, "node_modules"), { recursive: true, force: true });
    }
    const currentSource = await discoverSource(options.source, options.timeoutMs);
    const currentDigest = await manifestFingerprint(options.source, sourceState.files);
    if (!sameList(sourceState.files, currentSource.files) || currentDigest !== sourceDigest) {
      throw new Error("The source repository changed during the run. The reduced output was not published.");
    }

    const finalPackage = await readPackageJson(workRoot);
    const finalDependencies = dependencyEntries(finalPackage);
    const finalFiles = await walkProjectFiles(workRoot);
    const report = {
      schemaVersion: 1,
      tool: { name: "repo2repro", version: VERSION },
      createdAt: new Date().toISOString(),
      oracle: {
        command: options.command,
        exitCode: oracle.exitCode,
        signal: failureSignal(options, oracle),
        baselineRuns: options.baselineRuns,
        cleanVerificationRuns: options.verifyRuns
      },
      reduction: {
        attempts: reductionState.attempts,
        acceptedAttempts: reductionState.acceptedAttempts,
        filesBefore: sourceState.files.length,
        filesAfter: finalFiles.length + 2,
        removedFiles: [...new Set(reductionState.removedFiles)].sort(),
        dependenciesBefore: initialDependencies.length,
        dependenciesAfter: finalDependencies.length,
        removedDependencies: [...new Set(reductionState.removedDependencies)].sort()
      },
      advisor: {
        used: Boolean(options.advisorCommand),
        proposedGroups: advisor.proposedGroups,
        acceptedGroups: reductionState.advisorAcceptedGroups
      },
      safety: {
        sourceRepositoryUnchanged: true,
        gitIgnoredFilesNotCopied: true,
        sensitivePathFilesExcluded: sourceState.skippedSensitive,
        lifecycleScriptsAllowed: options.allowScripts
      },
      limits: {
        packageManager,
        mathematicallyMinimal: false,
        sandbox: false
      }
    };
    await writeResultFiles(workRoot, report, options);
    await fs.rename(workRoot, options.output);
    workCreated = false;
    return { report, output: options.output };
  } finally {
    if (workCreated) await fs.rm(workRoot, { recursive: true, force: true });
  }
}

export function reportDigest(report) {
  return createHash("sha256").update(JSON.stringify(report)).digest("hex");
}
