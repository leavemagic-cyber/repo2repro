import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  dependencyEntries,
  localDependencyPrefixes,
  pathIsProtected,
  readPackageJson,
  removeEmptyDirectories,
  walkProjectFiles
} from "./project.js";
import { runProcess } from "./process.js";

const PROTECTED_FILES = new Set([
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  ".gitignore",
  "LICENSE",
  "LICENSE.md",
  "LICENSE.txt",
  "LICENCE",
  "COPYING",
  "NOTICE"
]);

function isProtectedFile(relativePath) {
  const base = path.posix.basename(relativePath);
  if (PROTECTED_FILES.has(relativePath)) return true;
  return /^(?:licen[cs]e|copying|notice)(?:\..+)?$/i.test(base);
}

function partition(items, count) {
  const groups = [];
  for (let index = 0; index < count; index += 1) {
    const start = Math.floor((index * items.length) / count);
    const end = Math.floor(((index + 1) * items.length) / count);
    if (start < end) groups.push(items.slice(start, end));
  }
  return groups;
}

function without(items, removed) {
  const ids = new Set(removed.map((item) => typeof item === "string" ? item : `${item.section}:${item.name}`));
  return items.filter((item) => !ids.has(typeof item === "string" ? item : `${item.section}:${item.name}`));
}

async function ddmin(items, tryRemove, hasBudget) {
  let remaining = [...items];
  let granularity = 2;
  while (remaining.length > 0 && hasBudget()) {
    const groups = partition(remaining, Math.min(granularity, remaining.length));
    let reduced = false;
    for (const group of groups) {
      if (!hasBudget()) break;
      if (await tryRemove(group)) {
        remaining = without(remaining, group);
        granularity = Math.max(2, granularity - 1);
        reduced = true;
        break;
      }
    }
    if (reduced) continue;
    if (granularity >= remaining.length) break;
    granularity = Math.min(remaining.length, granularity * 2);
  }
  return remaining;
}

export function createReductionState(maxAttempts, onAttempt = () => {}) {
  return {
    attempts: 0,
    maxAttempts,
    acceptedAttempts: 0,
    removedFiles: [],
    removedDependencies: [],
    advisorAcceptedGroups: 0,
    onAttempt
  };
}

export async function npmInstall(root, { allowScripts, packageLock = true, lockOnly = false, clean = false, timeoutMs }) {
  const args = [clean ? "ci" : "install", "--no-audit", "--no-fund"];
  if (!allowScripts) args.push("--ignore-scripts");
  if (!packageLock) args.push("--package-lock=false");
  if (lockOnly) args.push("--package-lock-only");
  const result = await runProcess({ command: "npm", args, cwd: root, timeoutMs });
  return {
    ok: result.exitCode === 0 && !result.timedOut && !result.overflow,
    result
  };
}

function candidateFiles(files, localPrefixes) {
  return files.filter((relativePath) =>
    !isProtectedFile(relativePath)
    && !pathIsProtected(relativePath, localPrefixes)
  );
}

async function moveOut(root, paths) {
  const stash = path.join(path.dirname(root), `.repo2repro-stash-${randomUUID()}`);
  const moved = [];
  await fs.mkdir(stash, { recursive: true });
  try {
    for (const relativePath of paths) {
      const source = path.join(root, relativePath);
      if (!await fs.lstat(source).catch(() => null)) continue;
      const target = path.join(stash, relativePath);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.rename(source, target);
      moved.push(relativePath);
    }
    return { stash, moved };
  } catch (error) {
    for (const relativePath of moved.reverse()) {
      const source = path.join(stash, relativePath);
      const target = path.join(root, relativePath);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.rename(source, target);
    }
    await fs.rm(stash, { recursive: true, force: true });
    throw error;
  }
}

async function restoreMoved(root, stash, paths) {
  for (const relativePath of paths) {
    const source = path.join(stash, relativePath);
    const target = path.join(root, relativePath);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.rename(source, target);
  }
  await fs.rm(stash, { recursive: true, force: true });
}

export async function reduceFiles({ root, oracle, state, advisorGroups = [], useAdvisor = false }) {
  const packageJson = await readPackageJson(root);
  const localPrefixes = localDependencyPrefixes(packageJson, root);
  let candidates = candidateFiles(await walkProjectFiles(root), localPrefixes);

  const tryRemove = async (paths, advisor = false) => {
    const existing = paths.filter((relativePath) => candidates.includes(relativePath));
    if (existing.length === 0 || state.attempts >= state.maxAttempts) return false;
    const { stash, moved } = await moveOut(root, existing);
    state.attempts += 1;
    try {
      const verdict = await oracle.check();
      if (verdict.pass) {
        await fs.rm(stash, { recursive: true, force: true });
        state.acceptedAttempts += 1;
        if (advisor) state.advisorAcceptedGroups += 1;
        state.removedFiles.push(...moved);
        candidates = without(candidates, moved);
        await removeEmptyDirectories(root);
        state.onAttempt({ attempt: state.attempts, kind: "file(s)", count: moved.length, accepted: true });
        return true;
      }
      await restoreMoved(root, stash, moved);
      state.onAttempt({ attempt: state.attempts, kind: "file(s)", count: moved.length, accepted: false });
      return false;
    } catch (error) {
      await restoreMoved(root, stash, moved);
      throw error;
    }
  };

  if (useAdvisor) {
    for (const group of advisorGroups) {
      if (state.attempts >= state.maxAttempts) break;
      await tryRemove(group.paths, true);
    }
  }
  await ddmin(candidates, (group) => tryRemove(group, false), () => state.attempts < state.maxAttempts);
}

function clonePackage(packageJson) {
  return JSON.parse(JSON.stringify(packageJson));
}

async function writePackageJson(root, packageJson) {
  await fs.writeFile(path.join(root, "package.json"), `${JSON.stringify(packageJson, null, 2)}\n`, "utf8");
}

export async function reduceDependencies({ root, oracle, state, allowScripts, timeoutMs }) {
  let currentPackage = await readPackageJson(root);
  const entries = dependencyEntries(currentPackage);

  const restorePackage = async (packageJson) => {
    await writePackageJson(root, packageJson);
    const restored = await npmInstall(root, { allowScripts, packageLock: false, timeoutMs });
    if (!restored.ok) throw new Error("npm could not restore dependencies after a rejected reduction attempt.");
  };

  const tryRemove = async (group) => {
    if (state.attempts >= state.maxAttempts) return false;
    const before = currentPackage;
    const candidate = clonePackage(currentPackage);
    for (const { section, name } of group) delete candidate[section]?.[name];
    await writePackageJson(root, candidate);
    state.attempts += 1;
    const installed = await npmInstall(root, { allowScripts, packageLock: false, timeoutMs });
    if (!installed.ok) {
      await restorePackage(before);
      state.onAttempt({ attempt: state.attempts, kind: "dependency entry/entries", count: group.length, accepted: false });
      return false;
    }
    const verdict = await oracle.check();
    if (!verdict.pass) {
      await restorePackage(before);
      state.onAttempt({ attempt: state.attempts, kind: "dependency entry/entries", count: group.length, accepted: false });
      return false;
    }
    currentPackage = candidate;
    state.acceptedAttempts += 1;
    state.removedDependencies.push(...group.map(({ section, name }) => `${section}:${name}`));
    state.onAttempt({ attempt: state.attempts, kind: "dependency entry/entries", count: group.length, accepted: true });
    return true;
  };

  await ddmin(entries, tryRemove, () => state.attempts < state.maxAttempts);
  await writePackageJson(root, currentPackage);
}
