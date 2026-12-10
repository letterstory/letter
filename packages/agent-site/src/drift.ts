import type { SourceDocument } from "./sources/repo.js";

export interface StaleOverrideFinding {
  route: string;
  overrideRef: string;
  sourceRef: string;
  recordedHash: string;
  currentHash: string;
}

export interface DriftReport {
  ok: boolean;
  staleOverrides: StaleOverrideFinding[];
  missingRoutes: string[];
  changedSources: string[];
}

export interface ManifestPageEntry {
  route: string;
  title: string;
  markdownPath: string;
  canonicalUrl: string;
  owner: "generated" | "curated" | "evidence";
  sourceRef: string;
  sourceHashes: Record<string, string>;
  basedOnHashes?: Record<string, string>;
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

/**
 * Evaluates source drift between current primary sources, curated overrides,
 * and an optional previously deployed manifest.
 */
export function detectSourceDrift(options: {
  primaryDocs: SourceDocument[];
  overrides: SourceDocument[];
  previousManifest?: AgentSiteManifest | null;
}): DriftReport {
  const primaryHashByRef = new Map<string, string>();
  const currentRoutes = new Set<string>();
  for (const doc of options.primaryDocs) {
    primaryHashByRef.set(doc.sourceRef, doc.sourceHash);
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

  const missingRoutes: string[] = [];
  const changedSources: string[] = [];
  if (options.previousManifest) {
    const prevByRoute = new Map(options.previousManifest.pages.map((p) => [p.route, p]));
    for (const route of currentRoutes) {
      if (!prevByRoute.has(route)) missingRoutes.push(route);
    }
    for (const doc of options.primaryDocs) {
      const prev = prevByRoute.get(doc.route);
      if (prev && prev.sourceHashes[doc.sourceRef] && prev.sourceHashes[doc.sourceRef] !== doc.sourceHash) {
        changedSources.push(doc.sourceRef);
      }
    }
  }

  return {
    ok: staleOverrides.length === 0 && missingRoutes.length === 0 && changedSources.length === 0,
    staleOverrides,
    missingRoutes,
    changedSources,
  };
}
