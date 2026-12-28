import { isSafePublicUrl } from "../net.js";

export const SITE_BUILDER_IDS = [
  "webflow",
  "framer",
  "wordpress",
  "shopify",
  "squarespace",
  "wix",
] as const;

export type SiteBuilderId = (typeof SITE_BUILDER_IDS)[number];

export const SITE_FRAMEWORK_IDS = [
  "nextjs",
  "astro",
  "gatsby",
  "nuxt",
  "hugo",
  "jekyll",
  "docusaurus",
  "github_pages",
  "blood_web",
] as const;

export type SiteFrameworkId = (typeof SITE_FRAMEWORK_IDS)[number];

export const SITE_PLATFORM_IDS = [
  "webflow",
  "framer",
  "wordpress",
  "ghost",
  "shopify",
  "squarespace",
  "wix",
  "hubspot",
  "nextjs",
  "astro",
  "gatsby",
  "nuxt",
  "hugo",
  "jekyll",
  "docusaurus",
  "github_pages",
  "blood_web",
] as const;

export type SitePlatformId = (typeof SITE_PLATFORM_IDS)[number];
export type PlatformKind = "builder" | "framework";

export interface DetectedPlatform {
  id: SitePlatformId;
  name: string;
  kind: PlatformKind;
  confidence: "high" | "medium" | "low";
  evidence: string[];
  /** Other platforms with a strong signal on the same page, outscored by this one. */
  also?: SitePlatformId[];
}

export interface PlatformReading {
  url: string;
  headers: Record<string, string>;
  html: string;
}

export const SITE_BUILDERS: ReadonlyArray<{ id: SiteBuilderId; name: string }> = [
  { id: "webflow", name: "Webflow" },
  { id: "framer", name: "Framer" },
  { id: "wordpress", name: "WordPress" },
  { id: "shopify", name: "Shopify" },
  { id: "squarespace", name: "Squarespace" },
  { id: "wix", name: "Wix" },
];

type Signal = {
  kind: "header" | "html" | "asset";
  text: string;
  strong: boolean;
  test: (r: Prepared) => boolean;
};

type Prepared = {
  headers: Record<string, string>;
  html: string;
  lower: string;
};

export const PLATFORM_HTML_CHARS = 250_000;
const LEFTOVER_RATIO = 10;
const LEFTOVER_MAX = 10;
const MAX_PROBE_REDIRECTS = 5;

const has = (needle: string) => (r: Prepared) => r.lower.includes(needle);
const meta = (name: string) => (r: Prepared) =>
  new RegExp(`<meta[^>]+name=["']generator["'][^>]+content=["'][^"']*${name}`, "i").test(r.html) ||
  new RegExp(`<meta[^>]+content=["'][^"']*${name}[^"']*["'][^>]+name=["']generator["']`, "i").test(r.html);
const header = (name: string, pattern?: RegExp) => (r: Prepared) =>
  name in r.headers && (!pattern || pattern.test(r.headers[name]));

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count++;
    pos += needle.length;
  }
  return count;
}

const PLATFORMS: ReadonlyArray<{
  id: SitePlatformId;
  name: string;
  kind: PlatformKind;
  signals: Signal[];
  mass?: string[];
}> = [
  {
    id: "webflow",
    name: "Webflow",
    kind: "builder",
    mass: ["website-files.com", "data-wf-"],
    signals: [
      { kind: "html", text: "data-wf-site attribute", strong: true, test: has("data-wf-site") },
      { kind: "html", text: "data-wf-domain attribute", strong: true, test: has("data-wf-domain") },
      { kind: "html", text: "generator: Webflow", strong: true, test: meta("webflow") },
      {
        kind: "asset",
        text: "Webflow asset host",
        strong: false,
        test: (r) => r.lower.includes("website-files.com") || r.lower.includes("assets.website-files"),
      },
      { kind: "header", text: "served by Webflow", strong: true, test: header("server", /webflow/i) },
    ],
  },
  {
    id: "framer",
    name: "Framer",
    kind: "builder",
    mass: ["framerusercontent.com", "data-framer-"],
    signals: [
      { kind: "html", text: "generator: Framer", strong: true, test: meta("framer") },
      { kind: "asset", text: "Framer asset host", strong: true, test: has("framerusercontent.com") },
      { kind: "html", text: "data-framer attributes", strong: false, test: has("data-framer-") },
      { kind: "header", text: "served by Framer", strong: true, test: header("server", /framer/i) },
    ],
  },
  {
    id: "wordpress",
    name: "WordPress",
    kind: "builder",
    mass: ["/wp-content/", "/wp-includes/"],
    signals: [
      { kind: "html", text: "generator: WordPress", strong: true, test: meta("wordpress") },
      { kind: "asset", text: "/wp-content/ assets", strong: true, test: has("/wp-content/") },
      { kind: "html", text: "WordPress REST link", strong: false, test: has("api.w.org") },
      { kind: "header", text: "WordPress REST header", strong: true, test: header("link", /api\.w\.org/i) },
    ],
  },
  {
    id: "ghost",
    name: "Ghost",
    kind: "builder",
    signals: [
      { kind: "html", text: "generator: Ghost", strong: true, test: meta("ghost") },
      { kind: "asset", text: "Ghost content assets", strong: false, test: has("/content/images/") },
      { kind: "html", text: "Ghost portal script", strong: false, test: has("ghost-portal") },
    ],
  },
  {
    id: "shopify",
    name: "Shopify",
    kind: "builder",
    mass: ["cdn.shopify.com"],
    signals: [
      { kind: "asset", text: "cdn.shopify.com assets", strong: true, test: has("cdn.shopify.com") },
      { kind: "html", text: "Shopify theme script", strong: false, test: has("shopify.theme") },
      { kind: "header", text: "Shopify stage header", strong: true, test: header("x-shopify-stage") },
      { kind: "header", text: "Shopify shop id header", strong: true, test: header("x-shopid") },
    ],
  },
  {
    id: "squarespace",
    name: "Squarespace",
    kind: "builder",
    mass: ["squarespace.com", "squarespace-cdn.com"],
    signals: [
      { kind: "html", text: "generator: Squarespace", strong: true, test: meta("squarespace") },
      {
        kind: "asset",
        text: "Squarespace asset host",
        strong: true,
        test: (r) => r.lower.includes("static1.squarespace.com") || r.lower.includes("images.squarespace-cdn.com"),
      },
      { kind: "html", text: "Squarespace context", strong: false, test: has("squarespace_context") },
      { kind: "header", text: "served by Squarespace", strong: true, test: header("server", /squarespace/i) },
    ],
  },
  {
    id: "wix",
    name: "Wix",
    kind: "builder",
    mass: ["wixstatic.com"],
    signals: [
      { kind: "html", text: "generator: Wix", strong: true, test: meta("wix") },
      { kind: "asset", text: "Wix asset host", strong: true, test: has("static.wixstatic.com") },
      { kind: "header", text: "Wix request id header", strong: true, test: header("x-wix-request-id") },
    ],
  },
  {
    id: "hubspot",
    name: "HubSpot CMS",
    kind: "builder",
    signals: [
      { kind: "html", text: "generator: HubSpot", strong: true, test: meta("hubspot") },
      { kind: "asset", text: "HubSpot asset host", strong: false, test: has("hubspotusercontent") },
      { kind: "header", text: "HubSpot cache header", strong: true, test: header("x-hs-cache-config") },
    ],
  },
  {
    id: "nextjs",
    name: "Next.js",
    kind: "framework",
    mass: ["/_next/"],
    signals: [
      { kind: "header", text: "x-powered-by: Next.js", strong: true, test: header("x-powered-by", /next\.js/i) },
      { kind: "asset", text: "/_next/ assets", strong: true, test: has("/_next/static/") },
      { kind: "html", text: "__NEXT_DATA__", strong: false, test: has("__next_data__") },
    ],
  },
  {
    id: "astro",
    name: "Astro",
    kind: "framework",
    mass: ["/_astro/", "astro-island"],
    signals: [
      { kind: "html", text: "generator: Astro", strong: true, test: meta("astro") },
      { kind: "html", text: "astro islands", strong: true, test: has("astro-island") },
      { kind: "asset", text: "/_astro/ assets", strong: false, test: has("/_astro/") },
    ],
  },
  {
    id: "gatsby",
    name: "Gatsby",
    kind: "framework",
    mass: ["/page-data/", "___gatsby"],
    signals: [
      { kind: "html", text: "generator: Gatsby", strong: true, test: meta("gatsby") },
      { kind: "html", text: "Gatsby root", strong: true, test: has('id="___gatsby"') },
    ],
  },
  {
    id: "nuxt",
    name: "Nuxt",
    kind: "framework",
    mass: ["/_nuxt/"],
    signals: [
      { kind: "asset", text: "/_nuxt/ assets", strong: true, test: has("/_nuxt/") },
      { kind: "html", text: "Nuxt root", strong: false, test: has('id="__nuxt"') },
    ],
  },
  {
    id: "hugo",
    name: "Hugo",
    kind: "framework",
    signals: [{ kind: "html", text: "generator: Hugo", strong: true, test: meta("hugo") }],
  },
  {
    id: "jekyll",
    name: "Jekyll",
    kind: "framework",
    signals: [{ kind: "html", text: "generator: Jekyll", strong: true, test: meta("jekyll") }],
  },
  {
    id: "docusaurus",
    name: "Docusaurus",
    kind: "framework",
    signals: [{ kind: "html", text: "generator: Docusaurus", strong: true, test: meta("docusaurus") }],
  },
  {
    id: "github_pages",
    name: "GitHub Pages",
    kind: "framework",
    signals: [
      { kind: "header", text: "served by GitHub.com", strong: true, test: header("server", /^github\.com$/i) },
    ],
  },
  {
    id: "blood_web",
    name: "Blood Web",
    kind: "framework",
    mass: ["data-bw-island", "blood-dom", "<!--b:"],
    signals: [
      { kind: "html", text: "data-bw-island attribute", strong: true, test: has("data-bw-island") },
      {
        kind: "asset",
        text: "blood-dom runtime script",
        strong: true,
        test: (r) => /blood-dom(?:\.[0-9a-f]+)?(?:\.min)?\.js\b/i.test(r.lower),
      },
      {
        kind: "html",
        text: "blood-web hydration markers",
        strong: true,
        test: (r) => /<!--b:\d+-->/.test(r.html) && r.lower.includes("data-b="),
      },
      {
        kind: "html",
        text: "data-bw island attributes",
        strong: false,
        test: (r) => r.lower.includes("data-bw-src=") || r.lower.includes("data-bw-on="),
      },
    ],
  },
];

export function isSiteBuilderId(value: string): value is SiteBuilderId {
  return (SITE_BUILDER_IDS as readonly string[]).includes(value);
}

/**
 * Pure platform detection from response headers and homepage HTML.
 * Scores by distinct agreeing signal kinds (header/html/asset), then strong signal count, then list order.
 */
export function detectSitePlatform(reading: PlatformReading): DetectedPlatform | null {
  const html = reading.html.slice(0, PLATFORM_HTML_CHARS);
  const prepared: Prepared = {
    headers: Object.fromEntries(Object.entries(reading.headers).map(([k, v]) => [k.toLowerCase(), v])),
    html,
    lower: html.toLowerCase(),
  };

  const scored = PLATFORMS.map((p, order) => {
    const hits = p.signals.filter((s) => s.test(prepared));
    return {
      p,
      hits,
      order,
      kinds: new Set(hits.map((h) => h.kind)).size,
      strong: hits.filter((h) => h.strong).length,
      mass: p.mass ? p.mass.reduce((n, needle) => n + countOccurrences(prepared.lower, needle), 0) : 0,
    };
  })
    .filter((x) => x.hits.length > 0)
    .filter(
      (x, _, all) =>
        !(x.p.mass && x.mass < LEFTOVER_MAX && all.some((y) => y.mass >= LEFTOVER_RATIO * Math.max(x.mass, 1))),
    )
    .sort((a, b) => b.kinds - a.kinds || b.strong - a.strong || a.order - b.order);

  const best = scored[0];
  if (!best) return null;
  const confidence: DetectedPlatform["confidence"] =
    best.kinds >= 2 || best.strong >= 2 ? "high" : best.strong === 1 ? "medium" : "low";

  return {
    id: best.p.id,
    name: best.p.name,
    kind: best.p.kind,
    confidence,
    evidence: best.hits.map((h) => h.text),
    also: scored.slice(1).flatMap((x) => (x.strong > 0 ? [x.p.id] : [])),
  };
}

function isCanonicalHostMatch(a: string, b: string): boolean {
  const normA = a.toLowerCase().replace(/^www\./, "");
  const normB = b.toLowerCase().replace(/^www\./, "");
  return normA === normB;
}

/**
 * Probes a live public URL to detect its site builder or framework.
 * Returns null on network errors, blocks, or unrecognized platforms; never throws.
 */
export async function probeSitePlatform(
  siteUrl: string,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<DetectedPlatform | null> {
  if (!isSafePublicUrl(siteUrl)) return null;
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 6_000;

  let currentUrl: string;
  let expectedHost: string;
  let requireHttps: boolean;
  try {
    const parsed = new URL(siteUrl);
    currentUrl = `${parsed.origin}/`;
    expectedHost = parsed.hostname;
    requireHttps = parsed.protocol === "https:";
  } catch {
    return null;
  }

  try {
    for (let hop = 0; hop <= MAX_PROBE_REDIRECTS; hop++) {
      if (!isSafePublicUrl(currentUrl)) return null;
      const parsed = new URL(currentUrl);
      if (!isCanonicalHostMatch(parsed.hostname, expectedHost)) return null;
      if (requireHttps && parsed.protocol !== "https:") return null;
      if (parsed.protocol === "https:") requireHttps = true;

      const res = await fetchFn(currentUrl, {
        headers: {
          "user-agent": "LetterAgentSiteCompiler/0.1 (+https://letter.dev)",
          accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
        },
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) return null;
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      if (!res.ok) return null;
      const html = await readBoundedText(res, PLATFORM_HTML_CHARS);
      const headers: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      return detectSitePlatform({ url: currentUrl, headers, html });
    }
  } catch {
    return null;
  }

  return null;
}

async function readBoundedText(res: Response, maxChars: number): Promise<string> {
  if (!res.body) return (await res.text()).slice(0, maxChars);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let out = "";
  try {
    while (out.length < maxChars) {
      const { value, done } = await reader.read();
      if (done) break;
      out += decoder.decode(value, { stream: true });
    }
    out += decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
  }
  return out.slice(0, maxChars);
}
