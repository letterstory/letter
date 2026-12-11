import { createPublicKey, verify as cryptoVerify, type KeyObject } from "node:crypto";
import type { ResolvedEvidenceConfig } from "../config.js";
import { isSafePublicUrl } from "./crawl.js";
import { sha256, type SourceDocument } from "./repo.js";

/** SPKI DER preamble for a raw 32-byte Ed25519 public key (RFC 8410). */
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const MAX_REDIRECTS = 5;

export interface EvidenceSnapshot {
  id?: string;
  slug?: string;
  route?: string;
  title?: string;
  metric?: string;
  markdown?: string;
  content?: string;
  canonicalUrl?: string;
  url?: string;
  sourceRef?: string;
  signedAt?: string;
  signed_at?: string;
  expiresAt?: string;
  expires_at?: string;
  evidenceHash?: string;
  evidence_hash?: string;
  signature?: string;
  key_id?: string;
  payload?: string;
  signedPayload?: string;
  revision?: string;
  measurement?: { value?: unknown; unit?: string; period?: string };
  methodology?: string[];
  context?: string[];
  [key: string]: unknown;
}

export interface EvidenceDocument extends SourceDocument {
  owner: "evidence";
  origin: "evidence";
  evidenceHash: string;
  verified: boolean;
  signedAt?: string;
  expiresAt?: string;
  signatureInvalid?: boolean;
}

export class EvidenceVerificationError extends Error {
  readonly route: string;
  readonly reason: "invalid_signature" | "missing_signature" | "invalid_public_key";

  constructor(route: string, reason: "invalid_signature" | "missing_signature" | "invalid_public_key", message: string) {
    super(message);
    this.name = "EvidenceVerificationError";
    this.route = route;
    this.reason = reason;
  }
}

/**
 * Deterministic JSON canonicalization (sorted keys, compact JSON), compatible with
 * Letter's letter-evidence/1 signing canonicalizer.
 */
export function canonicalizeEvidencePayload(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Cannot canonicalize non-finite number: ${value}`);
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalizeEvidencePayload(item))).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort();
    const parts = keys.map((k) => `${JSON.stringify(k)}:${canonicalizeEvidencePayload(record[k])}`);
    return `{${parts.join(",")}}`;
  }
  throw new Error(`Cannot canonicalize value of type ${typeof value}`);
}

export function parseEd25519PublicKey(publicKey: string): KeyObject {
  const trimmed = publicKey.trim();
  let keyObj: KeyObject;
  if (trimmed.startsWith("-----BEGIN")) {
    keyObj = createPublicKey(trimmed);
  } else if (trimmed.startsWith("{")) {
    const jwk = JSON.parse(trimmed) as Record<string, unknown>;
    keyObj = createPublicKey({ key: jwk, format: "jwk" });
  } else {
    let raw: Buffer;
    if (/^[0-9a-f]{64}$/i.test(trimmed)) {
      raw = Buffer.from(trimmed, "hex");
    } else if (/[-_]/.test(trimmed)) {
      raw = Buffer.from(trimmed, "base64url");
    } else {
      raw = Buffer.from(trimmed, "base64");
    }
    if (raw.length !== 32) {
      throw new Error(`Ed25519 raw public key must be 32 bytes (got ${raw.length})`);
    }
    keyObj = createPublicKey({
      key: Buffer.concat([SPKI_ED25519_PREFIX, raw]),
      format: "der",
      type: "spki",
    });
  }
  if (keyObj.asymmetricKeyType !== "ed25519") {
    throw new Error(`Expected Ed25519 public key, got ${keyObj.asymmetricKeyType ?? "unknown"}`);
  }
  return keyObj;
}

function decodeEd25519Signature(signature: string): Buffer | null {
  const trimmed = signature.trim();
  if (!trimmed) return null;
  let bytes: Buffer;
  if (/^[0-9a-f]{128}$/i.test(trimmed)) {
    bytes = Buffer.from(trimmed, "hex");
  } else if (/[-_]/.test(trimmed)) {
    bytes = Buffer.from(trimmed, "base64url");
  } else {
    bytes = Buffer.from(trimmed, "base64");
  }
  return bytes.length === 64 ? bytes : null;
}

/**
 * Verifies an Ed25519 signature over the canonicalized JSON of the Evidence
 * snapshot (with `signature` omitted), authenticating every published field.
 */
export function verifyEvidenceSignature(snapshot: EvidenceSnapshot, publicKey: string): boolean {
  if (typeof snapshot.signature !== "string" || !snapshot.signature.trim()) {
    return false;
  }
  const sigBytes = decodeEd25519Signature(snapshot.signature);
  if (!sigBytes) return false;

  const keyObj = parseEd25519PublicKey(publicKey);
  const { signature: _sig, ...unsigned } = snapshot;
  const canonical = Buffer.from(canonicalizeEvidencePayload(unsigned), "utf8");
  return cryptoVerify(null, canonical, keyObj, sigBytes);
}

function slugify(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "snapshot";
}

function normalizeRoute(rawRoute: string | undefined, fallbackSlug: string): string {
  if (!rawRoute || !rawRoute.trim()) {
    return `/evidence/${slugify(fallbackSlug)}`;
  }
  const trimmed = rawRoute.trim();
  if (trimmed.includes("\\") || trimmed.includes("\0")) {
    throw new Error(`Invalid Evidence route (illegal path character): "${rawRoute}"`);
  }
  const segments = trimmed.split("/").filter(Boolean);
  for (const seg of segments) {
    if (seg === "." || seg === ".." || seg.includes("..")) {
      throw new Error(`Invalid Evidence route (path traversal): "${rawRoute}"`);
    }
  }
  return segments.length === 0 ? "/" : `/${segments.join("/")}`;
}

function renderSnapshotMarkdown(snapshot: EvidenceSnapshot, title: string): string {
  const rawBody =
    typeof snapshot.markdown === "string" && snapshot.markdown.trim()
      ? snapshot.markdown.trim()
      : typeof snapshot.content === "string" && snapshot.content.trim()
        ? snapshot.content.trim()
        : null;
  if (rawBody) {
    return rawBody.startsWith("# ") ? rawBody : `# ${title}\n\n${rawBody}`;
  }

  const lines: string[] = [`# ${title}`];
  if (snapshot.measurement && snapshot.measurement.value !== undefined) {
    const unit = snapshot.measurement.unit ? ` ${snapshot.measurement.unit}` : "";
    const period = snapshot.measurement.period ? ` (${snapshot.measurement.period})` : "";
    lines.push("", `**Measured value:** ${String(snapshot.measurement.value)}${unit}${period}`);
  }
  if (Array.isArray(snapshot.context) && snapshot.context.length > 0) {
    lines.push("", ...snapshot.context.map((p) => String(p).trim()).filter(Boolean));
  }
  if (Array.isArray(snapshot.methodology) && snapshot.methodology.length > 0) {
    lines.push("", "## Methodology", ...snapshot.methodology.map((step) => `- ${String(step).trim()}`));
  }
  if (snapshot.revision) {
    lines.push("", `Revision: ${snapshot.revision}`);
  }
  return lines.join("\n");
}

function extractSnapshots(payload: unknown): EvidenceSnapshot[] {
  if (Array.isArray(payload)) {
    return payload.filter((item): item is EvidenceSnapshot => Boolean(item && typeof item === "object"));
  }
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    for (const key of ["snapshots", "documents", "items"]) {
      if (Array.isArray(record[key])) {
        return (record[key] as unknown[]).filter(
          (item): item is EvidenceSnapshot => Boolean(item && typeof item === "object"),
        );
      }
    }
    return [record as EvidenceSnapshot];
  }
  return [];
}

async function fetchEvidenceWithSafeRedirects(
  startUrl: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  fetchFn: typeof fetch,
): Promise<{ res: Response; finalUrl: string }> {
  let currentUrl = startUrl;
  const expectedHostname = new URL(startUrl).hostname.toLowerCase();
  let requireHttps = new URL(startUrl).protocol === "https:";

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isSafePublicUrl(currentUrl)) {
      throw new Error(`Refusing to fetch Evidence from non-public URL: ${currentUrl}`);
    }
    const parsed = new URL(currentUrl);
    if (parsed.hostname.toLowerCase() !== expectedHostname) {
      throw new Error(`Refusing to follow cross-host Evidence redirect to ${currentUrl}`);
    }
    if (requireHttps && parsed.protocol !== "https:") {
      throw new Error(`Refusing to follow HTTPS-to-HTTP Evidence redirect to ${currentUrl}`);
    }
    if (parsed.protocol === "https:") requireHttps = true;

    const res = await fetchFn(currentUrl, {
      headers,
      redirect: "manual",
      signal,
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) return { res, finalUrl: currentUrl };
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    return { res, finalUrl: currentUrl };
  }
  throw new Error(`Too many redirects while fetching Evidence from ${startUrl}`);
}

export async function fetchEvidenceSources(options: {
  config: ResolvedEvidenceConfig;
  siteUrl: string;
  fetchImpl?: typeof fetch;
  /** Override verifySignatures behavior (e.g. false during non-throwing inspection in `letter check`). */
  failClosed?: boolean;
}): Promise<EvidenceDocument[]> {
  const { config, siteUrl } = options;
  if (!isSafePublicUrl(config.url)) {
    throw new Error(`Refusing to fetch Evidence from non-public URL: ${config.url}`);
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": "LetterAgentSiteCompiler/0.2 (+https://letter.dev)",
  };
  if (config.apiKeyEnv) {
    const apiKey = process.env[config.apiKeyEnv]?.trim();
    if (apiKey) {
      if (new URL(config.url).protocol !== "https:") {
        throw new Error(`Refusing to send Evidence Bearer API key over non-HTTPS URL: ${config.url}`);
      }
      headers["authorization"] = `Bearer ${apiKey}`;
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  let finalUrl: string;
  let parsedBody: unknown;
  try {
    const fetched = await fetchEvidenceWithSafeRedirects(config.url, headers, controller.signal, fetchFn);
    finalUrl = fetched.finalUrl;
    if (!fetched.res.ok) {
      throw new Error(
        `Failed to fetch Evidence from ${config.url}: HTTP ${fetched.res.status} ${fetched.res.statusText}`.trim(),
      );
    }
    try {
      parsedBody = await fetched.res.json();
    } catch (err) {
      if (controller.signal.aborted) {
        throw new Error(`Timed out reading Evidence response body from ${config.url} after ${config.timeoutMs}ms`);
      }
      throw new Error(
        `Invalid JSON response from Evidence endpoint ${config.url}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } finally {
    clearTimeout(timer);
  }

  const snapshots = extractSnapshots(parsedBody);
  const shouldFailClosed = options.failClosed ?? config.verifySignatures;

  // Validate publicKey up front if configured.
  if (config.publicKey) {
    try {
      parseEd25519PublicKey(config.publicKey);
    } catch (err) {
      if (shouldFailClosed) {
        throw new EvidenceVerificationError(
          config.url,
          "invalid_public_key",
          `Invalid Evidence Ed25519 publicKey: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  const docs: EvidenceDocument[] = [];
  for (let i = 0; i < snapshots.length; i++) {
    const snap = snapshots[i];
    const fallbackSlug = snap.slug || snap.id || snap.title || snap.metric || `snapshot-${i + 1}`;
    const route = normalizeRoute(snap.route, fallbackSlug);
    const title = (snap.title || snap.metric || route).trim();
    const markdown = renderSnapshotMarkdown(snap, title);
    const signedAt = typeof snap.signedAt === "string"
      ? snap.signedAt
      : typeof snap.signed_at === "string"
        ? snap.signed_at
        : undefined;
    const expiresAt = typeof snap.expiresAt === "string"
      ? snap.expiresAt
      : typeof snap.expires_at === "string"
        ? snap.expires_at
        : undefined;

    const { signature: _sig, ...unsigned } = snap;
    const computedHash = sha256(canonicalizeEvidencePayload(unsigned));
    const evidenceHash =
      typeof snap.evidenceHash === "string" && snap.evidenceHash.trim()
        ? snap.evidenceHash.trim()
        : typeof snap.evidence_hash === "string" && snap.evidence_hash.trim()
          ? snap.evidence_hash.trim()
          : computedHash;

    let verified = false;
    let signatureInvalid = false;
    if (config.publicKey) {
      if (typeof snap.signature !== "string" || !snap.signature.trim()) {
        signatureInvalid = true;
        if (shouldFailClosed) {
          throw new EvidenceVerificationError(
            route,
            "missing_signature",
            `Evidence snapshot "${route}" is missing an Ed25519 signature`,
          );
        }
      } else {
        let valid = false;
        try {
          valid = verifyEvidenceSignature(snap, config.publicKey);
        } catch {
          valid = false;
        }
        if (valid) {
          verified = true;
        } else {
          signatureInvalid = true;
          if (shouldFailClosed) {
            throw new EvidenceVerificationError(
              route,
              "invalid_signature",
              `Evidence snapshot "${route}" failed Ed25519 signature verification`,
            );
          }
        }
      }
    }

    const canonicalUrl =
      typeof snap.canonicalUrl === "string" && snap.canonicalUrl.trim()
        ? snap.canonicalUrl.trim()
        : typeof snap.url === "string" && snap.url.trim()
          ? snap.url.trim()
          : new URL(route, siteUrl).toString();
    const sourceRef =
      typeof snap.sourceRef === "string" && snap.sourceRef.trim()
        ? snap.sourceRef.trim()
        : typeof snap.url === "string" && snap.url.trim()
          ? snap.url.trim()
          : `${finalUrl}#${route}`;

    docs.push({
      route,
      title,
      markdown,
      canonicalUrl,
      sourceRef,
      sourceHash: evidenceHash,
      owner: "evidence",
      origin: "evidence",
      evidenceHash,
      verified,
      ...(signedAt ? { signedAt } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      ...(signatureInvalid ? { signatureInvalid: true } : {}),
    });
  }

  return docs;
}
