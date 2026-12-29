// The onboarding door (`letter init`), login, status, remove and feedback, against a local mock of the contract.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runCli } from "../lib/cli.mjs";
import { PassThrough } from "node:stream";
import { errorFromResponse, initUrlHint, withFocus } from "../lib/api.mjs";
import { CONTENTS_MAX_BYTES, gapCounts, isLegacyInit, isPreviewUrl, layoutFilesToSend, ownCommand, productionUrlCandidates, wantsDeviceFlow } from "../lib/onboard.mjs";
import { agentName, colorLevel, createTerm, unicodeSafe } from "../lib/term.mjs";
import { FILE_NAME, parseFile, serializeFile } from "../lib/visibility-file.mjs";
import { AGENT_SITE_COMMANDS, SCRIPT_TAG, startVisibilityMock } from "./fixtures/visibility-mock.mjs";
import { inferRepoSiteUrl } from "../dist/index.js";

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "letter.mjs");
const ANSI = /\x1b\[/;

function sink(isTTY = false) {
  const chunks = [];
  return { isTTY, write: (s) => (chunks.push(String(s)), true), text: () => chunks.join("") };
}

/** A Next.js repo with a production URL in its layout, in git. */
async function nextRepo({ git = true } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-onb-"));
  await mkdir(path.join(dir, "app", "pricing"), { recursive: true });
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "acme-web", dependencies: { next: "15.1.0" } }));
  await writeFile(path.join(dir, "app", "layout.tsx"), `export const metadata = { metadataBase: new URL("https://acme.com") };\nexport default function L({ children }) { return children; }\n`);
  await writeFile(path.join(dir, "app", "page.tsx"), "export default function P() { return <main><h1>Acme</h1><p>Invoices from code.</p></main>; }\n");
  await writeFile(path.join(dir, "app", "pricing", "page.tsx"), "export default function P() { return <main><h1>Pricing</h1><p>Free to start.</p></main>; }\n");
  if (git) {
    await sh("git", ["init", "-q"], dir);
    await sh("git", ["add", "-A"], dir);
    await sh("git", ["commit", "-qm", "init"], dir);
  }
  return dir;
}

const GIT_ENV = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };

function sh(cmd, args, cwd, env = {}) {
  return new Promise((resolve) => execFile(cmd, args, { cwd, env: { ...process.env, ...GIT_ENV, ...env } }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));
}

/** In-process run with captured streams, a clean env (no agent, no CI unless asked) and fast polling. */
async function run(argv, cwd, { mock, env = {}, tty = false, configDir, ...rest } = {}) {
  const stdout = sink(tty);
  const stderr = sink(tty);
  const code = await runCli(argv, cwd, {
    env: { PATH: process.env.PATH, HOME: configDir ? path.dirname(configDir) : os.tmpdir(), ...GIT_ENV, ...(mock ? { LETTER_API_URL: mock.base } : {}), ...env },
    tty,
    configDir,
    stdout,
    stderr,
    pollMs: 5,
    pollIntervalMs: 5,
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
    gh: false,
    openBrowser: false,
    ...rest,
  });
  return { code, out: stdout.text(), err: stderr.text() };
}

async function setup(mockOptions = {}) {
  const mock = await startVisibilityMock(mockOptions);
  const dir = await nextRepo();
  const configDir = path.join(await mkdtemp(path.join(os.tmpdir(), "letter-home-")), ".letter");
  return {
    mock,
    dir,
    configDir,
    async done() {
      await mock.close();
      await rm(dir, { recursive: true, force: true });
      await rm(path.dirname(configDir), { recursive: true, force: true });
    },
  };
}

test("an agent without --focus gets exit 2 and the four choices as JSON on stdout, and nothing is written", async () => {
  const s = await setup();
  try {
    for (const env of [{ CLAUDECODE: "1" }, { CODEX_SANDBOX: "seatbelt" }, { CURSOR_AGENT: "1" }, {}]) {
      const r = await run(["init"], s.dir, { mock: s.mock, configDir: s.configDir, env, tty: !Object.keys(env).length ? false : true });
      assert.equal(r.code, 2);
      const lines = r.out.trim().split("\n");
      assert.equal(lines.length, 1, "stdout is the JSON alone");
      const asked = JSON.parse(lines[0]);
      assert.equal(asked.needs, "focus");
      assert.equal(asked.question, "What do you want first?");
      assert.deepEqual(
        asked.choices.map((c) => c.label),
        ["Get found on Google and AI", "See who visits", "Edit pages with ⌘L", "Make my site agent-ready"],
      );
      assert.deepEqual(asked.choices.map((c) => c.id), ["found", "visitors", "edit", "agents"]);
    }
    await assert.rejects(stat(path.join(s.dir, FILE_NAME)));
    assert.equal(s.mock.requests.length, 0);
  } finally {
    await s.done();
  }
});

test("the real binary with no terminal exits 2 with the focus question", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-bin-"));
  try {
    const env = { PATH: process.env.PATH, HOME: dir, LETTER_CONFIG_DIR: path.join(dir, ".letter") };
    const child = spawn(process.execPath, [BIN, "init"], { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const code = await new Promise((resolve) => child.on("close", resolve));
    assert.equal(code, 2);
    assert.equal(JSON.parse(out.trim()).needs, "focus");
    assert.doesNotMatch(out, ANSI);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CI defaults to found with one line, reads the repo, prints plain lines, and writes the file in stable order", async () => {
  const s = await setup();
  try {
    const r = await run(["init"], s.dir, { mock: s.mock, configDir: s.configDir, env: { CI: "true" } });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /CI: starting with Get found on Google and AI/);
    assert.match(r.out, /acme\.com · Next\.js 15 · 2 pages/);
    assert.match(r.out, /ChatGPT 4\/4 · cited on 1/);
    assert.match(r.out, /Cited on 1 of 4  ·  Rival cited on 3/);
    assert.match(r.out, /^✓ Wrote letter\.visibility\.json {2}12 questions · 1 competitor · 1 experiment$/m);
    assert.doesNotMatch(r.out, /Writing |Listed before writing/);
    assert.match(r.out, /Next: letter login --no-wait/);
    // No terminal: no colour, no cursor movement, lines only ever added.
    assert.doesNotMatch(r.out + r.err, ANSI);
    // Trust lines, once each.
    for (const line of ["Sends page text · For a pull request, also your file list, layouts and config", "Counts anonymous runs. LETTER_TELEMETRY=0 stops it."]) {
      assert.equal(r.out.split(line).length - 1, 1, line);
    }
    assert.equal(r.out.split("\n  Free\n").length - 1, 1, "Free");
    const qc = s.mock.requests.find((q) => q.path === "/api/visibility/quick-check");
    assert.equal(qc.body.url, "https://acme.com");
    assert.equal(qc.body.focus, "found");
    assert.equal(qc.body.repo.framework, "next");
    assert.deepEqual(qc.body.repo.pages.map((p) => p.url).sort(), ["/", "/pricing"]);
    assert.ok(qc.body.repo.pages.every((p) => !("markdown" in p)), "never source or page code from the repo");
    assert.match(qc.body.machine, /'s /);
    assert.equal(qc.headers["x-letter-client"], "letter-cli/1.0.0");
    const text = await readFile(path.join(s.dir, FILE_NAME), "utf8");
    assert.deepEqual(Object.keys(JSON.parse(text)), ["$schema", "version", "site", "focus", "questions", "competitors", "experiments"]);
    assert.match(text, /^\{\n  "\$schema": "https:\/\/letter\.dev\/schemas\/visibility\.v1\.json",\n  "version": 1,\n/);
    assert.match(text, /\n    \{ "id": "q_best-invoicing-api-for-startups", "text": "Best invoicing API for startups" \},\n/);
    assert.ok(text.endsWith("}\n"));
    const results = JSON.parse(await readFile(path.join(s.dir, ".letter", "visibility.json"), "utf8"));
    assert.equal(results.runId, "qc_1a2b3c");
    assert.equal(results.answers.length, 12);
    assert.equal(await readFile(path.join(s.dir, ".gitignore"), "utf8"), ".letter/\n");
    const state = JSON.parse(await readFile(path.join(s.configDir, "state.json"), "utf8"));
    assert.equal(state.claims["acme.com"].token, "lct_demo_claim_token_123456");
    assert.equal((await stat(path.join(s.configDir, "state.json"))).mode & 0o777, 0o600);

    // Second run: trust lines are not repeated.
    const again = await run(["init"], s.dir, { mock: s.mock, configDir: s.configDir, env: { CI: "true" } });
    assert.doesNotMatch(again.out, /Sends page text/);
  } finally {
    await s.done();
  }
});

test("safe to re-run: the file is read and never overwritten; --force only checks again", async () => {
  const s = await setup();
  try {
    assert.equal((await run(["init", "--focus", "found"], s.dir, { mock: s.mock, configDir: s.configDir })).code, 0);
    const p = path.join(s.dir, FILE_NAME);
    const edited = (await readFile(p, "utf8")).replace("Best invoicing API for startups", "Best invoicing API for a small team");
    await writeFile(p, edited);
    const checks = () => s.mock.requests.filter((q) => q.path === "/api/visibility/quick-check").length;

    const again = await run(["init"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(again.code, 0, again.err);
    assert.equal(checks(), 1, "no second check");
    assert.match(again.out, /Cited on 1 of 4/);
    assert.match(again.out, /Kept letter\.visibility\.json/);
    assert.equal(await readFile(p, "utf8"), edited);

    const forced = await run(["init", "--force"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(forced.code, 0, forced.err);
    assert.equal(checks(), 2);
    assert.equal(await readFile(p, "utf8"), edited, "--force never rewrites the file");

    // A changed --focus is the person's decision: only that key changes.
    const refocused = await run(["init", "--focus", "visitors"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(refocused.code, 0);
    assert.equal(await readFile(p, "utf8"), edited.replace('"focus": "found"', '"focus": "visitors"'));
  } finally {
    await s.done();
  }
});

test("--dry-run shows the exact payload and the file diff, sends nothing and writes nothing", async () => {
  const s = await setup();
  try {
    const r = await run(["init", "--focus", "found", "--dry-run"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /Would send POST http:\/\/127\.0\.0\.1:\d+\/api\/visibility\/quick-check/);
    const json = r.out.slice(r.out.indexOf("{"), r.out.indexOf("\n}\n") + 2);
    const payload = JSON.parse(json);
    assert.deepEqual(Object.keys(payload), ["url", "focus", "repo", "machine"]);
    assert.match(r.out, /^\+ {3}"focus": "found",$/m);
    assert.match(r.out, /\+ \.letter\/ {3}\(\.gitignore\)/);
    assert.match(r.out, /Nothing written\./);
    assert.equal(s.mock.requests.length, 0);
    await assert.rejects(stat(path.join(s.dir, FILE_NAME)));
    await assert.rejects(stat(path.join(s.dir, ".gitignore")));
  } finally {
    await s.done();
  }
});

test("exit codes: limit 3, unreachable 4, offline 5, old client 1, needs URL 2, check off 0; each error is one line, one Next, a run id", async () => {
  const cases = [
    ["limit", 3, /Free check used for acme\.com today · run qc_|Free check used for acme\.com today · run lr_/, /Next: letter login/],
    ["unreachable", 4, /ChatGPT blocked by Cloudflare/, /Next: allow AI crawlers/],
    ["old_client", 1, /Update: npx @letterstory\/letter@latest/, /Next: /],
  ];
  for (const [quick, exit, line, next] of cases) {
    const s = await setup({ quick });
    try {
      const r = await run(["init", "--focus", "found"], s.dir, { mock: s.mock, configDir: s.configDir });
      assert.equal(r.code, exit, quick);
      const errLines = r.err.trim().split("\n");
      assert.equal(errLines.length, 2, r.err);
      assert.match(errLines[0], line);
      assert.match(errLines[0], / · run (lr|qc)_[0-9a-z]+$/);
      assert.match(errLines[1], next);
      await assert.rejects(stat(path.join(s.dir, FILE_NAME)));
    } finally {
      await s.done();
    }
  }

  const needsUrl = await setup({ quick: "needs_production_url" });
  try {
    const r = await run(["init", "--focus", "found"], needsUrl.dir, { mock: needsUrl.mock, configDir: needsUrl.configDir });
    assert.equal(r.code, 2);
    assert.deepEqual(JSON.parse(r.out.trim().split("\n").at(-1)), { needs: "url", question: "Production URL?", choices: [], hint: "letter init --focus found --url https://your-site.com", ifNone: "https://app.letterstory.com/start" });
  } finally {
    await needsUrl.done();
  }

  const off = await setup({ quick: "check_off" });
  try {
    const r = await run(["init", "--focus", "found"], off.dir, { mock: off.mock, configDir: off.configDir });
    assert.equal(r.code, 0);
    assert.match(r.out, /acme\.com · Next\.js 15 · 2 pages/);
    assert.match(r.out, /reading only/);
    await assert.rejects(stat(path.join(off.dir, FILE_NAME)));
  } finally {
    await off.done();
  }

  const offline = await setup();
  try {
    const r = await run(["init", "--focus", "found"], offline.dir, { configDir: offline.configDir, env: { LETTER_API_URL: "http://127.0.0.1:9" } });
    assert.equal(r.code, 5);
    assert.match(r.err, /Can't reach 127\.0\.0\.1:9/);
  } finally {
    await offline.done();
  }
});

test("a preview URL is never checked: the door asks for the production URL", async () => {
  const s = await setup();
  try {
    const r = await run(["init", "--focus", "found", "https://acme-git-main.vercel.app"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(r.code, 2);
    const asked = JSON.parse(r.out.trim());
    assert.equal(asked.needs, "url");
    assert.deepEqual(asked.found, ["https://acme-git-main.vercel.app"]);
    assert.equal(s.mock.requests.length, 0);
  } finally {
    await s.done();
  }
});

test("the quick check stops waiting at its limit and prints a partial count", async () => {
  const s = await setup({ quick: "never", answerEveryMs: 1 });
  try {
    const r = await run(["init", "--focus", "found"], s.dir, { mock: s.mock, configDir: s.configDir, quickCheckMs: 60 });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /Stopped waiting at 0 s · \d of 4 questions in/);
    assert.match(r.out, /Cited on \d of \d checked/);
    assert.ok(await stat(path.join(s.dir, FILE_NAME)));
  } finally {
    await s.done();
  }
});

test("--json: stdout carries one JSON object; human lines go to stderr", async () => {
  const s = await setup();
  try {
    const r = await run(["init", "--focus", "found", "--json"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(r.code, 0, r.err);
    const out = JSON.parse(r.out);
    assert.equal(out.focus, "found");
    assert.equal(out.file, FILE_NAME);
    assert.deepEqual(out.gap, { cited: 1, of: 4, checked: 4, partial: false, rival: { name: "Rival", cited: 3 } });
    assert.equal(out.next, "letter login --no-wait");
    assert.match(r.err, /Wrote letter\.visibility\.json/);
  } finally {
    await s.done();
  }
});

test("login --no-wait keeps the pending code (0600); status --wait signs in, links the project, checks all 12, and leaves a branch", async () => {
  const s = await setup();
  try {
    assert.equal((await run(["init", "--focus", "found"], s.dir, { mock: s.mock, configDir: s.configDir })).code, 0);
    const login = await run(["login", "--no-wait"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(login.code, 0, login.err);
    assert.match(login.out, /^Code QKMV-7243$/m);
    assert.doesNotMatch(login.out, /First copy/);
    assert.match(login.out, /\/connect\?code=QKMV-7243/);
    assert.match(login.out, /Next: letter status --wait/);
    const statePath = path.join(s.configDir, "state.json");
    assert.equal((await stat(statePath)).mode & 0o777, 0o600);
    assert.equal(JSON.parse(await readFile(statePath, "utf8")).pendingLogin.userCode, "QKMV-7243");
    const device = s.mock.requests.find((q) => q.path === "/api/oauth/device_authorization").body;
    assert.equal(device.claim_token, "lct_demo_claim_token_123456");
    assert.equal(device.focus, "found");
    assert.match(device.machine, /'s /);
    for (const scope of ["visibility:read", "visibility:write", "org_config:write", "provisioning:write"]) assert.ok(device.scope.split(" ").includes(scope), scope);

    const status = await run(["status", "--wait"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(status.code, 0, status.err);
    assert.match(status.out, /Signed in as dana@acme\.com/);
    assert.match(status.out, /Linked to Acme$/m);
    assert.match(status.out, /Sending the file list and 2 layout files/);
    assert.match(status.out, /^ {2}Writing the change$/m);
    assert.match(status.out, /ChatGPT 12\/12 · cited on 1/);
    assert.match(status.out, /Cited on 2 of 12  ·  Rival cited on 9/);
    assert.match(status.out, /Add \/compare\/rival · branch letter\/exp-vs-rival/);
    assert.match(status.out, /Next: git push -u origin letter\/exp-vs-rival/);
    assert.match(status.out.trim().split("\n").at(-1), /^Next check Monday$/);
    const file = JSON.parse(await readFile(path.join(s.dir, FILE_NAME), "utf8"));
    assert.equal(file.project, "prj_8f3k2m");
    assert.deepEqual(Object.keys(file).slice(0, 4), ["$schema", "version", "project", "site"]);
    const branch = (await sh("git", ["branch", "--show-current"], s.dir)).stdout.trim();
    assert.equal(branch, "letter/exp-vs-rival");
    const committed = (await sh("git", ["show", "--name-only", "--format=%s", "HEAD"], s.dir)).stdout;
    assert.match(committed, /^Add \/compare\/rival\n/);
    assert.match(committed, /app\/compare\/rival\/page\.tsx/);
    assert.match(committed, /letter\.visibility\.json/);
    const start = s.mock.requests.find((q) => q.path === "/api/visibility/experiments/exp_vs-rival/start");
    assert.equal(start.headers.authorization, "Bearer oauth_access_demo");
    assert.equal(start.body.repo.framework, "next-app");
    // The whole listing (for detection and collisions) and the layout's text (for an exact change).
    assert.ok(start.body.repo.files.includes("app/layout.tsx"));
    assert.ok(start.body.repo.files.includes("app/pricing/page.tsx"));
    assert.ok(start.body.repo.files.includes("package.json"));
    assert.match(start.body.repo.contents["app/layout.tsx"], /metadataBase/);
    assert.match(start.body.repo.contents["package.json"], /acme-web/);
    assert.equal(start.body.repo.contents["app/page.tsx"], undefined);
    const saved = JSON.parse(await readFile(path.join(s.configDir, "config.json"), "utf8"));
    assert.equal(saved.oauth.access_token, "oauth_access_demo");
    assert.equal(JSON.parse(await readFile(statePath, "utf8")).pendingLogin, null);

    // Coming back: bare `letter` is status, with one Next line.
    const back = await run([], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(back.code, 0, back.err);
    assert.match(back.out, /Cited on 2 of 12  ·  Rival cited on 9/);
    assert.match(back.out, /Next: letter init \(opens the first pull request\)/);
  } finally {
    await s.done();
  }
});

test("every poll of the quick check names the focus, so a cached check of the site hands back this person's experiment", async () => {
  // Someone else's check of acme.com, started for the Agent Site, is the one the server hands back.
  const s = await setup({ sharedFocus: "agents" });
  try {
    const r = await run(["init", "--focus", "found"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(r.code, 0, r.err);
    const polls = s.mock.requests.filter((q) => q.method === "GET" && q.path.startsWith("/api/visibility/quick-check/"));
    assert.ok(polls.length >= 1);
    for (const q of polls) assert.equal(q.search, "?focus=found");
    assert.deepEqual(JSON.parse(await readFile(path.join(s.dir, FILE_NAME), "utf8")).experiments.map((e) => e.id), ["exp_vs-rival"]);

    // `status` refreshing a check still running sends it too.
    const resultsPath = path.join(s.dir, ".letter", "visibility.json");
    await writeFile(resultsPath, JSON.stringify({ ...JSON.parse(await readFile(resultsPath, "utf8")), status: "running" }));
    const before = s.mock.requests.length;
    assert.equal((await run(["status"], s.dir, { mock: s.mock, configDir: s.configDir })).code, 0);
    const refresh = s.mock.requests.slice(before).filter((q) => q.path.startsWith("/api/visibility/quick-check/"));
    assert.ok(refresh.length >= 1);
    for (const q of refresh) assert.equal(q.search, "?focus=found");
  } finally {
    await s.done();
  }
});

/** Answers each prompt as it appears on a terminal: [text to wait for, key to press]. */
function promptedTty(answers) {
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
  const stdout = sink(true);
  const write = stdout.write;
  const queue = [...answers];
  stdout.write = (s) => {
    write(s);
    if (queue.length && stdout.text().includes(queue[0][0])) {
      const [, key] = queue.shift();
      setTimeout(() => stdin.write(key), 5);
    }
    return true;
  };
  return { stdin, stdout };
}

test("in a terminal: one question to sign in, another right before the push; no leaves the commit on its branch", async () => {
  const s = await setup();
  try {
    const gh = await fakeGitHub(s.dir);
    try {
      const { stdin, stdout } = promptedTty([
        ["Sign in to check all 12 questions?", "\r"],
        ["Push letter/exp-vs-rival and open the pull request?", "n"],
      ]);
      const code = await runCli(["init", "--focus", "found"], s.dir, {
        env: { PATH: gh.env.PATH, HOME: path.dirname(s.configDir), ...GIT_ENV, LETTER_API_URL: s.mock.base, NO_COLOR: "1" },
        tty: true,
        stdin,
        stdout,
        stderr: stdout,
        configDir: s.configDir,
        pollMs: 5,
        pollIntervalMs: 5,
        sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
        openBrowser: false,
      });
      const out = stdout.text();
      assert.equal(code, 0, out);
      assert.match(out, /Sign in to check all 12 questions\? \(Y\/n\) Yes/);
      assert.doesNotMatch(out, /Log in to check|open the fix/);
      assert.match(out, /Code QKMV-7243/);
      assert.match(out, /Waiting for the browser · \d+:\d\d left/);
      assert.match(out, /Push letter\/exp-vs-rival and open the pull request\? \(Y\/n\) No/);
      assert.match(out, /Next: git push -u origin letter\/exp-vs-rival, then gh pr create --head letter\/exp-vs-rival --fill/);
      assert.doesNotMatch(out, /PR #214/);
      assert.equal((await sh("git", ["branch", "--show-current"], s.dir)).stdout.trim(), "letter/exp-vs-rival");
      assert.match((await sh("git", ["log", "-1", "--format=%s"], s.dir)).stdout, /^Add \/compare\/rival/);
      assert.notEqual((await sh("git", ["ls-remote", "--heads", "origin", "letter/exp-vs-rival"], s.dir)).stdout.trim().length > 0, true, "nothing pushed");
      await assert.rejects(stat(gh.log), "no gh pr create");
      assert.equal(s.mock.experiments.get("exp_vs-rival").state, "proposed", "no PR, so no PATCH");
    } finally {
      await rm(gh.bin, { recursive: true, force: true });
    }
  } finally {
    await s.done();
  }
});

test("status --wait never waits past its limit: exit 2 asks for the login again", async () => {
  const s = await setup({ approve: false });
  try {
    await run(["init", "--focus", "found"], s.dir, { mock: s.mock, configDir: s.configDir });
    await run(["login", "--no-wait"], s.dir, { mock: s.mock, configDir: s.configDir });
    const r = await run(["status", "--wait"], s.dir, { mock: s.mock, configDir: s.configDir, waitMs: 80 });
    assert.equal(r.code, 2);
    const asked = JSON.parse(r.out.trim().split("\n").at(-1));
    assert.equal(asked.needs, "login");
    assert.equal(asked.next, "letter status --wait");
  } finally {
    await s.done();
  }
});

test("a teammate's file with a project skips the anonymous check", async () => {
  const s = await setup();
  try {
    const file = { $schema: "https://letter.dev/schemas/visibility.v1.json", version: 1, project: "prj_8f3k2m", site: "https://acme.com", focus: "found", questions: [], competitors: [], experiments: [] };
    await writeFile(path.join(s.dir, FILE_NAME), serializeFile(file));
    const r = await run(["init"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /acme\.com is set up for a team\. Log in to see its last result\./);
    assert.match(r.out, /Next: letter login --no-wait/);
    assert.equal(s.mock.requests.filter((q) => q.path === "/api/visibility/quick-check").length, 0);

    await writeFile(path.join(s.configDir, "config.json"), JSON.stringify({ apiUrl: s.mock.base, oauth: { access_token: "oauth_access_demo" } }));
    const signedIn = await run(["init", "--no-check"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(signedIn.code, 0, signedIn.err);
    assert.ok(s.mock.requests.some((q) => q.path === "/api/visibility" && q.search === "?project=prj_8f3k2m"));
    assert.match(signedIn.out, /No full check yet/);
    assert.match(signedIn.out, /Next: letter init \(runs the full check\)/);
  } finally {
    await s.done();
  }
});

test("remove lists and deletes its files, the .gitignore line and the login; feedback sends the last run id", async () => {
  const s = await setup();
  try {
    await run(["init", "--focus", "found"], s.dir, { mock: s.mock, configDir: s.configDir });
    const fb = await run(["feedback", "the", "check", "was", "slow"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(fb.code, 0, fb.err);
    const sent = s.mock.requests.find((q) => q.path === "/api/visibility/feedback").body;
    assert.equal(sent.text, "the check was slow");
    assert.equal(sent.runId, "qc_1a2b3c");
    assert.match(fb.out, /run qc_1a2b3c/);

    await writeFile(path.join(s.configDir, "config.json"), JSON.stringify({ apiUrl: s.mock.base, oauth: { access_token: "oauth_access_demo", refresh_token: "r" } }));
    const refused = await run(["remove"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(refused.code, 1);
    assert.match(refused.err, /Next: letter remove --yes/);
    const r = await run(["remove", "--yes"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /- letter\.visibility\.json/);
    assert.match(r.out, /- \.letter\/visibility\.json/);
    assert.match(r.out, /- \.letter\/ line in \.gitignore/);
    assert.match(r.out, /- Letter login on this machine/);
    await assert.rejects(stat(path.join(s.dir, FILE_NAME)));
    await assert.rejects(stat(path.join(s.dir, ".letter", "visibility.json")));
    await assert.rejects(stat(path.join(s.configDir, "config.json")));
    await assert.rejects(stat(path.join(s.configDir, "state.json")));
    assert.equal(await readFile(path.join(s.dir, ".gitignore"), "utf8"), "");
    assert.ok(s.mock.requests.some((q) => q.path === "/api/oauth/revoke"));
  } finally {
    await s.done();
  }
});

test("init --focus agents writes letter.config.mjs as before; init <url> with a config keeps its 0.9 meaning", async () => {
  const s = await setup();
  try {
    const r = await run(["init", "--focus", "agents"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(r.code, 0, r.err);
    const cfg = await readFile(path.join(s.dir, "letter.config.mjs"), "utf8");
    assert.match(cfg, /siteUrl: "https:\/\/acme\.com"/);
    assert.equal(JSON.parse(await readFile(path.join(s.dir, FILE_NAME), "utf8")).focus, "agents");
    // A second door run never touches the config.
    await writeFile(path.join(s.dir, "letter.config.mjs"), `${cfg}// mine\n`);
    assert.equal((await run(["init", "--focus", "agents", "--force"], s.dir, { mock: s.mock, configDir: s.configDir })).code, 0);
    assert.match(await readFile(path.join(s.dir, "letter.config.mjs"), "utf8"), /\/\/ mine/);

    assert.equal(isLegacyInit(["https://acme.com"], {}), true);
    assert.equal(isLegacyInit([], { url: "https://acme.com" }), true);
    assert.equal(isLegacyInit([], { name: "Acme" }), true);
    assert.equal(isLegacyInit(["https://acme.com"], { focus: "found" }), false);
    assert.equal(isLegacyInit([], {}), false);
    assert.equal(isLegacyInit([], { app: "apps/web", yes: true }), false);
  } finally {
    await s.done();
  }
});

test("--app puts the file in the app's folder", async () => {
  const s = await setup();
  try {
    const app = path.join(s.dir, "apps", "web");
    await mkdir(path.join(app, "app"), { recursive: true });
    await writeFile(path.join(app, "package.json"), JSON.stringify({ name: "web", dependencies: { next: "14.2.0" } }));
    await writeFile(path.join(app, "app", "layout.tsx"), `export const metadata = { metadataBase: new URL("https://web.acme.com") };\nexport default function L({ children }) { return children; }\n`);
    await writeFile(path.join(app, "app", "page.tsx"), "export default function P() { return <h1>Web</h1>; }\n");
    const r = await run(["init", "--focus", "found", "--app", "apps/web"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /web\.acme\.com · Next\.js 14/);
    assert.equal(JSON.parse(await readFile(path.join(app, FILE_NAME), "utf8")).site, "https://web.acme.com");
    assert.ok(await stat(path.join(app, ".letter", "visibility.json")));
  } finally {
    await s.done();
  }
});

test("the file: stable key order, one item per line, refusals with their line number", () => {
  const text = serializeFile({
    experiments: [],
    focus: "found",
    questions: [{ text: "Best invoicing API", id: "q_best", page: null }],
    site: "https://acme.com",
    competitors: [{ name: "Rival", domain: "rival.com" }],
    version: 1,
    $schema: "https://letter.dev/schemas/visibility.v1.json",
    project: "prj_8f3k2m",
    mine: "kept",
  });
  assert.equal(
    text,
    `{
  "$schema": "https://letter.dev/schemas/visibility.v1.json",
  "version": 1,
  "project": "prj_8f3k2m",
  "site": "https://acme.com",
  "focus": "found",
  "questions": [
    { "id": "q_best", "text": "Best invoicing API", "page": null }
  ],
  "competitors": [
    { "domain": "rival.com", "name": "Rival" }
  ],
  "experiments": [],
  "mine": "kept"
}
`,
  );
  assert.equal(serializeFile(parseFile(text)), text);
  const branded = text.replace("Best invoicing API", "Is Acme the best invoicing API");
  assert.throws(() => parseFile(branded), /line 8: a question can't name the brand \("acme"\)/);
  assert.throws(() => parseFile(text.replace('"version": 1,', '"version": 1')), /line \d+: not valid JSON/);
  assert.throws(() => parseFile(text.replace('"found"', '"growth"')), /line 6: focus must be one of/);
});

test("the gap counts questions, so 1 of 4 and 2 of 12 read on one scale", () => {
  const answers = [
    { questionId: "q1", engine: "chatgpt", cited: true, citedInstead: [] },
    { questionId: "q1", engine: "claude", cited: false, citedInstead: ["rival.com"] },
    { questionId: "q2", engine: "chatgpt", cited: false, citedInstead: ["rival.com"] },
  ];
  const g = gapCounts({ summary: { cited: 1, checked: 3, asked: 4, rival: { domain: "rival.com", name: "Rival", cited: 2 } }, answers, engines: ["chatgpt", "claude", "perplexity"] });
  assert.deepEqual(g, { cited: 1, of: 4, checked: 2, partial: true, rival: { name: "Rival", cited: 2 } });
});

test("device flow is chosen by environment; agents are recognised", () => {
  assert.equal(wantsDeviceFlow({ SSH_CONNECTION: "1 2 3 4" }, "darwin", true), true);
  assert.equal(wantsDeviceFlow({ CODESPACES: "true" }, "darwin", true), true);
  assert.equal(wantsDeviceFlow({ REMOTE_CONTAINERS: "true" }, "darwin", true), true);
  assert.equal(wantsDeviceFlow({}, "linux", true), true, "Linux without a display");
  assert.equal(wantsDeviceFlow({ DISPLAY: ":0" }, "linux", true), false);
  assert.equal(wantsDeviceFlow({ WAYLAND_DISPLAY: "wayland-0" }, "linux", true), false);
  assert.equal(wantsDeviceFlow({}, "darwin", false), true, "no terminal");
  assert.equal(wantsDeviceFlow({}, "darwin", true), false);
  assert.equal(wantsDeviceFlow({}, "win32", true), false);
  assert.equal(agentName({ CLAUDECODE: "1" }), "claude-code");
  assert.equal(agentName({ CODEX_SANDBOX: "seatbelt" }), "codex");
  assert.equal(agentName({ CODEX_SANDBOX_NETWORK_DISABLED: "1" }), "codex");
  // CODEX_HOME is a setting people export in their own shell profile: not an agent on its own.
  assert.equal(agentName({ CODEX_HOME: "/x" }), null);
  assert.equal(agentName({ CODEX_HOME: "/x", CODEX_API_KEY: "k" }), null);
  assert.equal(agentName({ CURSOR_AGENT: "1" }), "cursor");
  assert.equal(agentName({ CURSOR_TRACE_ID: "abc" }), null, "Cursor's own terminal, for people");
  assert.equal(agentName({}), null);
});

test("NO_COLOR, TERM=dumb and FORCE_COLOR; ASCII where Unicode isn't safe", () => {
  assert.equal(colorLevel({ NO_COLOR: "1", COLORTERM: "truecolor" }, true), 0);
  assert.equal(colorLevel({ TERM: "dumb" }, true), 0);
  assert.equal(colorLevel({}, false), 0);
  assert.equal(colorLevel({ FORCE_COLOR: "3" }, false), 3);
  assert.equal(colorLevel({ FORCE_COLOR: "1", NO_COLOR: "1" }, false), 1);
  assert.equal(colorLevel({ FORCE_COLOR: "0", COLORTERM: "truecolor" }, true), 0);
  assert.equal(colorLevel({ COLORTERM: "truecolor" }, true), 3);
  assert.equal(colorLevel({ TERM: "xterm-256color" }, true, "linux"), 2);
  assert.equal(unicodeSafe({}, "win32"), false, "old Windows console");
  assert.equal(unicodeSafe({ WT_SESSION: "x" }, "win32"), true, "Windows Terminal");
  assert.equal(unicodeSafe({ TERM: "linux" }, "linux"), false);

  const out = sink(true);
  const t = createTerm({ stdout: out, stderr: out, stdin: { isTTY: true }, env: { NO_COLOR: "1", TERM: "xterm-256color" }, platform: "linux" });
  t.done("Wrote letter.visibility.json");
  t.error("Free check used", "letter login");
  assert.equal(out.text(), "✓ Wrote letter.visibility.json\n✗ Free check used\n  Next: letter login\n");
  assert.equal(t.live, true, "NO_COLOR keeps the layout, drops the colour");

  const ascii = sink(false);
  const w = createTerm({ stdout: ascii, stderr: ascii, env: {}, platform: "win32" });
  w.done("ok");
  assert.equal(ascii.text(), "+ ok\n");

  const dumb = createTerm({ stdout: sink(true), env: { TERM: "dumb" }, platform: "linux" });
  assert.equal(dumb.live, false);
  assert.equal(createTerm({ stdout: sink(true), env: { CI: "true" }, platform: "linux" }).live, false);
});

test("the production URL comes from config, CNAME, vercel.json, next.config, .env and README; previews are set apart", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-url-"));
  try {
    await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "acme-site", homepage: "https://acme-site.vercel.app" }));
    await writeFile(path.join(dir, "README.md"), "Live at https://www.acme.io and docs on https://github.com/acme/site\n");
    let found = await productionUrlCandidates(dir, ".", inferRepoSiteUrl);
    assert.deepEqual(found.production.map((f) => [f.url, f.from]), [["https://www.acme.io", "README"]]);
    assert.deepEqual(found.previews.map((f) => f.url), ["https://acme-site.vercel.app"]);

    await mkdir(path.join(dir, "public"));
    await writeFile(path.join(dir, "public", "CNAME"), "acme.dev\n");
    await writeFile(path.join(dir, ".env.production"), "NEXT_PUBLIC_SITE_URL=https://acme.app\n");
    await writeFile(path.join(dir, "next.config.mjs"), 'export default { env: { SITE_URL: process.env.SITE_URL || "https://acme.net" } };\n');
    found = await productionUrlCandidates(dir, ".", inferRepoSiteUrl);
    assert.deepEqual(found.production.map((f) => f.url), ["https://acme.dev", "https://acme.net", "https://acme.app", "https://www.acme.io"]);

    assert.equal(isPreviewUrl("http://localhost:3000"), true);
    assert.equal(isPreviewUrl("https://x.netlify.app"), true);
    assert.equal(isPreviewUrl("https://x.pages.dev"), true);
    assert.equal(isPreviewUrl("https://acme.com"), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Ctrl-C during the check stops with 130 and writes nothing", async () => {
  const mock = await startVisibilityMock({ answerEveryMs: 2000 });
  const dir = await nextRepo();
  const home = await mkdtemp(path.join(os.tmpdir(), "letter-sigint-"));
  try {
    const env = { PATH: process.env.PATH, HOME: home, LETTER_CONFIG_DIR: path.join(home, ".letter"), LETTER_API_URL: mock.base };
    const child = spawn(process.execPath, [BIN, "init", "--focus", "found"], { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
      if (/\n {2}Free\n/.test(out)) setTimeout(() => child.kill("SIGINT"), 200);
    });
    const code = await new Promise((resolve) => child.on("close", (c) => resolve(c)));
    assert.equal(code, 130);
    assert.match(out, /Stopped\. Nothing written\./);
    await assert.rejects(stat(path.join(dir, FILE_NAME)));
  } finally {
    await mock.close();
    await rm(dir, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// The experiment start: layout contents, files-less experiments, and the repo's own checks before the PR

/** Signs in with --no-wait, then `status --wait` runs the full check and the experiment. */
async function signInAndStart(s, focus, opts = {}) {
  const init = await run(["init", "--focus", focus], s.dir, { mock: s.mock, configDir: s.configDir });
  assert.equal(init.code, 0, init.err);
  await opts.afterInit?.();
  assert.equal((await run(["login", "--no-wait"], s.dir, { mock: s.mock, configDir: s.configDir })).code, 0);
  return run(["status", "--wait", ...(opts.argv ?? [])], s.dir, { mock: s.mock, configDir: s.configDir, ...opts.run });
}

/** A `gh` that is signed in and records the pull request it's asked for, and a bare origin to push to. */
async function fakeGitHub(dir) {
  const bin = await mkdtemp(path.join(os.tmpdir(), "letter-gh-"));
  const origin = path.join(bin, "origin.git");
  await sh("git", ["init", "-q", "--bare", origin], bin);
  await sh("git", ["remote", "add", "origin", origin], dir);
  const log = path.join(bin, "gh-args.json");
  await writeFile(
    path.join(bin, "gh"),
    `#!${process.execPath}\nconst a = process.argv.slice(2);\nif (a[0] === "pr") { require("fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify(a)); console.log("https://github.com/acme/web/pull/214"); }\n`,
    { mode: 0o755 },
  );
  return { bin, log, env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` } };
}

test("layout files to send: layouts first, per package folder, nothing from node_modules or tests", () => {
  const paths = [
    "README.md",
    "app/page.tsx",
    "next.config.mjs",
    "package.json",
    "app/layout.tsx",
    "middleware.ts",
    "apps/web/package.json",
    "apps/web/pages/_app.tsx",
    "apps/web/pages/_document.tsx",
    "apps/docs/src/layouts/Base.astro",
    "apps/docs/package.json",
    "examples/demo/package.json",
    "examples/demo/app/layout.tsx",
    "node_modules/x/index.html",
    "public/index.html",
  ];
  const sent = layoutFilesToSend(paths);
  assert.deepEqual(sent.slice(0, 3), ["app/layout.tsx", "apps/web/pages/_app.tsx", "apps/web/pages/_document.tsx"]);
  for (const p of ["package.json", "middleware.ts", "next.config.mjs", "apps/docs/src/layouts/Base.astro", "public/index.html"]) assert.ok(sent.includes(p), p);
  for (const p of ["README.md", "app/page.tsx", "examples/demo/app/layout.tsx", "node_modules/x/index.html"]) assert.ok(!sent.includes(p), p);
  assert.deepEqual(ownCommand("npx @letterstory/letter deploy"), { name: "deploy", rest: "" });
  assert.deepEqual(ownCommand("letter install --host agents.acme.com"), { name: "install", rest: "--host agents.acme.com" });
  assert.equal(ownCommand("npm run build"), null);
});

test("the script experiment sends the layout's text, comes back as the exact file, and the repo's failing typecheck is in the PR", async () => {
  const s = await setup({});
  try {
    // A repo with its own checks: lint passes, typecheck fails; a big file is left out of the contents.
    const pkg = { name: "acme-web", dependencies: { next: "15.1.0" }, scripts: { lint: "node -e \"process.exit(0)\"", typecheck: "node -e \"console.error('app/layout.tsx(3,1): error TS2304'); process.exit(2)\"" } };
    await writeFile(path.join(s.dir, "package.json"), JSON.stringify(pkg));
    await writeFile(path.join(s.dir, "package-lock.json"), "{}\n");
    await writeFile(path.join(s.dir, "middleware.ts"), `// ${"x".repeat(CONTENTS_MAX_BYTES)}\n`);
    await sh("git", ["add", "-A"], s.dir);
    await sh("git", ["commit", "-qm", "checks"], s.dir);
    const gh = await fakeGitHub(s.dir);
    try {
      const r = await signInAndStart(s, "visitors", { run: { gh: undefined, env: gh.env } });
      assert.equal(r.code, 0, r.err);
      const start = s.mock.requests.find((q) => q.path === "/api/visibility/experiments/exp_visitors-script/start").body;
      assert.equal(start.project, "prj_8f3k2m");
      assert.match(start.repo.contents["app/layout.tsx"], /metadataBase/);
      assert.equal(start.repo.contents["middleware.ts"], undefined, "past the 200 KB cap");
      assert.ok(start.repo.files.includes("middleware.ts"));

      assert.match(r.out, /✗ typecheck failed on this branch · the pull request says so/);
      assert.match(r.out, /PR #214/);
      // A line as each stage starts, so minutes of work never sit silent.
      const stages = ["Sending the file list and 2 layout files", "  Writing the change", "  Running lint (1 of 2)", "  Running typecheck (2 of 2)", "  Pushing letter/exp-visitors-script", "  Opening the pull request", "✓ PR #214"];
      const at = stages.map((l) => r.out.indexOf(l));
      assert.ok(at.every((i, k) => i >= 0 && (k === 0 || i > at[k - 1])), `${at}\n${r.out}`);
      const layout = await readFile(path.join(s.dir, "app", "layout.tsx"), "utf8");
      assert.ok(layout.includes(SCRIPT_TAG));
      assert.equal((await sh("git", ["status", "--porcelain"], s.dir)).stdout.trim(), "");
      const args = JSON.parse(await readFile(gh.log, "utf8"));
      const body = args[args.indexOf("--body") + 1];
      assert.match(body, /^Experiment body\n\n\*\*Checks\.\*\* /);
      assert.match(body, /`npm run typecheck` failed/);
      assert.match(body, /lint passed/);
      const patched = s.mock.experiments.get("exp_visitors-script");
      assert.equal(patched.state, "pr_open");
      assert.equal(patched.pr.number, 214);
      assert.match(patched.patchedProject ?? "", /^prj_/, "names the project, which an org with two projects needs");

      // Coming back: the gap is coloured as init colours it (red when behind), and the PR's link isn't repeated.
      const back = await run(["status"], s.dir, { mock: s.mock, configDir: s.configDir, env: { FORCE_COLOR: "1" } });
      assert.equal(back.code, 0, back.err);
      assert.match(back.out, /\x1b\[31mCited on 2 of 12\x1b\[39m {2}\S+·\S+ {2}Rival cited on 9/);
      assert.doesNotMatch(back.out, /✓\S* Cited/);
      assert.match(back.out, /Next:\S* merge PR #214$/m);
    } finally {
      await rm(gh.bin, { recursive: true, force: true });
    }
  } finally {
    await s.done();
  }
});

test("a script it couldn't place comes back as a prompt: printed for their agent, and no branch", async () => {
  const s = await setup();
  try {
    const r = await signInAndStart(s, "visitors", {
      afterInit: async () => {
        await sh("git", ["mv", "app/layout.tsx", "app/root.tsx"], s.dir);
        await sh("git", ["commit", "-qm", "no layout"], s.dir);
      },
    });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /Add Letter's script to the layout\. Paste this into your coding agent:/);
    assert.match(r.out, /<script src="https:\/\/lettervisit\.com\/v\.js"/);
    assert.doesNotMatch(r.out, /branch letter\//);
    assert.match(r.out.trim().split("\n").at(-1), /^Next check Monday$/);
    assert.notEqual((await sh("git", ["branch", "--show-current"], s.dir)).stdout.trim(), "letter/exp-visitors-script");
    assert.equal(s.mock.experiments.get("exp_visitors-script").state, "proposed", "no PR, so no PATCH");
  } finally {
    await s.done();
  }
});

test("the Agent Site experiment is our own commands: listed with no terminal and in --json, run on Enter in one", async () => {
  const s = await setup();
  try {
    const plain = await signInAndStart(s, "agents");
    assert.equal(plain.code, 0, plain.err);
    assert.match(plain.out, /Add an Agent Site\. Run these from the repo root:/);
    for (const c of AGENT_SITE_COMMANDS) assert.ok(plain.out.includes(`$ ${c}`), c);
    assert.match(plain.out, /Next: npx @letterstory\/letter build/);
    assert.doesNotMatch(plain.out, /Paste this/);
    assert.equal((await sh("git", ["branch", "--show-current"], s.dir)).stdout.trim().startsWith("letter/"), false);

    assert.equal((await run(["login", "--no-wait"], s.dir, { mock: s.mock, configDir: s.configDir })).code, 0);
    const json = await run(["status", "--wait", "--json"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(json.code, 0, json.err);
    const result = JSON.parse(json.out.trim().split("\n").at(-1));
    assert.deepEqual(result.experiment.commands, AGENT_SITE_COMMANDS);
    assert.match(result.experiment.prompt, /Agent Site/);
    assert.deepEqual(result.experiment.files, []);

    assert.equal((await run(["login", "--no-wait"], s.dir, { mock: s.mock, configDir: s.configDir })).code, 0);
    const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
    stdin.write("\r");
    const ran = [];
    const tty = await run(["status", "--wait"], s.dir, {
      mock: s.mock,
      configDir: s.configDir,
      tty: true,
      stdin,
      env: { NO_COLOR: "1" },
      runOwnCommand: async (cwd, name, rest) => {
        ran.push(name);
        assert.equal(cwd, s.dir);
        return 0;
      },
    });
    assert.equal(tty.code, 0, tty.err);
    assert.deepEqual(ran, ["build", "deploy", "install"]);
    assert.match(tty.out, /Run them now\? \(Y\/n\) Yes/);
  } finally {
    await s.done();
  }
});

// ---------------------------------------------------------------------------------------------------------------
// The audit fixes: hints that keep --focus, the experiment's commit and branch, the folder git works in, agents

test("every `init --url` hint carries --focus, so following it never runs 0.9's Agent Site init", async () => {
  assert.equal(initUrlHint("visitors"), "letter init --focus visitors --url https://your-site.com");
  assert.equal(initUrlHint(null), "letter init --focus found --url https://your-site.com");
  assert.equal(initUrlHint("edit", "apps/web"), "letter init --focus edit --url https://your-site.com --app apps/web");
  // An older server's hint gets the focus in play; anything else is left alone.
  assert.equal(withFocus("letter init --url https://your-site.com", "edit"), "letter init --focus edit --url https://your-site.com");
  assert.equal(withFocus("npx @letterstory/letter init --url https://x.com", "agents"), "npx @letterstory/letter init --focus agents --url https://x.com");
  assert.equal(withFocus("letter init --focus found --url https://x.com", "edit"), "letter init --focus found --url https://x.com");
  assert.equal(withFocus("allow AI crawlers, then letter init --force", "edit"), "allow AI crawlers, then letter init --force");
  assert.equal(withFocus("letter login", "edit"), "letter login");
  for (const [code, payload] of [
    [422, { error: { code: "private_url", message: "x", next: "letter init --url https://your-site.com" } }],
    [422, { error: { code: "unreachable", message: "x" } }],
    [422, { error: { code: "needs_production_url", message: "x" } }],
  ]) {
    const next = errorFromResponse(code, payload, { focus: "visitors" }).next;
    assert.equal(next, "letter init --focus visitors --url https://your-site.com");
    assert.ok(isLegacyInit([], { focus: "visitors", url: "https://your-site.com" }) === false);
  }

  const s = await setup({ quick: "private_url" });
  try {
    const r = await run(["init", "--focus", "visitors"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(r.code, 4, r.err);
    assert.match(r.err, /Next: letter init --focus visitors --url https:\/\/your-site\.com$/m);
    const j = await run(["init", "--focus", "visitors", "--json"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(JSON.parse(j.out.trim().split("\n").at(-1)).error.next, "letter init --focus visitors --url https://your-site.com");
  } finally {
    await s.done();
  }

  // A repo with no production URL: the needs:"url" hint keeps the focus that was passed.
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-nourl-"));
  const configDir = path.join(dir, "home", ".letter");
  const mock = await startVisibilityMock();
  try {
    await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "x", dependencies: { next: "15.1.0" } }));
    await mkdir(path.join(dir, "app"));
    await writeFile(path.join(dir, "app", "page.tsx"), "export default function P() { return <main>Hi</main>; }\n");
    const r = await run(["init", "--focus", "edit"], dir, { mock, configDir });
    assert.equal(r.code, 2, r.err);
    assert.equal(JSON.parse(r.out.trim().split("\n").at(-1)).hint, "letter init --focus edit --url https://your-site.com");
  } finally {
    await mock.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the experiment's commit holds only its own files: what the person had staged stays staged", async () => {
  const s = await setup();
  try {
    const r = await signInAndStart(s, "found", {
      afterInit: async () => {
        await writeFile(path.join(s.dir, "notes.txt"), "mine\n");
        await sh("git", ["add", "notes.txt"], s.dir);
      },
    });
    assert.equal(r.code, 0, r.err);
    const committed = (await sh("git", ["show", "--name-only", "--format=", "HEAD"], s.dir)).stdout.trim().split("\n");
    assert.ok(committed.includes("app/compare/rival/page.tsx"), committed.join(","));
    assert.ok(!committed.includes("notes.txt"), "the staged file isn't in the experiment's commit");
    assert.match((await sh("git", ["status", "--porcelain"], s.dir)).stdout, /^A {2}notes\.txt$/m);
  } finally {
    await s.done();
  }
});

test("rerunning after a branch that couldn't be pushed reuses it and says what's left; never a -2 branch", async () => {
  const s = await setup();
  try {
    const first = await signInAndStart(s, "found");
    assert.equal(first.code, 0, first.err);
    assert.match(first.out, /Next: git push -u origin letter\/exp-vs-rival \(after adding a remote\)/);
    const head = (await sh("git", ["rev-parse", "letter/exp-vs-rival"], s.dir)).stdout.trim();

    // On the branch, then back on the default branch (where the file isn't committed yet): both reuse it.
    for (const back of [null, "-"]) {
      if (back) await sh("git", ["checkout", "-q", back], s.dir);
      const again = await run(["init", "--focus", "found"], s.dir, { mock: s.mock, configDir: s.configDir });
      assert.equal(again.code, 0, again.out + again.err);
      assert.match(again.out, /Add \/compare\/rival · already on branch letter\/exp-vs-rival/);
      assert.match(again.out, /Next: git push -u origin letter\/exp-vs-rival \(after adding a remote\), then open a pull request/);
      assert.doesNotMatch(again.out + again.err, /exp-vs-rival-2|Commit stopped/);
      assert.equal((await sh("git", ["branch", "--list", "letter/*"], s.dir)).stdout.trim().split("\n").length, 1);
      assert.equal((await sh("git", ["rev-parse", "letter/exp-vs-rival"], s.dir)).stdout.trim(), head, "no new commit");
    }

    // With a remote and gh: the same branch is pushed and its pull request opened.
    const gh = await fakeGitHub(s.dir);
    try {
      const pr = await run(["init"], s.dir, { mock: s.mock, configDir: s.configDir, gh: undefined, env: gh.env });
      assert.equal(pr.code, 0, pr.err);
      assert.match(pr.out, /PR #214 {2}Add \/compare\/rival/);
      assert.ok(JSON.parse(await readFile(gh.log, "utf8")).includes("letter/exp-vs-rival"));
      assert.equal(s.mock.experiments.get("exp_vs-rival").state, "pr_open");
    } finally {
      await rm(gh.bin, { recursive: true, force: true });
    }
  } finally {
    await s.done();
  }
});

test("a commit that fails leaves the person where they were: no new branch, no stray files", async () => {
  const s = await setup();
  try {
    const before = (await sh("git", ["branch", "--show-current"], s.dir)).stdout.trim();
    const hook = path.join(s.dir, ".git", "hooks", "pre-commit");
    const r = await signInAndStart(s, "found", { afterInit: () => writeFile(hook, "#!/bin/sh\necho 'lint-staged failed' >&2\nexit 1\n", { mode: 0o755 }) });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /Commit stopped: lint-staged failed/);
    assert.match(r.err, /Next: fix it, then letter init/);
    assert.equal((await sh("git", ["branch", "--show-current"], s.dir)).stdout.trim(), before);
    assert.equal((await sh("git", ["branch", "--list", "letter/*"], s.dir)).stdout.trim(), "");
    await assert.rejects(stat(path.join(s.dir, "app", "compare", "rival", "page.tsx")));
    assert.ok(await stat(path.join(s.dir, FILE_NAME)), "the file is kept");
  } finally {
    await s.done();
  }
});

test("a login finished from another folder writes the experiment into the repo the file is in", async () => {
  const s = await setup();
  const other = await nextRepo();
  try {
    assert.equal((await run(["init", "--focus", "found"], s.dir, { mock: s.mock, configDir: s.configDir })).code, 0);
    assert.equal((await run(["login", "--no-wait"], s.dir, { mock: s.mock, configDir: s.configDir })).code, 0);
    const r = await run(["status", "--wait"], other, { mock: s.mock, configDir: s.configDir });
    assert.equal(r.code, 0, r.err);
    assert.equal((await sh("git", ["branch", "--show-current"], s.dir)).stdout.trim(), "letter/exp-vs-rival");
    assert.match((await sh("git", ["log", "-1", "--format=%s"], s.dir)).stdout, /^Add \/compare\/rival/);
    assert.ok(await stat(path.join(s.dir, "app", "compare", "rival", "page.tsx")));
    assert.equal((await sh("git", ["branch", "--list", "letter/*"], other)).stdout.trim(), "", "the other repo is untouched");
    await assert.rejects(stat(path.join(other, "app", "compare", "rival", "page.tsx")));
    assert.equal((await sh("git", ["status", "--porcelain"], other)).stdout.trim(), "");
  } finally {
    await s.done();
    await rm(other, { recursive: true, force: true });
  }
});

/** In-process run on a fake terminal that answers its prompts (see promptedTty). */
async function ttyRun(argv, cwd, { mock, configDir, answers, env = {} }) {
  const { stdin, stdout } = promptedTty(answers);
  const code = await runCli(argv, cwd, {
    env: { PATH: process.env.PATH, HOME: path.dirname(configDir), ...GIT_ENV, LETTER_API_URL: mock.base, NO_COLOR: "1", ...env },
    tty: true,
    stdin,
    stdout,
    stderr: stdout,
    configDir,
    pollMs: 5,
    pollIntervalMs: 5,
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
    openBrowser: false,
    gh: false,
  });
  return { code, out: stdout.text() };
}

test("a person's terminal with CODEX_HOME set still gets the menu, not JSON", async () => {
  const s = await setup();
  try {
    const r = await ttyRun(["init"], s.dir, { mock: s.mock, configDir: s.configDir, env: { CODEX_HOME: "/home/dana/.codex" }, answers: [["What do you want first?", "\u0003"]] });
    assert.equal(r.code, 130, r.out);
    assert.match(r.out, /What do you want first\?/);
    assert.doesNotMatch(r.out, /"needs"/);
  } finally {
    await s.done();
  }
});

test("Ctrl-C at the sign-in question says what was kept, on its own line", async () => {
  const s = await setup();
  try {
    const r = await ttyRun(["init", "--focus", "found"], s.dir, { mock: s.mock, configDir: s.configDir, answers: [["Sign in to check all 12 questions?", "\u0003"]] });
    assert.equal(r.code, 130, r.out);
    assert.match(r.out, /\(Y\/n\) \n(\x1b\[\?25h)?Stopped\. Kept letter\.visibility\.json\n/);
    assert.doesNotMatch(r.out, /Nothing written/);
    assert.ok(await stat(path.join(s.dir, FILE_NAME)));
  } finally {
    await s.done();
  }
});

test("a production URL that isn't one is asked again with why; arrow keys aren't typed", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-askurl-"));
  const configDir = path.join(dir, "home", ".letter");
  const mock = await startVisibilityMock();
  try {
    const r = await ttyRun(["init", "--focus", "found"], dir, {
      mock,
      configDir,
      answers: [
        ["Production URL?", "acme\r"],
        ["isn't a web address", "\u001b[A\u001b[B\r"],
      ],
    });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /acme isn't a web address, like acme\.com/);
    assert.equal(r.out.split("Production URL?").length - 1, 2, "asked twice");
    assert.doesNotMatch(r.out, /\[A|\[B/);
    assert.match(r.out, /No website yet/);
  } finally {
    await mock.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Review fixes: a git subfolder, suffixed branches, the person's staging, --app in hints, checks on a reused branch

test("server hints keep the --app folder as well as the focus", () => {
  assert.equal(withFocus("letter init --url https://your-site.com", "edit", "apps/docs"), "letter init --focus edit --url https://your-site.com --app apps/docs");
  assert.equal(withFocus("letter init --focus found --url https://x.com", "edit", "apps/docs"), "letter init --focus found --url https://x.com --app apps/docs");
  assert.equal(withFocus("letter init --url https://x.com --app apps/web", "edit", "apps/docs"), "letter init --focus edit --url https://x.com --app apps/web");
  const payload = { error: { code: "private_url", message: "x", next: "letter init --url https://your-site.com" } };
  assert.equal(errorFromResponse(422, payload, { focus: "edit", appDir: "apps/docs" }).next, "letter init --focus edit --url https://your-site.com --app apps/docs");
  assert.equal(errorFromResponse(422, { error: { code: "unreachable", message: "x" } }, { focus: "edit", appDir: "apps/docs" }).next, "letter init --focus edit --url https://your-site.com --app apps/docs");
});

test("in a git subfolder, a failed commit restores the tracked layout it patched instead of deleting it", async () => {
  const s = await setup();
  const outer = await mkdtemp(path.join(os.tmpdir(), "letter-outer-"));
  try {
    // The site lives in web/ of a bigger repo; init runs from web/.
    const web = path.join(outer, "web");
    await sh("cp", ["-r", s.dir, web], outer);
    await rm(path.join(web, ".git"), { recursive: true, force: true });
    await sh("git", ["init", "-q"], outer);
    await sh("git", ["add", "-A"], outer);
    await sh("git", ["commit", "-qm", "init"], outer);
    const layoutBefore = await readFile(path.join(web, "app", "layout.tsx"), "utf8");
    s.dir = web;
    const r = await signInAndStart(s, "visitors", { afterInit: () => writeFile(path.join(outer, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 }) });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /Commit stopped/);
    assert.equal(await readFile(path.join(web, "app", "layout.tsx"), "utf8"), layoutBefore, "the layout is back as it was, not deleted");
    assert.equal((await sh("git", ["status", "--porcelain", "--", "app"], web)).stdout.trim(), "");
    assert.equal((await sh("git", ["branch", "--list", "letter/*"], outer)).stdout.trim(), "");
  } finally {
    await s.done();
    await rm(outer, { recursive: true, force: true });
  }
});

test("a failed commit leaves what the person had staged of .gitignore staged", async () => {
  const s = await setup();
  try {
    const gi = path.join(s.dir, ".gitignore");
    const r = await signInAndStart(s, "found", {
      afterInit: async () => {
        await writeFile(gi, `${await readFile(gi, "utf8")}dist/\n`);
        await sh("git", ["add", ".gitignore"], s.dir);
        await writeFile(gi, `${await readFile(gi, "utf8")}tmp/\n`);
        await writeFile(path.join(s.dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      },
    });
    assert.notEqual(r.code, 0);
    const staged = (await sh("git", ["show", ":.gitignore"], s.dir)).stdout;
    assert.match(staged, /dist\//, "the staged line is still staged");
    assert.doesNotMatch(staged, /tmp\//, "the unstaged line isn't staged by this run");
    assert.match(await readFile(gi, "utf8"), /tmp\//);
  } finally {
    await s.done();
  }
});

test("a suffixed branch from an earlier run is reused, never a -3", async () => {
  const s = await setup();
  try {
    // Someone's own letter/exp-vs-rival, with another last commit: the first run makes -2.
    const first = await signInAndStart(s, "found", { afterInit: () => sh("git", ["branch", "letter/exp-vs-rival"], s.dir) });
    assert.equal(first.code, 0, first.err);
    assert.match(first.out, /branch letter\/exp-vs-rival-2/);
    const again = await run(["init"], s.dir, { mock: s.mock, configDir: s.configDir });
    assert.equal(again.code, 0, again.out + again.err);
    assert.match(again.out, /already on branch letter\/exp-vs-rival-2/);
    assert.match(again.out, /Next: git push -u origin letter\/exp-vs-rival-2/);
    assert.deepEqual((await sh("git", ["for-each-ref", "--format=%(refname:short)", "refs/heads/letter"], s.dir)).stdout.trim().split("\n").sort(), ["letter/exp-vs-rival", "letter/exp-vs-rival-2"]);
  } finally {
    await s.done();
  }
});

test("a reused branch opens its pull request with the checks that failed when it was made", async () => {
  const s = await setup();
  try {
    const pkg = { name: "acme-web", dependencies: { next: "15.1.0" }, scripts: { typecheck: "node -e \"process.exit(2)\"" } };
    await writeFile(path.join(s.dir, "package.json"), JSON.stringify(pkg));
    await writeFile(path.join(s.dir, "package-lock.json"), "{}\n");
    await sh("git", ["add", "-A"], s.dir);
    await sh("git", ["commit", "-qm", "checks"], s.dir);
    // No remote or gh the first time: the branch is left with the failure said in its commit.
    const first = await signInAndStart(s, "found");
    assert.equal(first.code, 0, first.err);
    assert.match(first.out, /typecheck failed on this branch/);
    const gh = await fakeGitHub(s.dir);
    try {
      const pr = await run(["init"], s.dir, { mock: s.mock, configDir: s.configDir, gh: undefined, env: gh.env });
      assert.equal(pr.code, 0, pr.err);
      assert.match(pr.out, /already on branch letter\/exp-vs-rival/);
      const args = JSON.parse(await readFile(gh.log, "utf8"));
      const body = args[args.indexOf("--body") + 1];
      assert.match(body, /\*\*Checks\.\*\* .*`npm run typecheck` failed/);
    } finally {
      await rm(gh.bin, { recursive: true, force: true });
    }
  } finally {
    await s.done();
  }
});
