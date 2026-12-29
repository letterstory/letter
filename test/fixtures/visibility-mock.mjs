// A local stand-in for Letter's visibility API (CONTRACT.md), for tests and the terminal demo. No network.
// Answers land on a schedule (`answerEveryMs`), so the meter can be watched filling in at realistic speed.

import http from "node:http";

const ENGINES = ["chatgpt", "claude", "perplexity"];
const QUESTIONS = [
  "Best invoicing API for startups",
  "How to send invoices from code",
  "Stripe Invoicing alternatives for SaaS",
  "Invoice API with webhooks for payment status",
  "Recurring billing API for small teams",
  "How to generate PDF invoices in Node.js",
  "Cheapest API for automated invoicing",
  "Invoicing software with a developer API",
  "Accounts receivable automation for startups",
  "How to handle VAT on invoices programmatically",
  "Open source invoicing API",
  "Invoice API that works with QuickBooks",
].map((text) => ({ id: `q_${text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60)}`, text }));

export const AGENT_SITE_COMMANDS = ["npx @letterstory/letter build", "npx @letterstory/letter deploy", "npx @letterstory/letter install"];
export const SCRIPT_TAG = '// <script src="https://lettervisit.com/v.js" data-key="pk_demo" async></script>';

const EXPERIMENTS = {
  found: { id: "exp_vs-rival", kind: "page", title: "Rival comparison page", question: QUESTIONS[0].id, metric: "cited_share", check: "weekly" },
  visitors: { id: "exp_visitors-script", kind: "script", title: "Letter's script in the layout", metric: "agent_reads", check: "weekly" },
  edit: { id: "exp_edit-script", kind: "script", title: "Letter's script in the layout", metric: "script_live", check: "weekly" },
  agents: { id: "exp_agent-site", kind: "agent_site", title: "Agent Site and its links", metric: "agent_site_live", check: "weekly" },
};

// Which answers cite the site: the quick check finds 1 of 12, the full check 2 of 36; Rival is cited far more.
const quickCited = (q, e) => q === 0 && e === "chatgpt";
const fullCited = (q, e) => (q === 0 && e === "chatgpt") || (q === 3 && e === "perplexity");
const rivalCited = (q, e) => (q + ENGINES.indexOf(e)) % 4 === 0;

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

/**
 * Options: answerEveryMs (quick check pace), fullAnswerEveryMs, approveAfterMs (device login), quick ("limit",
 * "unreachable", "needs_production_url", "check_off", "old_client", "never" to never finish), user (email shown),
 * sharedFocus (the quick check is a cached one someone else started with this focus).
 */
export async function startVisibilityMock(options = {}) {
  const opts = { answerEveryMs: 0, fullAnswerEveryMs: 0, approveAfterMs: 0, user: "dana@acme.com", ...options };
  const requests = [];
  const runs = new Map();
  const devices = new Map();
  const experiments = new Map();
  let project = null;
  let focus = "found";
  let site = "https://acme.com";
  let fullRunId = null;

  function answersFor(run, now) {
    const every = run.kind === "quick" ? opts.answerEveryMs : opts.fullAnswerEveryMs;
    const qs = run.kind === "quick" ? 4 : 12;
    const all = [];
    // Interleaved by engine, as answers really land: ChatGPT first, Perplexity slowest.
    for (let q = 0; q < qs; q++) {
      for (const e of ENGINES) all.push({ q, e });
    }
    const pace = { chatgpt: 0.8, claude: 1, perplexity: 1.35 };
    const landed = all.filter(({ q, e }) => (q + 1) * every * pace[e] <= now - run.startedAt);
    return {
      answers: landed.map(({ q, e }) => ({
        questionId: QUESTIONS[q].id,
        engine: e,
        cited: run.kind === "quick" ? quickCited(q, e) : fullCited(q, e),
        mentioned: q === 0,
        citedInstead: rivalCited(q, e) ? ["rival.com", "g2.com"] : ["g2.com"],
      })),
      // Counted by question, as the app does: a question is cited when any engine cites it.
      asked: qs,
      total: all.length,
      checkedQs: new Set(landed.map(({ q }) => q)).size,
      citedQs: new Set(landed.filter(({ q, e }) => (run.kind === "quick" ? quickCited(q, e) : fullCited(q, e))).map(({ q }) => q)).size,
      rival: new Set(landed.filter(({ q, e }) => rivalCited(q, e)).map(({ q }) => q)).size,
    };
  }

  /** `fileFocus`: the focus the file's experiment is built for (the quick check's ?focus=; else the run's). */
  function checkView(run, fileFocus = run.focus ?? focus) {
    const { answers, asked, total, checkedQs, citedQs, rival } = answersFor(run, Date.now());
    const never = run.kind === "quick" && opts.quick === "never";
    const done = !never && answers.length >= total;
    return {
      status: done ? "done" : "running",
      engines: ENGINES,
      answers: never ? answers.slice(0, Math.min(answers.length, 5)) : answers,
      summary: {
        cited: citedQs,
        checked: never ? Math.min(checkedQs, 2) : checkedQs,
        asked,
        rival: { domain: "rival.com", name: "Rival", cited: rival },
      },
      file: {
        $schema: "https://letter.dev/schemas/visibility.v1.json",
        version: 1,
        site,
        focus,
        questions: QUESTIONS.map((q, i) => (i === 1 ? { ...q, page: "docs/quickstart.mdx" } : q)),
        competitors: [{ domain: "rival.com", name: "Rival" }],
        experiments: [EXPERIMENTS[fileFocus] ?? EXPERIMENTS[focus]],
      },
      expiresAt: new Date(Date.now() + 7 * 864e5).toISOString(),
    };
  }

  function byQuestion(view) {
    const qs = new Set(view.answers.map((a) => a.questionId));
    const cited = new Set(view.answers.filter((a) => a.cited).map((a) => a.questionId));
    const rival = new Set(view.answers.filter((a) => a.citedInstead.includes("rival.com")).map((a) => a.questionId));
    return { cited: cited.size, asked: qs.size, rival: { domain: "rival.com", name: "Rival", cited: rival.size }, checkedAt: new Date().toISOString(), stable: true };
  }

  const send = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const fail = (res, status, code, message, extra = {}) => send(res, status, { error: { code, message, ...extra } });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const raw = await readBody(req);
    let body = null;
    try {
      body = raw && req.headers["content-type"]?.includes("json") ? JSON.parse(raw) : raw ? Object.fromEntries(new URLSearchParams(raw)) : null;
    } catch {
      body = raw;
    }
    requests.push({ method: req.method, path: url.pathname, search: url.search, headers: req.headers, body });
    const base = `http://127.0.0.1:${server.address().port}`;
    const p = url.pathname;

    if (req.method === "GET" && p === "/.well-known/oauth-authorization-server") {
      return send(res, 200, {
        issuer: base,
        authorization_endpoint: `${base}/api/oauth/authorize`,
        token_endpoint: `${base}/api/oauth/token`,
        device_authorization_endpoint: `${base}/api/oauth/device_authorization`,
      });
    }
    if (req.method === "POST" && p === "/api/visibility/quick-check") {
      if (opts.quick === "limit") return fail(res, 429, "limit", "Free check used for acme.com today", { next: "letter login" });
      if (opts.quick === "unreachable") return fail(res, 422, "unreachable", "ChatGPT blocked by Cloudflare on acme.com", { next: "allow AI crawlers, then letter init --force" });
      // What the app's site.ts and quick-check.ts send for a site it can't read: an `init --url` hint with no --focus.
      if (opts.quick === "private_url") return fail(res, 422, "private_url", "acme.com isn't public", { next: "letter init --url https://your-site.com" });
      if (opts.quick === "needs_production_url") return fail(res, 422, "needs_production_url", "That's a preview address");
      if (opts.quick === "check_off") return fail(res, 503, "check_off", "Checks are paused");
      if (opts.quick === "old_client") return fail(res, 426, "old_client", "Too old");
      site = body.url;
      focus = body.focus;
      const runId = `qc_${runs.size + 1}a2b3c`;
      // Quick checks of one site are shared and cached: the run keeps the focus of whoever started it.
      runs.set(runId, { kind: "quick", startedAt: Date.now(), claim: "lct_demo_claim_token_123456", focus: opts.sharedFocus ?? body.focus });
      return send(res, 202, {
        runId,
        claimToken: "lct_demo_claim_token_123456",
        site: { host: new URL(body.url).host, pages: body.repo?.pages?.length || 214, framework: body.repo?.framework ?? null },
        questions: QUESTIONS,
        status: "running",
      });
    }
    let m = p.match(/^\/api\/visibility\/quick-check\/([^/]+)$/);
    if (req.method === "GET" && m) {
      const run = runs.get(m[1]);
      if (!run || req.headers["x-letter-claim"] !== run.claim) return fail(res, 401, "unauthorized", "Wrong claim");
      const asked = url.searchParams.get("focus");
      if (asked !== null && !EXPERIMENTS[asked]) return fail(res, 400, "invalid_focus", "focus must be one of found, visitors, edit, agents");
      // Without ?focus= the cached run hands back the experiment of whoever started it.
      return send(res, 200, checkView(run, asked ?? run.focus));
    }
    if (req.method === "POST" && p === "/api/oauth/device_authorization") {
      const code = `QKMV-${7243 + devices.size}`;
      devices.set(`dev_${code}`, { code, at: Date.now(), params: body });
      return send(res, 200, {
        device_code: `dev_${code}`,
        user_code: code,
        verification_uri: `${base}/connect`,
        verification_uri_complete: `${base}/connect?code=${code}`,
        expires_in: 600,
        interval: 2,
      });
    }
    if (req.method === "POST" && p === "/api/oauth/token") {
      const d = devices.get(body?.device_code);
      if (!d) return send(res, 400, { error: "invalid_grant" });
      if (opts.approve === false || Date.now() - d.at < opts.approveAfterMs) return send(res, 400, { error: "authorization_pending" });
      project = d.params.project || "prj_8f3k2m";
      return send(res, 200, {
        access_token: "oauth_access_demo",
        refresh_token: "oauth_refresh_demo",
        token_type: "Bearer",
        expires_in: 3600,
        scope: d.params.scope,
        project,
        org: { id: "org_1", name: "Acme" },
        email: opts.user,
      });
    }
    if (req.method === "POST" && p === "/api/oauth/revoke") return send(res, 200, {});
    const authed = req.headers.authorization === "Bearer oauth_access_demo";
    if (p.startsWith("/api/visibility") && !p.startsWith("/api/visibility/quick-check") && p !== "/api/visibility/feedback" && !authed) {
      return fail(res, 401, "unauthorized", "Not signed in", { next: "letter login" });
    }
    if (req.method === "GET" && p === "/api/visibility") {
      const full = fullRunId ? runs.get(fullRunId) : null;
      const fullView = full ? checkView(full) : null;
      const exps = [...experiments.values()];
      const anyExp = exps.length ? exps : [{ ...EXPERIMENTS[focus], state: "proposed", pr: null }];
      return send(res, 200, {
        project: url.searchParams.get("project"),
        site,
        focus,
        file: null,
        // Counted by question, as the Visibility page reads: "2 of 12".
        latest: fullView && fullView.status === "done" ? byQuestion(fullView) : null,
        next: { checkAt: "2027-01-04T09:00:00.000Z" },
        experiments: anyExp.map((e) => ({ id: e.id, kind: e.kind, title: e.title, state: e.state ?? "proposed", pr: e.pr ?? null })),
        nextStep: !fullView ? "run_full_check" : exps.some((e) => e.state === "pr_open") ? "merge_pr" : "start_experiment",
      });
    }
    if (req.method === "POST" && p === "/api/visibility/file") return send(res, 200, { diff: [], applied: !body?.dryRun });
    if (req.method === "POST" && p === "/api/visibility/check") {
      fullRunId = `chk_${runs.size + 1}d4e5f`;
      runs.set(fullRunId, { kind: "full", startedAt: Date.now() });
      return send(res, 202, { runId: fullRunId });
    }
    m = p.match(/^\/api\/visibility\/check\/([^/]+)$/);
    if (req.method === "GET" && m) {
      const run = runs.get(m[1]);
      return run ? send(res, 200, checkView(run)) : fail(res, 404, "not_found", "No such run");
    }
    m = p.match(/^\/api\/visibility\/experiments\/([^/]+)\/start$/);
    if (req.method === "POST" && m) {
      const exp = Object.values(EXPERIMENTS).find((e) => e.id === m[1]) ?? EXPERIMENTS.found;
      experiments.set(exp.id, { ...exp, state: "proposed" });
      if (exp.kind === "page") {
        return send(res, 200, {
          kind: "page",
          files: [
            {
              path: "app/compare/rival/page.tsx",
              mode: "create",
              content: `export const metadata = { title: "Acme vs Rival: invoicing APIs compared" };\n\nexport default function Page() {\n  return (\n    <main>\n      <h1>Acme vs Rival</h1>\n      <p>Which invoicing API fits a startup: pricing, webhooks and setup time, side by side.</p>\n    </main>\n  );\n}\n`,
            },
          ],
          branch: "letter/exp-vs-rival",
          title: "Add /compare/rival",
          body: "Experiment: a page answering \"Best invoicing API for startups\".\nMetric: cited_share, checked weekly.\nUndo: revert this PR.",
          commands: [],
          prompt: null,
        });
      }
      const branch = `letter/${exp.id.replace(/^exp_/, "exp-")}`;
      if (exp.kind === "agent_site") {
        // As the app answers: no files, our own commands, and a prompt for an agent.
        return send(res, 200, { kind: "agent_site", files: [], branch, title: "Add an Agent Site", body: "Experiment body", commands: AGENT_SITE_COMMANDS, prompt: "Set up the Agent Site for acme.com: run npx @letterstory/letter build, deploy, then install." });
      }
      // The script: exact files when the layout's text came with the start, otherwise a prompt for their agent.
      const layout = body.repo?.contents?.["app/layout.tsx"];
      const files = typeof layout === "string" ? [{ path: "app/layout.tsx", mode: "patch", content: layout.replace("export default", `${SCRIPT_TAG}\nexport default`) }] : [];
      return send(res, 200, {
        kind: exp.kind,
        files,
        branch,
        title: "Add Letter's script to the layout",
        body: "Experiment body",
        commands: [],
        prompt: files.length ? null : "Add this script tag to the <head> of every public page: <script src=\"https://lettervisit.com/v.js\" data-key=\"pk_demo\" async></script>",
      });
    }
    m = p.match(/^\/api\/visibility\/experiments\/([^/]+)$/);
    if (req.method === "PATCH" && m) {
      const e = experiments.get(m[1]) ?? { ...EXPERIMENTS.found };
      experiments.set(m[1], { ...e, state: body.state, pr: body.pr, patchedProject: body.project ?? null });
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && p === "/api/visibility/feedback") return send(res, 200, { ok: true });
    return fail(res, 404, "not_found", `No route ${req.method} ${p}`);
  });
  await new Promise((resolve) => server.listen(opts.port ?? 0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    requests,
    devices,
    experiments,
    get project() {
      return project;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export const MOCK_QUESTIONS = QUESTIONS;
