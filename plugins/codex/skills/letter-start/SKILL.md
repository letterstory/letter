---
name: letter-start
description: Check whether ChatGPT, Claude and Perplexity cite the site, write letter.visibility.json, and open the first fix as a pull request with @letterstory/letter init. Use when the user wants to get found on Google and AI, see who visits, edit pages with ⌘L, make their site agent-ready, or set up Letter.
---

# Letter: do AI assistants cite this site?

Use this skill when the user wants to know whether ChatGPT, Claude or Perplexity cite their site, wants to get found on Google and AI, see who visits, edit pages with ⌘L, or make their site agent-ready, or asks to "set up Letter". It runs `npx @letterstory/letter init`, the one door for all four.

Always run the CLI as `npx @letterstory/letter`. Bare `npx letter` is an unrelated package. Run commands from the site's repo root (or pass `--app <dir>` in a monorepo).

## 1. Ask what they want first

Run `init` with no focus first. Inside an agent it never waits on a menu: it exits with code 2 and prints the question as JSON on stdout.

```bash
npx @letterstory/letter init
```

```json
{"needs":"focus","question":"What do you want first?","choices":[{"id":"found","label":"Get found on Google and AI","flag":"--focus found"},{"id":"visitors","label":"See who visits","flag":"--focus visitors"},{"id":"edit","label":"Edit pages with ⌘L","flag":"--focus edit"},{"id":"agents","label":"Make my site agent-ready","flag":"--focus agents"}]}
```

Ask the user exactly this, word for word, with the four choices in this order, and wait for the answer:

> What do you want first?
> 1. Get found on Google and AI
> 2. See who visits
> 3. Edit pages with ⌘L
> 4. Make my site agent-ready

Don't pick for them, don't add choices, don't reword them. If they answer with a number, map it to the list above.

## 2. Run the check with their choice

```bash
npx @letterstory/letter init --focus found --json
```

(`visitors`, `edit` or `agents` for the other choices.) With `--json`, stdout is one JSON object and the progress lines go to stderr. It reads the site from the repo, asks ChatGPT, Claude and Perplexity 4 buyer questions (45 seconds at most, no account), and writes `letter.visibility.json`. Tell the user the gap from the output, as it reads: for example "Cited on 1 of 4 · Rival cited on 3". If the output says "Check still running", say that and run `npx @letterstory/letter status` a little later.

`letter.visibility.json` holds what they decide (questions, competitors, experiments). Show them the questions and say they can edit the text of any question in the file; ids stay. Results never go in the file. `.letter/` is gitignored.

Before sending anything, `npx @letterstory/letter init --focus <id> --dry-run` shows the exact request and the file it would write, and sends and writes nothing. Use it when the user asks what is sent. It sends page paths, routes and titles, never source code. After login, starting the first experiment also sends the repo's file list and the text of its layout files (40 files, 200 KB at most) so the change comes back as exact files.

## 3. Sign in, without blocking

Signing in runs the full check (12 questions on all three) and starts the weekly check. Ask: "Sign in to check all 12 questions?" If yes:

```bash
npx @letterstory/letter login --no-wait
```

It prints a code and a link and exits at once. Show both to the user: "Code ABCD-EFGH" and the link (it already carries the code). When they say they've confirmed in the browser, run:

```bash
npx @letterstory/letter status --wait --json
```

It never blocks more than 100 seconds. It signs in, links the file to the team's project, runs the full check and starts the first experiment. Never run `letter login` without `--no-wait` inside an agent: it would wait on the browser.

With `--json`, `status --wait` hands you the first experiment instead of applying it: `experiment.files` (each `path`, `content`, `mode`), `experiment.branch`, `experiment.title` and `experiment.body`. Apply them on that branch with this repo's conventions, run its lint and type check, commit `letter.visibility.json` with them, ask "Push <branch> and open the pull request?", and only on yes push and open the pull request with the user's own tools (`gh pr create --title "<title>" --body "<body>"`). Then run `npx @letterstory/letter status` and tell the user its last line. Never merge the pull request.

Without `--json`, the CLI applies the files itself on a new branch and runs the repo's formatter, `lint` and `typecheck` scripts (a failure is named in the PR body, never a stop), and opens the PR with `gh` when it's signed in (asking first in a terminal), or prints `Next: git push -u origin <branch>`.

When `experiment.files` is empty there is no pull request to open from the JSON: run each of `experiment.commands` from the repo root in order (for the Agent Site they are `npx @letterstory/letter build`, `deploy`, `install`), or, with no commands, follow `experiment.prompt` yourself: it says exactly what to add and where.

## Exit code 2: it needs an answer

Exit code 2 is not a failure. Stdout's last line is JSON saying what to ask:

| `needs` | Ask the user | Then run |
|---|---|---|
| `focus` | "What do you want first?" with the four choices, word for word | `init --focus <id>` |
| `url` | "Production URL?" (`found` lists previews it saw; never use a preview or localhost). If they have no website yet, give them the `ifNone` link | `init --focus <id> --url https://…` |
| `login` | "Confirm the code in your browser" with `link` | `status --wait` |

Other exit codes: 0 done; 1 error; 3 limit reached (free check used for that site today: suggest logging in); 4 the site can't be reached (say the line it printed, for example that ChatGPT is blocked by Cloudflare); 5 offline; 130 stopped. Every error prints one line with a run id and one `Next:` line: do what the `Next:` line says rather than retrying blindly, and if it keeps failing run `npx @letterstory/letter feedback "<what happened>"`.

## Coming back

`npx @letterstory/letter status` shows the latest result and one `Next:` line. `init` is safe to run again: it reads the file and never overwrites edits; `--force` checks again. A teammate's file already has a `project`, so `init` shows the team's result. `npx @letterstory/letter remove --yes` deletes the file, the results and the login.

For "Make my site agent-ready", the letter-agent-site skill covers `build`, `deploy` and the link placements after this.
