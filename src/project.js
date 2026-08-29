import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { runProcess } from "./process.js";

const SNAPSHOT_LIMIT = 256 * 1024 * 1024;
const SKIP_DIRECTORIES = new Set([".git", "node_modules"]);

function portable(relativePath) {
  return relativePath.split(path.sep).join("/");
}

function samePath(left, right) {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== "" && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
}

function isSensitivePath(relativePath) {
  const normalized = portable(relativePath).toLowerCase();
  const base = path.posix.basename(normalized);
  if ([".npmrc", ".pypirc", "auth.json", "credentials.json", "id_rsa", "id_ed25519"].includes(base)) {
    return true;
  }
  if ([".pem", ".key", ".pfx", ".p12"].some((extension) => base.endsWith(extension))) {
    return true;
  }
  if (base === ".env") return true;
  if (base.startsWith(".env.") && ![".env.example", ".env.sample", ".env.template"].includes(base)) {
    return true;
  }
  return false;
}

async function sha256(filePath) {
  const hash = createHash("sha256");
  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", resolve);
  });
  return hash.digest("hex");
}

export function validatePaths(source, output) {
  if (samePath(source, output)) {
    throw new Error("--output must be different from --source.");
  }
  if (isInside(source, output) || isInside(output, source)) {
    throw new Error("--output must be outside the source repository and may not contain it.");
  }
}

export async function discoverSource(source, timeoutMs) {
  const sourceStat = await fs.stat(source).catch(() => null);
  if (!sourceStat?.isDirectory()) throw new Error(`Source directory does not exist: ${source}`);

  const rootResult = await runProcess({
    command: "git",
    args: ["-C", source, "rev-parse", "--show-toplevel"],
    cwd: source,
    timeoutMs
  });
  if (rootResult.exitCode !== 0) {
    throw new Error("The source must be a Git repository root. Initialize Git or pass the repository root with --source.");
  }
  const gitRoot = rootResult.stdout.trim();
  const [realGitRoot, realSource] = await Promise.all([fs.realpath(gitRoot), fs.realpath(source)]);
  if (!samePath(realGitRoot, realSource)) {
    throw new Error(`--source must be the Git repository root: ${gitRoot}`);
  }

  const listResult = await runProcess({
    command: "git",
    args: ["-C", source, "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    cwd: source,
    timeoutMs
  });
  if (listResult.exitCode !== 0) throw new Error("git ls-files failed while creating the safe source manifest.");

  const listed = listResult.stdout.split("\0").filter(Boolean);
  const files = [];
  const skippedSensitive = new Set();
  for (const entry of listed) {
    const relativePath = portable(path.normalize(entry));
    if (path.isAbsolute(entry) || relativePath === ".." || relativePath.startsWith("../")) {
      throw new Error(`Git returned an unsafe path: ${entry}`);
    }
    if (isSensitivePath(relativePath)) {
      skippedSensitive.add(relativePath);
      continue;
    }
    const sourcePath = path.join(source, relativePath);
    const stat = await fs.lstat(sourcePath).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!stat) continue;
    if (stat.isSymbolicLink()) {
      throw new Error(`Symbolic links are not supported in v0.1: ${relativePath}`);
    }
    if (!stat.isFile()) {
      throw new Error(`Git submodules and non-file entries are not supported in v0.1: ${relativePath}`);
    }
    files.push(relativePath);
  }
  files.sort();

  const ignoredResult = await runProcess({
    command: "git",
    args: ["-C", source, "status", "--porcelain=v1", "-z", "--ignored=matching", "--untracked-files=all"],
    cwd: source,
    timeoutMs
  });
  if (ignoredResult.exitCode === 0) {
    for (const row of ignoredResult.stdout.split("\0").filter(Boolean)) {
      if (!row.startsWith("!! ")) continue;
      const relativePath = portable(path.normalize(row.slice(3)));
      if (isSensitivePath(relativePath)) skippedSensitive.add(relativePath);
    }
  }
  if (!files.includes("package.json")) {
    throw new Error("The source manifest must contain package.json. v0.1 supports JavaScript/TypeScript npm projects.");
  }
  return { files, skippedSensitive: [...skippedSensitive].sort() };
}

export async function copyManifest(source, destination, files) {
  await fs.mkdir(destination, { recursive: true });
  for (const relativePath of files) {
    const target = path.join(destination, relativePath);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(path.join(source, relativePath), target);
    const stat = await fs.stat(path.join(source, relativePath));
    await fs.chmod(target, stat.mode);
  }
}

export async function manifestFingerprint(root, files) {
  const rows = [];
  for (const relativePath of files) {
    const filePath = path.join(root, relativePath);
    const stat = await fs.stat(filePath).catch(() => null);
    if (!stat?.isFile()) {
      rows.push(`${relativePath}\0MISSING`);
      continue;
    }
    rows.push(`${relativePath}\0${stat.size}\0${await sha256(filePath)}`);
  }
  return createHash("sha256").update(rows.join("\n")).digest("hex");
}

async function walk(root, current = "", output = []) {
  const directory = path.join(root, current);
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory() && SKIP_DIRECTORIES.has(entry.name)) continue;
    const relativePath = portable(path.join(current, entry.name));
    if (entry.isDirectory()) {
      await walk(root, relativePath, output);
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      output.push(relativePath);
    }
  }
  return output;
}

export async function walkProjectFiles(root) {
  const files = await walk(root);
  files.sort();
  return files;
}

export async function captureTree(root) {
  const entries = new Map();
  let totalBytes = 0;
  for (const relativePath of await walkProjectFiles(root)) {
    const filePath = path.join(root, relativePath);
    const stat = await fs.lstat(filePath);
    if (stat.isSymbolicLink()) {
      entries.set(relativePath, { type: "symlink", target: await fs.readlink(filePath) });
      continue;
    }
    const content = await fs.readFile(filePath);
    totalBytes += content.length;
    if (totalBytes > SNAPSHOT_LIMIT) {
      throw new Error("The project snapshot exceeds 256 MB. v0.1 will not run a command it cannot restore safely.");
    }
    entries.set(relativePath, {
      type: "file",
      content,
      mode: stat.mode,
      atimeMs: stat.atimeMs,
      mtimeMs: stat.mtimeMs
    });
  }
  return entries;
}

export async function restoreTree(root, snapshot) {
  const currentFiles = new Set(await walkProjectFiles(root));
  const mutation = { added: [], changed: [], deleted: [] };

  for (const relativePath of currentFiles) {
    if (!snapshot.has(relativePath)) {
      mutation.added.push(relativePath);
      await fs.rm(path.join(root, relativePath), { force: true, recursive: true });
    }
  }

  for (const [relativePath, entry] of snapshot) {
    const filePath = path.join(root, relativePath);
    const stat = await fs.lstat(filePath).catch(() => null);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    if (entry.type === "symlink") {
      const unchanged = stat?.isSymbolicLink() && (await fs.readlink(filePath)) === entry.target;
      if (!unchanged) {
        if (stat) await fs.rm(filePath, { force: true, recursive: true });
        await fs.symlink(entry.target, filePath);
        (stat ? mutation.changed : mutation.deleted).push(relativePath);
      }
      continue;
    }
    const current = stat?.isFile() ? await fs.readFile(filePath) : null;
    const contentChanged = !current?.equals(entry.content);
    const modeChanged = stat?.isFile() && (stat.mode & 0o777) !== (entry.mode & 0o777);
    const timeChanged = stat?.isFile() && Math.abs(stat.mtimeMs - entry.mtimeMs) > 2;
    if (contentChanged) {
      if (stat && !stat.isFile()) await fs.rm(filePath, { force: true, recursive: true });
      await fs.writeFile(filePath, entry.content);
    }
    if (contentChanged || modeChanged || timeChanged) {
      await fs.chmod(filePath, entry.mode);
      await fs.utimes(filePath, new Date(entry.atimeMs), new Date(entry.mtimeMs));
      (stat ? mutation.changed : mutation.deleted).push(relativePath);
    }
  }

  await removeEmptyDirectories(root);
  return mutation;
}

export async function removeEmptyDirectories(root, current = "") {
  const directory = path.join(root, current);
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || SKIP_DIRECTORIES.has(entry.name)) continue;
    const relativePath = portable(path.join(current, entry.name));
    await removeEmptyDirectories(root, relativePath);
    const remaining = await fs.readdir(path.join(root, relativePath));
    if (remaining.length === 0) await fs.rmdir(path.join(root, relativePath));
  }
}

export async function removeDependencyDirectories(root, current = "") {
  const directory = path.join(root, current);
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === ".git") continue;
    const relativePath = portable(path.join(current, entry.name));
    if (entry.name === "node_modules") {
      await fs.rm(path.join(root, relativePath), { recursive: true, force: true });
      continue;
    }
    await removeDependencyDirectories(root, relativePath);
  }
}

export async function readPackageJson(root) {
  const raw = await fs.readFile(path.join(root, "package.json"), "utf8");
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`package.json is not valid JSON: ${error.message}`);
  }
}

export function detectPackageManager(packageJson, files) {
  const declared = typeof packageJson.packageManager === "string"
    ? packageJson.packageManager.split("@")[0]
    : null;
  if (declared && declared !== "npm") return declared;
  if (files.includes("pnpm-lock.yaml")) return "pnpm";
  if (files.includes("yarn.lock")) return "yarn";
  if (files.includes("bun.lock") || files.includes("bun.lockb")) return "bun";
  return "npm";
}

export function dependencyEntries(packageJson) {
  const sections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
  return sections.flatMap((section) =>
    Object.keys(packageJson[section] ?? {}).sort().map((name) => ({ section, name }))
  );
}

export function localDependencyPrefixes(packageJson, root) {
  const prefixes = [];
  for (const { section, name } of dependencyEntries(packageJson)) {
    const value = packageJson[section][name];
    if (typeof value !== "string" || !value.startsWith("file:")) continue;
    const absolute = path.resolve(root, value.slice("file:".length));
    if (samePath(root, absolute) || isInside(root, absolute)) {
      prefixes.push(portable(path.relative(root, absolute)));
    }
  }
  return prefixes;
}

export function pathIsProtected(relativePath, prefixes) {
  return prefixes.some((prefix) => relativePath === prefix || relativePath.startsWith(`${prefix}/`));
}
