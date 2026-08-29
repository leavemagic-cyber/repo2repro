import { spawn, spawnSync } from "node:child_process";
import path from "node:path";

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

function quoteCmdArgument(value) {
  return `"${String(value).replaceAll("%", "%%").replaceAll('"', '\\"')}"`;
}

function windowsExecutable(command, args) {
  if (process.platform !== "win32") return { command, args };
  const result = spawnSync("where.exe", [command], {
    encoding: "utf8",
    windowsHide: true
  });
  const matches = result.status === 0 ? result.stdout.split(/\r?\n/).filter(Boolean) : [];
  const resolved = matches.find((candidate) => [".com", ".exe", ".cmd", ".bat"].includes(path.extname(candidate).toLowerCase()))
    ?? matches[0]
    ?? command;
  const extension = path.extname(resolved).toLowerCase();
  if (extension === ".cmd" || extension === ".bat") {
    const base = path.basename(resolved).toLowerCase();
    if (base === "npm.cmd" || base === "npx.cmd") {
      const npmBin = process.env.npm_execpath
        ? path.dirname(process.env.npm_execpath)
        : path.join(path.dirname(process.execPath), "node_modules", "npm", "bin");
      const cli = path.join(npmBin, base === "npm.cmd" ? "npm-cli.js" : "npx-cli.js");
      return { command: process.execPath, args: [cli, ...args] };
    }
    const commandLine = `"${[resolved, ...args].map(quoteCmdArgument).join(" ")}"`;
    return {
      command: process.env.ComSpec ?? "cmd.exe",
      args: ["/d", "/s", "/c", commandLine]
    };
  }
  return { command: resolved, args };
}

function stopProcessTree(child) {
  if (!child.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill.exe", ["/pid", String(child.pid), "/t", "/f"], {
      windowsHide: true,
      stdio: "ignore"
    });
  } else {
    child.kill("SIGKILL");
  }
}

export function runProcess({ command, args = [], cwd, timeoutMs, input = null }) {
  return new Promise((resolve, reject) => {
    const executable = windowsExecutable(command, args);
    const child = spawn(executable.command, executable.args, {
      cwd,
      env: { ...process.env, CI: process.env.CI ?? "1", NO_COLOR: "1" },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });
    const startedAt = Date.now();
    const stdout = [];
    const stderr = [];
    let bytes = 0;
    let timedOut = false;
    let overflow = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      stopProcessTree(child);
    }, timeoutMs);

    function collect(target, chunk) {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) {
        overflow = true;
        stopProcessTree(child);
        return;
      }
      target.push(chunk);
    }

    child.stdout.on("data", (chunk) => collect(stdout, chunk));
    child.stderr.on("data", (chunk) => collect(stderr, chunk));
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (exitCode, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode,
        signal,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        durationMs: Date.now() - startedAt,
        timedOut,
        overflow
      });
    });

    if (input !== null) child.stdin.end(input);
    else child.stdin.end();
  });
}

export function runShell({ command, cwd, timeoutMs, input = null }) {
  if (process.platform === "win32") {
    return runProcess({
      command: process.env.ComSpec ?? "cmd.exe",
      args: ["/d", "/s", "/c", command],
      cwd,
      timeoutMs,
      input
    });
  }
  return runProcess({ command: "/bin/sh", args: ["-c", command], cwd, timeoutMs, input });
}
