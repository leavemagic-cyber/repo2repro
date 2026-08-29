# Limitations and non-goals

Repo2Repro v0.1 is deliberately conservative.

## Supported

- A Git repository root containing `package.json`
- Git-tracked files and non-ignored untracked files
- npm installation and dependency reduction
- Repeatable non-zero command-line failures
- Failure identity based on exact normalized output or an explicit regular expression
- A maximum 256 MB restorable project snapshot, excluding `node_modules`

## Rejected or unsupported

- An output directory that already exists, overlaps the source, or contains it
- pnpm and Yarn installation or dependency reduction
- Symbolic links and Git submodules
- Commands that modify or delete existing project files
- Commands producing more than 8 MB of output per run
- GUI-only, login-dependent, interactive, hardware-dependent, or reliably non-deterministic failures
- Lifecycle scripts unless the user explicitly passes `--allow-scripts`
- Reducing source code within a file
- Proving mathematical minimality

## Security boundary

The working copy is disposable, but the process is not isolated by a VM, container, restricted token, filesystem sandbox, or network sandbox. The failing command and advisor inherit the user's authority. Repo2Repro is not a safe way to try commands copied from the internet.

Git-ignored files and common sensitive filenames are excluded. That is a guardrail, not a secret scan. A password embedded in `src/config.ts` looks like ordinary source and can be copied. Inspect and scan the result before publishing it.

## Failure-oracle limits

The exact fingerprint is conservative and may reject valid reductions when output contains random values or unstable ordering. `--match` is more flexible, but its quality is the user's responsibility. If the expression is too broad, Repo2Repro can preserve the wrong failure.

Clean verification proves that the recorded command reproduced the selected signal at that time and in that environment. It does not prove that the reproduction works on another operating system, Node version, architecture, or network.
