import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DEFAULT_OAUTH_SCOPE, DEFAULT_OAUTH_SCOPES, runCli } from "../lib/cli.mjs";

test("CLI init -> build -> check -> test -> connect end to end", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-"));
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(
      path.join(dir, "docs", "pricing.md"),
      "# Pricing\n\nLetter hosting is free up to 10,000 requests per month.\n",
      "utf8",
    );

    assert.equal(await runCli(["init", "--url", "https://acme.com", "--name", "Acme"], dir), 0);
    // Refuses to overwrite existing letter.config.mjs without --force
    assert.equal(await runCli(["init", "--url", "https://other.com", "--name", "Other"], dir), 1);
    assert.equal(await runCli(["build"], dir), 0);
    assert.equal(await runCli(["check", "--offline"], dir), 0);
    assert.equal(await runCli(["deploy", "--target", "docker"], dir), 0);
    const dockerfile = await readFile(path.join(dir, ".letter", "docker", "Dockerfile"), "utf8");
    const serverJs = await readFile(path.join(dir, ".letter", "docker", "server.mjs"), "utf8");
    assert.match(dockerfile, /ENV PORT=4321/);
    assert.match(dockerfile, /\/healthz/);
    assert.match(serverJs, /@letterstory\/letter\/node/);
    assert.match(dockerfile, /npm install --omit=dev @letterstory\/letter/);
    assert.equal(await runCli(["test", "Is Letter hosting free?"], dir), 0);
    assert.equal(await runCli(["connect", "letter.acme.com"], dir), 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI deploy posts agentSiteBundleSchema payload and formats snake_case preview claim URL", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-deploy-"));
  let receivedBody = null;
  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));

  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/agent-sites/deploy") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        receivedBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            url: "https://acme-preview.letteraq.com",
            preview: true,
            slug: "acme-preview",
            claim_token: "tok_abc123",
            claim_url: "https://app.letterstory.com/api/agent-sites/claim",
            expires_at: "2026-12-17T00:00:00Z",
          }),
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const apiBase = `http://127.0.0.1:${port}`;

    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(path.join(dir, "docs", "index.md"), "# Acme\n\nAgent-native docs.\n", "utf8");
    assert.equal(await runCli(["init", "--url", "https://acme.com", "--name", "Acme"], dir), 0);
    await mkdir(path.join(dir, "agent-site"), { recursive: true });
    await writeFile(path.join(dir, "agent-site", "pricing.md"), "---\nroute: /pricing\ntitle: Pricing\n---\n# Pricing\n\nFree.\n", "utf8");
    assert.equal(await runCli(["deploy", "--url", apiBase], dir), 0);

    assert.ok(receivedBody);
    assert.equal(receivedBody.domain, "acme.com");
    assert.equal(receivedBody.manifest.version, 1);
    assert.equal(receivedBody.manifest.site_domain, "acme.com");
    assert.equal(receivedBody.manifest.source_mode, "repo");
    assert.equal(typeof receivedBody.manifest.source_hashes["docs/index.md"], "string");
    const pricing = receivedBody.manifest.routes.find((r) => r.path === "/pricing");
    assert.equal(pricing.owner, "curated");
    assert.deepEqual(Object.keys(receivedBody.manifest.overrides), [pricing.file]);
    assert.match(pricing.file, /^pages\/[a-z0-9._/-]+\.md$/);
    assert.equal(receivedBody.manifest.routes[0].path, "/docs");
    assert.equal(receivedBody.manifest.routes[0].file, "pages/docs.md");
    assert.equal(receivedBody.manifest.routes[0].canonical_url, "https://acme.com/docs");
    assert.equal(receivedBody.manifest.routes[0].owner, "generated");
    assert.equal(receivedBody.manifest.mcp_tools[0].name, "ask");
    assert.equal(typeof receivedBody.manifest.mcp_tools[0].input_schema, "object");
    assert.equal(typeof receivedBody.files["llms.txt"], "string");
    assert.equal(receivedBody.files["manifest.json"], undefined);

    const output = logs.join("\n");
    assert.match(output, /Deployed: https:\/\/acme-preview\.letteraq\.com/);
    assert.match(
      output,
      new RegExp(`Claim it permanently at: http://127\\.0\\.0\\.1:${port}/agent-sites/claim\\?slug=acme-preview&token=tok_abc123`),
    );
  } finally {
    console.log = origLog;
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI check --offline stays 100% offline with evidence configured and flags expired manifest Evidence", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-evidence-offline-"));
  const origFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("letter check --offline must not call fetch");
  };

  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await mkdir(path.join(dir, ".letter", "dist"), { recursive: true });
    await writeFile(path.join(dir, "docs", "index.md"), "# Acme\n\nHome page.\n", "utf8");
    await writeFile(
      path.join(dir, "letter.config.mjs"),
      `export default {
  name: "Acme",
  siteUrl: "https://acme.com",
  source: "repo",
  contentDirs: ["docs"],
  outDir: ".letter/dist",
  evidence: {
    url: "https://evidence.letter.dev/acme/snapshots.json",
  },
};
`,
      "utf8",
    );

    // Seed a built manifest containing an expired Evidence snapshot
    const expiredManifest = {
      version: 1,
      name: "Acme",
      siteUrl: "https://acme.com",
      agentHost: "letter.acme.com",
      source: "repo",
      builtAt: "2026-12-10T00:00:00Z",
      bundleHash: "abc123",
      pages: [
        {
          route: "/docs",
          title: "Acme",
          markdownPath: "pages/docs.md",
          canonicalUrl: "https://acme.com/docs",
          owner: "generated",
          origin: "website",
          sourceRef: "docs/index.md",
          sourceHashes: {},
        },
        {
          route: "/evidence/uptime",
          title: "Uptime SLA",
          markdownPath: "pages/evidence/uptime.md",
          canonicalUrl: "https://evidence.letter.dev/acme/uptime",
          owner: "evidence",
          origin: "evidence",
          sourceRef: "https://evidence.letter.dev/acme/uptime",
          sourceHashes: { "https://evidence.letter.dev/acme/uptime": "deadbeef" },
          verified: true,
          signed_at: "2020-01-01T00:00:00Z",
          expires_at: "2020-06-01T00:00:00Z",
        },
      ],
      discovery: [],
      actions: [],
      passthroughPrefixes: [],
    };
    await writeFile(path.join(dir, ".letter", "dist", "manifest.json"), JSON.stringify(expiredManifest, null, 2), "utf8");

    const codeExpired = await runCli(["check", "--offline"], dir);
    assert.equal(codeExpired, 1);
    assert.equal(fetchCalls, 0);

    // Update expires_at to the future -> offline check passes with zero network calls
    expiredManifest.pages[1].expires_at = "2099-01-01T00:00:00Z";
    await writeFile(path.join(dir, ".letter", "dist", "manifest.json"), JSON.stringify(expiredManifest, null, 2), "utf8");

    const codeValid = await runCli(["check", "--offline"], dir);
    assert.equal(codeValid, 0);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = origFetch;
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI login --key saves credentials with 0600 permissions without logging secret", async () => {
  const configDir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-key-"));
  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));
  try {
    const code = await runCli(
      ["login", "--key", "ls_test_secret_12345", "--url", "https://app.letterstory.com"],
      configDir,
      { configDir },
    );
    assert.equal(code, 0);
    const configPath = path.join(configDir, "config.json");
    const saved = JSON.parse(await readFile(configPath, "utf8"));
    assert.equal(saved.apiKey, "ls_test_secret_12345");
    assert.equal(saved.apiUrl, "https://app.letterstory.com");
    const mode = (await stat(configPath)).mode & 0o777;
    assert.equal(mode, 0o600);
    assert.doesNotMatch(logs.join("\n"), /ls_test_secret_12345/);
  } finally {
    console.log = origLog;
    await rm(configDir, { recursive: true, force: true });
  }
});

test("CLI login OAuth 2.1 PKCE discovers metadata, verifies S256 & state, and stores 0600 credentials", async () => {
  const configDir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-pkce-"));
  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));

  let seenChallenge = null;
  let seenTokenParams = null;

  const server = http.createServer((req, res) => {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    if (req.method === "GET" && req.url === "/.well-known/oauth-authorization-server") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          issuer: base,
          authorization_endpoint: `${base}/oauth/authorize`,
          token_endpoint: `${base}/oauth/token`,
          device_authorization_endpoint: `${base}/oauth/device`,
        }),
      );
      return;
    }
    if (req.method === "POST" && req.url === "/oauth/token") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        seenTokenParams = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: "oauth_access_tok_xyz",
            refresh_token: "oauth_refresh_tok_xyz",
            token_type: "Bearer",
            expires_in: 3600,
            scope: "deployment:write offline_access",
          }),
        );
      });
      return;
    }
    res.writeHead(404).end();
  });

  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const apiBase = `http://127.0.0.1:${server.address().port}`;

    // 1. Happy path: browser callback returns matching state + auth code
    const code = await runCli(["login", "--browser", "--url", apiBase, "--no-open"], configDir, {
      configDir,
      openBrowser: false,
      onAuthUrl: async (authUrlStr) => {
        const parsed = new URL(authUrlStr);
        assert.equal(parsed.pathname, "/oauth/authorize");
        assert.equal(parsed.searchParams.get("response_type"), "code");
        assert.equal(parsed.searchParams.get("code_challenge_method"), "S256");
        seenChallenge = parsed.searchParams.get("code_challenge");
        const redirectUri = parsed.searchParams.get("redirect_uri");
        const state = parsed.searchParams.get("state");
        assert.match(redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
        await fetch(`${redirectUri}?code=auth_code_999&state=${encodeURIComponent(state)}`);
      },
    });
    assert.equal(code, 0);
    assert.ok(seenTokenParams);
    assert.equal(seenTokenParams.grant_type, "authorization_code");
    assert.equal(seenTokenParams.code, "auth_code_999");
    const recomputedChallenge = createHash("sha256").update(seenTokenParams.code_verifier).digest("base64url");
    assert.equal(recomputedChallenge, seenChallenge);

    const configPath = path.join(configDir, "config.json");
    const saved = JSON.parse(await readFile(configPath, "utf8"));
    assert.equal(saved.oauth.access_token, "oauth_access_tok_xyz");
    assert.equal(saved.oauth.refresh_token, "oauth_refresh_tok_xyz");
    assert.equal((await stat(configPath)).mode & 0o777, 0o600);
    assert.doesNotMatch(logs.join("\n"), /oauth_access_tok_xyz|oauth_refresh_tok_xyz/);

    // 2. Unverified callback with wrong state gets 400 and does NOT abort legitimate login
    let wrongStateStatus = null;
    const retryCode = await runCli(["login", "--browser", "--url", apiBase, "--no-open"], configDir, {
      configDir,
      openBrowser: false,
      onAuthUrl: async (authUrlStr) => {
        const parsed = new URL(authUrlStr);
        const redirectUri = parsed.searchParams.get("redirect_uri");
        const state = parsed.searchParams.get("state");
        const badRes = await fetch(`${redirectUri}?code=forged_code&state=wrong_state`);
        wrongStateStatus = badRes.status;
        const okRes = await fetch(`${redirectUri}?code=auth_code_999&state=${encodeURIComponent(state)}`);
        assert.equal(okRes.status, 200);
      },
    });
    assert.equal(wrongStateStatus, 400);
    assert.equal(retryCode, 0);
  } finally {
    console.log = origLog;
    await new Promise((resolve) => server.close(resolve));
    await rm(configDir, { recursive: true, force: true });
  }
});

test("CLI login --device polls authorization_pending and slow_down until token issued", async () => {
  const configDir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-device-"));
  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));

  let pollAttempts = 0;
  const sleepCalls = [];

  const server = http.createServer((req, res) => {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    if (req.method === "GET" && req.url === "/.well-known/oauth-authorization-server") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          issuer: base,
          authorization_endpoint: `${base}/oauth/authorize`,
          token_endpoint: `${base}/oauth/token`,
          device_authorization_endpoint: `${base}/oauth/device`,
        }),
      );
      return;
    }
    if (req.method === "POST" && req.url === "/oauth/device") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          device_code: "dev_code_secret_1",
          user_code: "ABCD-1234",
          verification_uri: `${base}/device`,
          verification_uri_complete: `${base}/device?code=ABCD-1234`,
          expires_in: 300,
          interval: 1,
        }),
      );
      return;
    }
    if (req.method === "POST" && req.url === "/oauth/token") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const params = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
        assert.equal(params.grant_type, "urn:ietf:params:oauth:grant-type:device_code");
        assert.equal(params.device_code, "dev_code_secret_1");
        pollAttempts += 1;
        if (pollAttempts === 1) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "authorization_pending" }));
          return;
        }
        if (pollAttempts === 2) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "slow_down" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: "device_access_tok_777",
            token_type: "Bearer",
            expires_in: 3600,
          }),
        );
      });
      return;
    }
    res.writeHead(404).end();
  });

  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const apiBase = `http://127.0.0.1:${server.address().port}`;

    const code = await runCli(["login", "--device", "--url", apiBase], configDir, {
      configDir,
      pollIntervalMs: 10,
      slowDownStepMs: 25,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    });
    assert.equal(code, 0);
    assert.equal(pollAttempts, 3);
    assert.deepEqual(sleepCalls, [10, 10, 35]);

    const output = logs.join("\n");
    assert.match(output, /ABCD-1234/);
    assert.match(output, /\/device\?code=ABCD-1234/);
    assert.doesNotMatch(output, /device_access_tok_777|dev_code_secret_1/);

    const configPath = path.join(configDir, "config.json");
    const saved = JSON.parse(await readFile(configPath, "utf8"));
    assert.equal(saved.oauth.access_token, "device_access_tok_777");
    assert.equal((await stat(configPath)).mode & 0o777, 0o600);
  } finally {
    console.log = origLog;
    await new Promise((resolve) => server.close(resolve));
    await rm(configDir, { recursive: true, force: true });
  }
});

test("CLI connect attaches custom host via API and runs local CNAME + HTTPS checks (with --offline fallback)", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-connect-"));
  const configDir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-connect-auth-"));
  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));

  let connectCalls = 0;
  let receivedPayload = null;
  let receivedAuth = null;

  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/agent-sites/connect") {
      connectCalls += 1;
      receivedAuth = req.headers.authorization;
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        receivedPayload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            host: receivedPayload.host,
            cname_target: "cname.letteraq.com",
            dns_status: "verified",
            tls_status: "active",
          }),
        );
      });
      return;
    }
    res.writeHead(404).end();
  });

  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const apiBase = `http://127.0.0.1:${server.address().port}`;

    await runCli(["init", "--url", "https://acme.com", "--name", "Acme"], dir);
    await writeFile(
      path.join(configDir, "config.json"),
      JSON.stringify({ apiKey: "ls_connect_key_123", apiUrl: apiBase }),
      { mode: 0o600 },
    );

    // 1. Offline mode: prints CNAME instructions and makes zero network/DNS calls
    let dnsCalls = 0;
    const offlineCode = await runCli(["connect", "--offline", "letter.acme.com"], dir, {
      configDir,
      resolveCname: async () => {
        dnsCalls += 1;
        return ["cname.letteraq.com"];
      },
    });
    assert.equal(offlineCode, 0);
    assert.equal(connectCalls, 0);
    assert.equal(dnsCalls, 0);

    // 2. Live authenticated connect: calls POST /api/agent-sites/connect + CNAME + HTTPS reachability
    logs.length = 0;
    const liveCode = await runCli(["connect", "letter.acme.com"], dir, {
      configDir,
      resolveCname: async (h) => {
        assert.equal(h, "letter.acme.com");
        dnsCalls += 1;
        return ["cname.letteraq.com."];
      },
      fetchImpl: async (url, init) => {
        if (String(url) === "https://letter.acme.com/healthz") {
          return new Response("ok", { status: 200 });
        }
        return fetch(url, init);
      },
    });
    assert.equal(liveCode, 0);
    assert.equal(connectCalls, 1);
    assert.equal(dnsCalls, 1);
    assert.equal(receivedAuth, "Bearer ls_connect_key_123");
    assert.deepEqual(receivedPayload, { domain: "acme.com", host: "letter.acme.com" });

    const liveOutput = logs.join("\n");
    assert.match(liveOutput, /API DNS status: verified/);
    assert.match(liveOutput, /API TLS status: active/);
    assert.match(liveOutput, /Local DNS:\s+OK \(CNAME -> cname\.letteraq\.com\)/);
    assert.match(liveOutput, /Local HTTPS:\s+OK \(HTTP 200\)/);

    // 3. Subcommand --help prints usage without triggering login/connect network calls
    let helpFetchCalls = 0;
    const noopFetch = async () => {
      helpFetchCalls += 1;
      throw new Error("--help must not call fetch");
    };
    assert.equal(await runCli(["login", "--help"], dir, { configDir, fetchImpl: noopFetch }), 0);
    assert.equal(await runCli(["connect", "--help"], dir, { configDir, fetchImpl: noopFetch }), 0);
    assert.equal(helpFetchCalls, 0);

    // 4. Deploy refuses non-loopback plaintext HTTP URLs
    await assert.rejects(
      runCli(["deploy", "--url", "http://example.com"], dir, { configDir, fetchImpl: noopFetch }),
      /Refusing insecure API URL/,
    );
  } finally {
    console.log = origLog;
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
    await rm(configDir, { recursive: true, force: true });
  }
});

test("CLI auto-refreshes expired OAuth access token via refresh_token before authenticated requests", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-refresh-"));
  const configDir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-refresh-auth-"));
  let refreshCalls = 0;
  let connectAuth = null;

  const server = http.createServer((req, res) => {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    if (req.method === "GET" && req.url === "/.well-known/oauth-authorization-server") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          issuer: base,
          authorization_endpoint: `${base}/oauth/authorize`,
          token_endpoint: `${base}/oauth/token`,
        }),
      );
      return;
    }
    if (req.method === "POST" && req.url === "/oauth/token") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const params = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
        assert.equal(params.grant_type, "refresh_token");
        assert.equal(params.refresh_token, "refresh_old_1");
        refreshCalls += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: "fresh_access_tok_2",
            refresh_token: "refresh_new_2",
            token_type: "Bearer",
            expires_in: 3600,
          }),
        );
      });
      return;
    }
    if (req.method === "POST" && req.url === "/api/agent-sites/connect") {
      connectAuth = req.headers.authorization;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ dns_status: "verified", tls_status: "active" }));
      return;
    }
    res.writeHead(404).end();
  });

  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const apiBase = `http://127.0.0.1:${server.address().port}`;
    await runCli(["init", "--url", "https://acme.com", "--name", "Acme"], dir);
    await writeFile(
      path.join(configDir, "config.json"),
      JSON.stringify({
        apiUrl: apiBase,
        oauth: {
          access_token: "expired_access_tok_1",
          refresh_token: "refresh_old_1",
          client_id: "letterstory_cli",
          expires_at: "2020-01-01T00:00:00.000Z",
        },
      }),
      { mode: 0o600 },
    );

    const code = await runCli(["connect", "letter.acme.com"], dir, {
      configDir,
      resolveCname: async () => ["cname.letteraq.com"],
      fetchImpl: async (url, init) => {
        if (String(url) === "https://letter.acme.com/healthz") {
          return new Response("ok", { status: 200 });
        }
        return fetch(url, init);
      },
    });
    assert.equal(code, 0);
    assert.equal(refreshCalls, 1);
    assert.equal(connectAuth, "Bearer fresh_access_tok_2");

    const updated = JSON.parse(await readFile(path.join(configDir, "config.json"), "utf8"));
    assert.equal(updated.oauth.access_token, "fresh_access_tok_2");
    assert.equal(updated.oauth.refresh_token, "refresh_new_2");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
    await rm(configDir, { recursive: true, force: true });
  }
});

test("init refuses without --url and ignores .letter/ in an existing .gitignore", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-"));
  const errors = [];
  const error = console.error;
  console.error = (msg) => errors.push(String(msg));
  try {
    await writeFile(path.join(dir, ".gitignore"), "node_modules", "utf8");
    // No URL given and none to infer: nothing is written, so no built page or answer ever says example.com.
    assert.equal(await runCli(["init", "--name", "Acme"], dir), 1);
    assert.match(errors.join("\n"), /No site URL found\. Pass your production URL: letter init --url https:\/\/your-site\.com/);
    // A bare init is the onboarding door: with nobody to answer, it asks for the focus (exit 2) and writes nothing.
    const logs = [];
    const log = console.log;
    console.log = (msg) => logs.push(String(msg));
    try {
      assert.equal(await runCli(["init"], dir, { env: { PATH: process.env.PATH }, tty: false, configDir: path.join(dir, ".cfg") }), 2);
    } finally {
      console.log = log;
    }
    assert.equal(JSON.parse(logs.at(-1)).needs, "focus");
    await assert.rejects(readFile(path.join(dir, "letter.config.mjs"), "utf8"));
    assert.equal(await readFile(path.join(dir, ".gitignore"), "utf8"), "node_modules");
    assert.equal(await runCli(["init", "--url", "https://acme.com"], dir), 0);
    assert.equal(await readFile(path.join(dir, ".gitignore"), "utf8"), "node_modules\n.letter/\n");
    assert.equal(await runCli(["init", "--force", "--url", "https://acme.com"], dir), 0);
    assert.equal(await readFile(path.join(dir, ".gitignore"), "utf8"), "node_modules\n.letter/\n");
  } finally {
    console.error = error;
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI init --visitor-key embeds Letter visitor script; a signed-in deploy names letter install next", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-visitor-"));
  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));
  const key = "lv_pub_0123456789abcdef01234567";

  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/agent-sites/deploy") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          url: "https://letter.acme.com",
          visitor_key: key,
          visitor_script: `<script src="https://lettervisit.com/v.js?k=${key}" data-key="${key}"></script>`,
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });

  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    assert.equal(await runCli(["init", "--url", "https://acme.com", "--visitor-key"], dir), 1);
    assert.equal(await runCli(["init", "--url", "https://acme.com", "--visitor-key", ""], dir), 1);
    assert.equal(await runCli(["init", "--url", "https://acme.com", "--visitor-key", "bad<key>"], dir), 1);
    assert.equal(await runCli(["init", "--url", "https://acme.com", "--name", "Acme", "--visitor-key", key], dir), 0);
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(path.join(dir, "docs", "index.md"), "# Acme\n\nDocs.\n", "utf8");

    assert.equal(await runCli(["build"], dir), 0);
    const html = await readFile(path.join(dir, ".letter", "dist", "preview.html"), "utf8");
    assert.match(html, new RegExp(`lettervisit\\.com/v\\.js\\?k=${key}`));

    assert.equal(await runCli(["deploy", "--url", `http://127.0.0.1:${port}`], dir), 0);
    const output = logs.join("\n");
    // The script is installed by `letter install`, the step that links the Agent Site; deploy names it last.
    assert.doesNotMatch(output, /Letter visitor script|<script/);
    assert.equal(logs.at(-1), "Next: letter install");

    // A key the config lacks is named once, so `letter install` can include the script.
    await writeFile(path.join(dir, "letter.config.mjs"), `export default { name: "Acme", siteUrl: "https://acme.com", source: "repo", contentDirs: ["docs"] };\n`, "utf8");
    logs.length = 0;
    assert.equal(await runCli(["deploy", "--url", `http://127.0.0.1:${port}`], dir), 0);
    assert.ok(logs.includes(`Add visitorKey: "${key}" to letter.config.mjs so \`letter install\` includes the Visitors script.`), logs.join("\n"));

    // A builder's steps are printed by deploy itself, so they carry the script.
    await writeFile(path.join(dir, "letter.config.mjs"), `export default { name: "Acme", siteUrl: "https://acme.com", source: "repo", contentDirs: ["docs"], builder: "webflow", visitorKey: "${key}" };\n`, "utf8");
    logs.length = 0;
    assert.equal(await runCli(["deploy", "--url", `http://127.0.0.1:${port}`], dir), 0);
    assert.match(logs.join("\n"), new RegExp(`lettervisit\\.com/v\\.js\\?k=${key}`));
  } finally {
    console.log = origLog;
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI dev prints an actionable message when the port is already in use", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-dev-busy-"));
  const errors = [];
  const origError = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  const blocker = http.createServer((_req, res) => res.writeHead(200).end("busy"));

  try {
    await new Promise((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const port = blocker.address().port;
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(path.join(dir, "docs", "index.md"), "# Acme\n\nDocs.\n", "utf8");
    assert.equal(await runCli(["init", "--url", "https://acme.com", "--name", "Acme"], dir), 0);

    const code = await runCli(["dev", "--port", String(port)], dir);
    assert.equal(code, 1);
    assert.match(errors.join("\n"), new RegExp(`Port ${port} is already in use.*letter dev --port ${port + 1}`));
  } finally {
    console.error = origError;
    await new Promise((resolve) => blocker.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI connect reports Local HTTPS as pending until CNAME points to Letter", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-connect-pending-"));
  const configDir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-connect-pending-auth-"));
  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));
  let httpsProbes = 0;

  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/agent-sites/connect") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          host: "letter.acme.com",
          cname_target: "cname.letteraq.com",
          dns_status: "pending",
          tls_status: "pending",
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });

  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const apiBase = `http://127.0.0.1:${server.address().port}`;
    await writeFile(
      path.join(configDir, "config.json"),
      JSON.stringify({ apiKey: "ls_connect_key_123", apiUrl: apiBase }),
      { mode: 0o600 },
    );
    assert.equal(await runCli(["init", "--url", "https://acme.com", "--name", "Acme"], dir), 0);

    const code = await runCli(["connect", "letter.acme.com"], dir, {
      configDir,
      resolveCname: async () => {
        const err = new Error("ENODATA");
        err.code = "ENODATA";
        throw err;
      },
      fetchImpl: async (url, init) => {
        if (String(url).startsWith("https://letter.acme.com")) {
          httpsProbes += 1;
          return new Response("Not Found", { status: 404 });
        }
        return fetch(url, init);
      },
    });
    assert.equal(code, 0);
    assert.equal(httpsProbes, 0);
    const output = logs.join("\n");
    assert.match(output, /Local DNS:\s+PENDING/);
    assert.match(output, /Local HTTPS:\s+PENDING \(waiting for CNAME -> cname\.letteraq\.com\)/);
  } finally {
    console.log = origLog;
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
    await rm(configDir, { recursive: true, force: true });
  }
});

test("CLI login pins default OAuth scopes for PKCE and device flows, with --scope opt-in", async () => {
  assert.deepEqual(DEFAULT_OAUTH_SCOPES, [
    "visitors:read",
    "visitors:write",
    "site:read",
    "offline_access",
    "visibility:read",
    "visibility:write",
    "org_config:write",
    "provisioning:write",
  ]);
  assert.equal(
    DEFAULT_OAUTH_SCOPE,
    "visitors:read visitors:write site:read offline_access visibility:read visibility:write org_config:write provisioning:write",
  );

  const configDir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-scopes-"));
  const origLog = console.log;
  console.log = () => {};

  const seenAuthorizeScopes = [];
  const seenDeviceScopes = [];

  const server = http.createServer((req, res) => {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    if (req.method === "GET" && req.url === "/.well-known/oauth-authorization-server") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          issuer: base,
          authorization_endpoint: `${base}/oauth/authorize`,
          token_endpoint: `${base}/oauth/token`,
          device_authorization_endpoint: `${base}/oauth/device`,
        }),
      );
      return;
    }
    if (req.method === "POST" && req.url === "/oauth/device") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const params = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
        seenDeviceScopes.push(params.scope ?? null);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            device_code: "dev_code_scope_1",
            user_code: "SCOP-0001",
            verification_uri: `${base}/device`,
            verification_uri_complete: `${base}/device?code=SCOP-0001`,
            expires_in: 300,
            interval: 1,
          }),
        );
      });
      return;
    }
    if (req.method === "POST" && req.url === "/oauth/token") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          access_token: "scoped_access_tok",
          refresh_token: "scoped_refresh_tok",
          token_type: "Bearer",
          expires_in: 3600,
          scope: DEFAULT_OAUTH_SCOPE,
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });

  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const apiBase = `http://127.0.0.1:${server.address().port}`;

    // 1. Default PKCE login sends narrowed default scopes
    assert.equal(
      await runCli(["login", "--browser", "--url", apiBase, "--no-open"], configDir, {
        configDir,
        openBrowser: false,
        onAuthUrl: async (authUrlStr) => {
          const parsed = new URL(authUrlStr);
          seenAuthorizeScopes.push(parsed.searchParams.get("scope"));
          const redirectUri = parsed.searchParams.get("redirect_uri");
          const state = parsed.searchParams.get("state");
          await fetch(`${redirectUri}?code=code_1&state=${encodeURIComponent(state)}`);
        },
      }),
      0,
    );

    // 2. Opt-in broader scope via --scope on PKCE login
    const broaderPkceScope = "visitors:read visitors:write site:read site:write offline_access";
    assert.equal(
      await runCli(["login", "--browser", "--url", apiBase, "--no-open", "--scope", broaderPkceScope], configDir, {
        configDir,
        openBrowser: false,
        onAuthUrl: async (authUrlStr) => {
          const parsed = new URL(authUrlStr);
          seenAuthorizeScopes.push(parsed.searchParams.get("scope"));
          const redirectUri = parsed.searchParams.get("redirect_uri");
          const state = parsed.searchParams.get("state");
          await fetch(`${redirectUri}?code=code_2&state=${encodeURIComponent(state)}`);
        },
      }),
      0,
    );

    // 3. Default device login sends narrowed default scopes
    assert.equal(
      await runCli(["login", "--device", "--url", apiBase], configDir, {
        configDir,
        pollIntervalMs: 1,
        sleep: async () => {},
      }),
      0,
    );

    // 4. Opt-in broader scope via --scope on device login
    const broaderDeviceScope = "visitors:write account:read offline_access";
    assert.equal(
      await runCli(["login", "--device", "--url", apiBase, "--scope", broaderDeviceScope], configDir, {
        configDir,
        pollIntervalMs: 1,
        sleep: async () => {},
      }),
      0,
    );

    assert.deepEqual(seenAuthorizeScopes, [DEFAULT_OAUTH_SCOPE, broaderPkceScope]);
    assert.deepEqual(seenDeviceScopes, [DEFAULT_OAUTH_SCOPE, broaderDeviceScope]);
  } finally {
    console.log = origLog;
    await new Promise((resolve) => server.close(resolve));
    await rm(configDir, { recursive: true, force: true });
  }
});

test("letter keys: status, set (flag and stdin), remove, all on the org's model-key route", async () => {
  const configDir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-keys-"));
  const logs = [];
  const errors = [];
  const origLog = console.log;
  const origError = console.error;
  console.log = (...args) => logs.push(args.join(" "));
  console.error = (...args) => errors.push(args.join(" "));
  const calls = [];
  let providers = [];
  const failing = {};
  const keys = () => providers.map((provider) => ({ provider, error: failing[provider] ?? null }));
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    calls.push({ method: init.method, path: u.pathname, search: u.search, auth: init.headers?.authorization, body: init.body });
    assert.equal(u.pathname, "/api/settings/model-key");
    if (init.method === "PUT") {
      const body = JSON.parse(init.body);
      if (body.key === "sk-bad-key-123") return Response.json({ error: "OpenAI didn't accept that key." }, { status: 422 });
      providers = [...new Set([...providers, body.provider])];
      return Response.json({ provider: body.provider, keys: keys() });
    }
    if (init.method === "DELETE") {
      providers = providers.filter((p) => p !== u.searchParams.get("provider"));
      return Response.json({ removed: u.searchParams.get("provider"), keys: keys() });
    }
    return Response.json({ keys: keys() });
  };
  const io = { configDir, fetchImpl };
  try {
    // Not signed in: says so, calls nothing.
    await assert.rejects(runCli(["keys"], process.cwd(), io), /letter login/);
    assert.equal(calls.length, 0);

    assert.equal(await runCli(["login", "--key", "ls_keys_123", "--url", "https://app.example.test"], process.cwd(), io), 0);

    assert.equal(await runCli(["keys"], process.cwd(), io), 0);
    assert.match(logs.at(-1), /No model key set/);

    assert.equal(await runCli(["keys", "set", "openai", "--key", "sk-openai-123"], process.cwd(), io), 0);
    assert.deepEqual(JSON.parse(calls.at(-1).body), { provider: "openai", key: "sk-openai-123" });
    assert.equal(calls.at(-1).auth, "Bearer ls_keys_123");
    assert.ok(!logs.join("\n").includes("sk-openai-123"), "the key is never printed");

    // Piped stdin.
    const { Readable } = await import("node:stream");
    const stdin = Readable.from(["sk-ant-from-stdin\n"]);
    assert.equal(await runCli(["keys", "set", "Anthropic"], process.cwd(), { ...io, stdin }), 0);
    assert.deepEqual(JSON.parse(calls.at(-1).body), { provider: "anthropic", key: "sk-ant-from-stdin" });

    assert.equal(await runCli(["keys"], process.cwd(), io), 0);
    assert.equal(logs.at(-1), "Model keys:\n  openai\n  anthropic");

    // A failing key: the app's line goes under its provider.
    failing.anthropic = {
      message: "Anthropic rejected your key. Add a new one. Letter is answering for now.",
      at: "2026-12-15T10:00:00.000Z",
    };
    assert.equal(await runCli(["keys"], process.cwd(), io), 0);
    assert.equal(
      logs.at(-1),
      "Model keys:\n  openai\n  anthropic\n    Anthropic rejected your key. Add a new one. Letter is answering for now.",
    );
    delete failing.anthropic;

    // A key the provider refuses: the app's sentence, exit 1.
    assert.equal(await runCli(["keys", "set", "openai", "--key", "sk-bad-key-123"], process.cwd(), io), 1);
    assert.match(errors.at(-1), /OpenAI didn't accept that key\./);

    // --from-env reads Letter's own name for the provider's key, never the provider's usual one (which another tool's key
    // lives in); a multi-line pipe and a pipe that never sends are refused, sending nothing.
    assert.equal(
      await runCli(["keys", "set", "openrouter", "--from-env"], process.cwd(), { ...io, env: { LETTER_OPENROUTER_API_KEY: "sk-or-env-1" } }),
      0,
    );
    assert.deepEqual(JSON.parse(calls.at(-1).body), { provider: "openrouter", key: "sk-or-env-1" });
    const sent = calls.length;
    assert.equal(
      await runCli(["keys", "set", "openrouter", "--from-env"], process.cwd(), { ...io, env: { OPENROUTER_API_KEY: "sk-or-usual" } }),
      1,
    );
    assert.match(errors.at(-1), /LETTER_OPENROUTER_API_KEY isn't set\./);
    await assert.rejects(
      runCli(["keys", "set", "openai"], process.cwd(), { ...io, stdin: Readable.from(["A=1\nOPENAI_API_KEY=sk-x\n"]) }),
      /one line/,
    );
    const { PassThrough } = await import("node:stream");
    await assert.rejects(
      runCli(["keys", "set", "openai"], process.cwd(), { ...io, stdin: new PassThrough(), stdinTimeoutMs: 50 }),
      /No key arrived on stdin/,
    );
    assert.equal(calls.length, sent);
    providers = providers.filter((p) => p !== "openrouter");

    // Typesafe: its own env var, the same request.
    assert.equal(
      await runCli(["keys", "set", "typesafe", "--from-env"], process.cwd(), { ...io, env: { LETTER_TYPESAFE_API_KEY: "ts-env-123" } }),
      0,
    );
    assert.deepEqual(JSON.parse(calls.at(-1).body), { provider: "typesafe", key: "ts-env-123" });
    providers = providers.filter((p) => p !== "typesafe");

    // Letter's own gateway and unknown providers are refused locally.
    const before = calls.length;
    assert.equal(await runCli(["keys", "set", "concentrate", "--key", "ck-123456789"], process.cwd(), io), 1);
    assert.equal(await runCli(["keys", "remove", "nope"], process.cwd(), io), 1);
    assert.equal(calls.length, before);

    assert.equal(await runCli(["keys", "remove", "openai"], process.cwd(), io), 0);
    assert.equal(calls.at(-1).method, "DELETE");
    assert.equal(calls.at(-1).search, "?provider=openai");
    assert.deepEqual(providers, ["anthropic"]);
  } finally {
    console.log = origLog;
    console.error = origError;
    await rm(configDir, { recursive: true, force: true });
  }
});

test("letter deploy never uploads an env model key unless --use-env-key", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-envkey-"));
  const configDir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-envkey-cfg-"));
  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));
  const puts = [];
  let openaiError = null;
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.pathname === "/api/agent-sites/deploy") return Response.json({ url: "https://letter.acme.com" });
    if (u.pathname === "/api/settings/model-key") {
      if (init.method === "PUT") {
        puts.push(JSON.parse(init.body));
        return Response.json({
          provider: "anthropic",
          keys: [
            { provider: "openai", error: openaiError },
            { provider: "anthropic", error: null },
          ],
        });
      }
      return Response.json({ keys: [{ provider: "openai", error: openaiError }] });
    }
    throw new Error(`unexpected ${u.pathname}`);
  };
  const env = { LETTER_ANTHROPIC_API_KEY: "sk-ant-env", LETTER_OPENAI_API_KEY: "sk-openai-env" };
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(path.join(dir, "docs", "index.md"), "# Acme\n\nDocs.\n", "utf8");
    assert.equal(await runCli(["init", "--url", "https://acme.com", "--name", "Acme"], dir), 0);
    const io = { configDir, fetchImpl, env, openBrowser: false };
    assert.equal(await runCli(["login", "--key", "ls_env_123", "--url", "https://app.example.test"], dir, io), 0);

    assert.equal(await runCli(["deploy"], dir, io), 0);
    const out = logs.join("\n");
    assert.match(out, /Found LETTER_ANTHROPIC_API_KEY\. To answer on it: letter keys set anthropic --from-env/);
    assert.doesNotMatch(out, /LETTER_OPENAI_API_KEY/, "a provider the org already has a key for says nothing");
    assert.doesNotMatch(out, /sk-ant-env/);
    assert.equal(puts.length, 0);

    logs.length = 0;
    assert.equal(await runCli(["deploy", "--use-env-key"], dir, io), 0);
    assert.deepEqual(puts, [{ provider: "anthropic", key: "sk-ant-env" }]);
    assert.match(logs.join("\n"), /Set your anthropic key from LETTER_ANTHROPIC_API_KEY\./);
    assert.doesNotMatch(logs.join("\n"), /failing/, "a healthy key says nothing");

    // A failing key: one line with the app's words and what to run.
    logs.length = 0;
    openaiError = { message: "Your OpenAI key is out of credit. Letter is answering for now.", at: "2026-12-15T10:00:00.000Z" };
    assert.equal(await runCli(["deploy"], dir, { ...io, env: {} }), 0);
    assert.deepEqual(
      logs.filter((l) => /failing/.test(l)),
      ["Your OpenAI key is failing: Your OpenAI key is out of credit. Letter is answering for now. Run `letter keys set openai`."],
    );
  } finally {
    console.log = origLog;
    await rm(dir, { recursive: true, force: true });
    await rm(configDir, { recursive: true, force: true });
  }
});

test("CLI build reads browser-rendered pages through the signed-in hosted read_url; check --offline never does", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-rendered-"));
  const configDir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-rendered-config-"));
  const origFetch = globalThis.fetch;
  const origLog = console.log;
  const origWarn = console.warn;
  const logs = [];
  console.log = (...a) => logs.push(a.join(" "));
  console.warn = (...a) => logs.push(a.join(" "));
  const mcpCalls = [];
  const shell = `<!doctype html><html><head><title>Converts</title></head><body><div id="root"></div></body></html>`;
  const renderedText = "Converts turns website visitors into booked calls with an AI sales agent that answers questions. ".repeat(6);
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.hostname === "app.letter.test" && url.pathname === "/api/mcp") {
      const body = JSON.parse(init.body);
      mcpCalls.push({ auth: init.headers.authorization, body });
      const payload = { ok: true, url: body.params.arguments.url, title: "Converts", text: renderedText, next_offset: null, link_evidence: { version: 2, scope: "document", truncated: false, links: [] } };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.hostname === "converts.example") {
      if (url.pathname === "/sitemap.xml") return new Response("", { status: 404 });
      return new Response(shell, { status: 200, headers: { "content-type": "text/html" } });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  try {
    await writeFile(
      path.join(dir, "letter.config.mjs"),
      `export default { name: "Converts", siteUrl: "https://converts.example", source: "crawl", outDir: ".letter/dist", maxPages: 3 };\n`,
      "utf8",
    );

    // Not signed in: the thin page is kept and flagged.
    assert.equal(await runCli(["build"], dir, { configDir }), 0);
    assert.equal(mcpCalls.length, 0);
    assert.ok(logs.some((l) => /1 page\(s\) have almost no text.*letter login/.test(l)), logs.join("\n"));

    await writeFile(path.join(configDir, "config.json"), JSON.stringify({ apiKey: "ls_test_key", apiUrl: "https://app.letter.test" }), "utf8");
    logs.length = 0;
    assert.equal(await runCli(["build"], dir, { configDir }), 0);
    assert.equal(mcpCalls.length, 1);
    assert.equal(mcpCalls[0].auth, "Bearer ls_test_key");
    assert.equal(mcpCalls[0].body.params.name, "read_url");
    assert.equal(mcpCalls[0].body.params.arguments.url, "https://converts.example/");
    assert.ok(logs.some((l) => /Read 1 browser-rendered page/.test(l)), logs.join("\n"));
    const index = await readFile(path.join(dir, ".letter", "dist", "pages", "index.md"), "utf8").catch(() => "");
    const passages = await readFile(path.join(dir, ".letter", "dist", "index", "passages.json"), "utf8").catch(() => "");
    assert.match(index + passages, /booked calls with an AI sales agent/);

    // A rebuild reuses the cached rendered read while the raw HTML is unchanged.
    assert.equal(await runCli(["build"], dir, { configDir }), 0);
    assert.equal(mcpCalls.length, 1);

    // check --offline never reads through the hosted endpoint, even with no cached read.
    await rm(path.join(dir, ".letter", "rendered.json"), { force: true });
    await runCli(["check", "--offline"], dir, { configDir }).catch(() => 1);
    assert.equal(mcpCalls.length, 1);

    // A missing scope stops hosted reads and says to log in again.
    await rm(path.join(dir, ".letter", "rendered.json"), { force: true });
    globalThis.fetch = ((prev) => async (input, init) => {
      if (String(input).endsWith("/api/mcp")) {
        mcpCalls.push({});
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: "API key is not authorized for capability site:read" }] } }), { status: 200 });
      }
      return prev(input, init);
    })(globalThis.fetch);
    logs.length = 0;
    assert.equal(await runCli(["build"], dir, { configDir }), 0);
    assert.ok(logs.some((l) => /almost no text.*letter login` again/.test(l)), logs.join("\n"));
  } finally {
    globalThis.fetch = origFetch;
    console.log = origLog;
    console.warn = origWarn;
    await rm(dir, { recursive: true, force: true });
    await rm(configDir, { recursive: true, force: true });
  }
});

test("init and build each name the next command; init ignores .letter/ in a git repo, creating .gitignore", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-next-"));
  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(path.join(dir, "docs", "index.md"), "# Acme\n\nAcme plans your week.\n", "utf8");
    // Not a git repo: no .gitignore is created.
    assert.equal(await runCli(["init", "--url", "https://acme.com", "--name", "Acme"], dir), 0);
    await assert.rejects(stat(path.join(dir, ".gitignore")));
    assert.equal(logs.at(-1), "Next: letter build");

    // A git repo without one: it is created with .letter/.
    await mkdir(path.join(dir, ".git"));
    assert.equal(await runCli(["init", "--force", "--url", "https://acme.com", "--name", "Acme"], dir), 0);
    assert.equal(await readFile(path.join(dir, ".gitignore"), "utf8"), ".letter/\n");

    logs.length = 0;
    assert.equal(await runCli(["build"], dir), 0);
    assert.equal(logs.at(-1), "Next: letter deploy");
  } finally {
    console.log = origLog;
    await rm(dir, { recursive: true, force: true });
  }
});

test("init for a crawl writes no contentDirs; a client-rendered page is warned about once, a short static page never", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-cli-crawl-"));
  const warns = [];
  const origWarn = console.warn;
  const origLog = console.log;
  const origFetch = globalThis.fetch;
  console.warn = (...args) => warns.push(args.join(" "));
  console.log = () => {};
  const long = "Acme plans your week so your team meets less and ships more. ".repeat(8);
  const pages = {
    "/": `<html><head><title>Acme</title></head><body><a href="/index.html">Home</a><a href="/app/">App</a><a href="/app/index.html">App</a><a href="/pricing">Pricing</a><main><h1>Acme</h1><p>${long}</p></main></body></html>`,
    "/app": `<html><head><title>App</title></head><body><div id="root"></div><script src="/app.js"></script></body></html>`,
    "/pricing": `<html><head><title>Pricing</title></head><body><main><h1>Pricing</h1><p>Free for five people.</p></main></body></html>`,
  };
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname !== "acme.example") throw new Error(`unexpected fetch ${url}`);
    const p = url.pathname.replace(/\/index\.html$|\/$/, "") || "/";
    if (!pages[p]) return new Response("", { status: 404 });
    return new Response(pages[p], { status: 200, headers: { "content-type": "text/html" } });
  };
  try {
    assert.equal(await runCli(["init", "https://acme.example", "--name", "Acme"], dir, { nonInteractive: true, configDir: path.join(dir, "home") }), 0);
    assert.doesNotMatch(await readFile(path.join(dir, "letter.config.mjs"), "utf8"), /contentDirs/);
    assert.equal(await runCli(["build"], dir, { configDir: path.join(dir, "home") }), 0);
    const thin = warns.filter((w) => /almost no text/.test(w));
    assert.equal(thin.length, 1, warns.join("\n"));
    assert.match(thin[0], /^Warning: 1 page\(s\)/);
    const twins = (await readdir(path.join(dir, ".letter", "dist", "pages"), { recursive: true })).sort();
    assert.deepEqual(twins, ["app.md", "index.md", "pricing.md"]);
  } finally {
    globalThis.fetch = origFetch;
    console.warn = origWarn;
    console.log = origLog;
    await rm(dir, { recursive: true, force: true });
  }
});

test("deploy --target node writes a server once, never over the person's file, and it serves /, /llms.txt and /mcp", async () => {
  // Inside the package, so the server's `@letterstory/letter/node` import resolves to this build.
  const dir = await mkdtemp(path.join(path.dirname(new URL(import.meta.url).pathname), ".tmp-node-"));
  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));
  let child;
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(path.join(dir, "docs", "pricing.md"), "# Pricing\n\nAcme is free for five people.\n", "utf8");
    assert.equal(await runCli(["init", "--url", "https://acme.com", "--name", "Acme"], dir), 0);
    logs.length = 0;
    assert.equal(await runCli(["deploy", "--target", "node"], dir), 0);
    assert.ok(logs.includes("Bundle ready at .letter/dist. Wrote letter-server.mjs to serve it."), logs.join("\n"));
    assert.match(logs.at(-1), /^Start it: (npm install @letterstory\/letter && )?node letter-server\.mjs/);

    const port = await new Promise((resolve) => {
      const probe = http.createServer().listen(0, "127.0.0.1", () => {
        const { port } = probe.address();
        probe.close(() => resolve(port));
      });
    });
    const { spawn } = await import("node:child_process");
    child = spawn(process.execPath, ["letter-server.mjs"], { cwd: dir, env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" } });
    await new Promise((resolve, reject) => {
      child.stdout.on("data", (d) => /listening/.test(String(d)) && resolve());
      child.stderr.on("data", (d) => reject(new Error(String(d))));
      child.on("exit", (code) => reject(new Error(`server exited ${code}`)));
    });
    const base = `http://127.0.0.1:${port}`;
    assert.equal((await fetch(`${base}/`)).status, 200);
    assert.match(await (await fetch(`${base}/llms.txt`)).text(), /^# Acme/);
    const mcp = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.deepEqual((await mcp.json()).result.tools.map((t) => t.name), ["ask", "send_feedback"]);

    // A folder name with URL characters is still that folder.
    await rm(path.join(dir, "letter-server.mjs"));
    const configPath = path.join(dir, "letter.config.mjs");
    await writeFile(configPath, (await readFile(configPath, "utf8")).replace(".letter/dist", ".letter/dist#prod 100%"), "utf8");
    assert.equal(await runCli(["deploy", "--target", "node"], dir), 0);
    const { distDir } = await import(`data:text/javascript,${encodeURIComponent(
      (await readFile(path.join(dir, "letter-server.mjs"), "utf8"))
        .split("const port")[0]
        .replace(/import \{ createNodeServer.*\n/, "")
        .replaceAll("import.meta.url", JSON.stringify(pathToFileURL(path.join(dir, "letter-server.mjs")).href)) + "export { distDir };",
    )}`);
    assert.equal(distDir, path.join(dir, ".letter", "dist#prod 100%"));
    assert.match(await readFile(path.join(distDir, "llms.txt"), "utf8"), /^# Acme/);
    await writeFile(configPath, (await readFile(configPath, "utf8")).replace("dist#prod 100%", "dist"), "utf8");

    // A server file the person already has is kept as it is.
    await writeFile(path.join(dir, "letter-server.mjs"), "// mine\n", "utf8");
    logs.length = 0;
    assert.equal(await runCli(["deploy", "--target", "node"], dir), 0);
    assert.equal(await readFile(path.join(dir, "letter-server.mjs"), "utf8"), "// mine\n");
    assert.ok(logs.includes("Bundle ready at .letter/dist. Kept your letter-server.mjs."), logs.join("\n"));
  } finally {
    child?.kill();
    console.log = origLog;
    await rm(dir, { recursive: true, force: true });
  }
});
