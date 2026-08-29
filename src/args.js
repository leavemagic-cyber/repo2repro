import path from "node:path";

const HELP = `repo2repro ${"${VERSION}"}

Create a smaller, verified reproduction from a failing npm project.

Usage:
  repo2repro --output <directory> [options] -- <command> [args...]

Required:
  --output <path>           New directory for the reduced reproduction
  -- <command> [args...]    Failing command to preserve

Options:
  --source <path>           Git repository root (default: current directory)
  --match <regex>           Explicit failure signal for noisy output
  --baseline-runs <n>       Runs required before reduction (default: 3)
  --verify-runs <n>         Clean verification runs (default: 3)
  --timeout <ms>            Per-command timeout (default: 120000)
  --max-attempts <n>        Maximum reduction attempts (default: 80)
  --advisor-command <cmd>   Optional provider-neutral AI advisor command
  --skip-dependencies       Keep package.json dependencies unchanged
  --skip-install            Do not install packages (also skips dependency reduction)
  --allow-scripts           Allow npm lifecycle scripts during installs
  --help                    Show this help
  --version                 Show the version

Examples:
  repo2repro --output ../vite-repro -- npm test -- --run src/failing.test.ts
  repo2repro --output ../repro --match "Expected 2.*Received 3" -- npm test
`;

const VALUE_OPTIONS = new Set([
  "--source",
  "--output",
  "--match",
  "--baseline-runs",
  "--verify-runs",
  "--timeout",
  "--max-attempts",
  "--advisor-command"
]);

const FLAG_OPTIONS = new Set([
  "--skip-dependencies",
  "--skip-install",
  "--allow-scripts",
  "--help",
  "--version"
]);

function positiveInteger(value, name, minimum = 1) {
  if (!/^\d+$/.test(value ?? "") || Number(value) < minimum) {
    throw new Error(`${name} must be an integer greater than or equal to ${minimum}.`);
  }
  return Number(value);
}

export function parseArgs(argv, version) {
  const separator = argv.indexOf("--");
  const optionArgs = separator === -1 ? argv : argv.slice(0, separator);
  const command = separator === -1 ? [] : argv.slice(separator + 1);
  const values = new Map();
  const flags = new Set();

  for (let index = 0; index < optionArgs.length; index += 1) {
    const option = optionArgs[index];
    if (FLAG_OPTIONS.has(option)) {
      flags.add(option);
      continue;
    }
    if (!VALUE_OPTIONS.has(option)) {
      throw new Error(`Unknown option: ${option}`);
    }
    const value = optionArgs[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`${option} requires a value.`);
    }
    if (values.has(option)) {
      throw new Error(`${option} may only be provided once.`);
    }
    values.set(option, value);
    index += 1;
  }

  if (flags.has("--help")) {
    return { action: "help", text: HELP.replace("${VERSION}", version) };
  }
  if (flags.has("--version")) {
    return { action: "version", text: version };
  }
  if (!values.has("--output")) {
    throw new Error("--output is required. The source repository is never edited in place.");
  }
  if (command.length === 0) {
    throw new Error("A failing command is required after --.");
  }

  let match = null;
  if (values.has("--match")) {
    try {
      match = new RegExp(values.get("--match"), "m");
    } catch (error) {
      throw new Error(`--match is not a valid regular expression: ${error.message}`);
    }
  }

  const source = path.resolve(values.get("--source") ?? process.cwd());
  const output = path.resolve(values.get("--output"));
  const skipInstall = flags.has("--skip-install");

  return {
    action: "run",
    source,
    output,
    command,
    match,
    matchSource: values.get("--match") ?? null,
    baselineRuns: positiveInteger(values.get("--baseline-runs") ?? "3", "--baseline-runs"),
    verifyRuns: positiveInteger(values.get("--verify-runs") ?? "3", "--verify-runs"),
    timeoutMs: positiveInteger(values.get("--timeout") ?? "120000", "--timeout", 100),
    maxAttempts: positiveInteger(values.get("--max-attempts") ?? "80", "--max-attempts"),
    advisorCommand: values.get("--advisor-command") ?? null,
    skipDependencies: skipInstall || flags.has("--skip-dependencies"),
    skipInstall,
    allowScripts: flags.has("--allow-scripts")
  };
}

export function helpText(version) {
  return HELP.replace("${VERSION}", version);
}
