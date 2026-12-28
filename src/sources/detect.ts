import { existsSync, realpathSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

export type DetectedFramework =
  | "next-app"
  | "next-pages"
  | "astro"
  | "remix"
  | "sveltekit"
  | "vite"
  | "blood-web"
  | "static-html"
  | "docs";

export interface DetectedApp {
  /** Path to the app root relative to repo root (`"."` for repository root). */
  appRoot: string;
  framework: DetectedFramework;
  /** Content directories relative to repo root. */
  contentDirs: string[];
  /** Internal ranking score used when multiple apps exist in a monorepo. */
  score: number;
}

export interface RepoStructureDetection {
  primary: DetectedApp | null;
  all: DetectedApp[];
  contentDirs: string[];
}

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  ".letter",
  "dist",
  "build",
  ".vercel",
  ".astro",
  ".svelte-kit",
  ".turbo",
  "coverage",
  "__tests__",
  "test",
  "tests",
  "e2e",
  "fixtures",
]);

const NON_PUBLIC_APP_PATTERNS = [
  /(?:^|[-_/])(cli|backend|server|api|worker|workers|admin|internal|backoffice|staff|ops|studio|desktop|cms|workbench|scheduler|container|e2e|storybook|test|tests|sdk|sdks|gateway|login|auth|pipeline|pipelines|migrations|monitor|functions|tools|scripts|agent-runner|embeddings|clustering|inference|collector|compliance|database|dev-tools|demo|demos|example|examples|sample|samples|playground)(?:$|[-_/])/i,
];

const PUBLIC_SITE_BOOST_PATTERNS = [
  /(?:^|[-_/])(marketing|website|site|landing|www)(?:$|[-_/])/i,
  /(?:^|[-_/])(web|webapp|frontend|client)(?:$|[-_/])/i,
];

const COMMON_SUBDIRS = [
  "web",
  "webapp",
  "website",
  "site",
  "landing",
  "frontend",
  "client",
  "marketing",
  "public",
];

const PUBLIC_DOCS_OVERRIDE_RE = /(?:^|[-_/])(docs|documentation|reference|help-center|guides)(?:$|[-_/])/i;

function isNonPublicSegment(segment: string): boolean {
  if (PUBLIC_DOCS_OVERRIDE_RE.test(segment)) return false;
  return NON_PUBLIC_APP_PATTERNS.some((re) => re.test(segment));
}

function isNonPublicApp(appRoot: string): boolean {
  const segments = appRoot.split("/").filter((s) => s && s !== ".");
  return segments.some((seg) => isNonPublicSegment(seg));
}

const NEXT_APP_PAGE_RE = /^page\.(tsx|jsx|mdx|ts|js)$/;
const PAGES_FILE_RE = /^(?!_|404\.|500\.).*\.(tsx|jsx|js|mdx|md|astro|html)$/i;
const SVELTE_PAGE_RE = /^\+page\.(svelte|md|svx)$/i;
const REMIX_ROUTE_RE = /\.(tsx|jsx)$/i;

function toPosixRel(rootDir: string, absPath: string): string {
  const rel = path.relative(rootDir, absPath).replace(/\\/g, "/");
  return rel === "" ? "." : rel;
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

async function dirContainsMatchingFile(
  dir: string,
  pattern: RegExp,
  maxDepth = 4,
  depth = 0,
  skipTopLevelDirs?: Set<string>,
  stopAtPackageJson = false,
): Promise<boolean> {
  if (depth > maxDepth) return false;
  if (stopAtPackageJson && depth > 0 && (await isFile(path.join(dir, "package.json")))) return false;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
    if (depth === 0 && skipTopLevelDirs?.has(entry.name.toLowerCase())) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (await dirContainsMatchingFile(full, pattern, maxDepth, depth + 1, skipTopLevelDirs, stopAtPackageJson)) {
        return true;
      }
    } else if (pattern.test(entry.name)) {
      return true;
    }
  }
  return false;
}

async function readPackageDeps(appAbsDir: string): Promise<Record<string, string>> {
  try {
    const raw = await readFile(path.join(appAbsDir, "package.json"), "utf8");
    const pkg = JSON.parse(raw) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  } catch {
    return {};
  }
}

const BLOOD_WEB_DEP_RE = /\bDep\s*\{\s*name\s*:\s*"(?:web_build|web)"/;
const BLOOD_WEB_PACKAGE_PATHS = ["package.blood", "builder/package.blood", "app/package.blood"] as const;
const BLOOD_WEB_MAIN_PATHS = ["main.blood", "builder/main.blood", "app/main.blood", "src/main.blood"] as const;
const BLOOD_WEB_DIST_CANDIDATES = ["dist/assets", "dist", "target/dist"] as const;

async function findBloodWebPackage(appAbsDir: string): Promise<string | null> {
  for (const rel of BLOOD_WEB_PACKAGE_PATHS) {
    try {
      const raw = await readFile(path.join(appAbsDir, rel), "utf8");
      if (BLOOD_WEB_DEP_RE.test(raw)) return rel;
    } catch {
      // file absent
    }
  }
  return null;
}

async function inferBloodWebOutDir(appAbsDir: string): Promise<string | null> {
  for (const rel of BLOOD_WEB_MAIN_PATHS) {
    try {
      const raw = await readFile(path.join(appAbsDir, rel), "utf8");
      const uncommented = raw.replace(/(^|[^\S\n])\/\/[^\n]*/gm, "$1");
      const m = uncommented.match(/\bweb_build\.Site\.(?:new|for_subpath)\(\s*"([^"]+)"/);
      if (!m) continue;
      const cleaned = m[1].replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
      if (!cleaned || cleaned.startsWith("/") || cleaned.split("/").includes("..")) continue;
      return cleaned;
    } catch {
      // file absent
    }
  }
  return null;
}

async function hasNonShellIndexHtml(absDir: string): Promise<boolean> {
  const idxPath = path.join(absDir, "index.html");
  if (!(await isFile(idxPath))) return false;
  try {
    const raw = await readFile(idxPath, "utf8");
    const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(raw);
    const body = bodyMatch ? bodyMatch[1] : raw;
    const text = body
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return text.length >= 20;
  } catch {
    return false;
  }
}

async function inspectAppDir(rootDir: string, appAbsDir: string): Promise<DetectedApp | null> {
  if (!(await isDir(appAbsDir))) return null;
  const appRel = toPosixRel(rootDir, appAbsDir);
  const joinRel = (sub: string) => (appRel === "." ? sub : `${appRel}/${sub}`);
  const deps = await readPackageDeps(appAbsDir);

  const hasContentDir = async (sub: string): Promise<boolean> => {
    const full = path.join(appAbsDir, sub);
    return (await isDir(full)) && (await dirContainsMatchingFile(full, /\.(md|mdx|txt|html)$/i, 3));
  };

  // Optional content collections inside the app (e.g. Astro src/content or Next content/)
  const extraContentDirs: string[] = [];
  if (await hasContentDir("content")) extraContentDirs.push(joinRel("content"));
  if (await hasContentDir("src/content")) extraContentDirs.push(joinRel("src/content"));

  const scoreFor = (baseScore: number): number => {
    let score = baseScore;
    if (appRel === ".") score += 20;
    if (PUBLIC_SITE_BOOST_PATTERNS[0].test(appRel)) score += 30;
    else if (PUBLIC_SITE_BOOST_PATTERNS[1].test(appRel)) score += 15;
    if (isNonPublicApp(appRel)) score -= 60;
    return score;
  };

  // 1. SvelteKit: src/routes with +page.svelte / +page.md
  const srcRoutesAbs = path.join(appAbsDir, "src", "routes");
  if ((await isDir(srcRoutesAbs)) && (await dirContainsMatchingFile(srcRoutesAbs, SVELTE_PAGE_RE, 4))) {
    return {
      appRoot: appRel,
      framework: "sveltekit",
      contentDirs: [joinRel("src/routes"), ...extraContentDirs],
      score: scoreFor(100),
    };
  }

  // 2. Remix / React Router v7: app/routes or src/routes with TSX/JSX routes (and no Next page.tsx)
  for (const routesRel of ["app/routes", "src/routes"]) {
    const routesAbs = path.join(appAbsDir, routesRel);
    if ((await isDir(routesAbs)) && (await dirContainsMatchingFile(routesAbs, REMIX_ROUTE_RE, 3))) {
      const parentAppAbs = path.dirname(routesAbs);
      const isNextApp = await dirContainsMatchingFile(parentAppAbs, NEXT_APP_PAGE_RE, 3);
      if (!isNextApp) {
        return {
          appRoot: appRel,
          framework: "remix",
          contentDirs: [joinRel(routesRel), ...extraContentDirs],
          score: scoreFor(100),
        };
      }
    }
  }

  // 3. Next.js App Router: app/ or src/app/ containing page.{tsx,jsx,mdx}
  // Skip `app/` when it has its own package.json (it's a sub-app or nested workspace, not an App Router dir).
  const nextAppDirs: string[] = [];
  for (const appSub of ["app", "src/app"]) {
    const full = path.join(appAbsDir, appSub);
    if (appSub === "app" && (await isFile(path.join(full, "package.json")))) continue;
    if ((await isDir(full)) && (await dirContainsMatchingFile(full, NEXT_APP_PAGE_RE, 4, 0, undefined, true))) {
      nextAppDirs.push(joinRel(appSub));
    }
  }

  // 4. Pages Router or Astro: pages/ or src/pages/ (ignoring top-level api/ routes)
  const pagesDirs: string[] = [];
  const skipApi = new Set(["api"]);
  for (const pagesSub of ["pages", "src/pages"]) {
    const full = path.join(appAbsDir, pagesSub);
    if ((await isDir(full)) && (await dirContainsMatchingFile(full, PAGES_FILE_RE, 4, 0, skipApi))) {
      pagesDirs.push(joinRel(pagesSub));
    }
  }

  if (nextAppDirs.length > 0) {
    return {
      appRoot: appRel,
      framework: "next-app",
      contentDirs: [...nextAppDirs, ...pagesDirs, ...extraContentDirs],
      score: scoreFor(110),
    };
  }

  if (pagesDirs.length > 0) {
    const isAstro =
      Boolean(deps.astro) ||
      existsSync(path.join(appAbsDir, "astro.config.mjs")) ||
      existsSync(path.join(appAbsDir, "astro.config.ts")) ||
      existsSync(path.join(appAbsDir, "astro.config.js"));
    return {
      appRoot: appRel,
      framework: isAstro ? "astro" : "next-pages",
      contentDirs: [...pagesDirs, ...extraContentDirs],
      score: scoreFor(isAstro ? 105 : 100),
    };
  }

  // 5. Vite / React SPA: src/App.{tsx,jsx} or root App.{tsx,jsx} (with vite.config.* or index.html or react dep)
  const hasAppTsx =
    (await isFile(path.join(appAbsDir, "src", "App.tsx"))) ||
    (await isFile(path.join(appAbsDir, "src", "App.jsx"))) ||
    (await isFile(path.join(appAbsDir, "App.tsx"))) ||
    (await isFile(path.join(appAbsDir, "App.jsx")));
  if (
    hasAppTsx &&
    (Boolean(deps.vite) ||
      Boolean(deps.react) ||
      existsSync(path.join(appAbsDir, "vite.config.ts")) ||
      existsSync(path.join(appAbsDir, "vite.config.js")) ||
      existsSync(path.join(appAbsDir, "vite.config.mjs")) ||
      existsSync(path.join(appAbsDir, "index.html")))
  ) {
    return {
      appRoot: appRel,
      framework: "vite",
      contentDirs: [appRel, ...extraContentDirs],
      score: scoreFor(90),
    };
  }

  // 5b. Blood Web (anomalyco/blood-web): package.blood referencing `web` or `web_build`
  const bloodPkgRel = await findBloodWebPackage(appAbsDir);
  if (bloodPkgRel) {
    const inferredOut = await inferBloodWebOutDir(appAbsDir);
    const candidates = inferredOut
      ? [inferredOut, ...BLOOD_WEB_DIST_CANDIDATES.filter((c) => c !== inferredOut)]
      : [...BLOOD_WEB_DIST_CANDIDATES];
    const findNonShellCandidate = async (baseDir: string): Promise<string | null> => {
      for (const candidate of candidates) {
        if (await hasNonShellIndexHtml(path.join(baseDir, candidate))) return candidate;
      }
      return null;
    };
    const findAnyHtmlCandidate = async (baseDir: string): Promise<string | null> => {
      for (const candidate of candidates) {
        const candAbs = path.join(baseDir, candidate);
        if ((await isDir(candAbs)) && (await dirContainsMatchingFile(candAbs, /\.html?$/i, 3))) return candidate;
      }
      return null;
    };
    const builtDirs: string[] = [];
    const rootNonShell = await findNonShellCandidate(appAbsDir);
    if (rootNonShell) builtDirs.push(joinRel(rootNonShell));
    // If matched via a nested `app/package.blood` and `app/` holds its own built output while root has no
    // non-shell build, prefer `app/` as its own nested app root (or return it directly for non-root workspaces).
    let nestedSelfContained = false;
    let nestedNonShell: string | null = null;
    if (builtDirs.length === 0 && bloodPkgRel === "app/package.blood") {
      nestedNonShell = await findNonShellCandidate(path.join(appAbsDir, "app"));
    }
    if (nestedNonShell) {
      if (appRel === ".") {
        nestedSelfContained = true;
      } else {
        return {
          appRoot: joinRel("app"),
          framework: "blood-web",
          contentDirs: [joinRel(`app/${nestedNonShell}`), ...extraContentDirs],
          score: scoreFor(95),
        };
      }
    }
    if (!nestedSelfContained && builtDirs.length === 0) {
      const rootAnyHtml = await findAnyHtmlCandidate(appAbsDir);
      if (rootAnyHtml) {
        builtDirs.push(joinRel(rootAnyHtml));
      } else if (bloodPkgRel === "app/package.blood") {
        const nestedAnyHtml = await findAnyHtmlCandidate(path.join(appAbsDir, "app"));
        if (nestedAnyHtml) {
          if (appRel === ".") {
            nestedSelfContained = true;
          } else {
            return {
              appRoot: joinRel("app"),
              framework: "blood-web",
              contentDirs: [joinRel(`app/${nestedAnyHtml}`), ...extraContentDirs],
              score: scoreFor(95),
            };
          }
        }
      }
    }
    if (!nestedSelfContained) {
      const fallbackDirs =
        builtDirs.length === 0 && extraContentDirs.length === 0
          ? inferredOut
            ? [joinRel(inferredOut)]
            : appRel === "."
              ? []
              : [joinRel("dist")]
          : [];
      return {
        appRoot: appRel,
        framework: "blood-web",
        contentDirs: [...builtDirs, ...extraContentDirs, ...fallbackDirs],
        score: scoreFor(95),
      };
    }
  }

  // 6. Static HTML site: index.html with real body content
  if (await hasNonShellIndexHtml(appAbsDir)) {
    return {
      appRoot: appRel,
      framework: "static-html",
      contentDirs: [appRel],
      score: scoreFor(80),
    };
  }

  // 7. Static HTML in public/ (e.g. Cloudflare Pages / static sites with public/index.html)
  const publicAbs = path.join(appAbsDir, "public");
  if (appRel === "." && (await hasNonShellIndexHtml(publicAbs))) {
    return {
      appRoot: "public",
      framework: "static-html",
      contentDirs: ["public"],
      score: scoreFor(75),
    };
  }

  return null;
}

function isInsideRoot(candidateAbs: string, absRoot: string, realRoot: string): boolean {
  const inside = (p: string, base: string): boolean => p === base || p.startsWith(`${base}${path.sep}`);
  if (!inside(candidateAbs, absRoot) && !inside(candidateAbs, realRoot)) return false;
  try {
    const realCand = realpathSync(candidateAbs);
    return inside(realCand, realRoot);
  } catch {
    return false;
  }
}

/**
 * Expands simple workspace glob patterns from `pnpm-workspace.yaml` or `package.json` `workspaces`
 * (e.g. `apps/*`, `services/**`, `web/marketing/harperinsuredotcom`), enforcing containment inside `rootDir`.
 */
async function expandWorkspacePatterns(rootDir: string, patterns: string[]): Promise<string[]> {
  const absRoot = path.resolve(rootDir);
  let realRoot = absRoot;
  try {
    realRoot = realpathSync(absRoot);
  } catch {
    realRoot = absRoot;
  }
  const results = new Set<string>();
  const MAX_GLOBSTAR_DEPTH = 4;

  const expand = async (baseDir: string, segments: string[], idx: number, globDepth = 0): Promise<void> => {
    if (!isInsideRoot(baseDir, absRoot, realRoot)) return;
    if (idx >= segments.length) {
      if (await isDir(baseDir)) results.add(baseDir);
      return;
    }
    const seg = segments[idx];
    if (seg === "**") {
      // Match zero directories (current baseDir)
      await expand(baseDir, segments, idx + 1, globDepth);
      if (globDepth >= MAX_GLOBSTAR_DEPTH) return;
      let entries;
      try {
        entries = await readdir(baseDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
        const child = path.join(baseDir, entry.name);
        if (!isInsideRoot(child, absRoot, realRoot)) continue;
        await expand(child, segments, idx, globDepth + 1);
      }
    } else if (seg === "*") {
      let entries;
      try {
        entries = await readdir(baseDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
        const child = path.join(baseDir, entry.name);
        if (!isInsideRoot(child, absRoot, realRoot)) continue;
        await expand(child, segments, idx + 1, globDepth);
      }
    } else {
      const next = path.resolve(baseDir, seg);
      if (isInsideRoot(next, absRoot, realRoot) && (await isDir(next))) {
        await expand(next, segments, idx + 1, globDepth);
      }
    }
  };

  const collectPattern = async (pattern: string): Promise<Set<string>> => {
    const segments = pattern.split("/").filter(Boolean);
    const localResults = new Set<string>();
    const prevResults = new Set(results);
    results.clear();
    await expand(absRoot, segments, 0);
    for (const r of results) localResults.add(r);
    results.clear();
    for (const r of prevResults) results.add(r);
    return localResults;
  };

  for (const rawPattern of patterns) {
    const cleaned = rawPattern.trim().replace(/^['"]|['"]$/g, "").replace(/\/+$/, "");
    if (!cleaned) continue;
    if (cleaned.startsWith("!")) {
      const neg = cleaned.slice(1).replace(/^\/+/, "");
      if (!neg) continue;
      const excluded = await collectPattern(neg);
      for (const ex of excluded) {
        for (const res of [...results]) {
          if (res === ex || res.startsWith(`${ex}${path.sep}`)) {
            results.delete(res);
          }
        }
      }
    } else {
      const matched = await collectPattern(cleaned);
      for (const m of matched) results.add(m);
    }
  }
  return [...results].sort();
}

async function readWorkspacePatterns(rootDir: string): Promise<string[]> {
  const patterns: string[] = [];

  // 1. pnpm-workspace.yaml
  try {
    const raw = await readFile(path.join(rootDir, "pnpm-workspace.yaml"), "utf8");
    const lines = raw.split(/\r?\n/);
    let inPackages = false;
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      if (/^packages\s*:\s*$/.test(trimmed)) {
        inPackages = true;
        continue;
      }
      if (inPackages) {
        if (/^-\s+/.test(trimmed)) {
          const item = trimmed.replace(/^-\s+/, "").replace(/\s+#.*$/, "").trim();
          if (item) patterns.push(item);
        } else if (!/^\s/.test(line)) {
          inPackages = false;
        }
      }
    }
  } catch {
    // No pnpm-workspace.yaml
  }

  // 2. package.json workspaces (npm / yarn)
  try {
    const pkg = JSON.parse(await readFile(path.join(rootDir, "package.json"), "utf8")) as {
      workspaces?: string[] | { packages?: string[] };
    };
    const ws = Array.isArray(pkg.workspaces) ? pkg.workspaces : pkg.workspaces?.packages;
    if (Array.isArray(ws)) {
      for (const item of ws) {
        if (typeof item === "string") patterns.push(item);
      }
    }
  } catch {
    // No package.json or invalid JSON
  }

  return patterns;
}

/**
 * Auto-detects the public website app(s) and content directories inside a repository,
 * supporting root apps, subfolder apps, monorepos (npm/yarn/pnpm workspaces), Next.js
 * (App & Pages Router), Astro, Remix / React Router, SvelteKit, Vite SPAs, static HTML,
 * and pure docs/content repositories.
 */
export async function detectRepoStructure(
  rootDir: string,
  options: { appDir?: string } = {},
): Promise<RepoStructureDetection> {
  const absRoot = path.resolve(rootDir);
  let realRoot = absRoot;
  try {
    realRoot = realpathSync(absRoot);
  } catch {
    realRoot = absRoot;
  }

  if (options.appDir) {
    const targetAbs = path.resolve(absRoot, options.appDir);
    if (!isInsideRoot(targetAbs, absRoot, realRoot)) {
      throw new Error(`--app path must stay inside the repository root: ${options.appDir}`);
    }
    const detected = await inspectAppDir(absRoot, targetAbs);
    if (detected) {
      return { primary: detected, all: [detected], contentDirs: detected.contentDirs };
    }
    const rel = toPosixRel(absRoot, targetAbs);
    return { primary: null, all: [], contentDirs: [rel] };
  }

  // 1. Check repository root first.
  const rootApp = await inspectAppDir(absRoot, absRoot);
  if (rootApp) {
    return { primary: rootApp, all: [rootApp], contentDirs: rootApp.contentDirs };
  }

  // 2. Scan workspaces (pnpm-workspace.yaml / package.json workspaces) + common subfolders.
  const candidateAbsDirs = new Set<string>();
  const wsPatterns = await readWorkspacePatterns(absRoot);
  for (const dir of await expandWorkspacePatterns(absRoot, wsPatterns)) {
    candidateAbsDirs.add(dir);
  }
  for (const sub of COMMON_SUBDIRS) {
    const full = path.join(absRoot, sub);
    if (await isDir(full)) candidateAbsDirs.add(full);
  }
  for (const container of ["apps", "packages"]) {
    const containerAbs = path.join(absRoot, container);
    if (await isDir(containerAbs)) {
      const entries = await readdir(containerAbs, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.isDirectory() && !IGNORED_DIRS.has(entry.name) && !entry.name.startsWith(".")) {
          candidateAbsDirs.add(path.join(containerAbs, entry.name));
        }
      }
    }
  }

  const detectedApps: DetectedApp[] = [];
  for (const cand of [...candidateAbsDirs].sort()) {
    if (!isInsideRoot(cand, absRoot, realRoot)) continue;
    const app = await inspectAppDir(absRoot, cand);
    if (app) detectedApps.push(app);
  }

  // Never auto-select internal/private apps (e.g. apps/admin, apps/internal, apps/api, demos/*) as the primary public site.
  const publicApps = detectedApps.filter((app) => !isNonPublicApp(app.appRoot));
  if (publicApps.length > 0) {
    publicApps.sort((a, b) => b.score - a.score || a.appRoot.localeCompare(b.appRoot));
    const primary = publicApps[0];
    return { primary, all: publicApps, contentDirs: primary.contentDirs };
  }

  // 2b. Fallback: scan arbitrary top-level subdirectories (e.g. `my-landing-page/`, `publicar/`, `app/web/`)
  // when root, workspaces, and common subdirs yielded no public web app.
  const extraSubdirApps: DetectedApp[] = [];
  const topEntries = await readdir(absRoot, { withFileTypes: true }).catch(() => []);
  const extraCandidates = new Set<string>();
  for (const entry of topEntries) {
    if (!entry.isDirectory() || IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
    if (entry.name === "docs" || entry.name === "content") continue;
    if (isNonPublicSegment(entry.name)) continue;
    const child = path.join(absRoot, entry.name);
    if (!candidateAbsDirs.has(child)) extraCandidates.add(child);
    if (entry.name === "app") {
      const appChildren = await readdir(child, { withFileTypes: true }).catch(() => []);
      for (const sub of appChildren) {
        if (!sub.isDirectory() || IGNORED_DIRS.has(sub.name) || sub.name.startsWith(".")) continue;
        if (isNonPublicSegment(sub.name)) continue;
        const grandChild = path.join(child, sub.name);
        if (!candidateAbsDirs.has(grandChild)) extraCandidates.add(grandChild);
      }
    }
  }
  for (const cand of [...extraCandidates].sort()) {
    if (!isInsideRoot(cand, absRoot, realRoot)) continue;
    const app = await inspectAppDir(absRoot, cand);
    if (app && !isNonPublicApp(app.appRoot)) extraSubdirApps.push(app);
  }
  if (extraSubdirApps.length > 0) {
    extraSubdirApps.sort((a, b) => b.score - a.score || a.appRoot.localeCompare(b.appRoot));
    const primary = extraSubdirApps[0];
    return { primary, all: extraSubdirApps, contentDirs: primary.contentDirs };
  }

  // 3. Fallback: pure docs/content repository (no web app found).
  const fallbackDirs: string[] = [];
  for (const sub of ["docs", "content", "src/content"]) {
    const full = path.join(absRoot, sub);
    if ((await isDir(full)) && (await dirContainsMatchingFile(full, /\.(md|mdx|txt|html)$/i, 4))) {
      fallbackDirs.push(sub);
    }
  }
  if (fallbackDirs.length > 0) {
    const docsApp: DetectedApp = {
      appRoot: ".",
      framework: "docs",
      contentDirs: fallbackDirs,
      score: 50,
    };
    return { primary: docsApp, all: [docsApp], contentDirs: fallbackDirs };
  }

  return {
    primary: null,
    all: [],
    contentDirs: ["docs", "content", "src/content", "pages", "src/pages", "app", "src/app"],
  };
}

const PLACEHOLDER_HOSTS = new Set(["example.com", "www.example.com", "localhost", "127.0.0.1", "0.0.0.0"]);
const NON_SITE_HOMEPAGE_HOSTS = new Set(["github.com", "gitlab.com", "bitbucket.org", "npmjs.com", "www.npmjs.com"]);

export function parsePublicOrigin(raw: string, rejectRepoHosts = false): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const host = u.hostname.toLowerCase();
    if (!host || !host.includes(".") || PLACEHOLDER_HOSTS.has(host) || host.endsWith(".local")) return null;
    if (rejectRepoHosts && NON_SITE_HOMEPAGE_HOSTS.has(host)) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/**
 * Best-effort inference of a repository's production site URL from framework/package metadata:
 * Next.js `metadataBase` in layout, Astro `site` in `astro.config.*`, or `package.json` `homepage`.
 * Skips placeholder hosts (`example.com`, `localhost`) and git-host URLs (`github.com`).
 */
export async function inferRepoSiteUrl(repoRoot: string, appRoot?: string): Promise<string | null> {
  const absRoot = path.resolve(repoRoot);
  const dirs = appRoot && appRoot !== "." ? [path.resolve(absRoot, appRoot), absRoot] : [absRoot];

  for (const dir of dirs) {
    for (const rel of [
      "app/layout.tsx",
      "app/layout.ts",
      "app/layout.jsx",
      "app/layout.js",
      "src/app/layout.tsx",
      "src/app/layout.ts",
      "src/app/layout.jsx",
      "src/app/layout.js",
    ]) {
      try {
        const text = await readFile(path.join(dir, rel), "utf8");
        const m = text.match(/metadataBase\s*:\s*new\s+URL\(\s*["'`](https?:\/\/[^"'`]+)["'`]\s*\)/);
        if (m) {
          const origin = parsePublicOrigin(m[1]);
          if (origin) return origin;
        }
      } catch {
        // file absent
      }
    }

    for (const rel of ["astro.config.mjs", "astro.config.ts", "astro.config.js", "astro.config.cjs"]) {
      try {
        const text = await readFile(path.join(dir, rel), "utf8");
        const m = text.match(/\bsite\s*:\s*["'`](https?:\/\/[^"'`]+)["'`]/);
        if (m) {
          const origin = parsePublicOrigin(m[1]);
          if (origin) return origin;
        }
      } catch {
        // file absent
      }
    }

    for (const rel of BLOOD_WEB_MAIN_PATHS) {
      try {
        const text = await readFile(path.join(dir, rel), "utf8");
        const m = text.match(/\bsite\.origin\s*=\s*"(https?:\/\/[^"]+)"/);
        if (m) {
          const origin = parsePublicOrigin(m[1]);
          if (origin) return origin;
        }
      } catch {
        // file absent
      }
    }

    try {
      const pkg = JSON.parse(await readFile(path.join(dir, "package.json"), "utf8")) as { homepage?: unknown };
      if (typeof pkg.homepage === "string") {
        const origin = parsePublicOrigin(pkg.homepage, true);
        if (origin) return origin;
      }
    } catch {
      // file absent or invalid JSON
    }
  }

  return null;
}
