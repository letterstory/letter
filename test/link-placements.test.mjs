import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  CMS_BUILDER_IDS,
  LINK_PLACEMENTS,
  LINK_PLACEMENT_KEYS,
  agentSiteEntryPoints,
  buildCodingAgentLinkPrompt,
  buildSetupPrompt,
  checkSiteLinks,
  getCmsInstallGuide,
  linkedBy,
  namesAgentSite,
  placementsOf,
} from "../dist/index.js";
import { runCli } from "../lib/cli.mjs";

const host = "letter.acme.com";
const entry = agentSiteEntryPoints({ url: `https://${host}`, host, site: "acme.com" });
const none = { line: false, link: false, head: false, llms: false };

test("placementsOf finds each entry point the setup prompt writes", () => {
  const home = `<html><head>${entry.headTag}</head><body>${entry.hidden}<main>Hi</main><footer>${entry.footer}</footer></body></html>`;
  assert.deepEqual(placementsOf(home, `# Acme\n${entry.llmsLink}`, host), { line: true, link: true, head: true, llms: true });
  assert.deepEqual(placementsOf("<html><body>Hi</body></html>", "# Acme", host), none);
});

test("the hidden line counts though people can't see it, but not text in scripts, attributes or comments", () => {
  assert.equal(namesAgentSite(`<body>${entry.hidden}</body>`, host), true);
  assert.equal(namesAgentSite(`<script>self.__next_f.push("https://${host}/ask")</script>`, host), false);
  assert.equal(namesAgentSite(`<a href="https://${host}">For AI agents</a>`, host), false);
  assert.equal(namesAgentSite(`<!-- https://${host}/ask -->`, host), false);
  assert.equal(namesAgentSite(`<footer><a href="https://${host}">https://${host}</a></footer>`, host), false);
  assert.equal(namesAgentSite(`<template-slot></template-slot>${entry.hidden}`, host), true);
  assert.equal(namesAgentSite(`<div>https://${host}.evil.com/ask</div>`, host), false);
  assert.equal(namesAgentSite(null, host), false);
});

test("a site that forwards /ask on its own domain counts, and only its /ask path", () => {
  const apexLine = `<div aria-hidden="true">acme.com's agent-optimized FAQ answers questions about acme.com that these pages don't: https://acme.com/ask?q=your+question</div>`;
  assert.equal(namesAgentSite(apexLine, host), false);
  assert.equal(namesAgentSite(apexLine, host, { askHost: "acme.com" }), true);
  // The site's own address in running text is not the note.
  assert.equal(namesAgentSite(`<p>Visit https://acme.com/pricing</p>`, host, { askHost: "acme.com" }), false);
  assert.equal(namesAgentSite(`<p>Visit https://acme.com/</p>`, host, { askHost: "acme.com" }), false);
  assert.equal(placementsOf(`<body>${apexLine}</body>`, null, host, { askHost: "acme.com" }).line, true);
});

test("linked needs a visible link or the hidden line, and the llms.txt line or the head tag", () => {
  assert.equal(linkedBy({ ...none, line: true, llms: true }), true);
  assert.equal(linkedBy({ ...none, link: true, head: true }), true);
  assert.equal(linkedBy({ ...none, line: true, link: true }), false);
  assert.equal(linkedBy({ ...none, llms: true, head: true }), false);
  assert.equal(linkedBy(none), false);
});

test("each placement has one label and one short hover note", () => {
  assert.deepEqual([...LINK_PLACEMENT_KEYS].sort(), ["head", "line", "link", "llms"]);
  for (const key of LINK_PLACEMENT_KEYS) {
    assert.ok(LINK_PLACEMENTS[key].label.length > 0);
    assert.ok(LINK_PLACEMENTS[key].hint.length > 0 && LINK_PLACEMENTS[key].hint.length <= 50, key);
  }
  assert.equal(LINK_PLACEMENTS.line.label, "Agent note");
  // It is not needed to count as linked, so the note says so.
  assert.match(LINK_PLACEMENTS.line.hint, /Optional\.$/);
  assert.equal(LINK_PLACEMENTS.head.label, "Head link");
});

test("checkSiteLinks reports the placements and uses the shared rule", async () => {
  const pages = {
    "https://acme.com/": `<html><head>${entry.headTag}</head><body>${entry.hidden}<main>Hi</main></body></html>`,
    "https://acme.com/llms.txt": "# Acme\n",
  };
  const fetchImpl = async (url) => (pages[String(url)] ? new Response(pages[String(url)], { status: 200 }) : new Response("", { status: 404 }));
  // The hidden line and the head tag: linked, though there is no footer link and no llms.txt line.
  const result = await checkSiteLinks({ siteUrl: "https://acme.com", agentHost: host, fetchImpl });
  assert.deepEqual(result.placements, { line: true, link: false, head: true, llms: false });
  assert.equal(result.linked, true);
  assert.equal(result.ok, true);
  // A footer link alone is not enough.
  const partial = await checkSiteLinks({
    siteUrl: "https://acme.com",
    agentHost: host,
    fetchImpl: async (url) =>
      new Response(String(url).endsWith("/llms.txt") ? "# Acme" : `<footer>${entry.footer}</footer>`, { status: 200 }),
  });
  assert.deepEqual(partial.placements, { line: false, link: true, head: false, llms: false });
  assert.equal(partial.linked, false);
});

test("check --links lists the four placements and says when the agent note is missing", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-placements-"));
  const logs = [];
  const log = console.log;
  try {
    await runCli(["init", "--url", "https://acme.com", "--name", "Acme"], dir);
    const fetchImpl = async (url) =>
      String(url) === "https://acme.com/"
        ? new Response(`<head>${entry.headTag}</head><footer>${entry.footer}</footer>`, { status: 200 })
        : new Response(`# Acme\n${entry.llmsLink}\n`, { status: 200 });
    console.log = (...args) => logs.push(args.join(" "));
    assert.equal(await runCli(["check", "--links", "--host", host], dir, { fetchImpl }), 0);
    console.log = log;
    const out = logs.join("\n");
    assert.match(out, /Agent note:\s+missing/);
    assert.match(out, /Footer link:\s+found/);
    assert.match(out, /llms\.txt link:\s+found/);
    assert.match(out, /Head link:\s+found/);
    assert.match(out, /Linked\./);
    assert.match(out, /agent note is missing/i);
  } finally {
    console.log = log;
    await rm(dir, { recursive: true, force: true });
  }
});

test("no builder guide tells you to upload the build's llms.txt, which has no link line", () => {
  for (const builder of CMS_BUILDER_IDS) {
    for (const includeAsk of [true, false]) {
      const guide = getCmsInstallGuide({
        builder,
        siteUrl: "https://acme.com",
        agentUrl: "https://letter.acme.com",
        includeAsk,
      });
      const text = JSON.stringify(guide.steps);
      assert.doesNotMatch(text, /\.letter\/dist/, `${builder} ${includeAsk}`);
    }
  }
});

test("Shopify's footer step gives the address and its redirect step gives the target", () => {
  const guide = getCmsInstallGuide({ builder: "shopify", siteUrl: "https://acme.com", agentUrl: "https://letter.acme.com" });
  const footer = guide.steps.find((s) => /footer/i.test(s.title));
  const redirect = guide.steps.find((s) => /redirect/i.test(s.title));
  assert.equal(footer?.code, "https://letter.acme.com");
  assert.equal(redirect?.code, "https://letter.acme.com/llms.txt");
});

test("the setup prompt runs init and deploy, handles an unclaimed preview, then links with the link prompt's own steps", () => {
  const options = { siteUrl: "https://www.acme.com/pricing", agentUrl: "https://acme.agents.letter.dev/" };
  const prompt = buildSetupPrompt(options);
  assert.match(prompt, /^Set up the Agent Site for acme\.com using the @letter-dev\/letter CLI/);
  assert.match(prompt, /npx @letter-dev\/letter init --url https:\/\/www\.acme\.com\n/);
  assert.match(prompt, /npx @letter-dev\/letter deploy\n/);
  // One address: the one deploy prints on its `Deployed:` line, with the caller's example; no second domain beside it.
  assert.match(prompt, /prints the Agent Site's address on its `Deployed:` line \(for example https:\/\/acme\.agents\.letter\.dev\)/);
  assert.doesNotMatch(buildSetupPrompt({ ...options, agentUrl: "https://acme.lettersites.com" }), /agents\.letter\.dev/);
  assert.match(prompt, /preview that expires in 72 hours and prints a claim link\. Give the user the claim link/);
  assert.match(prompt, /Never link the preview address\./);
  assert.match(prompt, /4\. Commit the config and your edits on a new branch \(even if you stopped at the claim link\) and open a pull request\. Don't deploy anything else\./);
  assert.match(prompt, /If it prints no claim link, it deployed to the user's account: link the address it printed\./);
  // One author: every step of the link prompt is in the setup prompt, word for word.
  const link = buildCodingAgentLinkPrompt({ siteUrl: "https://acme.com", agentUrl: "https://acme.agents.letter.dev" });
  const linkLines = link.split("\n").slice(1, -1).map((l) => l.replace(/^\d+\. /, "").trim());
  for (const line of linkLines) assert.ok(prompt.includes(line), line.slice(0, 60));
  // The visitor script step comes along too.
  const withScript = buildSetupPrompt({ ...options, visitorScript: '<script src="https://x.test/v.js"></script>' });
  assert.ok(withScript.includes('<script src="https://x.test/v.js"></script>'));
  assert.ok(prompt.includes("Verify the sentence is in the initial HTML"));
  const preAsk = buildSetupPrompt({ ...options, includeAsk: false });
  assert.doesNotMatch(preAsk, /visually hidden element/);
  assert.doesNotMatch(preAsk, /GET request/);
});

test("install warns when the host is a preview that expires", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-preview-warn-"));
  const errors = [];
  const logs = [];
  const err = console.error;
  const log = console.log;
  try {
    console.error = (...args) => errors.push(args.join(" "));
    console.log = (...args) => logs.push(args.join(" "));
    assert.equal(await runCli(["install", "--url", "https://acme.com", "--host", "preview-0123abcd45.letteraq.com"], dir), 0);
    assert.match(errors.join("\n"), /preview and expires in 72 hours\. Claim it first/);
    errors.length = 0;
    assert.equal(await runCli(["install", "--url", "https://acme.com", "--host", "acme.agents.letter.dev"], dir), 0);
    assert.equal(errors.length, 0);
  } finally {
    console.error = err;
    console.log = log;
    await rm(dir, { recursive: true, force: true });
  }
});

test("the link prompt's exact text is pinned, so the app and the CLI cannot drift from it unseen", () => {
  assert.equal(
    buildCodingAgentLinkPrompt({ siteUrl: "https://acme.com", agentUrl: "https://letter.acme.com" }),
    [
      "Link our site for AI agents, https://letter.acme.com, from acme.com so agents find it:",
      `1. In the shared layout, as the first element inside <body> on every page, add this visually hidden element in the initial HTML: ${entry.hidden}`,
      `2. In the shared footer on every page, add this visible link in the initial HTML so it works without JavaScript, and link /llms.txt from the footer too: ${entry.footer}`,
      `3. In /llms.txt (create it if there is none), add near the top:\n   ${entry.llmsLink}\n\n   ${entry.llmsAsk}`,
      `4. In the shared <head>, add: ${entry.headTag}`,
      "Verify the sentence is in the initial HTML of the homepage and one interior page, the footer link is visible, and /llms.txt serves the link as text or Markdown. The footer and /llms.txt links must open the Agent Site index without submitting a question. Don't add server or hosting config for it. Change nothing else.",
    ].join("\n"),
  );
});

test("the site's own /ask counts only on that path, with or without www, and where its home page redirects", async () => {
  const note = (u) => `<div aria-hidden="true">acme.com's FAQ answers questions about acme.com that these pages don't: ${u}</div>`;
  for (const [u, expected] of [
    ["https://acme.com/ask?q=x", true],
    ["https://acme.com/ask", true],
    ["https://acme.com/ask/", false],
    ["https://acme.com/askme", false],
    ["https://acme.com/ASK", false],
    ["https://acme.com/", false],
    ["https://www.acme.com/ask?q=x", true],
  ]) {
    assert.equal(namesAgentSite(note(u), host, { askHost: ["acme.com", "www.acme.com"] }), expected, u);
  }
  // A www site names the apex: counted.
  const pages = { "https://www.acme.com/": `<body>${note("https://acme.com/ask?q=x")}</body>`, "https://www.acme.com/llms.txt": "# Acme" };
  const fetchImpl = async (url) => new Response(pages[String(url)] ?? "", { status: pages[String(url)] ? 200 : 404 });
  const result = await checkSiteLinks({ siteUrl: "https://www.acme.com", agentHost: host, fetchImpl });
  assert.equal(result.placements.line, true);
});

test("a page made of thousands of unclosed tags is read in linear time", () => {
  const shapes = ["<a href=x>", "<template ", "<!--", "<script>", "<link ", "<style>"];
  for (const shape of shapes) {
    const html = shape.repeat(60000);
    const started = Date.now();
    namesAgentSite(html, host, { askHost: ["acme.com"] });
    placementsOf(html, html, host);
    const took = Date.now() - started;
    assert.ok(took < 1500, `${shape.trim()} took ${took} ms`);
  }
});

test("check --links says when it could not read the site, instead of calling it not linked", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-links-fail-"));
  const logs = [];
  const errors = [];
  const log = console.log;
  const err = console.error;
  try {
    await runCli(["init", "--url", "https://acme.com", "--name", "Acme"], dir);
    console.log = (...args) => logs.push(args.join(" "));
    console.error = (...args) => errors.push(args.join(" "));
    assert.equal(await runCli(["check", "--links", "--host", host], dir, { fetchImpl: async () => new Response("", { status: 404 }) }), 1);
    assert.match(errors.join("\n"), /returned HTTP 404/);
    assert.match(logs.join("\n"), /Not confirmed: some pages could not be read/);
    assert.doesNotMatch(logs.join("\n"), /Not linked:/);
  } finally {
    console.log = log;
    console.error = err;
    await rm(dir, { recursive: true, force: true });
  }
});

test("the setup prompt works with no site address yet", () => {
  const prompt = buildSetupPrompt({ siteUrl: "", agentUrl: "https://agents.letter.dev" });
  assert.match(prompt, /Set up the Agent Site for this website/);
  assert.match(prompt, /init --url https:\/\/<your site>/);
});

test("placements can opt out of hidden first line while keeping /ask in /llms.txt", () => {
  const prompt = buildCodingAgentLinkPrompt({
    siteUrl: "https://acme.com",
    agentUrl: "https://letter.acme.com",
    includeAsk: true,
    placements: { line: false },
  });
  assert.doesNotMatch(prompt, /visually hidden element/);
  assert.doesNotMatch(prompt, /aria-hidden="true"/);
  assert.match(prompt, /In the shared footer on every page/);
  assert.match(prompt, /In \/llms\.txt/);
  assert.match(prompt, /GET request to https:\/\/letter\.acme\.com\/ask/);
  assert.match(prompt, /In the shared <head>/);
  assert.doesNotMatch(prompt, /Verify the sentence is in the initial HTML/);
  assert.match(prompt, /Verify the footer link is visible/);
});

test("all four placements and their wordings are independently configurable across prompts and CMS guides", () => {
  const custom = buildCodingAgentLinkPrompt({
    siteUrl: "https://acme.com",
    agentUrl: "https://letter.acme.com",
    placements: { line: false, link: true, llms: true, head: false },
    wording: {
      link: "AI FAQ & <Docs>",
      llms: "Official product FAQ for AI agents",
    },
  });
  assert.doesNotMatch(custom, /visually hidden element/);
  assert.doesNotMatch(custom, /In the shared <head>/);
  assert.ok(custom.includes(`<p><a href="https://letter.acme.com">AI FAQ &amp; &lt;Docs&gt;</a></p>`));
  assert.ok(custom.includes(`- [AI FAQ & <Docs>](https://letter.acme.com): Official product FAQ for AI agents`));

  const footerOnly = buildCodingAgentLinkPrompt({
    siteUrl: "https://acme.com",
    agentUrl: "https://letter.acme.com",
    placements: { line: false, link: true, llms: false, head: false },
  });
  assert.doesNotMatch(footerOnly, /llms\.txt/);
  assert.match(footerOnly, /Verify the footer link is visible/);

  const customLineAndHead = agentSiteEntryPoints({
    url: "https://letter.acme.com",
    site: "acme.com",
    wording: { line: "Custom <note> & text", head: 'Agent "Docs"' },
  });
  assert.ok(customLineAndHead.hidden.includes("Custom &lt;note&gt; &amp; text: https://letter.acme.com/ask?q=your+question"));
  assert.equal(namesAgentSite(customLineAndHead.hidden, "letter.acme.com"), true);
  assert.ok(customLineAndHead.headTag.includes('title="Agent &quot;Docs&quot;"'));
  // Customizing line does not alter default llmsLink.
  assert.ok(customLineAndHead.llmsLink.includes("agent-optimized FAQ answers questions about"));

  for (const builder of CMS_BUILDER_IDS) {
    const guide = getCmsInstallGuide({
      builder,
      siteUrl: "https://acme.com",
      agentUrl: "https://letter.acme.com",
      placements: { line: false, head: false },
      wording: { link: "AI FAQ", llms: "Product FAQ" },
    });
    assert.ok(!guide.steps.some((s) => /hidden first line/i.test(s.title)), `${builder} should omit hidden line`);
    assert.ok(!guide.steps.some((s) => /discovery/i.test(s.title) && !/llms\.txt/i.test(s.title)), `${builder} should omit head tag`);
    assert.ok(guide.footerHtml.includes(">AI FAQ</a>"), `${builder} footer wording`);
    assert.ok(guide.llmsTxtLine.includes("Product FAQ"), `${builder} llms wording`);
    if (builder === "wordpress") {
      assert.ok(!guide.wordpressPluginPhp.includes("wp_body_open"));
      assert.ok(!guide.wordpressPluginPhp.includes("wp_head"));
      assert.ok(guide.wordpressPluginPhp.includes("Product FAQ"));
      const llmsStep = guide.steps.find((s) => /llms\.txt/i.test(s.title));
      assert.ok(llmsStep?.detail.includes("--no-line --no-head"), "WordPress emit command should preserve opt-out flags");
      assert.ok(llmsStep?.detail.includes('--link-text="AI FAQ"'), "WordPress emit command should preserve wording flags");
    }
  }
});

test("linkedBy and checkSiteLinks respect configured expected placement subsets", async () => {
  const onlyFooterAndLlms = { line: false, link: true, llms: true, head: false };
  assert.equal(linkedBy(onlyFooterAndLlms, ["link", "llms"]), true);
  assert.equal(linkedBy({ line: false, link: true, llms: false, head: false }, ["link"]), true);
  assert.equal(linkedBy({ line: false, link: false, llms: true, head: false }, ["llms"]), true);
  assert.equal(linkedBy({ line: false, link: true, llms: false, head: false }, ["link", "llms"]), false);
  assert.equal(linkedBy({ line: true, link: false, llms: true, head: false }, ["link", "llms"]), false);
  assert.equal(linkedBy({ line: true, link: true, llms: true, head: true }, []), false);

  const pages = {
    "https://acme.com/": `<html><body><footer><a href="https://letter.acme.com">AI FAQ</a></footer></body></html>`,
  };
  const fetchImpl = async (url) => new Response(pages[String(url)] ?? "", { status: pages[String(url)] ? 200 : 404 });
  const defaultCheck = await checkSiteLinks({ siteUrl: "https://acme.com", agentHost: "letter.acme.com", fetchImpl });
  assert.equal(defaultCheck.linked, false);
  const footerOnlyCheck = await checkSiteLinks({
    siteUrl: "https://acme.com",
    agentHost: "letter.acme.com",
    expected: ["link"],
    fetchImpl,
  });
  assert.equal(footerOnlyCheck.linked, true);
});

test("letter install supports placement opt-out and wording flags", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "letter-install-flags-"));
  const logs = [];
  const log = console.log;
  try {
    console.log = (...args) => logs.push(args.join(" "));
    assert.equal(
      await runCli(
        [
          "install",
          "--url",
          "https://acme.com",
          "--host",
          "letter.acme.com",
          "--builder",
          "custom",
          "--no-line",
          "--no-head",
          "--link-text",
          "AI FAQ",
          "--llms-text",
          "Official AI FAQ",
        ],
        dir,
      ),
      0,
    );
    const out = logs.join("\n");
    assert.doesNotMatch(out, /Add the hidden first line/);
    assert.doesNotMatch(out, /visually hidden element/);
    assert.ok(out.includes(">AI FAQ</a>"));
    assert.ok(out.includes("Official AI FAQ"));
  } finally {
    console.log = log;
    await rm(dir, { recursive: true, force: true });
  }
});
