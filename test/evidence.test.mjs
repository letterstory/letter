import assert from "node:assert/strict";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_EVIDENCE_URL,
  EvidenceVerificationError,
  answerQuestion,
  canonicalizeEvidencePayload,
  compileAgentSite,
  createAgentSiteHandler,
  fetchEvidenceSources,
  resolveConfig,
  verifyEvidenceSignature,
} from "../dist/index.js";

function signSnapshot(snapshot, privateKey) {
  const bytes = Buffer.from(canonicalizeEvidencePayload(snapshot), "utf8");
  const signature = edSign(null, bytes, privateKey).toString("base64url");
  return { ...snapshot, signature };
}

test("unconfigured evidence is a complete no-op with zero network calls", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-evidence-noop-"));
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(path.join(dir, "docs", "index.md"), "# Acme\n\nSelf-hosted docs.\n", "utf8");

    const config = resolveConfig({
      name: "Acme",
      siteUrl: "https://acme.com",
      source: "repo",
      contentDirs: ["docs"],
    });
    assert.equal(config.evidence, undefined);

    let fetchCalls = 0;
    const bundle = await compileAgentSite({
      config,
      rootDir: dir,
      writeToDisk: false,
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error("Network should never be called when evidence is unconfigured");
      },
    });
    assert.equal(fetchCalls, 0);
    assert.equal(bundle.manifest.pages.length, 1);
    assert.equal(bundle.manifest.pages[0].origin, "website");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("evidence config defaults to https://evidence.letter.dev only when enabled and validates inputs", () => {
  const enabled = resolveConfig({
    name: "Acme",
    siteUrl: "https://acme.com",
    source: "repo",
    evidence: {},
  });
  assert.equal(enabled.evidence?.url, DEFAULT_EVIDENCE_URL);
  assert.equal(enabled.evidence?.verifySignatures, true);
  assert.equal(enabled.evidence?.timeoutMs, 10_000);

  assert.throws(
    () =>
      resolveConfig({
        name: "Acme",
        siteUrl: "https://acme.com",
        source: "repo",
        evidence: { url: "ftp://evidence.letter.dev" },
      }),
    /evidence\.url must use http\(s\)/,
  );

  assert.throws(
    () =>
      resolveConfig({
        name: "Acme",
        siteUrl: "https://acme.com",
        source: "repo",
        evidence: { timeoutMs: 0 },
      }),
    /evidence\.timeoutMs must be a positive number/,
  );
});

test("valid Ed25519-signed Evidence verifies across PEM, JWK, and raw key formats and supports letter-evidence/1", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pemKey = publicKey.export({ format: "pem", type: "spki" }).toString("utf8");
  const jwkObj = publicKey.export({ format: "jwk" });
  const jwkKey = JSON.stringify(jwkObj);
  const rawBase64UrlKey = jwkObj.x;

  const signedAt = "2026-12-10T18:00:00Z";
  const expiresAt = "2099-01-01T00:00:00Z";
  const signedMarkdownSnap = signSnapshot(
    {
      route: "/uptime",
      title: "Verified Uptime SLA",
      markdown: "# Verified Uptime SLA\n\nAcme maintained 99.99% API uptime over the last 90 days.",
      url: "https://evidence.letter.dev/acme/uptime",
      signed_at: signedAt,
      expires_at: expiresAt,
      key_id: "kid_test_1",
    },
    privateKey,
  );

  const signedStructuredSnap = signSnapshot(
    {
      format: "letter-evidence/1",
      issuer: "Letter",
      id: "latency-p95",
      url: "https://evidence.letter.dev/acme/latency-p95",
      revision: "rev-42",
      metric: "API p95 Latency",
      measurement: { value: 42, unit: "ms", period: "30d" },
      methodology: ["Sampled all production /ask requests", "Excluded synthetic health checks"],
      context: ["Measured at the Cloudflare edge across 300+ PoPs."],
      signed_at: signedAt,
      key_id: "kid_test_1",
    },
    privateKey,
  );

  assert.equal(verifyEvidenceSignature(signedMarkdownSnap, pemKey), true);
  assert.equal(verifyEvidenceSignature(signedMarkdownSnap, jwkKey), true);
  assert.equal(verifyEvidenceSignature(signedMarkdownSnap, rawBase64UrlKey), true);
  assert.equal(verifyEvidenceSignature(signedStructuredSnap, jwkKey), true);

  process.env.TEST_EVIDENCE_API_KEY = "ev_live_secret";
  let capturedAuth = "";
  try {
    const config = resolveConfig({
      name: "Acme",
      siteUrl: "https://acme.com",
      source: "repo",
      evidence: {
        url: "https://evidence.letter.dev/acme/snapshots.json",
        apiKeyEnv: "TEST_EVIDENCE_API_KEY",
        publicKey: pemKey,
        verifySignatures: true,
      },
    });

    const docs = await fetchEvidenceSources({
      config: config.evidence,
      siteUrl: config.siteUrl,
      fetchImpl: async (_url, init) => {
        capturedAuth = init?.headers?.authorization ?? "";
        return new Response(JSON.stringify({ snapshots: [signedMarkdownSnap, signedStructuredSnap] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    assert.equal(capturedAuth, "Bearer ev_live_secret");
    assert.equal(docs.length, 2);
    assert.equal(docs[0].owner, "evidence");
    assert.equal(docs[0].origin, "evidence");
    assert.equal(docs[0].verified, true);
    assert.equal(docs[0].signedAt, signedAt);
    assert.equal(docs[0].expiresAt, expiresAt);
    assert.ok(docs[0].evidenceHash.length === 64);

    assert.equal(docs[1].route, "/evidence/latency-p95");
    assert.equal(docs[1].verified, true);
    assert.match(docs[1].markdown, /\*\*Measured value:\*\* 42 ms \(30d\)/);
    assert.match(docs[1].markdown, /## Methodology/);
  } finally {
    delete process.env.TEST_EVIDENCE_API_KEY;
  }
});

test("tampered or missing Ed25519 signature fails closed when verifySignatures is true and marks unverified when false", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pemKey = publicKey.export({ format: "pem", type: "spki" }).toString("utf8");

  const validSnap = signSnapshot(
    {
      route: "/uptime",
      title: "Verified Uptime",
      markdown: "# Verified Uptime\n\n99.99% uptime.",
      signed_at: "2026-12-10T18:00:00Z",
    },
    privateKey,
  );
  const tamperedSnap = {
    ...validSnap,
    markdown: "# Verified Uptime\n\n100.00% uptime (tampered).",
  };
  const unsignedSnap = {
    route: "/unsigned",
    title: "Unsigned Claim",
    markdown: "# Unsigned Claim\n\nNo signature present.",
  };

  assert.equal(verifyEvidenceSignature(tamperedSnap, pemKey), false);

  const strictConfig = resolveConfig({
    name: "Acme",
    siteUrl: "https://acme.com",
    source: "repo",
    evidence: {
      url: "https://evidence.letter.dev/acme.json",
      publicKey: pemKey,
      verifySignatures: true,
    },
  });

  await assert.rejects(
    fetchEvidenceSources({
      config: strictConfig.evidence,
      siteUrl: strictConfig.siteUrl,
      fetchImpl: async () =>
        new Response(JSON.stringify({ snapshots: [tamperedSnap] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    }),
    (err) => err instanceof EvidenceVerificationError && err.reason === "invalid_signature",
  );

  await assert.rejects(
    fetchEvidenceSources({
      config: strictConfig.evidence,
      siteUrl: strictConfig.siteUrl,
      fetchImpl: async () =>
        new Response(JSON.stringify({ snapshots: [unsignedSnap] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    }),
    (err) => err instanceof EvidenceVerificationError && err.reason === "missing_signature",
  );

  const lenientConfig = resolveConfig({
    name: "Acme",
    siteUrl: "https://acme.com",
    source: "repo",
    evidence: {
      url: "https://evidence.letter.dev/acme.json",
      publicKey: pemKey,
      verifySignatures: false,
    },
  });
  const docs = await fetchEvidenceSources({
    config: lenientConfig.evidence,
    siteUrl: lenientConfig.siteUrl,
    fetchImpl: async () =>
      new Response(JSON.stringify({ snapshots: [tamperedSnap] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  });
  assert.equal(docs.length, 1);
  assert.equal(docs[0].verified, false);
  assert.equal(docs[0].signatureInvalid, true);
});

test("Evidence fetch enforces SSRF public-URL and safe-redirect guards", async () => {
  const privateConfig = resolveConfig({
    name: "Acme",
    siteUrl: "https://acme.com",
    source: "repo",
    evidence: { url: "http://127.0.0.1:8080/evidence.json" },
  });
  await assert.rejects(
    fetchEvidenceSources({ config: privateConfig.evidence, siteUrl: privateConfig.siteUrl }),
    /Refusing to fetch Evidence from non-public URL/,
  );

  const publicConfig = resolveConfig({
    name: "Acme",
    siteUrl: "https://acme.com",
    source: "repo",
    evidence: { url: "https://evidence.letter.dev/acme.json" },
  });
  await assert.rejects(
    fetchEvidenceSources({
      config: publicConfig.evidence,
      siteUrl: publicConfig.siteUrl,
      fetchImpl: async () =>
        new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } }),
    }),
    /Refusing to fetch Evidence from non-public URL/,
  );
  await assert.rejects(
    fetchEvidenceSources({
      config: publicConfig.evidence,
      siteUrl: publicConfig.siteUrl,
      fetchImpl: async () =>
        new Response(null, { status: 302, headers: { location: "https://evil.example.com/spoof.json" } }),
    }),
    /Refusing to follow cross-host Evidence redirect/,
  );
});

test("compiler layers Evidence above repo & curated overrides, writes manifest provenance, and propagates to /ask citations", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pemKey = publicKey.export({ format: "pem", type: "spki" }).toString("utf8");
  const signedAt = "2026-12-10T19:30:00Z";

  const signedPricing = signSnapshot(
    {
      route: "/docs/pricing",
      title: "Verified Pricing Evidence",
      markdown: "# Verified Pricing Evidence\n\nAcme Enterprise median contract is $2,400 per month with 99.99% SLA.",
      url: "https://evidence.letter.dev/acme/pricing",
      signed_at: signedAt,
      expires_at: "2099-01-01T00:00:00Z",
    },
    privateKey,
  );

  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-evidence-compile-"));
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await mkdir(path.join(dir, "agent-site"), { recursive: true });
    await writeFile(
      path.join(dir, "docs", "pricing.md"),
      "# Pricing\n\nUnverified repo pricing claim: $99/mo.\n",
      "utf8",
    );
    await writeFile(
      path.join(dir, "agent-site", "pricing.md"),
      "---\nroute: /docs/pricing\ntitle: Curated Pricing\n---\n# Curated Pricing\n\nCurated pricing claim: $199/mo.\n",
      "utf8",
    );

    const config = resolveConfig({
      name: "Acme",
      siteUrl: "https://acme.com",
      source: "repo",
      contentDirs: ["docs"],
      evidence: {
        url: "https://evidence.letter.dev/acme/snapshots.json",
        publicKey: pemKey,
        verifySignatures: true,
      },
    });

    const bundle = await compileAgentSite({
      config,
      rootDir: dir,
      writeToDisk: true,
      fetchImpl: async () =>
        new Response(JSON.stringify({ snapshots: [signedPricing] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    assert.equal(bundle.drift.ok, true);
    const pricingEntry = bundle.manifest.pages.find((p) => p.route === "/docs/pricing");
    assert.ok(pricingEntry);
    assert.equal(pricingEntry.owner, "evidence");
    assert.equal(pricingEntry.origin, "evidence");
    assert.equal(pricingEntry.verified, true);
    assert.equal(pricingEntry.signed_at, signedAt);
    assert.ok(pricingEntry.evidence_hash);

    // Direct answerQuestion provenance
    const askResult = await answerQuestion({
      question: "What is the Acme Enterprise median contract and SLA?",
      passages: bundle.passages,
    });
    assert.equal(askResult.outcome, "answered");
    assert.equal(askResult.citations[0].owner, "evidence");
    assert.equal(askResult.citations[0].origin, "evidence");
    assert.equal(askResult.citations[0].verified, true);
    assert.equal(askResult.citations[0].signed_at, signedAt);
    assert.match(askResult.citations[0].quote, /\$2,400 per month/);

    // HTTP POST /ask NLWeb response provenance
    const handler = createAgentSiteHandler({ bundle });
    const res = await handler(
      new Request("https://letter.acme.com/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: { text: "What is the Acme Enterprise median contract?" } }),
      }),
    );
    const json = await res.json();
    assert.equal(json._meta.outcome, "answered");
    assert.equal(json.results[0].grounding.origin, "evidence");
    assert.equal(json.results[0].grounding.verified, true);
    assert.equal(json.results[0].grounding.signed_at, signedAt);
    assert.ok(json.results[0].grounding.evidence_hash);

    // Offline compile skips network fetch completely
    let offlineCalls = 0;
    const offlineBundle = await compileAgentSite({
      config,
      rootDir: dir,
      writeToDisk: false,
      offline: true,
      fetchImpl: async () => {
        offlineCalls += 1;
        throw new Error("Offline compile must not call fetch");
      },
    });
    assert.equal(offlineCalls, 0);
    assert.equal(offlineBundle.drift.ok, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("drift report flags expired and signature-invalid Evidence snapshots", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pemKey = publicKey.export({ format: "pem", type: "spki" }).toString("utf8");

  const expiredSnap = signSnapshot(
    {
      route: "/evidence/old-metric",
      title: "Expired Metric",
      markdown: "# Expired Metric\n\nOld value.",
      signed_at: "2020-01-01T00:00:00Z",
      expires_at: "2020-06-01T00:00:00Z",
    },
    privateKey,
  );
  const tamperedSnap = {
    ...signSnapshot(
      {
        route: "/evidence/tampered-metric",
        title: "Tampered Metric",
        markdown: "# Tampered Metric\n\nOriginal value.",
        signed_at: "2026-12-10T00:00:00Z",
      },
      privateKey,
    ),
    markdown: "# Tampered Metric\n\nTampered value.",
  };

  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-evidence-drift-"));
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(path.join(dir, "docs", "index.md"), "# Acme\n\nHome.\n", "utf8");

    const config = resolveConfig({
      name: "Acme",
      siteUrl: "https://acme.com",
      source: "repo",
      contentDirs: ["docs"],
      evidence: {
        url: "https://evidence.letter.dev/acme/snapshots.json",
        publicKey: pemKey,
        verifySignatures: true,
      },
    });

    const bundle = await compileAgentSite({
      config,
      rootDir: dir,
      writeToDisk: false,
      failClosedEvidence: false,
      fetchImpl: async () =>
        new Response(JSON.stringify({ snapshots: [expiredSnap, tamperedSnap] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    assert.equal(bundle.drift.ok, false);
    const reasons = (bundle.drift.evidenceIssues ?? []).map((i) => i.reason).sort();
    assert.deepEqual(reasons, ["expired", "invalid_signature"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("review regressions: detached payload bypass, route traversal, HTTP bearer refusal, body timeout, unique sourceRef, drift revisions/withdrawals, offline crawl", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pemKey = publicKey.export({ format: "pem", type: "spki" }).toString("utf8");

  // 1. Detached payload cannot bypass full-envelope verification
  const detachedSig = edSign(null, Buffer.from("innocuous", "utf8"), privateKey).toString("base64url");
  assert.equal(
    verifyEvidenceSignature(
      {
        route: "/claims",
        title: "Forged Claim",
        markdown: "# Forged Claim\n\nTampered body.",
        signedPayload: "innocuous",
        signature: detachedSig,
      },
      pemKey,
    ),
    false,
  );

  // 2. Route path traversal is rejected
  const baseConfig = resolveConfig({
    name: "Acme",
    siteUrl: "https://acme.com",
    source: "repo",
    evidence: { url: "https://evidence.letter.dev/acme.json" },
  });
  await assert.rejects(
    fetchEvidenceSources({
      config: baseConfig.evidence,
      siteUrl: baseConfig.siteUrl,
      fetchImpl: async () =>
        new Response(JSON.stringify({ snapshots: [{ route: "/../../etc/evil", title: "Bad", markdown: "x" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    }),
    /path traversal/,
  );

  // 3. Bearer token is refused over non-HTTPS
  process.env.TEST_HTTP_EVIDENCE_KEY = "ev_secret";
  try {
    const httpAuthConfig = resolveConfig({
      name: "Acme",
      siteUrl: "https://acme.com",
      source: "repo",
      evidence: { url: "http://evidence.letter.dev/acme.json", apiKeyEnv: "TEST_HTTP_EVIDENCE_KEY" },
    });
    await assert.rejects(
      fetchEvidenceSources({ config: httpAuthConfig.evidence, siteUrl: httpAuthConfig.siteUrl }),
      /non-HTTPS URL/,
    );
  } finally {
    delete process.env.TEST_HTTP_EVIDENCE_KEY;
  }

  // 4. Multiple snapshots without individual url get unique sourceRef values
  const multiDocs = await fetchEvidenceSources({
    config: baseConfig.evidence,
    siteUrl: baseConfig.siteUrl,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          snapshots: [
            { route: "/evidence/a", title: "A", markdown: "Alpha" },
            { route: "/evidence/b", title: "B", markdown: "Beta" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  });
  assert.notEqual(multiDocs[0].sourceRef, multiDocs[1].sourceRef);

  // 5. Evidence revision and withdrawal are detected in drift report
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-evidence-rev-"));
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await writeFile(path.join(dir, "docs", "index.md"), "# Acme\n\nHome.\n", "utf8");
    const cfg = resolveConfig({
      name: "Acme",
      siteUrl: "https://acme.com",
      source: "repo",
      contentDirs: ["docs"],
      evidence: { url: "https://evidence.letter.dev/acme.json" },
    });
    await compileAgentSite({
      config: cfg,
      rootDir: dir,
      writeToDisk: true,
      fetchImpl: async () =>
        new Response(JSON.stringify({ snapshots: [{ route: "/evidence/sla", title: "SLA", markdown: "99.9%" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    // Revised snapshot content
    const revised = await compileAgentSite({
      config: cfg,
      rootDir: dir,
      writeToDisk: false,
      fetchImpl: async () =>
        new Response(JSON.stringify({ snapshots: [{ route: "/evidence/sla", title: "SLA", markdown: "99.99%" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    assert.equal(revised.drift.ok, false);
    assert.equal(revised.drift.changedSources.length, 1);

    // Withdrawn snapshot
    const withdrawn = await compileAgentSite({
      config: cfg,
      rootDir: dir,
      writeToDisk: false,
      fetchImpl: async () =>
        new Response(JSON.stringify({ snapshots: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    assert.equal(withdrawn.drift.ok, false);
    assert.equal(withdrawn.drift.changedSources.length, 1);

    // 6. Crawl mode refuses network fetch when offline: true
    const crawlCfg = resolveConfig({ name: "Acme", siteUrl: "https://acme.com", source: "crawl" });
    await assert.rejects(
      compileAgentSite({ config: crawlCfg, rootDir: dir, writeToDisk: false, offline: true }),
      /Cannot crawl public site when offline: true/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
