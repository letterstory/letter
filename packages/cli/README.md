# `letter`

Launch an Agent Site and deploy it to Letter.

```bash
npx @letterstory/letter
```

| Command                    | Does                 |
| -------------------------- | -------------------- |
| `letter init [url]`        | Create an Agent Site |
| `letter build`             | Build the Agent Site |
| `letter dev`               | Preview locally      |
| `letter deploy`            | Deploy to Letter     |
| `letter connect <domain>`  | Connect a domain     |
| `letter test "<question>"` | Ask it a question    |
| `letter check`             | Find stale content   |
| `letter login --key <key>` | Sign in              |

`letter <command> --help` shows a command's options.

## Layout

- `bin/letter.mjs`: the entry.
- `lib/main.mjs`: the home screen, `--help` and `--version`, and routing.
- `lib/commands.mjs`: the commands and their help. A test keeps it in step with `lib/cli.mjs`.
- `lib/cli.mjs`: what each command does.
- `lib/mark.mjs`: the Letter mark as one row, drawn from the mark's SVG paths, its shapes growing in one
  after another on a terminal. `NO_COLOR` turns colour off; off a terminal or in CI it prints once.
