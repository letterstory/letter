import type { SourceDocument } from "./sources/repo.js";

export interface StaleOverrideFinding {
  route: string;
  overrideRef: string;
  sourceRef: string;
  recordedHash: string;
  currentHash: string;
}

export interface EvidenceCheckFinding {
  route: string;
  sourceRef: string;
  reason: "expired" | "invalid_signature";
  message: string;
  signedAt?: string;
  expiresAt?: string;
}

export interface DriftReport {
  ok: boolean;
  staleOverrides: StaleOverrideFinding[];
  missingRoutes: string[];
  changedSources: string[];
  evidenceIssues?: EvidenceCheckFinding[];
}

export interface ManifestPageEntry {
  route: string;
  title: string;
  markdownPath: string;
  canonicalUrl: string;
  owner: "generated" | "curated" | "evidence";
  origin?: "website" | "curated" | "evidence";
  sourceRef: string;
  sourceHashes: Record<string, string>;
  basedOnHashes?: Record<string, string>;
  verified?: boolean;
  signed_at?: string;
  expires_at?: string;
  evidence_hash?: string;
}

export interface AgentSiteManifest {
  version: 1;
  name: string;
  siteUrl: string;
  agentHost: string;
  source: "repo" | "crawl";
  builtAt: string;
  bundleHash: string;
  pages: ManifestPageEntry[];
  discovery: string[];
  actions: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
  passthroughPrefixes: string[];
}

function isExpiredTimestamp(iso: string | undefined, nowMs: number): boolean {
  if (!iso) return false;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && parsed <= nowMs;
}

/**
 * Inspects Evidence entries recorded in a previously built manifest.json (offline-safe).
 */
export function checkManifestEvidence(manifest: AgentSiteManifest, now: Date = new Date()): EvidenceCheckFinding[] {
  const nowMs = now.getTime();
  const issues: EvidenceCheckFinding[] = [];
  for (const page of manifest.pages) {
    if (page.owner !== "evidence") continue;
    if (isExpiredTimestamp(page.expires_at, nowMs)) {
      issues.push({
        route: page.route,
        sourceRef: page.sourceRef,
        reason: "expired",
        message: `Evidence snapshot at ${page.route} expired at ${page.expires_at}`,
        ...(page.signed_at ? { signedAt: page.signed_at } : {}),
        ...(page.expires_at ? { expiresAt: page.expires_at } : {}),
      });
    }
  }
  return issues;
}

/**
 * Evaluates source drift between current primary sources, curated overrides,
 * signed Evidence overlays, and an optional previously deployed manifest.
 */
export function detectSourceDrift(options: {
  primaryDocs: SourceDocument[];
  overrides: SourceDocument[];
  evidenceDocs?: SourceDocument[];
  evidenceFetched?: boolean;
  previousManifest?: AgentSiteManifest | null;
  now?: Date;
}): DriftReport {
  const nowMs = (options.now ?? new Date()).getTime();
  const primaryHashByRef = new Map<string, string>();
  const currentRoutes = new Set<string>();
  for (const doc of options.primaryDocs) {
    const hashes = doc.sourceHashes ?? { [doc.sourceRef]: doc.sourceHash };
    for (const [ref, hash] of Object.entries(hashes)) {
      primaryHashByRef.set(ref, hash);
    }
    currentRoutes.add(doc.route);
  }

  const staleOverrides: StaleOverrideFinding[] = [];
  for (const ov of options.overrides) {
    currentRoutes.add(ov.route);
    if (!ov.basedOnHashes) continue;
    for (const [sourceRef, recordedHash] of Object.entries(ov.basedOnHashes)) {
      const currentHash = primaryHashByRef.get(sourceRef);
      if (currentHash && currentHash !== recordedHash) {
        staleOverrides.push({
          route: ov.route,
          overrideRef: ov.sourceRef,
          sourceRef,
          recordedHash,
          currentHash,
        });
      }
    }
  }

  const evidenceIssues: EvidenceCheckFinding[] = [];
  const evidenceDocs = options.evidenceDocs ?? [];
  const evidenceFetched = options.evidenceFetched ?? evidenceDocs.length > 0;
  if (evidenceFetched) {
    for (const ev of evidenceDocs) {
      currentRoutes.add(ev.route);
      if (ev.signatureInvalid) {
        evidenceIssues.push({
          route: ev.route,
          sourceRef: ev.sourceRef,
          reason: "invalid_signature",
          message: `Evidence snapshot at ${ev.route} failed Ed25519 signature verification`,
          ...(ev.signedAt ? { signedAt: ev.signedAt } : {}),
          ...(ev.expiresAt ? { expiresAt: ev.expiresAt } : {}),
        });
      }
      if (isExpiredTimestamp(ev.expiresAt, nowMs)) {
        evidenceIssues.push({
          route: ev.route,
          sourceRef: ev.sourceRef,
          reason: "expired",
          message: `Evidence snapshot at ${ev.route} expired at ${ev.expiresAt}`,
          ...(ev.signedAt ? { signedAt: ev.signedAt } : {}),
          ...(ev.expiresAt ? { expiresAt: ev.expiresAt } : {}),
        });
      }
    }
  } else if (options.previousManifest) {
    // Offline check: inspect previously built Evidence entries recorded in manifest.json.
    evidenceIssues.push(...checkManifestEvidence(options.previousManifest, options.now ?? new Date()));
  }

  const missingRoutes: string[] = [];
  const changedSources: string[] = [];
  if (options.previousManifest) {
    const prevByRoute = new Map(options.previousManifest.pages.map((p) => [p.route, p]));
    for (const route of currentRoutes) {
      if (!prevByRoute.has(route)) missingRoutes.push(route);
    }
    for (const doc of options.primaryDocs) {
      const prev = prevByRoute.get(doc.route);
      if (!prev) continue;
      const hashes = doc.sourceHashes ?? { [doc.sourceRef]: doc.sourceHash };
      for (const [ref, hash] of Object.entries(hashes)) {
        if (prev.sourceHashes[ref] && prev.sourceHashes[ref] !== hash) {
          changedSources.push(ref);
        }
      }
    }
    if (evidenceFetched) {
      const effectiveEvidenceByRoute = new Map<string, SourceDocument>();
      for (const ev of evidenceDocs) effectiveEvidenceByRoute.set(ev.route, ev);
      for (const ev of effectiveEvidenceByRoute.values()) {
        const prev = prevByRoute.get(ev.route);
        if (!prev) continue;
        const prevHash = prev.evidence_hash ?? prev.sourceHashes[ev.sourceRef];
        const currHash = ev.evidenceHash ?? ev.sourceHash;
        if (prev.owner !== "evidence" || (prevHash && prevHash !== currHash)) {
          changedSources.push(ev.sourceRef);
        }
      }
      for (const prev of options.previousManifest.pages) {
        if (prev.owner === "evidence" && !effectiveEvidenceByRoute.has(prev.route)) {
          changedSources.push(prev.sourceRef);
        }
      }
    }
  }

  return {
    ok:
      staleOverrides.length === 0 &&
      missingRoutes.length === 0 &&
      changedSources.length === 0 &&
      evidenceIssues.length === 0,
    staleOverrides,
    missingRoutes,
    changedSources,
    evidenceIssues,
  };
}
