import { parseArgs } from "./args.js";
import { runReproduction } from "./index.js";
import { VERSION } from "./version.js";

export async function main(argv) {
  const options = parseArgs(argv, VERSION);
  if (options.action !== "run") {
    console.log(options.text);
    return;
  }
  console.log("Repo2Repro — verified reduction in a disposable copy");
  const result = await runReproduction(options, (message) => console.log(`  ✓ ${message}`));
  console.log(`\nReduced reproduction: ${result.output}`);
  console.log(`Files: ${result.report.reduction.filesBefore} → ${result.report.reduction.filesAfter}`);
  console.log(`Dependencies: ${result.report.reduction.dependenciesBefore} → ${result.report.reduction.dependenciesAfter}`);
}

export function formatCliError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return `repo2repro: ${message}`;
}
