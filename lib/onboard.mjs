// The developer-toolkit onboarding: `letter init` as the one door (the four choices, the reading, the quick check,
// the gap, letter.visibility.json, then login), `letter status`, `letter remove` and `letter feedback`.
// The HTTP shapes are CONTRACT.md's; the file is visibility-file.mjs.

import { execFile } from "node:child_process";
import { readFile, rm, stat, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CliError, EXIT, apiCall, cliVersion, initUrlHint, localRunId, readState, withFocus, writeState } from "./api.mjs";
import {
  Interrupted,
  agentName,
  ask,
  confirm,
  createMeter,
  createSpinner,
  createTerm,
  engineName,
  isCi,
  onEnterKey,
  opening,
  select,
} from "./term.mjs";
import {
  FILE_NAME,
  FOCUS_CHOICES,
  FOCUS_IDS,
  FOCUS_QUESTION,
  FileError,
  RESULTS_REL,
  SCHEMA_URL,
  focusLabel,
  gitignoreWithLetter,
  gitignoreWithoutLetter,
  lineDiff,
  newFile,
  readFileAt,
  readResults,
  serializeFile,
  writeAtomic,
} from "./visibility-file.mjs";

const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
const QUICK_CHECK_MS = 45_000;
const FULL_CHECK_MS = 120_000;
const STATUS_WAIT_MS = 100_000;
const START_URL = "https://app.letterstory.com/start";

const TRUST = Object.freeze({
  // Word for word the same as letter.dev's install box (InstallPrompt.tsx TRUST).
  sends: "Sends page text · For a pull request, also your file list, layouts and config",
  free: "Free",
  telemetry: "Counts anonymous runs. LETTER_TELEMETRY=0 stops it.",
});

/**
 * Which `init` this is. Without --focus, anything 0.9 read as an Agent Site init keeps that meaning exactly: a site
 * URL (`init https://acme.com`, `--url`) or an Agent Site flag (--name, --builder, --cms, --visitor-key, --ci,
 * --offline). `--focus agents` is the door's Agent Site path. Everything else is the door.
 */
export function isLegacyInit(positional, flags) {
  if (flags.focus !== undefined) return false;
  if (positional.some((p) => /^https?:\/\//i.test(p))) return true;
  return ["url", "name", "builder", "cms", "visitor-key", "ci", "offline"].some((k) => flags[k] !== undefined);
}

/** Device flow when a browser on this machine can't reach a loopback callback, or nobody is at the keyboard. */
export function wantsDeviceFlow(env = process.env, platform = process.platform, inTTY = Boolean(process.stdin.isTTY)) {
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return true;
  if (env.CODESPACES === "true" || env.REMOTE_CONTAINERS || env.REMOTE_CONTAINERS_IPC) return true;
  if (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY) return true;
  return !inTTY;
}

/** "dana's MacBook-Pro": who is logging in from where, shown on the confirm screen. */
export function machineName() {
  let user = "";
  try {
    user = os.userInfo().username;
  } catch {
    user = process.env.USER || process.env.USERNAME || "";
  }
  const host = os.hostname().replace(/\.(local|lan|home|localdomain)$/i, "");
  return (user ? `${user}'s ${host}` : host).slice(0, 60);
}

const PREVIEW_HOST_RE = /(^localhost$)|(^127\.)|(^0\.0\.0\.0$)|(\.local$)|(\.vercel\.app$)|(\.netlify\.app$)|(\.pages\.dev$)|(\.ngrok(-free)?\.(io|app|dev)$)/i;

export function isPreviewUrl(url) {
  try {
    return PREVIEW_HOST_RE.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

function originOf(raw) {
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!u.hostname.includes(".") && u.hostname !== "localhost") return null;
    return u.origin;
  } catch {
    return null;
  }
}

async function readText(p) {
  try {
    return await readFile(p, "utf8");
  } catch {
    return null;
  }
}

const NOT_SITE_HOSTS = /(^|\.)(github\.com|githubusercontent\.com|gitlab\.com|bitbucket\.org|npmjs\.(com|org)|shields\.io|badgen\.net|vercel\.com|netlify\.com|nextjs\.org|reactjs\.org|react\.dev|nodejs\.org|astro\.build|svelte\.dev|tailwindcss\.com|img\.shields\.io|youtube\.com|twitter\.com|x\.com|discord\.(gg|com)|linkedin\.com|example\.com|opensource\.org|mozilla\.org|w3\.org|letter\.dev|letterstory\.com|wikipedia\.org)$/i;

/**
 * Where the production URL might be written down, best first: the framework config (metadataBase, astro `site`),
 * package.json homepage, a GitHub Pages CNAME, vercel.json aliases, netlify.toml, next.config / next-sitemap,
 * .env site URLs, then README links that carry the project's name. Previews and localhost are kept separately so
 * the door can ask for the production URL instead of guessing.
 */
export async function productionUrlCandidates(cwd, appRoot, inferRepoSiteUrl) {
  const dirs = appRoot && appRoot !== "." ? [path.resolve(cwd, appRoot), cwd] : [cwd];
  const found = [];
  const add = (raw, from) => {
    const o = originOf(String(raw).trim());
    if (o && !found.some((f) => f.url === o)) found.push({ url: o, from });
  };
  try {
    const inferred = await inferRepoSiteUrl(cwd, appRoot);
    if (inferred) add(inferred, "repo config");
  } catch {
    // Unreadable config: try the rest.
  }
  const names = new Set();
  for (const dir of dirs) {
    const pkg = await readText(path.join(dir, "package.json"));
    if (pkg) {
      try {
        const j = JSON.parse(pkg);
        if (typeof j.homepage === "string" && /^https?:\/\//.test(j.homepage)) add(j.homepage, "package.json");
        if (typeof j.name === "string") for (const part of j.name.replace(/^@/, "").split(/[/\-_.]/)) if (part.length >= 3) names.add(part.toLowerCase());
      } catch {
        // Not JSON.
      }
    }
    for (const rel of ["CNAME", "public/CNAME", "static/CNAME", "docs/CNAME"]) {
      const text = await readText(path.join(dir, rel));
      const host = text?.split(/\r?\n/)[0]?.trim();
      if (host && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host)) add(host, rel);
    }
    const vercel = await readText(path.join(dir, "vercel.json"));
    if (vercel) {
      try {
        const j = JSON.parse(vercel);
        for (const a of [].concat(j.alias || [], j.domains || [])) if (typeof a === "string") add(a, "vercel.json");
      } catch {
        // Not JSON.
      }
    }
    const netlify = await readText(path.join(dir, "netlify.toml"));
    for (const m of netlify?.matchAll(/https?:\/\/[^\s"'*]+/g) ?? []) add(m[0], "netlify.toml");
    for (const rel of ["next.config.js", "next.config.mjs", "next.config.ts", "next-sitemap.config.js", "next-sitemap.config.mjs"]) {
      const text = await readText(path.join(dir, rel));
      for (const m of text?.matchAll(/(?:siteUrl|SITE_URL|baseUrl|BASE_URL|url)\s*[:=|]+\s*["'`](https?:\/\/[^"'`\s]+)["'`]/g) ?? []) add(m[1], rel);
      for (const m of text?.matchAll(/\|\|\s*["'`](https?:\/\/[^"'`\s]+)["'`]/g) ?? []) add(m[1], rel);
    }
    for (const rel of [".env.production", ".env.production.local", ".env", ".env.local", ".env.example"]) {
      const text = await readText(path.join(dir, rel));
      for (const m of text?.matchAll(/^\s*(?:NEXT_PUBLIC_|PUBLIC_|VITE_|NUXT_PUBLIC_)?(?:SITE|APP|BASE|PUBLIC)_URL\s*=\s*["']?(https?:\/\/[^"'\s#]+)/gm) ?? []) add(m[1], rel);
    }
  }
  names.add(path.basename(path.resolve(cwd)).toLowerCase());
  for (const dir of dirs) {
    const readme = (await readText(path.join(dir, "README.md"))) ?? (await readText(path.join(dir, "readme.md")));
    for (const m of readme?.matchAll(/https?:\/\/[a-z0-9.-]+\.[a-z]{2,}[^\s)"'>\]]*/gi) ?? []) {
      let host;
      try {
        host = new URL(m[0]).hostname.toLowerCase();
      } catch {
        continue;
      }
      if (NOT_SITE_HOSTS.test(host)) continue;
      const label = host.replace(/^www\./, "").split(".")[0];
      if ([...names].some((n) => n.length >= 3 && (label.includes(n) || n.includes(label)) && label.length >= 3)) add(m[0], "README");
    }
  }
  const production = found.filter((f) => !isPreviewUrl(f.url));
  const previews = found.filter((f) => isPreviewUrl(f.url));
  return { production, previews };
}

const FRAMEWORK = {
  "next-app": ["next", "Next.js", "next"],
  "next-pages": ["next", "Next.js", "next"],
  astro: ["astro", "Astro", "astro"],
  remix: ["remix", "Remix", "@remix-run/react"],
  sveltekit: ["sveltekit", "SvelteKit", "@sveltejs/kit"],
  vite: ["vite", "Vite", "vite"],
  "static-html": ["html", "HTML", null],
  docs: ["docs", "Docs", null],
};

async function frameworkLabel(cwd, appRoot, detected) {
  const [id, label, dep] = FRAMEWORK[detected] || [detected, detected, null];
  if (!dep) return { id, label };
  for (const dir of [path.resolve(cwd, appRoot || "."), cwd]) {
    const pkg = await readText(path.join(dir, "package.json"));
    if (!pkg) continue;
    try {
      const j = JSON.parse(pkg);
      const v = j.dependencies?.[dep] || j.devDependencies?.[dep];
      const major = typeof v === "string" ? v.match(/(\d+)/)?.[1] : null;
      if (major) return { id, label: `${label} ${major}` };
    } catch {
      // Not JSON.
    }
  }
  return { id, label };
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), ms);
      timer.unref?.();
    }),
  ]);
}

async function makeCtx(cwd, flags, io, deps) {
  const env = io.env || process.env;
  const json = Boolean(flags.json);
  const t = createTerm({
    stdout: io.stdout,
    stderr: io.stderr,
    stdin: io.stdin,
    env,
    platform: io.platform || process.platform,
    json,
    quiet: Boolean(flags.quiet),
    tty: io.tty,
  });
  const configDir = deps.getConfigDir(io);
  let auth;
  try {
    auth = await deps.readSavedAuth(io);
  } catch {
    auth = { apiKey: null, apiUrl: null, authSource: "none" };
  }
  const rawApi = env.LETTER_API_URL || auth.apiUrl || "https://app.letterstory.com";
  const apiUrl = deps.assertSafeEndpointUrl(String(rawApi), "API").replace(/\/+$/, "");
  const agent = agentName(env);
  const ci = isCi(env);
  return {
    cwd,
    io,
    env,
    t,
    deps,
    flags,
    json,
    configDir,
    apiUrl,
    token: auth.apiKey || null,
    fetchImpl: io.fetchImpl || globalThis.fetch,
    telemetryOff: env.LETTER_TELEMETRY === "0" || env.DO_NOT_TRACK === "1",
    runId: localRunId(),
    agent,
    ci,
    // A person can answer: a live terminal on both ends, not an agent, not CI.
    interactive: Boolean(t.inTTY && t.outTTY && !agent && !ci && !json),
    sleep: io.sleep || ((ms) => new Promise((r) => setTimeout(r, ms))),
    interruptMessage: "Stopped. Nothing written.",
    shownNow: new Set(),
    result: {},
    state: await readState(configDir),
  };
}

function trust(ctx, key) {
  if (ctx.state.shown?.[key] || ctx.shownNow.has(key) || ctx.flags.quiet) return;
  if (key === "telemetry" && ctx.telemetryOff) return;
  ctx.t.line(`  ${ctx.t.grey(TRUST[key])}`);
  ctx.shownNow.add(key);
}

async function saveState(ctx, patch = {}) {
  const shown = { ...(ctx.state.shown || {}) };
  for (const k of ctx.shownNow) shown[k] = true;
  ctx.state = { ...ctx.state, ...patch, shown, lastRunId: ctx.runId };
  await writeState(ctx.configDir, ctx.state).catch(() => {});
}

function needs(ctx, payload) {
  ctx.t.printJson(payload);
  return EXIT.needs;
}

/** Runs a command: one error line plus one Next line, a run id on every error, Ctrl-C ends with 130. */
async function guarded(ctx, fn) {
  const onSigint = () => {
    ctx.t.showCursor();
    ctx.t.say(`\n${ctx.interruptMessage}`);
    process.exit(EXIT.interrupted);
  };
  process.on("SIGINT", onSigint);
  try {
    const code = await fn();
    if (!ctx.skipState) await saveState(ctx);
    return code;
  } catch (err) {
    ctx.t.showCursor();
    if (err instanceof Interrupted) {
      ctx.t.say(ctx.interruptMessage);
      return EXIT.interrupted;
    }
    let e = err;
    if (err instanceof FileError) {
      e = new CliError({ code: "invalid_file", message: err.message, next: `fix ${FILE_NAME}${err.line ? ` line ${err.line}` : ""}, then run it again`, line: err.line });
    } else if (!(err instanceof CliError)) {
      e = new CliError({ code: "error", message: String(err?.message || err).split("\n")[0], next: 'letter feedback "what you ran"' });
    }
    // A server's `init --url` hint without --focus would run 0.9's Agent Site init.
    e.next = withFocus(e.next, ctx.focus, ctx.appDir);
    await saveState(ctx);
    if (ctx.json) ctx.t.printJson({ error: { code: e.code, message: e.message, next: e.next, runId: ctx.runId, ...(e.line ? { line: e.line } : {}) } });
    ctx.t.error(`${e.message} ${ctx.t.grey(`${ctx.t.sym.dot} run ${ctx.runId}`)}`, e.next);
    return e.exit;
  } finally {
    process.off("SIGINT", onSigint);
  }
}

function fileDirOf(ctx, flags) {
  const appDir = typeof flags.app === "string" && flags.app.trim() ? flags.app.trim() : null;
  if (!appDir) return { appDir: null, fileDir: ctx.cwd };
  const fileDir = path.resolve(ctx.cwd, appDir);
  const rel = path.relative(ctx.cwd, fileDir);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new CliError({ message: `--app must be inside ${ctx.cwd}`, next: "letter init --app apps/web" });
  }
  return { appDir, fileDir };
}

function rel(ctx, p) {
  return path.relative(ctx.cwd, p).replace(/\\/g, "/") || ".";
}

/**
 * The gap, counted by question so every check reads on one scale ("1 of 4" quick, "2 of 12" full, weekly the same
 * 12): a question counts as cited when any assistant cites the site, and for the rival when any cites the rival.
 * Falls back to the server's summary when there are no answers to count.
 */
export function gapCounts({ summary, answers = [], engines = [] }) {
  if (!summary) return null;
  const rivalDomain = summary.rival?.domain ?? null;
  if (!answers.length) {
    return { cited: Number(summary.cited ?? 0), of: Number(summary.asked ?? summary.checked ?? 0), checked: Number(summary.checked ?? 0), partial: summary.checked < summary.asked, rival: summary.rival ? { name: summary.rival.name, cited: Number(summary.rival.cited ?? 0) } : null };
  }
  // The server's summary counts questions (contract: a question is cited when any engine cites it).
  const perQuestion = Math.max(1, engines.length || 3);
  const of = Number(summary.asked) || new Set(answers.map((a) => a.questionId)).size;
  const byQ = new Map();
  for (const a of answers) {
    const q = byQ.get(a.questionId) ?? { n: 0, cited: false, rival: false };
    q.n++;
    if (a.cited) q.cited = true;
    if (rivalDomain && (a.citedInstead || []).includes(rivalDomain)) q.rival = true;
    byQ.set(a.questionId, q);
  }
  const qs = [...byQ.values()];
  const checked = qs.length;
  return {
    cited: qs.filter((q) => q.cited).length,
    of,
    checked,
    partial: checked < of || answers.length < of * perQuestion,
    rival: summary.rival?.name ? { name: summary.rival.name, cited: qs.filter((q) => q.rival).length } : null,
  };
}

function gapLine(ctx, check) {
  const { t } = ctx;
  const g = gapCounts(check);
  if (!g) return null;
  const head = g.partial ? `Cited on ${g.cited} of ${g.checked} checked` : `Cited on ${g.cited} of ${g.of}`;
  const rival = g.rival ? `${g.rival.name} cited on ${g.rival.cited}` : null;
  const behind = rival && g.rival.cited > g.cited;
  return `${behind || g.cited === 0 ? t.bad(head) : t.ok(head)}${rival ? `  ${t.grey(t.sym.dot)}  ${rival}` : ""}`;
}

// ---------------------------------------------------------------------------------------------------------------
// init

export async function runInitDoor(cwd, positional, flags, io, deps) {
  const ctx = await makeCtx(cwd, flags, io, deps);
  return guarded(ctx, () => initFlow(ctx, positional, flags));
}

async function initFlow(ctx, positional, flags) {
  const { t } = ctx;
  if (flags.focus !== undefined && !FOCUS_IDS.includes(String(flags.focus))) {
    throw new CliError({ message: `--focus must be one of ${FOCUS_IDS.join(", ")}`, next: "letter init --focus found" });
  }
  const { appDir, fileDir } = fileDirOf(ctx, flags);
  ctx.appDir = appDir;
  const existing = await readFileAt(fileDir);
  const urlArg = positional.find((p) => /^https?:\/\//i.test(p)) || (typeof flags.url === "string" ? flags.url : null);

  // An agent or a script can't answer the menu: say what to ask, before printing anything else.
  let focus = flags.focus ?? null;
  const fileFocus = existing?.file.focus ?? null;
  ctx.focus = focus || fileFocus;
  if (!focus && !fileFocus && !ctx.interactive) {
    if (ctx.ci) {
      focus = "found";
      ctx.focus = focus;
    } else {
      return needs(ctx, { needs: "focus", question: FOCUS_QUESTION, choices: FOCUS_IDS.map((id, i) => ({ id, label: FOCUS_CHOICES[i], flag: `--focus ${id}` })) });
    }
  }

  // The site: from the repo when we're in one, else the URL given.
  const reading = startReading(ctx, { appDir, urlArg: urlArg || existing?.file.site || null });
  // A person sees the first line at once; only a script waits for the URL before anything is printed.
  let located = ctx.interactive ? null : await reading.located;
  if (located && !located.url && !(existing?.file.project && !flags.force)) {
    return needs(ctx, {
      needs: "url",
      question: "Production URL?",
      choices: [],
      ...(located.previews.length ? { found: located.previews.map((p) => p.url) } : {}),
      hint: initUrlHint(ctx.focus, appDir),
      ifNone: START_URL,
    });
  }

  const firstRun = !ctx.state.shown?.sends && !ctx.shownNow.has("sends");
  if (!ctx.opened) {
    ctx.opened = true;
    await opening(t, `${t.bold("Letter")} ${cliVersion()}`, firstRun && !flags.quiet ? TRUST.sends : existing ? FILE_NAME : "");
    if (firstRun && !flags.quiet) ctx.shownNow.add("sends");
  }
  if (ctx.ci && !flags.focus && !fileFocus) t.line(`CI: starting with ${focusLabel("found")} (pass --focus to change)`);

  if (!focus && !fileFocus) focus = FOCUS_IDS[await select(t, FOCUS_QUESTION, FOCUS_CHOICES)];
  focus = focus || fileFocus;
  ctx.focus = focus;
  located = located ?? (await reading.located);
  ctx.result.focus = focus;

  // A teammate's file: the team's result, not a new anonymous check.
  if (existing?.file.project && !flags.force) return teamPath(ctx, existing, { fileDir });

  let siteUrl = located.url;
  if (!siteUrl) {
    if (located.previews.length) t.line(t.grey(`Found ${located.previews.map((p) => new URL(p.url).host).join(", ")}: a preview, not the live site`));
    siteUrl = await askUrl(t, { hint: "(Enter if there is none yet) " });
    if (!siteUrl) {
      t.line("No website yet. Letter can build you one.");
      t.next(`open ${START_URL}`);
      return EXIT.ok;
    }
  }

  const site = await reading.pages(siteUrl);
  const host = new URL(siteUrl).host.replace(/^www\./, "");
  ctx.result.site = { url: siteUrl, host, framework: site.framework?.id ?? null, pages: site.pages?.length ?? null };
  if (site.framework) {
    const pagesNote = site.pages ? `${site.pages.length} page${site.pages.length === 1 ? "" : "s"}` : "pages read from the live site";
    t.done(`${host} ${t.grey(t.sym.dot)} ${site.framework.label} ${t.grey(t.sym.dot)} ${pagesNote}`);
  }

  // Safe to re-run: the file is read, the last gap shown, nothing overwritten. --force re-runs the check only.
  if (existing && !flags.force) return rerunPath(ctx, existing, { fileDir, focus, siteUrl });

  const payload = {
    url: siteUrl,
    focus,
    ...(site.repoPayload ? { repo: site.repoPayload } : {}),
    machine: machineName(),
  };
  const nextFile = existing ? existing.file : newFile({ site: siteUrl, focus });
  const writesConfig = focus === "agents" && !(await exists(path.join(ctx.cwd, "letter.config.mjs")));

  if (flags["dry-run"]) return dryRun(ctx, { payload, existing, nextFile, fileDir, writesConfig });

  let check = null;
  if (!flags["no-check"]) {
    trust(ctx, "free");
    check = await quickCheck(ctx, payload);
    if (check.off) {
      t.line("The check is paused right now. This is the reading only.");
      t.next("letter init --force later");
      return EXIT.ok;
    }
    if (check.needsUrl) {
      if (!ctx.interactive) return needs(ctx, { needs: "url", question: "Production URL?", choices: [], hint: initUrlHint(focus, appDir), ifNone: START_URL });
      const retryUrl = await askUrl(t);
      if (!retryUrl) throw new CliError({ message: "No production URL given", next: initUrlHint(focus, appDir) });
      return initFlow(ctx, [retryUrl], { ...flags, focus });
    }
  }

  // The file: the check's questions, the person's choice. An existing file is never overwritten (--force).
  let file = existing ? { ...existing.file } : newFile({ site: siteUrl, focus });
  if (!existing && check?.file) {
    file = { ...newFile({ site: siteUrl, focus }), ...check.file, $schema: SCHEMA_URL, version: 1, site: siteUrl, focus };
    delete file.project;
  } else if (!existing && check?.questions?.length) {
    file.questions = check.questions.map((q) => ({ id: q.id, text: q.text }));
  }
  if (existing && flags.focus && flags.focus !== existing.file.focus) file.focus = flags.focus;

  const writes = [];
  const fileText = serializeFile(file);
  if (!existing || fileText !== existing.text) writes.push({ path: path.join(fileDir, FILE_NAME), text: fileText, label: FILE_NAME });
  if (check) writes.push({ path: path.join(fileDir, RESULTS_REL), text: `${JSON.stringify(resultsRecord(check, siteUrl), null, 2)}\n`, hidden: true });
  const gitignore = await gitignoreChange(ctx.cwd);
  if (gitignore) writes.push({ ...gitignore, hidden: true });

  for (const w of writes) await writeAtomic(w.path, w.text);
  ctx.interruptMessage = `Stopped. Kept ${rel(ctx, path.join(fileDir, FILE_NAME))}`;
  if (writesConfig) await ctx.deps.legacyInit(ctx.cwd, [], { url: siteUrl, ...(appDir ? { app: appDir } : {}) }, { ...ctx.io, quietNext: true, log: (s) => t.line(s) });
  if (writes.some((w) => !w.hidden)) {
    const counts = [plural(file.questions.length, "question"), plural(file.competitors.length, "competitor"), plural(file.experiments.length, "experiment")].join(` ${t.sym.dot} `);
    t.done(`Wrote ${rel(ctx, path.join(fileDir, FILE_NAME))}  ${t.grey(counts)}`);
  } else {
    t.done(`Kept ${rel(ctx, path.join(fileDir, FILE_NAME))}`);
  }
  ctx.result.file = rel(ctx, path.join(fileDir, FILE_NAME));
  ctx.result.written = writes.map((w) => rel(ctx, w.path));
  trust(ctx, "telemetry");

  return loginStep(ctx, { fileDir, siteUrl, focus, claim: check?.claimToken ?? null });
}

/**
 * "Production URL?" until it's a web address or empty (no site yet). A typo like `acme` is asked again, with why,
 * rather than read as "no website".
 */
async function askUrl(t, { hint = "" } = {}) {
  for (;;) {
    const answer = await ask(t, "Production URL?", { hint });
    if (!answer) return null;
    const url = originOf(answer);
    if (url) return url;
    t.line(t.bad(`${answer.slice(0, 60)} isn't a web address, like acme.com`));
  }
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

async function exists(p) {
  return stat(p).then(
    () => true,
    () => false,
  );
}

async function gitignoreChange(cwd) {
  const p = path.join(cwd, ".gitignore");
  const current = await readText(p);
  if (current === null && !(await insideGitRepo(cwd))) return null;
  const next = gitignoreWithLetter(current ?? "");
  return next === null ? null : { path: p, text: next, label: ".gitignore (.letter/)" };
}

async function insideGitRepo(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (await exists(path.join(d, ".git"))) return true;
    if (path.dirname(d) === d) return false;
  }
}

/**
 * Starts reading the site in the background: `located` (the URL, fast: config files only) and `pages(url)` (the
 * repo's pages, at most 5 s; past that the server reads the live site instead).
 */
function startReading(ctx, { appDir, urlArg }) {
  const { deps } = ctx;
  const detection = deps.detectRepoStructure(ctx.cwd, appDir ? { appDir } : {}).catch(() => null);
  const located = (async () => {
    const detected = await detection;
    if (urlArg) {
      const url = originOf(urlArg);
      if (url && isPreviewUrl(url)) return { url: null, from: "flag", previews: [{ url, from: "flag" }], detected };
      return { url, from: "flag", previews: [], detected };
    }
    if (!detected?.primary) return { url: null, from: null, previews: [], detected };
    const { production, previews } = await productionUrlCandidates(ctx.cwd, detected.primary.appRoot, deps.inferRepoSiteUrl);
    return { url: production[0]?.url ?? null, from: production[0]?.from ?? null, previews, detected };
  })();
  const pages = async (siteUrl) => {
    const { detected } = await located;
    if (!detected?.primary) return { framework: null, pages: null, repoPayload: null };
    const framework = await frameworkLabel(ctx.cwd, detected.primary.appRoot, detected.primary.framework);
    const docs = await withTimeout(
      deps.extractRepoSources({ rootDir: ctx.cwd, siteUrl, contentDirs: detected.contentDirs }).catch(() => null),
      ctx.io.readTimeoutMs ?? 5_000,
    );
    if (!docs) return { framework, pages: null, repoPayload: { framework: framework.id, pages: [] } };
    const list = docs
      .filter((d) => d.owner === "generated" && !/^https?:/i.test(d.sourceRef))
      .slice(0, 300)
      .map((d) => ({ path: d.sourceRef, url: d.route, title: d.title || null }));
    return { framework, pages: list, repoPayload: { framework: framework.id, pages: list } };
  };
  return { located, pages };
}

async function dryRun(ctx, { payload, existing, nextFile, fileDir, writesConfig }) {
  const { t } = ctx;
  ctx.skipState = true;
  t.say(`Would send ${t.bold(`POST ${ctx.apiUrl}/api/visibility/quick-check`)}:`);
  t.say(JSON.stringify(payload, null, 2));
  const target = rel(ctx, path.join(fileDir, FILE_NAME));
  const after = serializeFile(nextFile);
  t.say("");
  t.say(existing ? `Would keep ${target}:` : `Would write ${target} (questions, competitors and experiments come from the check):`);
  for (const l of lineDiff(existing?.text ?? "", after)) {
    t.say(l.startsWith("+") ? t.ok(l) : l.startsWith("-") ? t.bad(l) : t.grey(l));
  }
  const gitignore = await gitignoreChange(ctx.cwd);
  if (gitignore) t.say(t.ok("+ .letter/   (.gitignore)"));
  if (writesConfig) t.say(t.ok("+ letter.config.mjs"));
  ctx.result.dryRun = { request: { method: "POST", path: "/api/visibility/quick-check", body: payload }, file: after };
  if (ctx.json) ctx.t.printJson(ctx.result);
  t.say("Nothing written.");
  return EXIT.ok;
}

function resultsRecord(check, siteUrl) {
  return {
    kind: check.kind || "quick",
    runId: check.runId,
    site: siteUrl,
    status: check.status,
    checkedAt: new Date().toISOString(),
    engines: check.engines,
    questions: check.questions,
    answers: check.answers,
    summary: check.summary,
    expiresAt: check.expiresAt ?? null,
  };
}

function quickCheckPath(runId, focus) {
  return `/api/visibility/quick-check/${encodeURIComponent(runId)}${focus ? `?focus=${encodeURIComponent(focus)}` : ""}`;
}

/** POST quick-check, then poll each second for 45 s at most, drawing the meter as answers land. */
async function quickCheck(ctx, payload) {
  const { t } = ctx;
  let start;
  try {
    start = (await apiCall(ctx, "POST", "/api/visibility/quick-check", { body: payload })).data;
  } catch (err) {
    if (err instanceof CliError && err.code === "check_off") return { off: true };
    if (err instanceof CliError && err.code === "needs_production_url") return { needsUrl: true };
    throw err;
  }
  if (start.runId) ctx.runId = start.runId;
  const host = start.site?.host || new URL(payload.url).host;
  if (start.claimToken) {
    // Kept in ~/.letter (0600), never in a link: logging in from this machine claims the result.
    ctx.state.claims = { ...(ctx.state.claims || {}), [host.replace(/^www\./, "")]: { token: start.claimToken, runId: start.runId, at: new Date().toISOString() } };
    await saveState(ctx);
  }
  if (!payload.repo && start.site?.pages) t.done(`${host} ${t.grey(t.sym.dot)} ${plural(Number(start.site.pages), "page")}`);
  const questions = Array.isArray(start.questions) ? start.questions : [];
  return pollCheck(ctx, {
    kind: "quick",
    runId: start.runId,
    claimToken: start.claimToken,
    questions,
    initialStatus: start.status,
    // Quick checks of one site are shared and cached: the focus makes the file's experiment this person's.
    path: quickCheckPath(start.runId, payload.focus),
    headers: start.claimToken ? { "x-letter-claim": start.claimToken } : {},
    limitMs: ctx.io.quickCheckMs ?? QUICK_CHECK_MS,
    perEngine: 4,
    intervalMs: ctx.io.pollMs ?? 1_000,
  });
}

async function pollCheck(ctx, { kind, runId, claimToken, questions, path: pollPath, headers, limitMs, perEngine, intervalMs, auth = false }) {
  const { t } = ctx;
  const startedAt = Date.now();
  let last = null;
  let failures = 0;
  let meter = null;
  const ensureMeter = (engines) => {
    if (meter) return;
    meter = createMeter(t, { engines, perEngine, questionIds: questions.map((q) => q.id) });
    meter.start();
  };
  ensureMeter(["chatgpt", "claude", "perplexity"]);
  for (;;) {
    try {
      const { data } = await apiCall(ctx, "GET", pollPath, { headers, auth, timeoutMs: 15_000 });
      failures = 0;
      last = data;
      meter.update(Array.isArray(data.answers) ? data.answers : []);
      if (data.status && data.status !== "running") break;
    } catch (err) {
      if (err instanceof CliError && (err.exit === EXIT.limit || err.code === "unauthorized")) {
        meter.stop();
        throw err;
      }
      failures++;
      if (failures >= 3) break;
    }
    if (Date.now() - startedAt + intervalMs > limitMs) break;
    await ctx.sleep(intervalMs);
  }
  meter.stop();
  const summary = last?.summary ?? null;
  const status = last?.status ?? "running";
  const timedOut = status === "running";
  if (!summary || (summary.checked === 0 && status !== "done")) {
    // The headline never disappears: the check carries on server-side.
    t.say(t.bad("Check still running"));
    t.next(kind === "quick" ? "letter status" : "letter status --wait");
  } else {
    const view = { summary, answers: last?.answers ?? [], engines: last?.engines ?? [] };
    if (timedOut) t.line(t.grey(`Stopped waiting at ${Math.round(limitMs / 1000)} s ${t.sym.dot} ${summary.checked} of ${summary.asked} questions in`));
    t.say(gapLine(ctx, view));
    ctx.result.gap = gapCounts(view);
  }
  ctx.result.check = { kind, runId, status, summary };
  return {
    kind,
    runId,
    claimToken,
    status,
    engines: last?.engines ?? [],
    answers: last?.answers ?? [],
    summary,
    questions,
    file: last?.file ?? null,
    expiresAt: last?.expiresAt ?? null,
  };
}

async function rerunPath(ctx, existing, { fileDir, focus, siteUrl }) {
  const { t } = ctx;
  const results = await readResults(fileDir);
  if (results?.summary) {
    t.line(t.grey(`Last check ${String(results.checkedAt || "").slice(0, 10)}`));
    t.say(gapLine(ctx, results));
  }
  let file = existing.file;
  if (ctx.flags.focus && ctx.flags.focus !== existing.file.focus) {
    file = { ...existing.file, focus: ctx.flags.focus };
    await writeAtomic(existing.path, serializeFile(file));
    t.done(`Focus set to ${focusLabel(ctx.flags.focus)} in ${rel(ctx, existing.path)}`);
  } else {
    t.done(`Kept ${rel(ctx, existing.path)} ${t.grey("(--force checks again)")}`);
  }
  ctx.result.file = rel(ctx, existing.path);
  ctx.interruptMessage = `Stopped. Kept ${rel(ctx, existing.path)}`;
  ctx.result.check = results?.summary ? { kind: results.kind, runId: results.runId, status: results.status, summary: results.summary } : null;
  const claim = ctx.state.claims?.[new URL(siteUrl).host.replace(/^www\./, "")]?.token ?? null;
  return loginStep(ctx, { fileDir, siteUrl, focus, claim });
}

async function teamPath(ctx, existing, { fileDir }) {
  const { t } = ctx;
  const { project, site } = existing.file;
  const host = new URL(site).host.replace(/^www\./, "");
  ctx.result.project = project;
  if (!ctx.token) {
    const results = await readResults(fileDir);
    if (results?.summary) t.say(gapLine(ctx, results));
    t.line(`${host} is set up for a team. Log in to see its last result.`);
    ctx.result.next = ctx.interactive ? "letter login" : "letter login --no-wait";
    if (ctx.json) t.printJson(ctx.result);
    t.next(ctx.result.next);
    return EXIT.ok;
  }
  const view = await showProject(ctx, project);
  if (!ctx.flags["no-check"] && (view.nextStep === "run_full_check" || view.nextStep === "start_experiment")) {
    return afterLogin(ctx, { fileDir, project, site, view });
  }
  return finishWithNext(ctx, view);
}

async function showProject(ctx, project) {
  const { t } = ctx;
  const { data: view } = await apiCall(ctx, "GET", `/api/visibility?project=${encodeURIComponent(project)}`);
  const latest = view.latest;
  if (latest) {
    const steady = latest.stable === false ? `  ${t.grey(`${t.sym.dot}  checking again Monday`)}` : "";
    t.say(`${gapLine(ctx, { summary: { ...latest, checked: latest.asked } })}${steady}`);
  } else {
    t.line(t.grey("No full check yet"));
  }
  for (const e of view.experiments || []) {
    const stage = { proposed: "Proposed", pr_open: e.pr ? `PR #${e.pr.number}` : "PR open", merging: "Merging", live: "Live", closed: "Closed" }[e.state] || e.state;
    const tone = e.state === "live" ? t.ok : e.state === "closed" ? t.grey : (s) => t.fg("warn", s);
    t.line(`  ${e.title}  ${tone(stage)}${e.pr?.url ? `  ${t.grey(e.pr.url)}` : ""}`);
  }
  ctx.result.latest = latest ?? null;
  ctx.result.experiments = view.experiments ?? [];
  ctx.result.nextStep = view.nextStep ?? null;
  return view;
}

function nextFor(view) {
  switch (view.nextStep) {
    case "run_full_check":
      return "letter init (runs the full check)";
    case "start_experiment":
      return (view.experiments || []).some((e) => e.pr || e.state === "live")
        ? "letter init (opens the next pull request)"
        : "letter init (opens the first pull request)";
    case "merge_pr": {
      const pr = (view.experiments || []).find((e) => e.pr && (e.state === "pr_open" || e.state === "merging"))?.pr;
      // The PR's link is on its line just above.
      return pr ? `merge PR #${pr.number}` : "merge the open pull request";
    }
    default:
      return null;
  }
}

function weekday(iso) {
  const d = new Date(iso || "");
  return Number.isNaN(d.getTime()) ? "Monday" : d.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
}

function finishWithNext(ctx, view) {
  const next = nextFor(view);
  ctx.result.next = next ?? `next check ${weekday(view.next?.checkAt)}`;
  if (ctx.json) ctx.t.printJson(ctx.result);
  if (next) ctx.t.next(next);
  else ctx.t.say(ctx.t.grey(`Next check ${weekday(view.next?.checkAt)}`));
  return EXIT.ok;
}

/** Step 6: logging in unlocks the full check, the first pull request and the weekly check. */
async function loginStep(ctx, { fileDir, siteUrl, focus, claim }) {
  const { t, flags } = ctx;
  const host = new URL(siteUrl).host.replace(/^www\./, "");
  const project = ctx.state.projects?.[host] ?? null;
  if (ctx.token && project) return afterLogin(ctx, { fileDir, project, site: siteUrl });
  if (flags["no-wait"] || (!ctx.interactive && flags.yes)) {
    return loginFlow(ctx, { noWait: true, claim, focus, fileDir, siteUrl });
  }
  if (!ctx.interactive) {
    ctx.result.next = "letter login --no-wait";
    if (ctx.json) t.printJson(ctx.result);
    t.next("letter login --no-wait, then letter status --wait");
    return EXIT.ok;
  }
  // Sign-in and the full check only: pushing the pull request has its own question, right before the push.
  const asked = (await readFileAt(fileDir).catch(() => null))?.file.questions?.length || 12;
  const yes = flags.yes || (await confirm(t, `Sign in to check all ${asked} questions?`));
  if (!yes) {
    t.next("letter login");
    return EXIT.ok;
  }
  return loginFlow(ctx, { noWait: false, claim, focus, fileDir, siteUrl });
}

// ---------------------------------------------------------------------------------------------------------------
// login

function loginScope(ctx) {
  return (typeof ctx.flags.scope === "string" && ctx.flags.scope.trim()) || ctx.env.LETTER_OAUTH_SCOPE?.trim() || ctx.deps.DEFAULT_OAUTH_SCOPE;
}

function clientIdOf(ctx) {
  return String(ctx.flags["client-id"] || ctx.env.LETTER_OAUTH_CLIENT_ID || ctx.deps.DEFAULT_OAUTH_CLIENT_ID);
}

async function oauthPost(ctx, endpoint, params) {
  let res;
  try {
    res = await ctx.fetchImpl(endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", "x-letter-client": `letter-cli/${cliVersion()}` },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return { ok: false, status: 0, json: null, offline: true };
  }
  const json = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, json };
}

/**
 * The device flow with the onboarding's extras (claim_token, focus, machine, project). With noWait it prints the
 * link and the code, keeps the pending code in ~/.letter (0600) and returns; `letter status --wait` picks it up.
 */
async function loginFlow(ctx, { noWait, claim, focus, fileDir, siteUrl, method = "device", deadline = null }) {
  const { t, deps } = ctx;
  ctx.interruptMessage = "Stopped. Result kept 7 days.";
  const clientId = clientIdOf(ctx);
  const scope = loginScope(ctx);
  const existing = fileDir ? await readFileAt(fileDir).catch(() => null) : null;
  if (method === "browser") {
    const tokenJson = await deps.runOAuthPkceLogin({ apiUrl: ctx.apiUrl, clientId, scope, flags: ctx.flags, ioOptions: ctx.io });
    return signedIn(ctx, tokenJson, { clientId, fileDir, siteUrl, deadline });
  }
  const metadata = await deps.discoverOAuthMetadata(ctx.apiUrl, ctx.fetchImpl);
  const params = { client_id: clientId };
  if (scope) params.scope = scope;
  if (claim) params.claim_token = claim;
  if (focus) params.focus = focus;
  params.machine = machineName();
  if (existing?.file.project) params.project = existing.file.project;
  const startRes = await oauthPost(ctx, metadata.device_authorization_endpoint, params);
  if (startRes.offline) throw new CliError({ code: "offline", message: `Can't reach ${new URL(ctx.apiUrl).host}`, next: "check your connection, then letter login", exit: EXIT.offline });
  const start = startRes.json;
  if (!startRes.ok || !start?.device_code) {
    throw new CliError({ message: `Login didn't start: ${start?.error_description || start?.error || `HTTP ${startRes.status}`}`, next: "letter login" });
  }
  const link = start.verification_uri_complete || start.verification_uri;
  const code = start.user_code || "";
  const pending = {
    apiUrl: ctx.apiUrl,
    clientId,
    deviceCode: start.device_code,
    userCode: code,
    link,
    interval: Number(start.interval ?? 2),
    expiresAt: new Date(Date.now() + Math.max(1, Number(start.expires_in ?? 600)) * 1000).toISOString(),
    cwd: ctx.cwd,
    fileDir: fileDir ?? null,
    siteUrl: siteUrl ?? null,
  };
  if (noWait) {
    ctx.state.pendingLogin = pending;
    await saveState(ctx);
    t.say(`Code ${t.bold(code)}`);
    t.say(link);
    ctx.result.login = { code, link, expiresAt: pending.expiresAt };
    ctx.result.next = "letter status --wait";
    if (ctx.json) t.printJson(ctx.result);
    t.next("letter status --wait (after you confirm in the browser)");
    return EXIT.ok;
  }
  const canOpen = ctx.interactive && ctx.io.openBrowser !== false;
  // The link carries the code; the code is shown to match it against the browser's.
  if (canOpen) {
    t.say(`  Code ${t.bold(code)} ${t.grey(`${t.sym.dot} Enter opens the browser`)}`);
    t.line(`  ${t.grey(link)}`);
  } else {
    t.say(`Code ${t.bold(code)}`);
    t.say(`  ${link}`);
  }
  const opener = typeof ctx.io.openBrowser === "function" ? ctx.io.openBrowser : deps.openBrowserDefault;
  const stopKeys = canOpen
    ? onEnterKey(t.stdin, () => opener(link), () => {
        t.showCursor();
        t.say(`\n${ctx.interruptMessage}`);
        process.exit(EXIT.interrupted);
      })
    : () => {};
  const waiting = createSpinner(t);
  if (ctx.interactive) {
    const expires = Date.parse(pending.expiresAt);
    waiting.set(() => `${t.grey(`Waiting for the browser ${t.sym.dot}`)} ${clock(expires - Date.now())} ${t.grey("left")}`, { plain: false });
  }
  let tokenJson;
  try {
    tokenJson = await pollDevice(ctx, { metadata, pending, deadline });
  } finally {
    // Stop listening for Enter before anything after sign-in asks a question.
    waiting.stop();
    stopKeys();
  }
  if (!tokenJson) {
    // Out of time: keep the pending code so `letter status --wait` can finish it.
    ctx.state.pendingLogin = pending;
    await saveState(ctx);
    return needs(ctx, { needs: "login", question: `Confirm ${code} in your browser`, choices: [], link, next: "letter status --wait" });
  }
  return signedIn(ctx, tokenJson, { clientId, fileDir, siteUrl, deadline });
}

/** "4:59" */
function clock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Polls the token endpoint every `interval` seconds (2) until approved, denied, expired or past `deadline`. */
async function pollDevice(ctx, { metadata, pending, deadline }) {
  let intervalMs = typeof ctx.io.pollIntervalMs === "number" ? ctx.io.pollIntervalMs : Math.max(1000, pending.interval * 1000);
  const slowDownStepMs = typeof ctx.io.slowDownStepMs === "number" ? ctx.io.slowDownStepMs : 5000;
  const expires = Date.parse(pending.expiresAt);
  const until = Math.min(expires, deadline ?? Number.POSITIVE_INFINITY);
  while (Date.now() < until) {
    await ctx.sleep(Math.min(intervalMs, Math.max(0, until - Date.now())));
    const r = await oauthPost(ctx, metadata.token_endpoint, { grant_type: DEVICE_GRANT_TYPE, client_id: pending.clientId, device_code: pending.deviceCode });
    if (r.offline) continue;
    if (r.ok && r.json?.access_token) return r.json;
    const err = r.json?.error;
    if (err === "authorization_pending") continue;
    if (err === "slow_down") {
      intervalMs += slowDownStepMs;
      continue;
    }
    ctx.state.pendingLogin = null;
    if (err === "access_denied") throw new CliError({ code: "denied", message: "Login was denied in the browser", next: "letter login" });
    if (err === "expired_token") throw new CliError({ code: "expired", message: "The login code expired", next: "letter login" });
    throw new CliError({ message: `Login failed: ${r.json?.error_description || err || `HTTP ${r.status}`}`, next: "letter login" });
  }
  if (Date.now() >= expires) {
    ctx.state.pendingLogin = null;
    throw new CliError({ code: "expired", message: "The login code expired", next: "letter login" });
  }
  return null;
}

async function signedIn(ctx, tokenJson, { clientId, fileDir, siteUrl, deadline }) {
  const { t, deps } = ctx;
  await deps.writeSavedAuth({ apiUrl: ctx.apiUrl, oauth: deps.formatOAuthTokenRecord(tokenJson, clientId) }, ctx.io);
  ctx.token = tokenJson.access_token;
  ctx.state.pendingLogin = null;
  const who = tokenJson.email || tokenJson.user?.email || tokenJson.org?.name || null;
  t.done(who ? `Signed in as ${who}` : "Signed in");
  ctx.orgName = tokenJson.org?.name || null;
  ctx.result.signedIn = { email: tokenJson.email || tokenJson.user?.email || null, org: tokenJson.org ?? null, project: tokenJson.project ?? null };
  let host = null;
  if (siteUrl) host = new URL(siteUrl).host.replace(/^www\./, "");
  if (host) {
    const claims = { ...(ctx.state.claims || {}) };
    delete claims[host];
    ctx.state.claims = claims;
    if (tokenJson.project) ctx.state.projects = { ...(ctx.state.projects || {}), [host]: tokenJson.project };
  }
  await saveState(ctx);
  ctx.interruptMessage = fileDir ? `Stopped. Kept ${rel(ctx, path.join(fileDir, FILE_NAME))}` : "Stopped. Signed in";
  if (!fileDir || !(await readFileAt(fileDir).catch(() => null))) {
    if (ctx.json) t.printJson(ctx.result);
    return EXIT.ok;
  }
  return afterLogin(ctx, { fileDir, project: tokenJson.project ?? null, site: siteUrl, deadline });
}

/**
 * After login: the project goes into the file, the file is applied, the full check runs (12 × 3), then the first
 * experiment starts and lands as a branch and, with gh signed in, a pull request. Stops at `deadline` and says
 * what to run to carry on.
 */
async function afterLogin(ctx, { fileDir, project, site, deadline = null, view = null }) {
  const { t } = ctx;
  const loaded = await readFileAt(fileDir);
  if (!loaded) return EXIT.ok;
  let file = loaded.file;
  ctx.focus = ctx.focus || file.focus;
  const host = new URL(file.site).host.replace(/^www\./, "");
  project = file.project || project || ctx.state.projects?.[host] || null;
  if (!project) {
    throw new CliError({ message: `${host} isn't linked to a Letter project yet`, next: "letter login" });
  }
  if (!file.project) {
    file = { ...file, project };
    await writeAtomic(loaded.path, serializeFile(file));
    t.done(`Linked to ${ctx.orgName || project}`);
  }
  ctx.result.project = project;
  const timeLeft = () => (deadline ? deadline - Date.now() : Number.POSITIVE_INFINITY);

  const { data: applied } = await apiCall(ctx, "POST", "/api/visibility/file", { body: { file, dryRun: false } });
  const changes = Array.isArray(applied?.diff) ? applied.diff.length : 0;
  if (changes) t.line(t.grey(`Synced ${plural(changes, "change")} from ${FILE_NAME}`));

  view = view ?? (await apiCall(ctx, "GET", `/api/visibility?project=${encodeURIComponent(project)}`).then((r) => r.data).catch(() => null));
  if (!ctx.flags["no-check"] && (!view || view.nextStep === "run_full_check" || !view.latest)) {
    const { data: started } = await apiCall(ctx, "POST", "/api/visibility/check", { body: { project } });
    ctx.runId = started.runId || ctx.runId;
    const limitMs = Math.min(ctx.io.fullCheckMs ?? FULL_CHECK_MS, Math.max(0, timeLeft() - 15_000));
    const check = await pollCheck(ctx, {
      kind: "full",
      runId: started.runId,
      questions: file.questions,
      path: `/api/visibility/check/${encodeURIComponent(started.runId)}`,
      headers: {},
      auth: true,
      limitMs,
      perEngine: Math.max(1, file.questions.length || 12),
      intervalMs: ctx.io.pollMs ?? 1_000,
    });
    await writeAtomic(path.join(fileDir, RESULTS_REL), `${JSON.stringify(resultsRecord(check, file.site), null, 2)}\n`);
  }

  if (timeLeft() < 10_000) {
    ctx.result.next = "letter status --wait";
    if (ctx.json) t.printJson(ctx.result);
    t.next("letter status --wait");
    return EXIT.ok;
  }

  const fresh = await apiCall(ctx, "GET", `/api/visibility?project=${encodeURIComponent(project)}`).then((r) => r.data).catch(() => view);
  // One pull request at a time: a live one no longer holds the next (every file has the Agent Site after the first).
  const open = (fresh?.experiments || []).find((e) => e.state === "pr_open" || e.state === "merging");
  const expId = open ? null : (fresh?.experiments || []).find((e) => e.state === "proposed")?.id || file.experiments[0]?.id;
  if (expId) await startExperiment(ctx, { fileDir, project, expId, file, timeoutMs: Math.max(5_000, Math.min(120_000, timeLeft() - 5_000)) });
  else if (open?.pr) t.line(`  ${open.title}  ${t.grey(`PR #${open.pr.number}`)}`);

  ctx.result.next = `next check ${weekday(fresh?.next?.checkAt)}`;
  if (ctx.json) t.printJson(ctx.result);
  t.say(t.grey(`Next check ${weekday(fresh?.next?.checkAt)}`));
  return EXIT.ok;
}

function sh(cmd, args, cwd, { env, input, timeoutMs = 0, shell = false } = {}) {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, { cwd, env: env ?? process.env, maxBuffer: 10 * 1024 * 1024, windowsHide: true, timeout: timeoutMs, killSignal: "SIGKILL", shell }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === "number" ? err.code : 1) : 0,
        stdout: String(stdout),
        stderr: String(stderr),
        missing: err?.code === "ENOENT",
        timedOut: Boolean(err?.killed && timeoutMs),
      });
    });
    // Nothing here answers a prompt: a tool that waits on stdin gets end-of-file, not a hang.
    child.stdin?.end(input);
  });
}

/** Folders that are never the site's own files (the app's install-files.ts SKIP_DIRS). */
const SKIP_DIRS = /(^|\/)(node_modules|dist|build|out|\.next|\.vercel|\.netlify|vendor|coverage)\//;
const NOT_A_SITE = /(^|\/)(examples?|templates?|fixtures?|tests?|__tests__|e2e|storybook|\.storybook)(\/|$)/i;
const LAYOUT_FILES = new Set([
  "app/layout.tsx", "app/layout.jsx", "app/layout.js", "src/app/layout.tsx", "src/app/layout.jsx", "src/app/layout.js",
  "pages/_document.tsx", "pages/_document.jsx", "pages/_document.js", "src/pages/_document.tsx", "src/pages/_document.jsx", "src/pages/_document.js",
  "pages/_app.tsx", "pages/_app.jsx", "pages/_app.js", "src/pages/_app.tsx", "src/pages/_app.jsx", "src/pages/_app.js",
  "src/app.html", "index.html",
]);
const MIDDLEWARE_FILES = new Set(["middleware.ts", "middleware.js", "proxy.ts", "proxy.js", "src/middleware.ts", "src/middleware.js", "src/proxy.ts", "src/proxy.js"]);
const CONFIG_FILES =
  /^(next\.config\.(js|mjs|cjs|ts)|svelte\.config\.(js|ts)|astro\.config\.(js|mjs|ts)|vite\.config\.(js|mjs|ts)|vercel\.json|netlify\.toml|((public|static)\/)?_headers|(src\/)?hooks\.server\.(js|ts))$/;
/** What the server reads to place a change exactly (contract: ≤40 files, each ≤400,000 characters); ~200 KB in all. */
export const CONTENTS_MAX_FILES = 40;
export const CONTENTS_MAX_BYTES = 200 * 1024;
const CONTENT_MAX_CHARS = 400_000;
const REPO_FILES_MAX = 20_000;

/** The repo's whole file list (git's, so ignored files stay out), which the server uses to detect and avoid collisions. */
async function repoFileList(ctx, root) {
  const r = await sh("git", ["ls-files", "--cached", "--others", "--exclude-standard"], root, { env: ctx.env });
  if (r.code !== 0) return [];
  return [...new Set(r.stdout.split("\n").filter(Boolean))].slice(0, REPO_FILES_MAX);
}

/**
 * Pure: the files whose text goes with an experiment start, most telling first: layouts and documents, then
 * package.json, middleware, config, Astro layouts, then plain .html pages. Mirrors the app's filesToRead, for the
 * repo root and each package folder (a monorepo's apps/web/).
 */
export function layoutFilesToSend(paths) {
  const dirs = [
    "",
    ...new Set(
      paths
        .filter((p) => /(^|\/)package\.json$/.test(p) && p.includes("/") && !SKIP_DIRS.test(p) && !NOT_A_SITE.test(p))
        .map((p) => p.slice(0, p.lastIndexOf("/") + 1))
        .filter((d) => d.split("/").length <= 4),
    ),
  ].slice(0, 26);
  const rank = (rest) =>
    LAYOUT_FILES.has(rest) && rest !== "index.html" ? 0
    : rest === "package.json" ? 1
    : MIDDLEWARE_FILES.has(rest) ? 2
    : /^src\/layouts\/[^/]+\.astro$/.test(rest) ? 3
    : rest === "index.html" ? 4
    : CONFIG_FILES.test(rest) ? 5
    : -1;
  const picked = new Map();
  for (const p of paths) {
    if (SKIP_DIRS.test(p)) continue;
    for (const dir of dirs) {
      if (!p.startsWith(dir)) continue;
      const r = rank(p.slice(dir.length));
      if (r >= 0 && (!picked.has(p) || picked.get(p) > r)) picked.set(p, r);
    }
  }
  const html = paths.filter((p) => /\.html?$/i.test(p) && !SKIP_DIRS.test(p) && !picked.has(p));
  if (html.length <= CONTENTS_MAX_FILES) for (const p of html) picked.set(p, 6);
  return [...picked].sort((a, b) => a[1] - b[1] || a[0].split("/").length - b[0].split("/").length || a[0].localeCompare(b[0])).map(([p]) => p);
}

/** The text of the layout files, within the caps; a file that would pass the total is left out, not cut. */
async function repoContents(root, paths) {
  const contents = {};
  let bytes = 0;
  for (const p of layoutFilesToSend(paths)) {
    if (Object.keys(contents).length >= CONTENTS_MAX_FILES) break;
    const text = await readText(path.join(root, p));
    if (text === null || text.length > CONTENT_MAX_CHARS || text.includes("\u0000")) continue;
    const size = Buffer.byteLength(text);
    if (bytes + size > CONTENTS_MAX_BYTES) continue;
    contents[p] = text;
    bytes += size;
  }
  return contents;
}

/** `npx @letter-dev/letter build` (or legacy `@letterstory/letter`) and the like: our own commands, which can run here without npx. */
export function ownCommand(line) {
  const m = String(line).trim().match(/^(?:npx\s+(?:-y\s+)?(?:@letter-dev\/letter|@letterstory\/letter|letter)(?:@\S+)?|letter)\s+(build|deploy|install)(\s.*)?$/);
  return m ? { name: m[1], rest: (m[2] || "").trim() } : null;
}

/**
 * The folder the experiment's git work happens in: where `init` ran (the file's folder, or the repo root above an
 * --app folder). A login finished from another folder still writes into the repo the file is in.
 */
function repoDirFor(ctx, fileDir) {
  const from = ctx.repoDir ?? ctx.cwd;
  const r = path.relative(from, fileDir);
  return r.startsWith("..") || path.isAbsolute(r) ? fileDir : from;
}

async function startExperiment(ctx, { fileDir, project, expId, timeoutMs = 120_000 }) {
  const { t } = ctx;
  const root = repoDirFor(ctx, fileDir);
  const located = await ctx.deps.detectRepoStructure(root, {}).catch(() => null);
  const framework = located?.primary?.framework ?? null;
  const files = await repoFileList(ctx, root);
  const contents = await repoContents(root, files);
  const sent = Object.keys(contents).length;
  const repo = { framework, files, ...(sent ? { contents } : {}) };
  t.line(`  ${t.grey(`Sending the file list${sent ? ` and ${plural(sent, "layout file")}` : ""}`)}`);
  const step = createSpinner(t);
  let change;
  try {
    step.set("Writing the change");
    ({ data: change } = await apiCall(ctx, "POST", `/api/visibility/experiments/${encodeURIComponent(expId)}/start`, {
      body: { ...(project ? { project } : {}), repo },
      timeoutMs,
    }));
  } finally {
    step.stop();
  }
  const changed = Array.isArray(change.files) ? change.files : [];
  const commands = Array.isArray(change.commands) ? change.commands.filter((c) => typeof c === "string" && c.trim()) : [];
  const prompt = typeof change.prompt === "string" && change.prompt.trim() ? change.prompt : null;
  ctx.result.experiment = { id: expId, kind: change.kind, branch: change.branch, title: change.title, body: change.body, files: changed, commands, prompt };

  if (changed.length === 0) return experimentWithoutFiles(ctx, { change, commands, prompt, fileDir });
  if (ctx.json) {
    // An agent applies the files and opens the PR with its own tools.
    t.line(`${change.title}: ${plural(changed.length, "file")} for branch ${change.branch}`);
    return;
  }
  const pr = await applyChange(ctx, { change, fileDir, root });
  if (pr) {
    const body = { ...(project ? { project } : {}), pr, state: "pr_open" };
    await apiCall(ctx, "PATCH", `/api/visibility/experiments/${encodeURIComponent(expId)}`, { body }).catch((e) =>
      t.line(t.grey(`Couldn't record PR #${pr.number} on Letter: ${e?.message || e}`)),
    );
    ctx.result.experiment.pr = pr;
  }
}

/**
 * An experiment that comes back as commands (the Agent Site) or as a prompt (a script it couldn't place): no pull
 * request from here. Our own commands run on Enter in a terminal; anything else is printed to run or to paste.
 */
async function experimentWithoutFiles(ctx, { change, commands, prompt, fileDir }) {
  const { t } = ctx;
  const title = change.title || "First experiment";
  if (ctx.json) {
    // The JSON result lists the commands and the prompt; the agent runs or follows them.
    t.line(`${title}: ${commands.length ? `run ${commands.join(", then ")}` : prompt ? "follow the prompt in the JSON" : "started"}`);
    return;
  }
  if (!commands.length && !prompt) {
    t.line(`  ${title} ${t.grey("started")}`);
    return;
  }
  if (commands.length) {
    t.say(`${title}. ${t.grey("Run these from the repo root:")}`);
    for (const c of commands) t.say(`  ${t.grey("$")} ${c}`);
    const own = commands.map(ownCommand);
    const runner = ctx.io.runOwnCommand ?? ctx.deps.runOwnCommand;
    if (own.every(Boolean) && runner && ctx.interactive && (await confirm(t, "Run them now?"))) {
      for (const [i, cmd] of own.entries()) {
        const code = await Promise.resolve(runner(repoDirFor(ctx, fileDir), cmd.name, cmd.rest, ctx.io)).then(
          (c) => (typeof c === "number" ? c : 0),
          (err) => {
            t.error(`letter ${cmd.name} stopped: ${String(err?.message || err).split("\n")[0]}`);
            return 1;
          },
        );
        if (code !== 0) {
          ctx.result.experiment.ran = commands.slice(0, i);
          t.next(commands.slice(i).join(", then "));
          return;
        }
      }
      ctx.result.experiment.ran = commands;
      t.done(title);
      return;
    }
    t.next(commands[0]);
    return;
  }
  t.say(`${title}. ${t.grey("Paste this into your coding agent:")}`);
  t.say("");
  t.say(prompt.trimEnd());
  t.say("");
}

/** Each of the repo's own checks gets this long before it counts as not finished. */
export const CHECK_TIMEOUT_MS = 120_000;

/** The package manager the repo uses, from its lockfile (looked for from the package folder up to the repo root). */
async function packageManager(dir, root) {
  for (let d = dir; ; d = path.dirname(d)) {
    if (await exists(path.join(d, "pnpm-lock.yaml"))) return "pnpm";
    if (await exists(path.join(d, "yarn.lock"))) return "yarn";
    if ((await exists(path.join(d, "bun.lockb"))) || (await exists(path.join(d, "bun.lock")))) return "bun";
    if (await exists(path.join(d, "package-lock.json"))) return "npm";
    if (path.relative(root, d) === "" || path.dirname(d) === d) return "npm";
  }
}

/** The folder of the package the changed files belong to: the nearest package.json above the first one. */
async function packageDirFor(root, paths) {
  for (let d = path.dirname(path.resolve(root, paths[0] || ".")); ; d = path.dirname(d)) {
    if (path.relative(root, d).startsWith("..")) return null;
    if (await exists(path.join(d, "package.json"))) return d;
    if (path.relative(root, d) === "" || path.dirname(d) === d) return null;
  }
}

/**
 * The repo's own checks, where they are present and cheap: its formatter on the changed files (Biome or Prettier,
 * when configured and installed), then its `lint` and `typecheck` scripts. A missing tool is skipped, never a
 * failure. Returns what ran and what didn't pass, for one line here and a line in the pull request.
 */
export async function runRepoChecks(ctx, paths, { onStart, root = ctx.cwd } = {}) {
  const env = { ...(ctx.env ?? process.env), npm_config_update_notifier: "false", NO_UPDATE_NOTIFIER: "1", FORCE_COLOR: "0" };
  const timeoutMs = ctx.io.checkTimeoutMs ?? CHECK_TIMEOUT_MS;
  const win = (ctx.io.platform || process.platform) === "win32";
  const results = [];
  const dir = (await packageDirFor(root, paths)) ?? root;
  const pkgText = (await readText(path.join(dir, "package.json"))) ?? (await readText(path.join(root, "package.json")));
  let pkg = null;
  try {
    pkg = pkgText ? JSON.parse(pkgText) : null;
  } catch {
    pkg = null;
  }
  const bin = async (name) => {
    for (let d = dir; ; d = path.dirname(d)) {
      const p = path.join(d, "node_modules", ".bin", win ? `${name}.cmd` : name);
      if (await exists(p)) return p;
      if (path.relative(root, d) === "" || path.dirname(d) === d) return null;
    }
  };
  const has = async (names) => {
    for (const d of new Set([dir, root])) for (const n of names) if (await exists(path.join(d, n))) return true;
    return false;
  };
  const planned = [];
  const run = async (name, label, cmd, args) => {
    onStart?.(name, planned.findIndex((c) => c.name === name) + 1, planned.length);
    const r = await sh(cmd, args, dir, { env, timeoutMs, shell: win });
    if (r.missing) return;
    const result = { name, command: label, ok: r.code === 0 && !r.timedOut, timedOut: r.timedOut, code: r.code, limitS: Math.round(timeoutMs / 1000) };
    if (!result.ok) result.output = `${r.stdout}\n${r.stderr}`.trim().split("\n").slice(-20).join("\n");
    results.push(result);
  };

  const files = paths.map((p) => path.relative(dir, path.resolve(root, p)));
  const biome = (await has(["biome.json", "biome.jsonc"])) ? await bin("biome") : null;
  const prettier =
    !biome && ((await has([".prettierrc", ".prettierrc.json", ".prettierrc.yaml", ".prettierrc.yml", ".prettierrc.js", ".prettierrc.cjs", ".prettierrc.mjs", ".prettierrc.toml", "prettier.config.js", "prettier.config.cjs", "prettier.config.mjs", "prettier.config.ts"])) || pkg?.prettier)
      ? await bin("prettier")
      : null;
  if (biome) planned.push({ name: "biome", label: `biome format --write ${files.join(" ")}`, cmd: biome, args: ["format", "--write", "--no-errors-on-unmatched", ...files] });
  else if (prettier) planned.push({ name: "prettier", label: `prettier --write ${files.join(" ")}`, cmd: prettier, args: ["--write", "--ignore-unknown", ...files] });

  const pm = await packageManager(dir, root);
  for (const script of ["lint", "typecheck"]) {
    if (typeof pkg?.scripts?.[script] !== "string") continue;
    planned.push({ name: script, label: `${pm} run ${script}`, cmd: pm, args: ["run", script] });
  }
  for (const c of planned) await run(c.name, c.label, c.cmd, c.args);
  return results;
}

/** "`pnpm run typecheck` failed" for the pull request, or null when every check that ran passed. */
function checksNote(results) {
  const bad = results.filter((r) => !r.ok);
  if (!bad.length) return null;
  const said = bad.map((r) => `\`${r.command.length > 80 ? r.name : r.command}\` ${r.timedOut ? `didn't finish in ${r.limitS} s` : "failed"}`);
  const passed = results.filter((r) => r.ok).map((r) => r.name);
  return `**Checks.** Letter ran the repo's checks before opening this pull request: ${said.join("; ")}.${passed.length ? ` ${passed.join(", ")} passed.` : ""}`;
}

function safeRepoPath(cwd, p) {
  const abs = path.resolve(cwd, p);
  const r = path.relative(cwd, abs);
  if (!p || r.startsWith("..") || path.isAbsolute(r) || r.split(path.sep).includes(".git")) {
    throw new CliError({ message: `Refused a file outside the repo: ${p}`, next: 'letter feedback "experiment file path"' });
  }
  return abs;
}

/**
 * Writes the experiment on a new branch with the repo's own git, commits it with letter.visibility.json, and opens
 * the pull request with `gh` when it's signed in. Otherwise leaves the branch and says how to push it. A rerun after
 * a branch that couldn't be pushed reuses that branch; a commit that fails leaves the repo as it was.
 */
async function applyChange(ctx, { change, fileDir, root = ctx.cwd }) {
  const { t } = ctx;
  const env = ctx.env;
  const git = (args) => sh("git", args, root, { env });
  const files = change.files;
  const title = change.title || "Letter experiment";
  if (!(await insideGitRepo(root))) {
    for (const f of files) await writeAtomic(safeRepoPath(root, f.path), f.content);
    t.done(`Wrote ${files.map((f) => f.path).join(", ")}`);
    t.next("commit these files and open a pull request");
    return null;
  }
  const paths = files.map((f) => f.path);
  for (const p of paths) safeRepoPath(root, p);
  const base = String(change.branch || "letter/first-experiment").replace(/[^A-Za-z0-9._/-]/g, "-");

  // Already committed by an earlier run that couldn't push or open the pull request, on the branch or one with a
  // -2, -3… suffix: only those are left. Its commit body is the pull request's (the change's body and the checks).
  const saved = await savedBranch(git, base, title, paths);
  if (saved) {
    ctx.result.experiment.branch = saved;
    t.done(`${title} ${t.grey(`${t.sym.dot} already on branch ${saved}`)}`);
    const body = (await git(["log", "-1", "--format=%b", `refs/heads/${saved}`])).stdout.trim();
    return openPullRequest(ctx, { branch: saved, title, body: body || change.body || "", root });
  }

  const dirty = await git(["status", "--porcelain", "--", ...paths]);
  if (dirty.stdout.trim()) {
    throw new CliError({ message: `${dirty.stdout.trim().split("\n")[0].slice(3)} has changes not committed`, next: "commit or stash them, then letter init" });
  }
  let branch = base;
  for (let i = 2; (await git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0; i++) {
    branch = `${base}-${i}`;
  }
  // Where the person was, to go back to if the commit fails: a branch, or the commit of a detached HEAD.
  const from = (await git(["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim() || (await git(["rev-parse", "HEAD"])).stdout.trim();
  const existed = new Map();
  // `./`: from this folder, as the writes are, not from the top of the repo (an --app folder, a subfolder).
  for (const p of paths) existed.set(p, (await git(["cat-file", "-e", `HEAD:./${p}`])).code === 0);
  const sw = await git(["checkout", "-b", branch]);
  if (sw.code !== 0) throw new CliError({ message: `Couldn't make branch ${branch}: ${sw.stderr.trim().split("\n")[0]}`, next: "git status" });
  // "patch" is the whole new text of a file that exists (contract), so every file is written as it comes.
  for (const f of files) await writeAtomic(safeRepoPath(root, f.path), f.content);
  // The repo's own formatter, lint and typecheck: a failure doesn't stop the pull request, it's said in it.
  const step = createSpinner(t);
  let checks = [];
  try {
    if (ctx.io.repoChecks !== false) checks = await runRepoChecks(ctx, paths, { root, onStart: (name, i, n) => step.set(`Running ${name} (${i} of ${n})`) });
  } finally {
    step.stop();
  }
  const note = checksNote(checks);
  ctx.result.experiment.checks = checks.map(({ output, ...r }) => r);
  if (note) {
    const bad = checks.filter((r) => !r.ok);
    t.line(`${t.bad(t.sym.bad)} ${bad.map((r) => r.name).join(" and ")} ${bad.every((r) => r.timedOut) ? "didn't finish" : "failed"} on this branch ${t.grey(`${t.sym.dot} the pull request says so`)}`);
  } else if (checks.length) {
    t.line(t.grey(`Checked with ${checks.map((r) => r.name).join(", ")}`));
  }
  const extra = [path.join(fileDir, FILE_NAME), path.join(root, ".gitignore")].map((p) => path.relative(root, p).replace(/\\/g, "/"));
  const toAdd = [...paths];
  for (const p of extra) if (await exists(path.join(root, p))) toAdd.push(p);
  // What the person had staged of the file and .gitignore, put back if the commit fails.
  const extraIndex = new Map();
  for (const p of toAdd.slice(paths.length)) extraIndex.set(p, (await git(["ls-files", "-s", "--", p])).stdout.trim().split("\n")[0] || null);
  await git(["add", "--", ...toAdd]);
  // Only these paths: anything the person had staged stays staged and out of this commit. The body is the pull
  // request's, checks and all, so a later run that reuses this branch opens it with the same words.
  const prBody = [change.body || "", note].filter(Boolean).join("\n\n");
  const commit = await git(["commit", "-m", title, ...(prBody ? ["-m", prBody] : []), "--", ...toAdd]);
  if (commit.code !== 0) {
    const why = (commit.stderr || commit.stdout).trim().split("\n").filter(Boolean).pop() || "commit failed";
    // Never leave the person on a new branch with nothing on it: the experiment's files are taken back out, the
    // file and .gitignore stay as they were, and they're back where they started.
    await git(["reset", "-q", "--", ...toAdd]);
    for (const [p, entry] of extraIndex) {
      // "100644 <sha> 0\tpath": what was staged before this run.
      const m = entry?.match(/^(\d+) ([0-9a-f]+) \d+\t/);
      if (m) await git(["update-index", "--add", "--cacheinfo", `${m[1]},${m[2]},${p}`]);
    }
    for (const p of paths) {
      if (existed.get(p)) await git(["checkout", "-q", "HEAD", "--", p]);
      else await rm(path.join(root, p), { force: true });
    }
    await git(["checkout", "-q", from]);
    await git(["branch", "-D", branch]);
    throw new CliError({ message: `Commit stopped: ${why}`, next: "fix it, then letter init" });
  }
  ctx.result.experiment.branch = branch;
  t.done(`${title} ${t.grey(`${t.sym.dot} branch ${branch}`)}`);
  return openPullRequest(ctx, { branch, title, body: prBody, root });
}

/** The branch an earlier run committed this experiment on: `base`, or `base-2`, `base-3`… */
async function savedBranch(git, base, title, paths) {
  const listed = (await git(["for-each-ref", "--format=%(refname:short)", `refs/heads/${base}`, `refs/heads/${base}-*`])).stdout.split("\n");
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const names = listed.filter((n) => new RegExp(`^${escaped}(-\\d+)?$`).test(n));
  for (const n of names.sort((a, b) => a.length - b.length || a.localeCompare(b, "en", { numeric: true }))) {
    if (await committedOn(git, n, title, paths)) return n;
  }
  return null;
}

/** Whether `branch` exists and its last commit is this experiment's: same title, and it touches every file. */
async function committedOn(git, branch, title, paths) {
  const ref = `refs/heads/${branch}`;
  if ((await git(["rev-parse", "--verify", "--quiet", ref])).code !== 0) return false;
  if ((await git(["log", "-1", "--format=%s", ref])).stdout.trim() !== title) return false;
  const touched = new Set((await git(["diff-tree", "--root", "--relative", "--no-commit-id", "--name-only", "-r", ref])).stdout.split("\n").filter(Boolean));
  return paths.every((p) => touched.has(p));
}

/** Pushes the branch and opens the pull request with `gh`, or says what's left to run. */
async function openPullRequest(ctx, { branch, title, body, root }) {
  const { t } = ctx;
  const env = ctx.env;
  const ghEnv = { ...env, GH_PROMPT_DISABLED: "1" };
  const ghOk = ctx.io.gh === false ? false : (await sh("gh", ["auth", "status"], root, { env: ghEnv })).code === 0;
  const remote = (await sh("git", ["remote", "get-url", "origin"], root, { env })).code === 0;
  if (!ghOk || !remote) {
    t.next(`git push -u origin ${branch}${remote ? "" : " (after adding a remote)"}, then open a pull request`);
    return null;
  }
  // A person says yes to the push itself; --yes, scripts and agents keep going without a question.
  if (ctx.interactive && !ctx.flags.yes && !(await confirm(t, `Push ${branch} and open the pull request?`))) {
    t.next(`git push -u origin ${branch}, then gh pr create --head ${branch} --fill`);
    return null;
  }
  const step = createSpinner(t);
  let push;
  let created;
  try {
    step.set(`Pushing ${branch}`);
    push = await sh("git", ["push", "-u", "origin", branch], root, { env });
    if (push.code === 0) {
      step.set("Opening the pull request");
      created = await sh("gh", ["pr", "create", "--head", branch, "--title", title, "--body", body], root, { env: ghEnv });
    }
  } finally {
    step.stop();
  }
  if (push.code !== 0) {
    t.next(`git push -u origin ${branch}, then gh pr create --head ${branch} --fill`);
    return null;
  }
  const PR_URL = /https?:\/\/\S+\/pull\/\d+/;
  let url = created.code === 0 ? created.stdout.match(PR_URL)?.[0] : null;
  // Opened before (by an earlier run, or by hand): that one is the pull request.
  if (!url) url = (await sh("gh", ["pr", "view", branch, "--json", "url", "--jq", ".url"], root, { env: ghEnv })).stdout.match(PR_URL)?.[0];
  if (!url) {
    t.next(`gh pr create --head ${branch} --fill`);
    return null;
  }
  const number = Number(url.match(/\/pull\/(\d+)/)[1]);
  t.done(`PR #${number}  ${title}`);
  t.line(`  ${t.grey(url)}`);
  return { number, url };
}

// ---------------------------------------------------------------------------------------------------------------
// login (the command), status, remove, feedback

/**
 * `letter login` for people (not --key). The device flow when the environment calls for it (SSH, Codespaces, a
 * devcontainer, Linux with no display, no terminal) or when this folder has a visibility file or an anonymous
 * result to claim; the browser flow otherwise. --device and --browser choose.
 */
export async function runLogin(cwd, flags, io, deps) {
  const ctx = await makeCtx(cwd, flags, io, deps);
  if (typeof flags.url === "string") ctx.apiUrl = deps.assertSafeEndpointUrl(flags.url, "API").replace(/\/+$/, "");
  return guarded(ctx, async () => {
    const loaded = await readFileAt(cwd).catch(() => null);
    const host = loaded ? new URL(loaded.file.site).host.replace(/^www\./, "") : null;
    const claim = host ? (ctx.state.claims?.[host]?.token ?? null) : null;
    const onboarding = Boolean(loaded || claim);
    const device =
      Boolean(flags.device || flags["no-wait"]) ||
      (!flags.browser && (onboarding || wantsDeviceFlow(ctx.env, io.platform || process.platform, io.tty ?? Boolean((io.stdin || process.stdin).isTTY))));
    return loginFlow(ctx, {
      noWait: Boolean(flags["no-wait"]),
      // An agent's shell is cut off after about 2 minutes: never block longer than `status --wait` does.
      deadline: ctx.agent && !ctx.interactive ? Date.now() + (io.waitMs ?? STATUS_WAIT_MS) : null,
      claim,
      focus: loaded?.file.focus ?? null,
      fileDir: loaded ? cwd : null,
      siteUrl: loaded?.file.site ?? null,
      method: device ? "device" : "browser",
    });
  });
}

export async function runStatus(cwd, flags, io, deps) {
  const ctx = await makeCtx(cwd, flags, io, deps);
  return guarded(ctx, () => statusFlow(ctx, flags));
}

async function statusFlow(ctx, flags) {
  const { t } = ctx;
  const deadline = Date.now() + (ctx.io.waitMs ?? STATUS_WAIT_MS);
  const pending = ctx.state.pendingLogin;
  if (pending && pending.apiUrl === ctx.apiUrl && Date.parse(pending.expiresAt) > Date.now()) {
    if (!flags.wait) {
      t.say(`Waiting for you to confirm ${t.bold(pending.userCode)} in the browser`);
      t.say(`  ${pending.link}`);
      ctx.result.login = { code: pending.userCode, link: pending.link, expiresAt: pending.expiresAt };
      ctx.result.next = "letter status --wait";
      if (ctx.json) t.printJson(ctx.result);
      t.next("letter status --wait");
      return EXIT.ok;
    }
    ctx.interruptMessage = "Stopped. Result kept 7 days.";
    t.line(t.grey(`Waiting for ${pending.userCode} to be confirmed (100 s at most)`));
    const metadata = await ctx.deps.discoverOAuthMetadata(ctx.apiUrl, ctx.fetchImpl);
    const tokenJson = await pollDevice(ctx, { metadata, pending, deadline });
    if (!tokenJson) {
      await saveState(ctx);
      return needs(ctx, { needs: "login", question: `Confirm ${pending.userCode} in your browser`, choices: [], link: pending.link, next: "letter status --wait" });
    }
    const fileDir = pending.fileDir && (await exists(path.join(pending.fileDir, FILE_NAME))) ? pending.fileDir : (await exists(path.join(ctx.cwd, FILE_NAME))) ? ctx.cwd : null;
    // Finished from another folder: the experiment's git work happens where `init` ran, by the file.
    if (fileDir && fileDir === pending.fileDir) ctx.repoDir = pending.cwd || pending.fileDir;
    return signedIn(ctx, tokenJson, { clientId: pending.clientId, fileDir, siteUrl: pending.siteUrl, deadline });
  }

  const { fileDir } = fileDirOf(ctx, flags);
  const loaded = await readFileAt(fileDir);
  if (!loaded) throw new CliError({ message: `No ${FILE_NAME} here`, next: "letter init" });
  const { file } = loaded;
  const host = new URL(file.site).host.replace(/^www\./, "");
  t.line(`${t.peach(t.sym.mark)} ${t.bold(host)} ${t.grey(`${t.sym.dot} ${focusLabel(file.focus)}`)}`);
  const project = file.project || ctx.state.projects?.[host] || null;
  ctx.result.site = file.site;
  ctx.result.focus = file.focus;
  ctx.focus = file.focus;

  if (ctx.token && project) {
    ctx.result.project = project;
    const view = await showProject(ctx, project);
    if (flags.questions) await printQuestions(ctx, file, fileDir);
    if (flags.wait && (view.nextStep === "run_full_check" || view.nextStep === "start_experiment")) {
      return afterLogin(ctx, { fileDir, project, site: file.site, deadline, view });
    }
    return finishWithNext(ctx, view);
  }

  let results = await readResults(fileDir);
  if (results?.kind === "quick" && results.status === "running") results = (await refreshQuick(ctx, results, fileDir, flags.wait ? deadline : null, file.focus)) ?? results;
  if (results?.summary) {
    t.say(gapLine(ctx, results));
    t.line(t.grey(`Checked ${String(results.checkedAt || "").slice(0, 10)} ${t.sym.dot} anonymous, kept 7 days`));
  } else {
    t.say("No check yet");
  }
  ctx.result.check = results?.summary ? { kind: results.kind, runId: results.runId, status: results.status, summary: results.summary } : null;
  if (flags.questions) await printQuestions(ctx, file, fileDir);
  ctx.result.next = ctx.interactive ? "letter login" : "letter login --no-wait";
  if (ctx.json) t.printJson(ctx.result);
  t.next(ctx.interactive ? "letter login (checks all 12 and opens the fix)" : "letter login --no-wait, then letter status --wait");
  return EXIT.ok;
}

async function refreshQuick(ctx, results, fileDir, deadline, focus) {
  const host = new URL(results.site).host.replace(/^www\./, "");
  const claim = ctx.state.claims?.[host]?.token;
  if (!claim || !results.runId) return null;
  for (;;) {
    const r = await apiCall(ctx, "GET", quickCheckPath(results.runId, focus), { headers: { "x-letter-claim": claim }, auth: false }).catch(() => null);
    if (r?.data?.summary) {
      const next = { ...results, status: r.data.status, answers: r.data.answers ?? results.answers, summary: r.data.summary, checkedAt: new Date().toISOString() };
      if (r.data.status !== "running" || !deadline || Date.now() > deadline - 2_000) {
        await writeAtomic(path.join(fileDir, RESULTS_REL), `${JSON.stringify(next, null, 2)}\n`);
        return next;
      }
    } else if (!deadline || Date.now() > deadline - 2_000) {
      return null;
    }
    await ctx.sleep(ctx.io.pollMs ?? 1_000);
  }
}

async function printQuestions(ctx, file, fileDir) {
  const { t } = ctx;
  const results = await readResults(fileDir);
  const answers = results?.answers ?? [];
  t.say("");
  file.questions.forEach((q, i) => {
    const mine = answers.filter((a) => a.questionId === q.id);
    const cited = mine.filter((a) => a.cited).map((a) => engineName(a.engine));
    const mark = !mine.length ? t.grey("Not checked yet") : cited.length ? t.ok(`Cited by ${cited.join(", ")}`) : t.bad("Not cited");
    t.say(`${String(i + 1).padStart(2)}. ${q.text}  ${mark}`);
  });
}

export async function runRemove(cwd, flags, io, deps) {
  const ctx = await makeCtx(cwd, flags, io, deps);
  return guarded(ctx, async () => {
    const { t } = ctx;
    const { fileDir } = fileDirOf(ctx, flags);
    const items = [];
    const filePath = path.join(fileDir, FILE_NAME);
    const resultsPath = path.join(fileDir, RESULTS_REL);
    if (await exists(filePath)) items.push({ label: rel(ctx, filePath), run: () => unlink(filePath) });
    if (await exists(resultsPath)) items.push({ label: rel(ctx, resultsPath), run: () => unlink(resultsPath) });
    // The .letter/ line stays while an Agent Site still builds into .letter/.
    const gi = path.join(ctx.cwd, ".gitignore");
    const giText = await readText(gi);
    const keepsAgentSite = await exists(path.join(ctx.cwd, "letter.config.mjs"));
    const giNext = giText !== null && !keepsAgentSite ? gitignoreWithoutLetter(giText) : null;
    if (giNext !== null) items.push({ label: ".letter/ line in .gitignore", run: () => writeAtomic(gi, giNext) });
    const configFile = path.join(ctx.configDir, "config.json");
    const signedInHere = await exists(configFile);
    if (signedInHere) items.push({ label: "Letter login on this machine", run: () => logout(ctx, configFile) });
    const statePath = path.join(ctx.configDir, "state.json");
    if (await exists(statePath)) items.push({ label: "~/.letter/state.json", run: () => rm(statePath, { force: true }) });
    if (!items.length) {
      t.say("Nothing to remove");
      return EXIT.ok;
    }
    t.say("Removes:");
    for (const i of items) t.say(`  ${t.bad("-")} ${i.label}`);
    if (keepsAgentSite) t.line(t.grey("Keeps letter.config.mjs and .letter/ for the Agent Site"));
    if (flags["dry-run"]) {
      t.say("Nothing removed.");
      return EXIT.ok;
    }
    let yes = Boolean(flags.yes);
    if (!yes && ctx.interactive) yes = await confirm(t, "Remove these?", { defaultYes: false });
    if (!yes) {
      if (!ctx.interactive) throw new CliError({ message: "Removing needs --yes here", next: "letter remove --yes" });
      t.say("Nothing removed.");
      return EXIT.ok;
    }
    for (const i of items) await i.run();
    // The state file is gone: nothing more to record.
    ctx.skipState = true;
    t.done("Removed");
    return EXIT.ok;
  });
}

async function logout(ctx, configFile) {
  try {
    const saved = JSON.parse(await readFile(configFile, "utf8"));
    const token = saved?.oauth?.refresh_token || saved?.oauth?.access_token;
    if (token) {
      const base = String(saved.apiUrl || ctx.apiUrl).replace(/\/+$/, "");
      await oauthPost(ctx, `${base}/api/oauth/revoke`, { token, client_id: saved.oauth.client_id || ctx.deps.DEFAULT_OAUTH_CLIENT_ID }).catch(() => {});
    }
  } catch {
    // Unreadable: just remove it.
  }
  await rm(configFile, { force: true });
}

export async function runFeedback(cwd, positional, flags, io, deps) {
  const ctx = await makeCtx(cwd, flags, io, deps);
  const lastRun = ctx.state.lastRunId ?? null;
  return guarded(ctx, async () => {
    const text = positional.join(" ").trim();
    if (!text) throw new CliError({ message: "Say what happened", next: 'letter feedback "the check stopped at 3 of 12"' });
    const loaded = await readFileAt(cwd).catch(() => null);
    await apiCall(ctx, "POST", "/api/visibility/feedback", {
      body: { text: text.slice(0, 4000), runId: lastRun, site: loaded?.file.site ?? null, client: `letter-cli/${cliVersion()}`, platform: `${process.platform} node ${process.versions.node}` },
    });
    ctx.runId = lastRun || ctx.runId;
    ctx.t.done(`Sent to the Letter team${lastRun ? ` ${ctx.t.grey(`${ctx.t.sym.dot} run ${lastRun}`)}` : ""}`);
    return EXIT.ok;
  });
}
