/**
 * Replays a saved crawl (test/fixtures/ask/*.json.gz) through the compiler and asks it questions.
 * Shared by test/ask-eval.test.mjs; run directly to print the per-question table:
 *   node test/ask-eval-harness.mjs
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { answerQuestion, compileAgentSite, resolveConfig } from "../dist/index.js";

export function replayFetch(name) {
  const saved = JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/ask/${name}.json.gz`, import.meta.url))).toString("utf8"));
  const fetchImpl = async (url) => {
    const r = saved.responses[typeof url === "string" ? url : url.url];
    if (!r) return new Response("", { status: 404 });
    return new Response(r.status === 204 || r.status === 304 ? null : r.body, { status: r.status, headers: r.headers });
  };
  return { fetchImpl, site: saved.site, maxPages: saved.maxPages };
}

/** The passages a crawl-mode build of a saved site would answer from. */
export async function compileFixture(name, siteName) {
  const { fetchImpl, site, maxPages } = replayFetch(name);
  const config = resolveConfig({ name: siteName, siteUrl: site, source: "crawl", maxPages, brand: false });
  const bundle = await compileAgentSite({ config, rootDir: process.cwd(), writeToDisk: false, fetchImpl });
  return bundle;
}

/**
 * Each case: the expected route (null when the site doesn't cover it) and words a right quote contains
 * (any one of them). A hit cites the expected route first with a quote that has one of the words, or
 * says "not covered" when the expected route is null.
 */
export const CASES = [
  { site: "letter.dev", name: "Letter", q: "How much does Letter cost?", route: "/pricing", words: ["$"] },
  { site: "letter.dev", name: "Letter", q: "Is there a free plan?", route: "/pricing", words: ["free"] },
  { site: "letter.dev", name: "Letter", q: "What is an Agent Site?", route: "/agentsite", words: ["agent site"] },
  { site: "letter.dev", name: "Letter", q: "Do you have an office in Tokyo?", route: null },
  { site: "linear.app", name: "Linear", q: "Is there a free plan?", route: "/pricing", words: ["free"] },
  { site: "linear.app", name: "Linear", q: "How much does Linear cost?", route: "/pricing", words: ["$"] },
  { site: "linear.app", name: "Linear", q: "Is Linear SOC 2 compliant?", route: "/security", words: ["soc 2"] },
  { site: "flox.dev", name: "Flox", q: "How much does Flox cost?", route: "/pricing", words: ["$", "free"] },
  { site: "flox.dev", name: "Flox", q: "Does Flox work with Kubernetes?", route: "/kubernetes", words: ["kubernetes"] },
  { site: "flox.dev", name: "Flox", q: "Can I pay with cryptocurrency?", route: null },
  // The sample question every llms.txt carries names the site by its domain, which its pages rarely repeat.
  { site: "letter.dev", name: "letter.dev", q: "What does letter.dev offer?", route: "/", words: ["agent-optimized"] },
  { site: "linear.app", name: "linear.app", q: "What does linear.app offer?", route: "/", words: ["agent"] },
  { site: "flox.dev", name: "flox.dev", q: "What is flox.dev?", route: "/", words: ["stack"] },
  { site: "flox.dev", name: "flox.dev", q: "Does flox.dev offer refunds?", route: null },
];

export function judge(c, result) {
  if (c.route === null) return result.outcome === "not_in_sources";
  const top = result.citations[0];
  if (!top || top.route !== c.route) return false;
  const quote = top.quote.toLowerCase();
  return c.words.some((w) => quote.includes(w));
}

export async function runEval() {
  const bundles = new Map();
  const rows = [];
  for (const c of CASES) {
    if (!bundles.has(c.site)) bundles.set(c.site, await compileFixture(c.site, c.name));
    const result = await answerQuestion({ question: c.q, passages: bundles.get(c.site).passages });
    rows.push({ ...c, hit: judge(c, result), result });
  }
  return rows;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rows = await runEval();
  for (const r of rows) {
    const top = r.result.citations[0];
    console.log(`${r.hit ? "HIT " : "MISS"} ${r.site} | ${r.q} | want ${r.route ?? "not covered"} | got ${top ? `${top.route}: ${top.quote.slice(0, 140)}` : "not covered"}`);
  }
  console.log(`${rows.filter((r) => r.hit).length}/${rows.length}`);
}
