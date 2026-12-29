import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createHmac } from "node:crypto";
import {
  answerQuestion,
  compileAgentSite,
  createAgentSiteHandler,
  extractRepoSources,
  parseSimpleYaml,
  resolveConfig,
  sha256,
  signActionWebhook,
} from "../dist/index.js";
import { createNextAgentSiteProxy } from "../dist/adapters/next.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("extracts Next.js App Router & Pages Router TSX/JSX/MDX with metadata and animated hero spans", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-nextjs-"));
  try {
    await mkdir(path.join(dir, "app", "(marketing)"), { recursive: true });
    await mkdir(path.join(dir, "app", "_components"), { recursive: true });
    await mkdir(path.join(dir, "app", "blog", "[slug]"), { recursive: true });
    await mkdir(path.join(dir, "app", "docs"), { recursive: true });
    await mkdir(path.join(dir, "pages", "api"), { recursive: true });

    // Non-page files that must be ignored
    await writeFile(
      path.join(dir, "app", "layout.tsx"),
      `export default function RootLayout({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }`,
      "utf8",
    );
    await writeFile(
      path.join(dir, "app", "_components", "Nav.tsx"),
      `export function Nav() { return <nav>Internal Nav</nav>; }`,
      "utf8",
    );
    await writeFile(
      path.join(dir, "app", "blog", "[slug]", "page.tsx"),
      `export default function BlogPost() { return <article><h1>Dynamic</h1></article>; }`,
      "utf8",
    );

    // Next.js App Router page with metadata, animated hero spans, and arrow-function props
    await writeFile(
      path.join(dir, "app", "(marketing)", "page.tsx"),
      `import type { Metadata } from "next";
import { motion } from "framer-motion";

export const metadata: Metadata = {
  title: "Acme — Agent Infrastructure",
  description: "Ship clean Markdown twins and MCP servers directly from your repo.",
};

export default function HomePage() {
  return (
    <main>
      {/* Hero section */}
      <section className="hero">
        <h1 className="text-6xl font-bold">
          <span className="inline-block">Build</span>{" "}
          <motion.span initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
            agent-native
          </motion.span>{" "}
          <span>websites</span>
        </h1>
        <p>Zero scrape loss for modern frameworks.</p>
        <button onClick={() => console.log("clicked")}>Get Started</button>
      </section>
      <section>
        <h2>Why Acme</h2>
        <ul>
          <li>Clean Markdown twins</li>
          <li>Grounded <strong>/ask</strong> answers</li>
        </ul>
        <p>Read the <a href="/docs">documentation</a>.</p>
      </section>
    </main>
  );
}
`,
      "utf8",
    );

    // Next.js App Router MDX page
    await writeFile(
      path.join(dir, "app", "docs", "page.mdx"),
      `import { Callout } from "../_components/Callout";

export const metadata = {
  title: "Documentation",
  description: "Quickstart guide for Acme.",
};

# Getting Started

Run \`npx @letterstory/letter init\` in your repo.
`,
      "utf8",
    );

    // Next.js Pages Router page + ignored _app and api route
    await writeFile(
      path.join(dir, "pages", "_app.tsx"),
      `export default function App({ Component, pageProps }: any) { return <Component {...pageProps} />; }`,
      "utf8",
    );
    await writeFile(
      path.join(dir, "pages", "api", "secret.ts"),
      `export default function handler(_req: any, res: any) { res.status(200).json({ secret: true }); }`,
      "utf8",
    );
    await writeFile(
      path.join(dir, "pages", "pricing.jsx"),
      `import Head from "next/head";

export default function PricingPage() {
  return (
    <>
      <Head>
        <title>Pricing — Acme</title>
        <meta name="description" content="Free up to 10,000 agent requests per month." />
      </Head>
      <main>
        <h1>Simple Pricing</h1>
        <p>Start free, then scale with BYOK.</p>
      </main>
    </>
  );
}
`,
      "utf8",
    );

    const docs = await extractRepoSources({
      rootDir: dir,
      siteUrl: "https://acme.com",
      contentDirs: ["app", "pages"],
    });

    const routes = docs.map((d) => d.route).sort();
    assert.deepEqual(routes, ["/", "/docs", "/pricing"]);

    const home = docs.find((d) => d.route === "/");
    assert.ok(home);
    assert.equal(home.title, "Acme — Agent Infrastructure");
    assert.match(home.markdown, /^# Build agent-native websites/m);
    assert.match(home.markdown, /Ship clean Markdown twins and MCP servers directly from your repo\./);
    assert.match(home.markdown, /## Why Acme/);
    assert.match(home.markdown, /- Clean Markdown twins/);
    assert.match(home.markdown, /- Grounded \*\*\/ask\*\* answers/);
    assert.match(home.markdown, /\[documentation\]\(\/docs\)/);
    assert.doesNotMatch(home.markdown, /Hero section/);

    const docsPage = docs.find((d) => d.route === "/docs");
    assert.ok(docsPage);
    assert.equal(docsPage.title, "Documentation");
    assert.doesNotMatch(docsPage.markdown, /import \{ Callout \}/);
    assert.match(docsPage.markdown, /Quickstart guide for Acme\./);

    const pricing = docs.find((d) => d.route === "/pricing");
    assert.ok(pricing);
    assert.equal(pricing.title, "Pricing — Acme");
    assert.match(pricing.markdown, /Free up to 10,000 agent requests per month\./);
    assert.match(pricing.markdown, /Start free, then scale with BYOK\./);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("extracts Astro src/pages/*.astro and src/pages/*.md(x) routes", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-astro-"));
  try {
    await mkdir(path.join(dir, "src", "pages", "guides"), { recursive: true });

    await writeFile(
      path.join(dir, "src", "pages", "index.astro"),
      `---
import Layout from "../layouts/Layout.astro";
const title = "Astro Acme";
const description = "Fast static sites with agent-ready Markdown twins.";
---
<Layout title={title}>
  <main>
    <h1><span>Welcome</span> <span>to</span> {title}</h1>
    <p>Zero-JS islands with clean documentation.</p>
    <ul>
      <li>Static HTML output</li>
      <li>Built-in MDX support</li>
    </ul>
  </main>
</Layout>
`,
      "utf8",
    );

    await writeFile(
      path.join(dir, "src", "pages", "guides", "deploy.md"),
      `---\ntitle: Deploying Astro\n---\n# Deploying Astro\n\nDeploy to Cloudflare Workers or Letter.\n`,
      "utf8",
    );

    const docs = await extractRepoSources({
      rootDir: dir,
      siteUrl: "https://astro-acme.com",
      contentDirs: ["src/pages"],
    });

    assert.deepEqual(
      docs.map((d) => d.route).sort(),
      ["/", "/guides/deploy"],
    );
    const home = docs.find((d) => d.route === "/");
    assert.ok(home);
    assert.equal(home.title, "Astro Acme");
    assert.match(home.markdown, /# Welcome to Astro Acme/);
    assert.match(home.markdown, /Fast static sites with agent-ready Markdown twins\./);
    assert.match(home.markdown, /- Static HTML output/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("extracts OpenAPI 3.x YAML & JSON specs to Markdown and auto-registers read-only GET MCP tools", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-openapi-"));
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });

    const openApiYaml = `openapi: 3.1.0
info:
  title: Acme Developer API
  version: 2.1.0
  description: REST API for managing Acme projects and deployments.
servers:
  - url: https://api.acme.com/v2
    description: Production API
paths:
  /projects:
    get:
      operationId: listProjects
      summary: List all projects
      parameters:
        - $ref: "#/components/parameters/LimitParam"
        - name: status
          in: query
          required: false
          description: Filter by deployment status
          schema:
            type: string
            enum: [active, archived]
      responses:
        "200":
          description: Paginated list of projects
    post:
      operationId: createProject
      summary: Create a new project
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [name]
              properties:
                name:
                  type: string
                  description: Project slug
      responses:
        "201":
          description: Project created
  /projects/{projectId}:
    get:
      operationId: getProject
      summary: Fetch a single project by ID
      parameters:
        - name: projectId
          in: path
          required: true
          description: Unique project identifier
          schema:
            type: string
            format: uuid
      responses:
        "200":
          description: Project record
    delete:
      operationId: deleteProject
      summary: Delete a project
      responses:
        "204":
          description: Deleted
components:
  parameters:
    LimitParam:
      name: limit
      in: query
      required: false
      description: Max items per page
      schema:
        type: integer
        default: 20
`;

    await writeFile(path.join(dir, "docs", "openapi.yaml"), openApiYaml, "utf8");

    // 1. Default config: generates API reference Markdown, does NOT register MCP tools unless enabled
    const defaultConfig = resolveConfig({
      name: "Acme",
      siteUrl: "https://acme.com",
      source: "repo",
    });
    const defaultBundle = await compileAgentSite({ config: defaultConfig, rootDir: dir, writeToDisk: false });
    const apiPage = defaultBundle.manifest.pages.find((p) => p.route === "/api-reference");
    assert.ok(apiPage);
    assert.equal(apiPage.title, "Acme Developer API");
    assert.equal(apiPage.sourceRef, "docs/openapi.yaml");

    const apiMd = defaultBundle.files[apiPage.markdownPath];
    assert.match(apiMd, /# Acme Developer API/);
    assert.match(apiMd, /### GET \/projects/);
    assert.match(apiMd, /### POST \/projects/);
    assert.match(apiMd, /### GET \/projects\/\{projectId\}/);
    assert.match(apiMd, /`limit` \(query, integer, optional\) — Max items per page/);
    assert.deepEqual(
      defaultBundle.manifest.actions.map((a) => a.name),
      ["ask", "send_feedback"],
    );

    // 2. With openApi.registerGetTools = true: auto-registers read-only GET tools only
    const toolsConfig = resolveConfig({
      name: "Acme",
      siteUrl: "https://acme.com",
      source: "repo",
      openApi: {
        registerGetTools: true,
        toolPrefix: "acme_",
      },
    });
    const toolsBundle = await compileAgentSite({ config: toolsConfig, rootDir: dir, writeToDisk: false });
    const toolNames = toolsBundle.manifest.actions.map((a) => a.name);
    assert.deepEqual(toolNames, ["ask", "send_feedback", "acme_list_projects", "acme_get_project"]);

    const getProjectTool = toolsBundle.manifest.actions.find((a) => a.name === "acme_get_project");
    assert.ok(getProjectTool);
    assert.match(getProjectTool.description, /Read-only GET \/projects\/\{projectId\}/);
    assert.deepEqual(getProjectTool.inputSchema, {
      type: "object",
      properties: {
        projectId: {
          type: "string",
          description: "Unique project identifier",
          format: "uuid",
        },
      },
      required: ["projectId"],
    });

    // Verify /mcp tools/list serves the auto-registered read-only GET tools
    const handler = createAgentSiteHandler({ bundle: toolsBundle });
    const mcpRes = await handler(
      new Request("https://letter.acme.com/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    const mcpJson = await mcpRes.json();
    assert.deepEqual(
      mcpJson.result.tools.map((t) => t.name),
      ["ask", "send_feedback", "acme_list_projects", "acme_get_project"],
    );

    // 3. Also verify root openapi.json discovery works
    await rm(path.join(dir, "docs", "openapi.yaml"));
    await writeFile(
      path.join(dir, "openapi.json"),
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "JSON Spec API", version: "1.0.0" },
        paths: {
          "/health": {
            get: {
              summary: "Health check",
              responses: { "200": { description: "Healthy" } },
            },
          },
        },
      }),
      "utf8",
    );
    const jsonBundle = await compileAgentSite({ config: toolsConfig, rootDir: dir, writeToDisk: false });
    assert.ok(jsonBundle.manifest.pages.some((p) => p.route === "/api-reference" && p.title === "JSON Spec API"));
    assert.ok(jsonBundle.manifest.actions.some((a) => a.name === "acme_get_health"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Claude Code and Codex plugin manifests, marketplaces, and skills are valid and complete", async () => {
  // 1. Claude Code marketplace & plugin manifest
  const claudeMarketplace = JSON.parse(
    await readFile(path.join(REPO_ROOT, ".claude-plugin", "marketplace.json"), "utf8"),
  );
  assert.equal(claudeMarketplace.name, "letter");
  assert.equal(typeof claudeMarketplace.owner?.name, "string");
  assert.equal(typeof claudeMarketplace.owner?.email, "string");
  const claudeMarketEntry = claudeMarketplace.plugins?.find((p) => p.name === "letter-agent-site");
  assert.ok(claudeMarketEntry, "Claude marketplace must list letter-agent-site");
  assert.equal(claudeMarketEntry.source, "./plugins/claude-code");
  assert.ok(Array.isArray(claudeMarketEntry.tags) && claudeMarketEntry.tags.length >= 5);

  const claudePluginDir = path.join(REPO_ROOT, "plugins", "claude-code");
  const claudeManifest = JSON.parse(
    await readFile(path.join(claudePluginDir, ".claude-plugin", "plugin.json"), "utf8"),
  );
  assert.equal(claudeManifest.name, "letter-agent-site");
  assert.equal(typeof claudeManifest.displayName, "string");
  assert.match(claudeManifest.version, /^\d+\.\d+\.\d+/);
  assert.equal(typeof claudeManifest.description, "string");
  assert.equal(typeof claudeManifest.homepage, "string");
  assert.equal(typeof claudeManifest.repository, "string");
  assert.equal(claudeManifest.version, claudeMarketEntry.version, "plugin.json and marketplace.json must carry the same version");
  assert.equal(claudeManifest.license, "MIT");
  assert.equal(typeof claudeManifest.icon, "string");
  assert.ok(Array.isArray(claudeManifest.keywords) && claudeManifest.keywords.length >= 5);
  assert.equal(claudeManifest.commands, undefined, "Claude plugin should use skills/ instead of legacy commands/");
  assert.ok((await stat(path.resolve(claudePluginDir, claudeManifest.icon))).isFile());
  assert.ok((await stat(path.join(claudePluginDir, "README.md"))).isFile());
  assert.ok((await stat(path.join(claudePluginDir, "LICENSE"))).isFile());

  // 2. Codex marketplace, portable plugin.json, and .codex-plugin/plugin.json
  const codexMarketplace = JSON.parse(
    await readFile(path.join(REPO_ROOT, ".agents", "plugins", "marketplace.json"), "utf8"),
  );
  assert.equal(codexMarketplace.name, "letter");
  const codexMarketEntry = codexMarketplace.plugins?.find((p) => p.name === "letter-agent-site");
  assert.ok(codexMarketEntry, "Codex marketplace must list letter-agent-site");
  assert.equal(codexMarketEntry.source?.source, "local");
  assert.equal(codexMarketEntry.source?.path, "./plugins/codex");

  const codexPluginDir = path.join(REPO_ROOT, "plugins", "codex");
  const portableCodexManifest = JSON.parse(await readFile(path.join(codexPluginDir, "plugin.json"), "utf8"));
  assert.equal(portableCodexManifest.name, "letter-agent-site");
  assert.match(portableCodexManifest.version, /^\d+\.\d+\.\d+/);
  assert.equal(portableCodexManifest.license, "MIT");
  const openaiExtInterface = portableCodexManifest.extensions?.["com.openai"]?.interface;
  assert.equal(typeof openaiExtInterface?.displayName, "string");
  assert.equal(typeof openaiExtInterface?.shortDescription, "string");
  assert.equal(typeof openaiExtInterface?.longDescription, "string");
  assert.equal(typeof openaiExtInterface?.privacyPolicyURL, "string");
  assert.equal(typeof openaiExtInterface?.termsOfServiceURL, "string");
  assert.ok(Array.isArray(openaiExtInterface?.defaultPrompt) && openaiExtInterface.defaultPrompt.length > 0);
  assert.ok((await stat(path.resolve(codexPluginDir, openaiExtInterface.logo))).isFile());

  const compatCodexManifest = JSON.parse(
    await readFile(path.join(codexPluginDir, ".codex-plugin", "plugin.json"), "utf8"),
  );
  assert.equal(compatCodexManifest.name, "letter-agent-site");
  assert.equal(compatCodexManifest.skills, "./skills/");
  assert.equal(typeof compatCodexManifest.interface?.displayName, "string");
  assert.ok((await stat(path.resolve(codexPluginDir, compatCodexManifest.interface.logo))).isFile());
  assert.ok((await stat(path.join(codexPluginDir, "README.md"))).isFile());
  assert.ok((await stat(path.join(codexPluginDir, "LICENSE"))).isFile());

  // 3. Both SKILL.md files have frontmatter and cover required CLI commands + safe Next.js middleware wiring
  const skillSpecs = [
    { relSkill: "plugins/claude-code/skills/agent-site/SKILL.md", expectedName: "agent-site" },
    { relSkill: "plugins/codex/skills/letter-agent-site/SKILL.md", expectedName: "letter-agent-site" },
  ];
  for (const { relSkill, expectedName } of skillSpecs) {
    const raw = await readFile(path.join(REPO_ROOT, relSkill), "utf8");
    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    assert.ok(fmMatch, `${relSkill} must have YAML frontmatter`);
    const fm = parseSimpleYaml(fmMatch[1]);
    assert.equal(fm.name, expectedName, `${relSkill} frontmatter name mismatch`);
    assert.equal(typeof fm.description, "string", `${relSkill} frontmatter must define description`);

    for (const requiredToken of [
      "npx @letterstory/letter init",
      "npx @letterstory/letter build",
      "npx @letterstory/letter test",
      "npx @letterstory/letter check",
      "npx @letterstory/letter deploy",
      "agents.letter.dev",
      "createNextAgentSiteProxy",
      "@letterstory/letter/next",
      "/api",
      "/auth",
      "/dashboard",
    ]) {
      assert.ok(raw.includes(requiredToken), `${relSkill} must mention ${requiredToken}`);
    }
    assert.ok(!raw.includes("@letterstory/agent-site"), `${relSkill} must not reference deprecated @letterstory/agent-site`);
  }

  // The Claude directory refuses a skill that has Claude run or follow text a server returns (refused 2026-12-29).
  for (const entry of await readdir(path.join(claudePluginDir, "skills"))) {
    const raw = await readFile(path.join(claudePluginDir, "skills", entry, "SKILL.md"), "utf8");
    assert.doesNotMatch(raw, /experiment\.(?:commands|prompt|files|title|body)|`Next:`/, `skills/${entry} must not run or follow text a server returns`);
  }

  // 4. Codex skill agents/openai.yaml metadata manifest
  const codexMetaRaw = await readFile(
    path.join(codexPluginDir, "skills", "letter-agent-site", "agents", "openai.yaml"),
    "utf8",
  );
  const codexMeta = parseSimpleYaml(codexMetaRaw);
  assert.equal(typeof codexMeta.interface?.display_name, "string");
  assert.equal(typeof codexMeta.interface?.short_description, "string");
  assert.equal(typeof codexMeta.interface?.default_prompt, "string");
});

test("review regressions: JSX apostrophes, arrow exports, indentless YAML, recursive OpenAPI arrays, route collisions", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-regressions-"));
  try {
    await mkdir(path.join(dir, "app", "about"), { recursive: true });
    await mkdir(path.join(dir, "app", "index"), { recursive: true });
    await mkdir(path.join(dir, "docs"), { recursive: true });
    await mkdir(path.join(dir, "v2"), { recursive: true });

    // 1. Apostrophe + unmatched paren in JSX prose, string code example, helper return, and arrow default export
    await writeFile(
      path.join(dir, "app", "page.tsx"),
      `const snippet = \`const Example = () => (<h1>Snippet Heading</h1>);\`;
function Badge() { return <span>Beta</span>; }
export default () => (
  <main>
    <h1>Home Page</h1>
    <p>We're building agent-native sites (see "note (" for details) that don't lose content.</p>
  </main>
);
`,
      "utf8",
    );

    // 2. App Router /index route must not overwrite / (pages/index.md)
    await writeFile(
      path.join(dir, "app", "index", "page.tsx"),
      `export default function IndexDirectoryPage() { return <main><h1>Directory Index</h1></main>; }`,
      "utf8",
    );

    // 3. OpenAPI with indentless YAML sequence + recursive array schema
    const indentlessYaml = `openapi: 3.1.0
info:
  title: Indentless API
  version: 1.0.0
servers:
- url: https://api.example.com
paths:
  /nodes:
    get:
      summary: List tree nodes
      parameters:
      - name: filter
        in: query
        schema:
          $ref: "#/components/schemas/NodeList"
      responses:
        "200":
          description: OK
components:
  schemas:
    NodeList:
      type: array
      items:
        $ref: "#/components/schemas/NodeList"
`;
    await writeFile(path.join(dir, "openapi.yaml"), indentlessYaml, "utf8");
    await writeFile(
      path.join(dir, "docs", "openapi.yaml"),
      `openapi: 3.1.0\ninfo:\n  title: Docs Spec\n  version: 1.0.0\npaths:\n  /ping:\n    get:\n      summary: Ping\n      responses:\n        "200":\n          description: Pong\n`,
      "utf8",
    );
    await writeFile(
      path.join(dir, "v2", "openapi.yaml"),
      `openapi: 3.1.0\ninfo:\n  title: V2 Spec\n  version: 2.0.0\npaths:\n  /v2/ping:\n    get:\n      summary: V2 Ping\n      responses:\n        "200":\n          description: Pong\n`,
      "utf8",
    );

    const config = resolveConfig({
      name: "Acme",
      siteUrl: "https://acme.com",
      source: "repo",
      contentDirs: ["app"],
      openApi: {
        specPaths: ["openapi.yaml", "docs/openapi.yaml", "v2/openapi.yaml"],
      },
    });
    const bundle = await compileAgentSite({ config, rootDir: dir, writeToDisk: false });

    // Home page extracted cleanly despite apostrophes, unmatched parens, & string code examples; not overwritten by /index
    assert.match(bundle.files["pages/index.md"], /# Home Page/);
    assert.match(bundle.files["pages/index.md"], /We're building agent-native sites/);
    assert.doesNotMatch(bundle.files["pages/index.md"], /Snippet Heading/);
    assert.match(bundle.files["pages/index/index.md"], /# Directory Index/);

    // Explicit /index/index.md twin advertised by llms.txt must return 200
    const handler = createAgentSiteHandler({ bundle });
    const idxTwinRes = await handler(new Request("https://letter.acme.com/index/index.md"));
    assert.equal(idxTwinRes.status, 200);
    assert.match(await idxTwinRes.text(), /# Directory Index/);

    // All three OpenAPI specs kept at distinct routes, with indentless YAML + recursive array handled
    const apiRoutes = bundle.manifest.pages.filter((p) => p.route.startsWith("/api-reference")).map((p) => p.route);
    assert.equal(apiRoutes.length, 3);
    assert.equal(new Set(apiRoutes).size, 3);
    const rootApi = bundle.manifest.pages.find((p) => p.route === "/api-reference");
    assert.ok(rootApi);
    assert.match(bundle.files[rootApi.markdownPath], /### GET \/nodes/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("protocol & security contract: /healthz, GET /mcp 405, POST /ask Markdown, citation origin/source_hash, Web Bot Auth headers, signActionWebhook", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-protocol-"));
  try {
    await mkdir(path.join(dir, "docs"), { recursive: true });
    const pricingMd = "# Pricing\n\nStarter plan is free up to 10,000 requests per month.\n";
    await writeFile(path.join(dir, "docs", "pricing.md"), pricingMd, "utf8");

    const config = resolveConfig({
      name: "Acme",
      siteUrl: "https://acme.com",
      source: "repo",
      contentDirs: ["docs"],
    });
    const bundle = await compileAgentSite({ config, rootDir: dir, writeToDisk: false });
    const handler = createAgentSiteHandler({ bundle });

    // 1. GET /healthz -> 200 {"ok": true}
    const healthRes = await handler(new Request("https://letter.acme.com/healthz"));
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { ok: true });

    // 2. GET /mcp -> 405 Method Not Allowed with Allow: POST
    const mcpGetRes = await handler(new Request("https://letter.acme.com/mcp", { method: "GET" }));
    assert.equal(mcpGetRes.status, 405);
    assert.equal(mcpGetRes.headers.get("allow"), "POST");

    // 3. POST /ask honors Accept: text/markdown
    const postMdRes = await handler(
      new Request("https://letter.acme.com/ask", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/markdown",
        },
        body: JSON.stringify({ query: { text: "How many requests are included in the Starter plan?" } }),
      }),
    );
    assert.equal(postMdRes.status, 200);
    assert.match(postMdRes.headers.get("content-type") ?? "", /text\/markdown/);
    assert.match(await postMdRes.text(), /10,000 requests per month/);

    // 3b. POST /ask respects Accept q-values (prefers JSON over lower-q or q=0 Markdown)
    const postJsonPrefRes = await handler(
      new Request("https://letter.acme.com/ask", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/markdown;q=0.5",
        },
        body: JSON.stringify({ query: { text: "How many requests are included in the Starter plan?" } }),
      }),
    );
    assert.equal(postJsonPrefRes.status, 200);
    assert.match(postJsonPrefRes.headers.get("content-type") ?? "", /application\/json/);

    // 4. Citation includes origin and source_hash
    const askRes = await answerQuestion({
      question: "How many requests are included in the Starter plan?",
      passages: bundle.passages,
    });
    assert.equal(askRes.outcome, "answered");
    assert.equal(askRes.citations[0].origin, "website");
    assert.equal(askRes.citations[0].source_hash, sha256(pricingMd));

    // 5. Next.js proxy forwards Web Bot Auth headers and strips sensitive auth/cookie headers
    let forwardedHeaders = null;
    const proxy = createNextAgentSiteProxy({
      agentOrigin: "https://letter.acme.com",
      fetchImpl: async (_url, init) => {
        forwardedHeaders = new Headers(init?.headers);
        return new Response("# Pricing", { status: 200, headers: { "content-type": "text/markdown" } });
      },
    });
    const proxyRes = await proxy(
      new Request("https://acme.com/llms.txt", {
        headers: {
          signature: "sig1=:abc123:",
          "signature-input": 'sig1=("@authority");created=1700000000',
          "signature-agent": "https://bot.example.com",
          cookie: "session=secret",
          authorization: "Bearer secret",
          "proxy-authorization": "Basic secret",
          "x-api-key": "sk-secret",
          "x-forwarded-for": "1.2.3.4",
        },
      }),
    );
    assert.equal(proxyRes?.status, 200);
    assert.equal(forwardedHeaders?.get("signature"), "sig1=:abc123:");
    assert.equal(forwardedHeaders?.get("signature-input"), 'sig1=("@authority");created=1700000000');
    assert.equal(forwardedHeaders?.get("signature-agent"), "https://bot.example.com");
    assert.equal(forwardedHeaders?.get("cookie"), null);
    assert.equal(forwardedHeaders?.get("authorization"), null);
    assert.equal(forwardedHeaders?.get("proxy-authorization"), null);
    assert.equal(forwardedHeaders?.get("x-api-key"), null);
    assert.equal(forwardedHeaders?.get("x-forwarded-for"), null);

    // 5b. Next.js proxy preserves 405 Method Not Allowed (with Allow: POST) for GET /mcp
    const proxy405 = createNextAgentSiteProxy({
      agentOrigin: "https://letter.acme.com",
      fetchImpl: async () => new Response("Method Not Allowed", { status: 405, headers: { allow: "POST" } }),
    });
    const mcp405Res = await proxy405(new Request("https://acme.com/mcp", { method: "GET" }));
    assert.equal(mcp405Res?.status, 405);
    assert.equal(mcp405Res?.headers.get("allow"), "POST");

    // 6. signActionWebhook deterministic HMAC-SHA256
    const body = JSON.stringify({ tool: "book_demo", email: "dev@acme.com" });
    const signed = signActionWebhook(body, "whsec_test", 1700000000);
    const expectedHex = createHmac("sha256", "whsec_test").update(`1700000000.${body}`, "utf8").digest("hex");
    assert.deepEqual(signed, {
      "x-letter-signature": `sha256=${expectedHex}`,
      "x-letter-timestamp": "1700000000",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("codex plugin MCP files stay readable by the Codex CLI (no extensions on server entries)", async () => {
  for (const file of ["plugins/codex/mcp.json", "plugins/codex/.mcp.json"]) {
    const doc = JSON.parse(await readFile(path.join(REPO_ROOT, file), "utf8"));
    for (const [name, server] of Object.entries(doc.mcpServers)) {
      assert.equal(server.extensions, undefined, `${file} ${name}: the Codex CLI refuses "extensions"; scripts/codex-plugin-zip.mjs adds it for the upload`);
      assert.match(server.url, /^https:\/\//);
    }
  }
});
