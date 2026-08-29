import { createHash } from "node:crypto";
import { captureTree, restoreTree } from "./project.js";
import { runProcess } from "./process.js";

const ANSI_PATTERN = /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function normalizeOutput(stdout, stderr, roots = []) {
  let value = `${stdout}\n--- stderr ---\n${stderr}`.replace(ANSI_PATTERN, "");
  for (const root of roots.filter(Boolean).sort((a, b) => b.length - a.length)) {
    const variants = [root, root.replaceAll("\\", "/")];
    for (const variant of variants) {
      value = value.replace(new RegExp(escapeRegExp(variant), process.platform === "win32" ? "gi" : "g"), "<ROOT>");
    }
  }
  return value
    .replaceAll("\\", "/")
    .replace(/\r\n/g, "\n")
    .replace(/((?:Duration|Time|Ran in|finished in)\s*[:=]?\s*)\d+(?:\.\d+)?\s*(?:ms|s)\b/gi, "$1<DURATION>")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function fingerprint(result, roots) {
  const normalized = normalizeOutput(result.stdout, result.stderr, roots);
  const digest = createHash("sha256")
    .update(JSON.stringify({ exitCode: result.exitCode, normalized }))
    .digest("hex");
  return { digest, normalized };
}

function excerpt(normalized) {
  return normalized.split("\n").filter(Boolean).slice(0, 30).join("\n").slice(0, 6000);
}

async function executeSafely(root, command, timeoutMs) {
  const snapshot = await captureTree(root);
  let result;
  try {
    result = await runProcess({ command: command[0], args: command.slice(1), cwd: root, timeoutMs });
  } finally {
    if (!result) await restoreTree(root, snapshot);
  }
  const mutation = await restoreTree(root, snapshot);
  return { ...result, mutation };
}

function rejectReason(result) {
  if (result.timedOut) return "command timed out";
  if (result.overflow) return "command output exceeded 8 MB";
  if (result.exitCode === 0) return "command succeeded";
  if (result.mutation.changed.length || result.mutation.deleted.length) {
    return "command modified or deleted existing project files";
  }
  return null;
}

export async function createOracle({ root, command, timeoutMs, baselineRuns, match }) {
  const observations = [];
  for (let run = 1; run <= baselineRuns; run += 1) {
    const result = await executeSafely(root, command, timeoutMs);
    const reason = rejectReason(result);
    if (reason) throw new Error(`Baseline run ${run} is not usable: ${reason}.`);
    const identity = fingerprint(result, [root]);
    if (match && !match.test(identity.normalized)) {
      throw new Error(`Baseline run ${run} did not match --match ${JSON.stringify(match.source)}.`);
    }
    observations.push({ result, identity });
  }

  const exitCode = observations[0].result.exitCode;
  if (observations.some(({ result }) => result.exitCode !== exitCode)) {
    throw new Error("Baseline exit codes are not stable. Make the command deterministic before reducing it.");
  }
  if (!match && observations.some(({ identity }) => identity.digest !== observations[0].identity.digest)) {
    throw new Error("Baseline output is not stable. Pass --match with a specific error signal, or make the failure deterministic.");
  }

  const baseline = observations[0].identity;
  return {
    exitCode,
    digest: baseline.digest,
    preview: excerpt(baseline.normalized),
    async check() {
      const result = await executeSafely(root, command, timeoutMs);
      const reason = rejectReason(result);
      if (reason) return { pass: false, reason, result };
      if (result.exitCode !== exitCode) return { pass: false, reason: "exit code changed", result };
      if (match) {
        match.lastIndex = 0;
        const identity = fingerprint(result, [root]);
        return {
          pass: match.test(identity.normalized),
          reason: "failure signal changed",
          result
        };
      }
      const identity = fingerprint(result, [root]);
      return {
        pass: identity.digest === baseline.digest,
        reason: "failure fingerprint changed",
        result
      };
    }
  };
}
