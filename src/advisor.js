import path from "node:path";
import { captureTree, restoreTree } from "./project.js";
import { runShell } from "./process.js";

function portable(value) {
  return value.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/$/, "");
}

function expandPath(requestedPath, candidates) {
  const normalized = portable(requestedPath);
  if (!normalized || path.isAbsolute(requestedPath) || normalized === ".." || normalized.startsWith("../")) {
    throw new Error(`Advisor returned an unsafe path: ${requestedPath}`);
  }
  return candidates.filter((candidate) => candidate === normalized || candidate.startsWith(`${normalized}/`));
}

export async function askAdvisor({ command, root, timeoutMs, payload, candidates }) {
  if (!command) return { groups: [], proposedGroups: 0 };
  const snapshot = await captureTree(root);
  let result;
  try {
    result = await runShell({
      command,
      cwd: root,
      timeoutMs,
      input: `${JSON.stringify(payload)}\n`
    });
  } finally {
    if (!result) await restoreTree(root, snapshot);
  }
  const mutation = await restoreTree(root, snapshot);
  if (result.timedOut) throw new Error("The advisor command timed out.");
  if (result.overflow) throw new Error("The advisor command produced more than 8 MB of output.");
  if (result.exitCode !== 0) throw new Error(`The advisor command exited with code ${result.exitCode}.`);
  if (mutation.changed.length || mutation.deleted.length) {
    throw new Error("The advisor command modified existing project files. Advisor commands must be read-only.");
  }

  let response;
  try {
    response = JSON.parse(result.stdout);
  } catch {
    throw new Error("The advisor command must print one JSON object and no other stdout text.");
  }
  if (!response || !Array.isArray(response.groups)) {
    throw new Error('The advisor response must contain a "groups" array.');
  }

  const groups = [];
  for (const group of response.groups) {
    if (!group || !Array.isArray(group.paths)) throw new Error("Each advisor group must contain a paths array.");
    const expanded = [...new Set(group.paths.flatMap((entry) => {
      if (typeof entry !== "string") throw new Error("Advisor paths must be strings.");
      return expandPath(entry, candidates);
    }))];
    if (expanded.length > 0) {
      groups.push({
        paths: expanded,
        reason: typeof group.reason === "string" ? group.reason.slice(0, 300) : null
      });
    }
  }
  return { groups, proposedGroups: response.groups.length };
}
