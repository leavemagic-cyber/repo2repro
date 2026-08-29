# Advisor protocol v1

`--advisor-command` is an optional, provider-neutral hook. Repo2Repro starts the command in the disposable project copy, writes one JSON object to stdin, and expects one JSON object on stdout.

The advisor may inspect files in its current working directory. It must not modify existing files. It can create temporary files, but Repo2Repro removes them after the advisor exits.

## Input

```json
{
  "protocolVersion": 1,
  "task": "suggest-removal-groups",
  "command": ["npm", "test"],
  "failure": {
    "exitCode": 1,
    "excerpt": "FAIL src/example.test.ts ..."
  },
  "files": ["package.json", "src/a.ts", "src/b.ts"],
  "dependencies": [
    { "section": "devDependencies", "name": "vitest" }
  ]
}
```

The failure excerpt is normalized and limited to 6,000 characters. It may still contain project data. An advisor command can also read the disposable copy and may have network access, so only connect a provider you trust.

## Output

Print strict JSON with no logs on stdout:

```json
{
  "groups": [
    {
      "paths": ["docs", "examples", "src/unrelated.ts"],
      "reason": "Not on the failing import path"
    }
  ]
}
```

A path can name one candidate file or a directory prefix. Absolute paths and paths escaping the project are rejected. Unknown paths are ignored. `reason` is optional and limited to 300 characters.

Repo2Repro tries groups in order. It accepts a group only if the failing command keeps the same exit code and failure signal. The deterministic reducer then continues, whether or not any advisor suggestion was useful.

## Minimal adapter shape

An adapter can be any executable that:

1. Reads all stdin.
2. Sends the supplied context and its own read-only repository observations to a model.
3. Parses the model response into the output schema.
4. Writes only the JSON object to stdout and diagnostics to stderr.

Keep provider credentials outside the reproduction. Never write them into an adapter, project file, command argument, or report.
