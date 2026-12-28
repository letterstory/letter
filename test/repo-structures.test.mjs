import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runCli } from "../lib/cli.mjs";
import { detectRepoStructure } from "../dist/sources/detect.js";

/**
 * Helper: writes a map of relative-path -> file-content into a fresh temp directory,
 * runs the one-shot agent install sequence (`init -> build -> check --offline -> test`),
 * and returns the compiled manifest and exit codes.
 */
async function runOneShotFixture(files, { url = "https://acme.example", name = "Acme", initArgs = [], question }) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-struct-"));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const full = path.join(dir, relPath);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, content, "utf8");
    }

    const initCode = await runCli(["init", "--url", url, "--name", name, ...initArgs], dir);
    assert.equal(initCode, 0, "init should succeed");

    const buildCode = await runCli(["build"], dir);
    assert.equal(buildCode, 0, "build should succeed");

    const checkCode = await runCli(["check", "--offline"], dir);
    assert.equal(checkCode, 0, "check --offline should succeed");

    let testCode = 0;
    if (question) {
      testCode = await runCli(["test", question], dir);
      assert.equal(testCode, 0, `grounded test should answer: ${question}`);
    }

    const manifest = JSON.parse(await readFile(path.join(dir, ".letter/dist/manifest.json"), "utf8"));
    const pagesByRoute = new Map();
    for (const p of manifest.pages) {
      const md = await readFile(path.join(dir, ".letter/dist", p.markdownPath), "utf8");
      pagesByRoute.set(p.route, { ...p, markdown: md });
    }
    const configRaw = await readFile(path.join(dir, "letter.config.mjs"), "utf8");
    return { manifest, pagesByRoute, configRaw };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("structure: Next.js App Router (root app/) excludes internal root docs/ and private route groups", async () => {
  const { pagesByRoute } = await runOneShotFixture(
    {
      "package.json": JSON.stringify({ name: "next-root-app", dependencies: { next: "15.0.0", react: "19.0.0" } }),
      "docs/INTERNAL-ADR.md": "# Internal ADR\n\nSecret internal engineering plan.",
      "app/(marketing)/page.tsx": `
        export const metadata = { title: "Acme Cloud", description: "Fast cloud hosting for teams." };
        export default function Home() { return <main><h1>Acme Cloud</h1><p>Deploy in 10 seconds.</p></main>; }
      `,
      "app/(marketing)/pricing/page.tsx": `
        export const metadata = { title: "Pricing" };
        export default function Pricing() { return <main><h1>Pricing</h1><p>Pro costs $49/month.</p></main>; }
      `,
      "app/(auth)/sign-in/page.tsx": `export default function SignIn() { return <main><h1>Sign in</h1></main>; }`,
      "app/dashboard/page.tsx": `export default function Dash() { return <main><h1>Dashboard</h1></main>; }`,
    },
    { question: "How much does Pro cost?" },
  );

  assert.deepEqual([...pagesByRoute.keys()].sort(), ["/", "/pricing"]);
  assert.match(pagesByRoute.get("/pricing").markdown, /\$49\/month/);
});

test("structure: Next.js App Router (src/app/ layout) resolves @/ components and src/content/", async () => {
  const { pagesByRoute } = await runOneShotFixture(
    {
      "package.json": JSON.stringify({ name: "next-src-app", dependencies: { next: "15.0.0" } }),
      "src/components/Hero.tsx": `export function Hero() { return <section><h1>Zero-config observability</h1><p>99.99% uptime SLA.</p></section>; }`,
      "src/app/page.tsx": `
        import { Hero } from "@/components/Hero";
        export const metadata = { title: "Acme Home" };
        export default function Home() { return <main><Hero /></main>; }
      `,
      "src/content/blog/launch.md": "---\ntitle: Launch Post\n---\n# Launch Post\n\nWe launched globally today.\n",
    },
    { question: "What is the uptime SLA?" },
  );

  assert.deepEqual([...pagesByRoute.keys()].sort(), ["/", "/blog/launch"]);
  assert.match(pagesByRoute.get("/").markdown, /99\.99% uptime SLA/);
});

test("structure: Next.js Pages Router (root pages/ and src/pages/) skips _app, 404, api", async () => {
  const rootPages = await runOneShotFixture(
    {
      "package.json": JSON.stringify({ name: "next-pages-root", dependencies: { next: "14.0.0" } }),
      "pages/_app.tsx": `export default function App({ Component, pageProps }) { return <Component {...pageProps} />; }`,
      "pages/404.tsx": `export default function NotFound() { return <h1>Not Found</h1>; }`,
      "pages/api/health.ts": `export default function handler() { return { ok: true }; }`,
      "pages/index.tsx": `export default function Home() { return <main><h1>Pages Home</h1><p>Built on Next Pages Router.</p></main>; }`,
      "pages/about.tsx": `export default function About() { return <main><h1>About Us</h1><p>Founded in 2024 in San Francisco.</p></main>; }`,
    },
    { question: "When and where was About Us founded?" },
  );
  assert.deepEqual([...rootPages.pagesByRoute.keys()].sort(), ["/", "/about"]);

  const srcPages = await runOneShotFixture(
    {
      "package.json": JSON.stringify({ name: "next-src-pages", dependencies: { next: "14.0.0" } }),
      "src/components/Banner.tsx": `export function Banner() { return <p>SOC 2 Type II certified.</p>; }`,
      "src/pages/index.tsx": `
        import { Banner } from "@/components/Banner";
        export default function Home() { return <main><h1>Src Pages</h1><Banner /></main>; }
      `,
    },
    { question: "Is it SOC 2 certified?" },
  );
  assert.deepEqual([...srcPages.pagesByRoute.keys()].sort(), ["/"]);
  assert.match(srcPages.pagesByRoute.get("/").markdown, /SOC 2 Type II certified/);
});

test("structure: Next.js app nested in a subfolder (landing/app/) with local tsconfig paths", async () => {
  const { pagesByRoute } = await runOneShotFixture(
    {
      "README.md": "# Backend + Landing Repo",
      "docs/runbook.md": "# Internal Runbook\n\nNever publish this.",
      "landing/package.json": JSON.stringify({ name: "landing", dependencies: { next: "15.0.0" } }),
      "landing/tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./*"] } } }),
      "landing/components/PricingCard.tsx": `export function PricingCard() { return <section><h2>Starter Plan</h2><p>Free for up to 5 seats.</p></section>; }`,
      "landing/app/page.tsx": `
        import { PricingCard } from "@/components/PricingCard";
        export const metadata = { title: "Subfolder Next App" };
        export default function Page() { return <main><h1>Subfolder Next</h1><PricingCard /></main>; }
      `,
      "landing/app/privacy/page.tsx": `export default function Privacy() { return <main><h1>Privacy Policy</h1><p>We never sell customer data.</p></main>; }`,
    },
    { question: "How many seats are included in the Starter Plan?" },
  );

  assert.deepEqual([...pagesByRoute.keys()].sort(), ["/", "/privacy"]);
  assert.match(pagesByRoute.get("/").markdown, /Free for up to 5 seats/);
});

test("structure: pnpm workspace monorepo auto-picks apps/web and supports --app override", async () => {
  const monorepoFiles = {
    "pnpm-workspace.yaml": "packages:\n  - 'apps/*'\n  - 'packages/*'\n",
    "docs/adr-001.md": "# Internal ADR 001\n\nInternal architecture note.",
    "apps/api/package.json": JSON.stringify({ name: "api" }),
    "apps/api/src/app/page.tsx": `export default function ApiAdmin() { return <main><h1>Internal API</h1></main>; }`,
    "apps/web/package.json": JSON.stringify({ name: "web", dependencies: { next: "15.0.0" } }),
    "apps/web/src/components/Badge.tsx": `export function Badge() { return <p>Enterprise SSO included on Business plan.</p>; }`,
    "apps/web/src/app/page.tsx": `
      import { Badge } from "@/components/Badge";
      export const metadata = { title: "Monorepo Web" };
      export default function Home() { return <main><h1>Monorepo Web</h1><Badge /></main>; }
    `,
    "apps/help-center/package.json": JSON.stringify({ name: "help-center", dependencies: { next: "15.0.0" } }),
    "apps/help-center/app/page.tsx": `export default function Help() { return <main><h1>Help Center</h1><p>Contact support@acme.example.</p></main>; }`,
  };

  const primary = await runOneShotFixture(monorepoFiles, { question: "Which plan includes Enterprise SSO?" });
  assert.deepEqual([...primary.pagesByRoute.keys()].sort(), ["/"]);
  assert.match(primary.pagesByRoute.get("/").markdown, /Enterprise SSO included on Business plan/);

  const override = await runOneShotFixture(monorepoFiles, {
    initArgs: ["--app", "apps/help-center"],
    question: "How do I contact support?",
  });
  assert.deepEqual([...override.pagesByRoute.keys()].sort(), ["/"]);
  assert.match(override.pagesByRoute.get("/").markdown, /support@acme\.example/);
});

test("structure: yarn workspaces (object packages[]) and npm workspaces monorepos", async () => {
  const yarnRes = await runOneShotFixture(
    {
      "package.json": JSON.stringify({ name: "yarn-mono", private: true, workspaces: { packages: ["packages/*"] } }),
      "packages/cli/package.json": JSON.stringify({ name: "@acme/cli" }),
      "packages/marketing/package.json": JSON.stringify({ name: "@acme/marketing", dependencies: { astro: "5.0.0" } }),
      "packages/marketing/src/pages/index.astro": `---\nconst title = "Yarn Marketing";\n---\n<main><h1>Yarn Marketing</h1><p>Ships with zero JS by default.</p></main>`,
    },
    { question: "Does it ship with zero JS?" },
  );
  assert.deepEqual([...yarnRes.pagesByRoute.keys()].sort(), ["/"]);
  assert.match(yarnRes.pagesByRoute.get("/").markdown, /zero JS by default/);

  const npmRes = await runOneShotFixture(
    {
      "package.json": JSON.stringify({ name: "npm-mono", private: true, workspaces: ["web", "server"] }),
      "web/package.json": JSON.stringify({ name: "web", dependencies: { next: "15.0.0" } }),
      "web/app/page.tsx": `export default function Home() { return <main><h1>NPM Workspace Web</h1><p>Supports webhooks out of the box.</p></main>; }`,
    },
    { question: "Does NPM Workspace Web support webhooks?" },
  );
  assert.deepEqual([...npmRes.pagesByRoute.keys()].sort(), ["/"]);
});

test("structure: Astro site (src/pages + src/content) skips 404.astro and root docs/", async () => {
  const { pagesByRoute } = await runOneShotFixture(
    {
      "package.json": JSON.stringify({ name: "astro-site", dependencies: { astro: "5.0.0" } }),
      "astro.config.mjs": "export default {};",
      "docs/internal-notes.md": "# Internal Notes\n\nDo not leak.",
      "src/pages/index.astro": `---\nconst title = "Astro Home";\n---\n<main><h1>Astro Home</h1><p>Content-first static sites.</p></main>`,
      "src/pages/404.astro": `<main><h1>Page Not Found</h1></main>`,
      "src/content/guides/quickstart.md": "---\ntitle: Quickstart\n---\n# Quickstart\n\nRun npm create astro@latest.\n",
    },
    { question: "How do I run the quickstart?" },
  );

  assert.deepEqual([...pagesByRoute.keys()].sort(), ["/", "/guides/quickstart"]);
});

test("structure: Vite + React SPA (index.html + src/App.tsx + local component)", async () => {
  const { pagesByRoute } = await runOneShotFixture(
    {
      "package.json": JSON.stringify({ name: "vite-spa", dependencies: { react: "19.0.0" }, devDependencies: { vite: "6.0.0" } }),
      "vite.config.ts": "export default {};",
      "index.html": `<!doctype html><html><head><title>Vite Product</title><meta name="description" content="Instant browser-based SQL studio." /></head><body><div id="root"></div></body></html>`,
      "src/FeatureList.tsx": `export function FeatureList() { return <ul><li>Runs DuckDB locally in WebAssembly.</li></ul>; }`,
      "src/App.tsx": `
        import { FeatureList } from "./FeatureList";
        export function App() { return <main><h1>Vite Product</h1><FeatureList /></main>; }
      `,
    },
    { question: "Does Vite Product run DuckDB in WebAssembly?" },
  );

  assert.deepEqual([...pagesByRoute.keys()].sort(), ["/"]);
  assert.equal(pagesByRoute.get("/").title, "Vite Product");
  assert.match(pagesByRoute.get("/").markdown, /DuckDB locally in WebAssembly/);
});

test("structure: Remix / React Router v7 flat routes (app/routes/)", async () => {
  const { pagesByRoute } = await runOneShotFixture(
    {
      "package.json": JSON.stringify({ name: "remix-app", dependencies: { "@remix-run/react": "2.15.0" } }),
      "app/routes/_index.tsx": `
        export const meta = () => [{ title: "Remix Store" }, { name: "description", content: "Edge-rendered storefronts." }];
        export default function Index() { return <main><h1>Remix Store</h1><p>Sub-50ms TTFB globally.</p></main>; }
      `,
      "app/routes/_marketing.pricing.tsx": `
        export default function Pricing() { return <main><h1>Pricing</h1><p>Growth plan is $99/month.</p></main>; }
      `,
      "app/routes/docs.getting-started.tsx": `
        export default function Docs() { return <main><h1>Getting Started</h1><p>Install via npm install acme-sdk.</p></main>; }
      `,
      "app/routes/blog.$slug.tsx": `export default function Post() { return <main><h1>Dynamic Post</h1></main>; }`,
      "app/routes/_auth.login.tsx": `export default function Login() { return <main><h1>Login</h1></main>; }`,
    },
    { question: "How much is the Growth plan?" },
  );

  assert.deepEqual([...pagesByRoute.keys()].sort(), ["/", "/docs/getting-started", "/pricing"]);
  assert.equal(pagesByRoute.get("/").title, "Remix Store");
  assert.match(pagesByRoute.get("/pricing").markdown, /\$99\/month/);
});

test("structure: SvelteKit (src/routes/+page.svelte) with pnpm workspace and demo folder ignored", async () => {
  const { pagesByRoute } = await runOneShotFixture(
    {
      "pnpm-workspace.yaml": "packages:\n  - 'webapp'\n  - 'demos/*'\n",
      "demos/landing-page/vite.config.ts": "export default {};",
      "demos/landing-page/src/App.tsx": `export function App() { return <main><h1>Demo Only</h1></main>; }`,
      "webapp/package.json": JSON.stringify({ name: "webapp", devDependencies: { "@sveltejs/kit": "2.0.0" } }),
      "webapp/src/routes/+page.svelte": `
        <svelte:head><title>Faraday Industrial</title><meta name="description" content="AI copilot for factory floor engineers." /></svelte:head>
        <main><h1>Faraday Industrial</h1><p>Reduces unplanned downtime by 40%.</p></main>
      `,
      "webapp/src/routes/solutions/+page.svelte": `<main><h1>Solutions</h1><p>Works with Siemens and Rockwell PLCs.</p></main>`,
      "webapp/src/routes/(auth)/login/+page.svelte": `<main><h1>Login</h1></main>`,
      "webapp/src/routes/blog/[slug]/+page.svelte": `<main><h1>Dynamic</h1></main>`,
    },
    { question: "Which Siemens or Rockwell PLCs do Solutions support?" },
  );

  assert.deepEqual([...pagesByRoute.keys()].sort(), ["/", "/solutions"]);
  assert.match(pagesByRoute.get("/solutions").markdown, /Siemens and Rockwell PLCs/);
});

test("structure: Static HTML sites (root index.html, site/ subfolder, public/ subfolder)", async () => {
  const rootStatic = await runOneShotFixture(
    {
      "index.html": `<!doctype html><html><head><title>Kuria Static</title></head><body><main><h1>Kuria Static</h1><p>Hardware security modules for edge devices.</p></main></body></html>`,
      "about.html": `<!doctype html><html><head><title>About</title></head><body><main><h1>About Kuria</h1><p>ISO 27001 certified manufacturing.</p></main></body></html>`,
      "404.html": `<!doctype html><html><body><h1>404</h1></body></html>`,
    },
    { question: "What certification does Kuria have?" },
  );
  assert.deepEqual([...rootStatic.pagesByRoute.keys()].sort(), ["/", "/about"]);

  const subSite = await runOneShotFixture(
    {
      "docs/internal-plan.md": "# Internal Plan\n\nShould not appear.",
      "site/index.html": `<!doctype html><html><head><title>Daymaker</title></head><body><main><h1>Daymaker</h1><p>AI scheduling assistant for founders.</p></main></body></html>`,
      "site/privacy.html": `<!doctype html><html><head><title>Privacy</title></head><body><main><h1>Privacy</h1><p>Zero data retention mode available.</p></main></body></html>`,
      "site/legal/privacy.body.html": `<p>Partial fragment</p>`,
    },
    { question: "Is zero data retention available?" },
  );
  assert.deepEqual([...subSite.pagesByRoute.keys()].sort(), ["/", "/privacy"]);

  const publicStatic = await runOneShotFixture(
    {
      "docs/REPOSITORY.md": "# Repo Guide\n\nInternal dev notes.",
      "public/index.html": `<!doctype html><html><head><title>OpenCrawl</title></head><body><main><h1>OpenCrawl</h1><p>Workspace context engine for coding agents.</p></main></body></html>`,
      "public/terms/index.html": `<!doctype html><html><head><title>Terms</title></head><body><main><h1>Terms</h1><p>MIT licensed open-source CLI.</p></main></body></html>`,
    },
    { question: "Is OpenCrawl an MIT licensed open-source CLI?" },
  );
  assert.deepEqual([...publicStatic.pagesByRoute.keys()].sort(), ["/", "/terms"]);
});

test("review regressions: private workspaces, checkout boundary, apps/app Vite, pages/*.js, ** globs, Remix route folders, custom aliases", async () => {
  // 1. Private-only workspace (apps/admin) must NOT be auto-selected
  const { detectRepoStructure } = await import("../dist/index.js");
  const privDir = await mkdtemp(path.join(os.tmpdir(), "letter-priv-"));
  try {
    await mkdir(path.join(privDir, "apps/admin/app"), { recursive: true });
    await writeFile(path.join(privDir, "pnpm-workspace.yaml"), "packages:\n  - 'apps/*'\n  - '../outside'\n", "utf8");
    await writeFile(path.join(privDir, "apps/admin/app/page.tsx"), `export default function Admin() { return <h1>Secret Admin</h1>; }`, "utf8");
    const detected = await detectRepoStructure(privDir);
    assert.equal(detected.primary, null, "private-only workspace should not be auto-selected");
  } finally {
    await rm(privDir, { recursive: true, force: true });
  }

  // 2. Vite SPA inside a folder named `apps/app`
  const viteAppDir = await runOneShotFixture(
    {
      "pnpm-workspace.yaml": "packages:\n  - 'apps/*'\n",
      "apps/app/package.json": JSON.stringify({ name: "app", dependencies: { react: "19.0.0" }, devDependencies: { vite: "6.0.0" } }),
      "apps/app/index.html": `<!doctype html><html><head><title>Named App Vite</title></head><body><div id="root"></div></body></html>`,
      "apps/app/src/App.tsx": `export function App() { return <main><h1>Named App Vite</h1><p>Streams live telemetry at 60fps.</p></main>; }`,
    },
    { question: "Does Named App Vite stream live telemetry at 60fps?" },
  );
  assert.deepEqual([...viteAppDir.pagesByRoute.keys()], ["/"]);

  // 3. JavaScript Pages Router (`pages/index.js`)
  const jsPages = await runOneShotFixture(
    {
      "package.json": JSON.stringify({ name: "js-pages", dependencies: { next: "14.0.0" } }),
      "pages/index.js": `export default function Home() { return <main><h1>JS Pages</h1><p>Plain JavaScript Pages Router works.</p></main>; }`,
    },
    { question: "Does plain JavaScript Pages Router work?" },
  );
  assert.deepEqual([...jsPages.pagesByRoute.keys()], ["/"]);

  // 4. Recursive `services/**` workspace glob + custom tsconfig alias (`@components/*`)
  const globstarRes = await runOneShotFixture(
    {
      "pnpm-workspace.yaml": "packages:\n  - 'services/**'\n",
      "services/public/web/package.json": JSON.stringify({ name: "web", dependencies: { next: "15.0.0" } }),
      "services/public/web/tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@components/*": ["./components/*"] } } }),
      "services/public/web/components/Hero.tsx": `export function Hero() { return <p>Global edge caching across 300 PoPs.</p>; }`,
      "services/public/web/app/page.tsx": `import { Hero } from "@components/Hero";\nexport default function Home() { return <main><h1>Deep Web</h1><Hero /></main>; }`,
    },
    { question: "How many PoPs does Global edge caching cover?" },
  );
  assert.deepEqual([...globstarRes.pagesByRoute.keys()], ["/"]);
  assert.match(globstarRes.pagesByRoute.get("/").markdown, /300 PoPs/);

  // 5. Remix v2 route folders (`_index/route.tsx` and `about/route.tsx`)
  const remixFolders = await runOneShotFixture(
    {
      "package.json": JSON.stringify({ name: "remix-folders", dependencies: { "@remix-run/react": "2.15.0" } }),
      "app/routes/_index/route.tsx": `export default function Index() { return <main><h1>Remix Folder Home</h1><p>Zero-downtime blue-green deploys.</p></main>; }`,
      "app/routes/about/route.tsx": `export default function About() { return <main><h1>About Remix Folder</h1><p>Headquartered in Austin Texas.</p></main>; }`,
    },
    { question: "Where is About Remix Folder headquartered?" },
  );
  assert.deepEqual([...remixFolders.pagesByRoute.keys()].sort(), ["/", "/about"]);

  // 6. SvelteKit `$lib/` component alias resolution
  const svelteAlias = await runOneShotFixture(
    {
      "package.json": JSON.stringify({ name: "svelte-alias", devDependencies: { "@sveltejs/kit": "2.0.0" } }),
      "src/lib/Pitch.svelte": `<p>Built-in Prometheus metrics exporter.</p>`,
      "src/routes/+page.svelte": `<script>import Pitch from "$lib/Pitch.svelte";</script><main><h1>Svelte Alias</h1><Pitch /></main>`,
    },
    { question: "Does Svelte Alias include a Prometheus metrics exporter?" },
  );
  assert.deepEqual([...svelteAlias.pagesByRoute.keys()], ["/"]);
  assert.match(svelteAlias.pagesByRoute.get("/").markdown, /Prometheus metrics exporter/);
});

test("customer-QA regressions: nested app/ workspace, internal app exclusion, root Vite App.tsx, arbitrary subfolder, i18n [locale] routes, package #imports, TanStack Router", async () => {
  // 1. Nested `app/` workspace with its own package.json must not fool root Next.js App Router detection
  const nestedAppWorkspace = await runOneShotFixture(
    {
      "package.json": JSON.stringify({ name: "monorepo-root", private: true }),
      "app/package.json": JSON.stringify({ name: "nested-app", dependencies: { next: "15.0.0" } }),
      "app/web/package.json": JSON.stringify({ name: "nested-web", dependencies: { next: "15.0.0" } }),
      "app/web/src/app/page.tsx": `export default function Dashboard() { return <main><h1>Nested Web</h1><p>Internal workspace console.</p></main>; }`,
      "landing/package.json": JSON.stringify({ name: "landing", dependencies: { next: "15.0.0" } }),
      "landing/app/page.tsx": `export default function Landing() { return <main><h1>Northstar Commerce</h1><p>Open-source checkout engine with sub-50ms latency.</p></main>; }`,
    },
    { question: "What latency does Northstar Commerce achieve?" },
  );
  assert.deepEqual([...nestedAppWorkspace.pagesByRoute.keys()], ["/"]);
  assert.match(nestedAppWorkspace.pagesByRoute.get("/").markdown, /sub-50ms latency/);

  // 2. `apps/internal` is excluded as non-public so `apps/product` is selected
  const internalVsProduct = await runOneShotFixture(
    {
      "pnpm-workspace.yaml": "packages:\n  - 'apps/*'\n",
      "apps/internal/package.json": JSON.stringify({ name: "internal", dependencies: { next: "15.0.0" } }),
      "apps/internal/app/page.tsx": `export default function Internal() { return <main><h1>Staff Portal</h1><p>Internal only.</p></main>; }`,
      "apps/product/package.json": JSON.stringify({ name: "product", dependencies: { next: "15.0.0" } }),
      "apps/product/app/page.tsx": `export default function Product() { return <main><h1>Kestrel Cloud</h1><p>Deterministic workflow replay for distributed teams.</p></main>; }`,
    },
    { question: "Does Kestrel Cloud support deterministic workflow replay?" },
  );
  assert.deepEqual([...internalVsProduct.pagesByRoute.keys()], ["/"]);
  assert.match(internalVsProduct.pagesByRoute.get("/").markdown, /Deterministic workflow replay/);

  // 3. Root-level Vite/React SPA with App.tsx at repo root (no src/ directory)
  const rootVite = await runOneShotFixture(
    {
      "package.json": JSON.stringify({ name: "root-vite", dependencies: { react: "19.0.0" }, devDependencies: { vite: "6.0.0" } }),
      "index.html": `<!doctype html><html><head><title>Solstice Studio</title></head><body><div id="root"></div></body></html>`,
      "App.tsx": `export default function App() { return <main><h1>Solstice Studio</h1><p>Acoustic room modeling in WebAssembly.</p></main>; }`,
    },
    { question: "Does Solstice Studio run acoustic room modeling in WebAssembly?" },
  );
  assert.deepEqual([...rootVite.pagesByRoute.keys()], ["/"]);
  assert.match(rootVite.pagesByRoute.get("/").markdown, /Acoustic room modeling/);

  // 4. Arbitrary subfolder app fallback (custom-named subfolder containing a static site)
  const customSubfolder = await runOneShotFixture(
    {
      "README.md": "# Repo",
      "marketing-site/index.html": `<!doctype html><html><head><title>Vespera</title></head><body><main><h1>Vespera</h1><p>Solar microgrid forecasting for island utilities.</p></main></body></html>`,
    },
    { question: "Does Vespera provide solar microgrid forecasting?" },
  );
  assert.deepEqual([...customSubfolder.pagesByRoute.keys()], ["/"]);
  assert.match(customSubfolder.pagesByRoute.get("/").markdown, /Solar microgrid forecasting/);

  // 5. Next.js App Router i18n `[locale]/.../page.tsx` with concrete static route precedence
  const i18nNext = await runOneShotFixture(
    {
      "package.json": JSON.stringify({ name: "i18n-next", dependencies: { next: "15.0.0" } }),
      "src/app/page.tsx": `import { redirect } from "next/navigation"; export default function Root() { redirect("/en"); }`,
      "src/app/[locale]/page.tsx": `export default function LocaleHome() { return <main><h1>Helios Academy</h1><p>Interactive physics labs in 14 languages.</p></main>; }`,
      "src/app/[locale]/pricing/page.tsx": `export default function Pricing() { return <main><h1>Pricing</h1><p>Schools pay 19 dollars per classroom monthly.</p></main>; }`,
      "src/app/about/page.tsx": `export default function StaticAbout() { return <main><h1>About Helios</h1><p>Concrete static route wins over locale route.</p></main>; }`,
      "src/app/[locale]/about/page.tsx": `export default function LocaleAbout() { return <main><h1>Locale About</h1><p>Should not overwrite concrete static route.</p></main>; }`,
    },
    { question: "How many languages does Helios Academy support?" },
  );
  assert.deepEqual([...i18nNext.pagesByRoute.keys()].sort(), ["/", "/about", "/pricing"]);
  assert.match(i18nNext.pagesByRoute.get("/").markdown, /14 languages/);
  assert.match(i18nNext.pagesByRoute.get("/about").markdown, /Concrete static route wins/);

  // 6. Node.js package.json `"imports"` subpath aliases (`#lib/*`) in SvelteKit
  const pkgImports = await runOneShotFixture(
    {
      "package.json": JSON.stringify({
        name: "pkg-imports",
        devDependencies: { "@sveltejs/kit": "2.0.0" },
        imports: {
          "#lib/*": { svelte: "./src/lib/*", default: "./src/lib/*" },
          "#banner": "./src/lib/Banner.svelte",
        },
      }),
      "src/lib/Banner.svelte": `<p>Typed RPC schemas compiled to Go and TypeScript.</p>`,
      "src/lib/Specs.svelte": `<p>Zero runtime reflection overhead.</p>`,
      "src/routes/+page.svelte": `<script>\nimport Banner from "#banner";\nimport Specs from "#lib/Specs.svelte";\n</script><main><h1>SchemaKit</h1><Banner /><Specs /></main>`,
    },
    { question: "What languages does SchemaKit compile RPC schemas to?" },
  );
  assert.deepEqual([...pkgImports.pagesByRoute.keys()], ["/"]);
  assert.match(pkgImports.pagesByRoute.get("/").markdown, /Go and TypeScript/);
  assert.match(pkgImports.pagesByRoute.get("/").markdown, /Zero runtime reflection overhead/);

  // 7. TanStack Router `createFileRoute("/")({ component: HomePage })`
  const tanstackRoute = await runOneShotFixture(
    {
      "package.json": JSON.stringify({ name: "tanstack-site", dependencies: { "@tanstack/react-router": "1.100.0", react: "19.0.0" } }),
      "src/pages/HomePage.tsx": `export function HomePage() { return <main><h1>Cobalt Fleet</h1><p>Autonomous warehouse routing with UWB beacons.</p></main>; }`,
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";\nimport { HomePage } from "../pages/HomePage";\nexport const Route = createFileRoute("/")({ component: HomePage });`,
    },
    { question: "What beacon technology does Cobalt Fleet use?" },
  );
  assert.deepEqual([...tanstackRoute.pagesByRoute.keys()], ["/"]);
  assert.match(tanstackRoute.pagesByRoute.get("/").markdown, /UWB beacons/);
});

test("ask tokenization: non-ASCII Unicode pages (Arabic, accented Latin) answer grounded questions", async () => {
  const arabicSite = await runOneShotFixture(
    {
      "index.html": `<!doctype html><html lang="ar"><head><title>منصة القمر</title></head><body><main><h1>منصة القمر</h1><p>خدمة توصيل سريعة للطلبات داخل المدينة خلال ساعة واحدة.</p></main></body></html>`,
    },
    { question: "ما هي خدمة توصيل سريعة للطلبات؟" },
  );
  assert.deepEqual([...arabicSite.pagesByRoute.keys()], ["/"]);

  const accentedSite = await runOneShotFixture(
    {
      "index.html": `<!doctype html><html lang="fr"><head><title>Éclair Réseau</title></head><body><main><h1>Éclair Réseau</h1><p>Hébergement souverain à Montréal avec chiffrement matériel.</p></main></body></html>`,
    },
    { question: "Où est situé l'hébergement souverain à Montréal?" },
  );
  assert.deepEqual([...accentedSite.pagesByRoute.keys()], ["/"]);
});

test("structure: Blood Web repos (root dist/ and subfolder site/dist/assets/) infer site.origin and build pages", async () => {
  // 1. Root Blood Web landing site (e.g. anomalyco/blood-web examples/landing)
  const rootBlood = await runOneShotFixture(
    {
      "package.blood": `Package {\n  name: "landing"\n  src: "."\n  deps: [\n    Dep { name: "web", caps: [] }\n    Dep { name: "web_build", caps: [.Fs, .Stdio] }\n  ]\n}\n`,
      "main.blood": `namespace landing\npriv fn build() {\n  let site = web_build.Site.new("dist")\n  site.origin = "https://blood-demo.example"\n}\n`,
      "dist/index.html": `<!doctype html><html><head><title>Blood Demo</title><meta name="description" content="Pure Blood web app."></head><body><main><h1>Blood Demo</h1><p>Zero JS static pages with lazy WebAssembly islands.</p></main><script type="module" src="/assets/blood-dom.af55e690db1e.js"></script></body></html>`,
      "dist/pricing/index.html": `<!doctype html><html><head><title>Pricing</title></head><body><main><h1>Pricing</h1><p>Open source under the MIT license.</p></main></body></html>`,
      "dist/docs/index.html": `<!doctype html><html><head><title>Docs</title></head><body><main><h1>Docs</h1><p>Install Blood with the shell script.</p></main></body></html>`,
      "dist/404.html": `<!doctype html><html><head><title>Not Found</title></head><body><h1>404</h1></body></html>`,
      "dist/assets/blood-dom.af55e690db1e.js": `export {};`,
    },
    { question: "What license is Blood Demo under?" },
  );
  assert.deepEqual([...rootBlood.pagesByRoute.keys()].sort(), ["/", "/docs", "/pricing"]);
  assert.match(rootBlood.configRaw, /contentDirs:\s*\["dist"\]/);
  assert.match(rootBlood.pagesByRoute.get("/pricing").markdown, /MIT license/);

  // 2. Subfolder site/ with Cloudflare Worker layout (site/builder/package.blood + site/dist/assets/) and auto-inferred site.origin
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-blood-sub-"));
  try {
    const files = {
      "site/builder/package.blood": `Package {\n  name: "site_builder"\n  deps: [Dep { name: "web_build", caps: [.Fs, .Stdio] }]\n}\n`,
      "site/builder/main.blood": `namespace site_builder\npriv fn build() {\n  let site = web_build.Site.new("dist/assets")\n  site.origin = "https://blood-lang.example"\n}\n`,
      "site/dist/assets/index.html": `<!doctype html><html><head><title>Blood Lang</title></head><body><main><h1>Blood</h1><p>Incremental checks finish in 0.2 seconds across 3.6 million lines.</p></main></body></html>`,
      "site/dist/worker/server.wasm": `wasm`,
    };
    for (const [relPath, content] of Object.entries(files)) {
      const full = path.join(dir, relPath);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, content, "utf8");
    }

    // No --url flag: init should infer site.origin from site/builder/main.blood
    const initCode = await runCli(["init", "--offline", "--name", "Blood Lang"], dir);
    assert.equal(initCode, 0, "init without --url should infer site.origin from Blood Web builder");
    const configRaw = await readFile(path.join(dir, "letter.config.mjs"), "utf8");
    assert.match(configRaw, /siteUrl:\s*"https:\/\/blood-lang\.example"/);
    assert.match(configRaw, /contentDirs:\s*\["site\/dist\/assets"\]/);

    const buildCode = await runCli(["build"], dir);
    assert.equal(buildCode, 0, "build should succeed on site/dist/assets");
    const manifest = JSON.parse(await readFile(path.join(dir, ".letter/dist/manifest.json"), "utf8"));
    assert.deepEqual(
      manifest.pages.map((p) => p.route),
      ["/"],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  // 3. Unbuilt Worker repo and custom out_dir (target/landing-dist) inferred from web_build.Site.new(...)
  const unbuiltDir = await mkdtemp(path.join(os.tmpdir(), "letter-blood-unbuilt-"));
  try {
    const files = {
      "app/package.blood": `Package { name: "landing" deps: [Dep { name: "web_build", caps: [.Fs, .Stdio] }] }\n`,
      "app/main.blood": `// let site = web_build.Site.new("old-dist")\nlet site = web_build.Site.new("target/landing-dist")\nsite.origin = "https://landing.example"\n`,
    };
    for (const [relPath, content] of Object.entries(files)) {
      const full = path.join(unbuiltDir, relPath);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, content, "utf8");
    }
    const initCode = await runCli(["init", "--offline", "--name", "Landing"], unbuiltDir);
    assert.equal(initCode, 0);
    const configRaw = await readFile(path.join(unbuiltDir, "letter.config.mjs"), "utf8");
    assert.match(configRaw, /contentDirs:\s*\["target\/landing-dist"\]/);
  } finally {
    await rm(unbuiltDir, { recursive: true, force: true });
  }

  // 4. Self-contained nested app/ Blood Web site preserves appRoot "app" and contentDirs ["app/dist"]
  const nestedDir = await mkdtemp(path.join(os.tmpdir(), "letter-blood-nested-"));
  try {
    const files = {
      "app/package.blood": `Package { name: "nested" deps: [Dep { name: "web_build", caps: [.Fs, .Stdio] }] }\n`,
      "app/main.blood": `let site = web_build.Site.new("dist")\nsite.origin = "https://nested.example"\n`,
      "app/dist/index.html": `<!doctype html><html><head><title>Nested Blood</title></head><body><main><h1>Nested</h1><p>Self-contained Blood Web app in app/.</p></main></body></html>`,
    };
    for (const [relPath, content] of Object.entries(files)) {
      const full = path.join(nestedDir, relPath);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, content, "utf8");
    }
    const initCode = await runCli(["init", "--offline", "--name", "Nested"], nestedDir);
    assert.equal(initCode, 0);
    const configRaw = await readFile(path.join(nestedDir, "letter.config.mjs"), "utf8");
    assert.match(configRaw, /contentDirs:\s*\["app\/dist"\]/);
    const buildCode = await runCli(["build"], nestedDir);
    assert.equal(buildCode, 0);
    const manifest = JSON.parse(await readFile(path.join(nestedDir, ".letter/dist/manifest.json"), "utf8"));
    assert.deepEqual(manifest.pages.map((p) => p.route), ["/"]);
  } finally {
    await rm(nestedDir, { recursive: true, force: true });
  }

  // 5. Custom Blood Web output dir named target/app is classified as static-html, not next-app
  const customAppDir = await mkdtemp(path.join(os.tmpdir(), "letter-blood-target-app-"));
  try {
    const files = {
      "package.blood": `Package { name: "custom" deps: [Dep { name: "web_build", caps: [.Fs, .Stdio] }] }\n`,
      "main.blood": `let site = web_build.Site.new("target/app")\nsite.origin = "https://custom-app.example"\n`,
      "target/app/index.html": `<!doctype html><html><head><title>Custom App</title></head><body><main><h1>Custom App</h1><p>Static HTML built into target/app.</p></main></body></html>`,
    };
    for (const [relPath, content] of Object.entries(files)) {
      const full = path.join(customAppDir, relPath);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, content, "utf8");
    }
    const initCode = await runCli(["init", "--offline", "--name", "Custom App"], customAppDir);
    assert.equal(initCode, 0);
    const buildCode = await runCli(["build"], customAppDir);
    assert.equal(buildCode, 0);
    const manifest = JSON.parse(await readFile(path.join(customAppDir, ".letter/dist/manifest.json"), "utf8"));
    assert.deepEqual(manifest.pages.map((p) => p.route), ["/"]);
  } finally {
    await rm(customAppDir, { recursive: true, force: true });
  }

  // 6. Early init before build (no Site.new) defers contentDirs discovery so later dist/assets builds to /
  const earlyDir = await mkdtemp(path.join(os.tmpdir(), "letter-blood-early-"));
  try {
    const files = {
      "package.blood": `Package { name: "early" deps: [Dep { name: "web_build", caps: [.Fs, .Stdio] }] }\n`,
    };
    for (const [relPath, content] of Object.entries(files)) {
      const full = path.join(earlyDir, relPath);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, content, "utf8");
    }
    const initCode = await runCli(["init", "--offline", "--url", "https://early.example", "--name", "Early"], earlyDir);
    assert.equal(initCode, 0);
    // Build output appears later in dist/assets/
    await mkdir(path.join(earlyDir, "dist/assets"), { recursive: true });
    await writeFile(
      path.join(earlyDir, "dist/assets/index.html"),
      `<!doctype html><html><head><title>Early</title></head><body><main><h1>Early</h1><p>Built into dist/assets after init.</p></main></body></html>`,
      "utf8",
    );
    const buildCode = await runCli(["build"], earlyDir);
    assert.equal(buildCode, 0);
    const manifest = JSON.parse(await readFile(path.join(earlyDir, ".letter/dist/manifest.json"), "utf8"));
    assert.deepEqual(manifest.pages.map((p) => p.route), ["/"]);
  } finally {
    await rm(earlyDir, { recursive: true, force: true });
  }

  // 7. Workspace Blood Web site in site/app/ with built output is not dropped
  const wsDir = await mkdtemp(path.join(os.tmpdir(), "letter-blood-ws-"));
  try {
    const files = {
      "site/app/package.blood": `Package { name: "ws" deps: [Dep { name: "web", caps: [.Fs] }] }\n`,
      "site/app/dist/index.html": `<!doctype html><html><head><title>WS</title></head><body><main><h1>Workspace Site</h1><p>Built inside site/app/dist.</p></main></body></html>`,
    };
    for (const [relPath, content] of Object.entries(files)) {
      const full = path.join(wsDir, relPath);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, content, "utf8");
    }
    const detected = await detectRepoStructure(wsDir);
    assert.equal(detected.primary?.framework, "blood-web");
    assert.equal(detected.primary?.appRoot, "site/app");
    assert.deepEqual(detected.contentDirs, ["site/app/dist"]);
  } finally {
    await rm(wsDir, { recursive: true, force: true });
  }

  // 8. Built Blood Web site with short/missing index.html still indexes other HTML pages
  const shortHomeDir = await mkdtemp(path.join(os.tmpdir(), "letter-blood-short-"));
  try {
    const files = {
      "package.blood": `Package { name: "short" deps: [Dep { name: "web_build", caps: [.Fs] }] }\n`,
      "dist/index.html": `<!doctype html><html><body><h1>Hi</h1></body></html>`,
      "dist/pricing.html": `<!doctype html><html><head><title>Pricing</title></head><body><main><h1>Pricing</h1><p>Starter plan is $29 per month.</p></main></body></html>`,
    };
    for (const [relPath, content] of Object.entries(files)) {
      const full = path.join(shortHomeDir, relPath);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, content, "utf8");
    }
    const detected = await detectRepoStructure(shortHomeDir);
    assert.equal(detected.primary?.framework, "blood-web");
    assert.deepEqual(detected.contentDirs, ["dist"]);
  } finally {
    await rm(shortHomeDir, { recursive: true, force: true });
  }

  // 9. Unbuilt non-root Blood Web app preserves its directory for --app selection
  const subAppDir = await mkdtemp(path.join(os.tmpdir(), "letter-blood-subapp-"));
  try {
    const files = {
      "apps/marketing/package.blood": `Package { name: "mkt" deps: [Dep { name: "web_build", caps: [.Fs] }] }\n`,
    };
    for (const [relPath, content] of Object.entries(files)) {
      const full = path.join(subAppDir, relPath);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, content, "utf8");
    }
    const detected = await detectRepoStructure(subAppDir);
    assert.equal(detected.primary?.appRoot, "apps/marketing");
    assert.deepEqual(detected.contentDirs, ["apps/marketing/dist"]);
  } finally {
    await rm(subAppDir, { recursive: true, force: true });
  }
});
