#!/usr/bin/env node
// Records the onboarding in a real pseudo-terminal: the actual CLI against the contract mock
// (test/fixtures/visibility-mock.mjs), with answers landing at a realistic pace. Nothing leaves the machine:
// the repo is a temp Next.js app, "origin" is a local bare repo, and `gh` is a stub that prints a PR URL.
// Usage: node scripts/demo/record.mjs [out.txt] [out.cast]   (needs python3)
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startVisibilityMock } from "../../test/fixtures/visibility-mock.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const outTxt = path.resolve(process.argv[2] ?? "cli-demo.txt");
const outCast = path.resolve(process.argv[3] ?? outTxt.replace(/\.txt$/, "") + ".cast");
const tmp = mkdtempSync(path.join(os.tmpdir(), "letter-demo-"));
const repo = path.join(tmp, "acme-web");
const git = (...args) => execFileSync("git", args, { cwd: repo, stdio: "ignore", env: gitEnv });
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "Dana", GIT_AUTHOR_EMAIL: "dana@acme.com", GIT_COMMITTER_NAME: "Dana", GIT_COMMITTER_EMAIL: "dana@acme.com" };

mkdirSync(path.join(repo, "app", "pricing"), { recursive: true });
mkdirSync(path.join(repo, "app", "docs"), { recursive: true });
writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "acme-web", dependencies: { next: "15.1.0", react: "19.0.0" } }, null, 2));
writeFileSync(path.join(repo, "app", "layout.tsx"), `export const metadata = { metadataBase: new URL("https://acme.com"), title: "Acme" };\nexport default function RootLayout({ children }) { return <html><body>{children}</body></html>; }\n`);
writeFileSync(path.join(repo, "app", "page.tsx"), "export default function Home() { return <main><h1>Acme</h1><p>Send invoices from code.</p></main>; }\n");
writeFileSync(path.join(repo, "app", "pricing", "page.tsx"), "export default function Pricing() { return <main><h1>Pricing</h1><p>Free for your first 100 invoices.</p></main>; }\n");
writeFileSync(path.join(repo, "app", "docs", "page.tsx"), "export default function Docs() { return <main><h1>Docs</h1><p>One POST creates an invoice.</p></main>; }\n");
execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
git("add", "-A");
git("commit", "-qm", "Initial site");
execFileSync("git", ["init", "-q", "--bare", path.join(tmp, "origin.git")]);
git("remote", "add", "origin", path.join(tmp, "origin.git"));
git("push", "-q", "-u", "origin", "main");

const bin = path.join(tmp, "bin");
mkdirSync(bin);
writeFileSync(path.join(bin, "gh"), `#!/bin/sh\ncase "$1 $2" in\n  "auth status") exit 0 ;;\n  "pr create") sleep 1; echo "https://github.com/acme/web/pull/214" ;;\nesac\n`);
writeFileSync(path.join(bin, "xdg-open"), "#!/bin/sh\nexit 0\n");
chmodSync(path.join(bin, "gh"), 0o755);
chmodSync(path.join(bin, "xdg-open"), 0o755);

const mock = await startVisibilityMock({ answerEveryMs: 2100, fullAnswerEveryMs: 650, approveAfterMs: 4200 });
const cli = path.join(root, "bin", "letter.mjs");
const prompt = (cmd) => `printf '\\033[38;2;161;161;161m~/acme-web $\\033[39m ${cmd}\\n'; sleep 0.6`;
const script = [prompt("npx @letterstory/letter init"), `node ${cli} init`, "sleep 1.2", "echo", prompt("npx @letterstory/letter"), `node ${cli}`, "sleep 1"].join("; ");
const env = {
  PATH: `${bin}:${process.env.PATH}`,
  HOME: tmp,
  TERM: "xterm-256color",
  COLORTERM: "truecolor",
  LANG: "en_US.UTF-8",
  LETTER_API_URL: mock.base,
  LETTER_CONFIG_DIR: path.join(tmp, ".letter"),
  ...Object.fromEntries(Object.entries(gitEnv).filter(([k]) => k.startsWith("GIT_"))),
  LETTER_DEMO_KEYS: "(1-4, Enter)=>\\r;(Y/n)=>\\r;Enter opens the browser=>\\r;open the pull request?=>\\r",
  LETTER_DEMO_KEY_DELAY: "1.1",
};
// Async, so the mock in this process keeps answering while the session runs.
const child = spawn("python3", [path.join(root, "scripts", "demo", "pty-run.py"), outTxt, outCast, "92", "34", "--", "bash", "-c", script], { cwd: repo, env, stdio: "inherit" });
const status = await new Promise((resolve) => child.on("close", resolve));
await mock.close();
rmSync(tmp, { recursive: true, force: true });
if (status !== 0) process.exit(status ?? 1);
console.log(`${outTxt}\n${outCast}`);
