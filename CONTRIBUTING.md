# Contributing

Counterexamples are the most valuable contribution: a small public fixture where Repo2Repro keeps the wrong failure, changes the source, or produces an output that fails clean verification.

Before opening a pull request:

```sh
npm test
npm run check
npm pack --dry-run
```

Keep changes narrow. New reducers must use the existing oracle rather than adding an unverified shortcut. New package managers need an end-to-end fixture with a clean install. Do not include private repositories, credentials, copied issue data, or generated reproductions you do not have permission to share.

Bug reports should include the generated `repo2repro-report.json` only after reviewing it for private command arguments, paths, and project information.
