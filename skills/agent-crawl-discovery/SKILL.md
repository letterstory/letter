---
name: agent-crawl-discovery
description: "Checks and fixes whether AI search crawlers and user-triggered agents can find, reach and trust a website. Covers robots.txt rules for agents such as OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User and PerplexityBot; live requests blocked by bot detection or a firewall; noindex, canonicals and the XML sitemap; llms.txt and agents.md; HTTP Link headers, the API catalog (RFC 9727), the Agent Skills index and resource catalogs; whether the MCP server can be found and answers; and whether all of these files agree. Writes a pass/warn/fail report and shows what drifted since the last run. Use when the user asks whether AI agents or AI search can crawl, find or index their site, asks about robots.txt, sitemaps, llms.txt, bot blocking, MCP discovery or .well-known files, after a deploy or CDN/firewall change, or before launching a site."
---

# Agent crawl and discovery check

Check whether AI search crawlers and user-triggered agents are allowed to fetch the site and whether they can actually fetch it. Confirm the homepage can be indexed, the sitemap gives crawlers a clean list of URLs, llms.txt and agents.md guide agents well, the discovery files and MCP server lead to real resources, and all of these files agree with each other. Run this after every deploy and compare the result with the last run, because robots.txt, firewall rules, SEO plugins and CDN settings change without anyone noticing.

## Inputs

- **Site URL** (required). Use the canonical production origin, for example `https://example.com`. Do not use a preview or staging URL.
- **Repo** (if you are working in one). Find out how robots.txt, the sitemap and headers are produced. Look for `app/robots.ts`, `app/sitemap.ts`, `next.config.*`, `public/robots.txt`, `vercel.json`, `netlify.toml`, `_headers`, `wp-config.php` or `wp-content/`.
- **Private paths** (optional). These are paths that must stay blocked, such as `/admin/`, `/account/` or `/checkout/`. If the user gives none, treat the existing Disallow rules as intentional. Ask before you remove any of them.

If a fetch fails, or you cannot reach the network (for example in a chat app), ask the user to run the curl command shown and paste the output, or to paste the file contents. Never mark a check as pass without evidence you have seen.

Build a **sample list** once and reuse it: the homepage, plus up to 5 public URLs from the sitemap (prefer docs, pricing, product and blog pages), plus any URL the user names.

## Checks

### 1. robots.txt rules for AI search crawlers and user-triggered agents

Fetch: `curl -sS -i https://example.com/robots.txt`

Handle the response as RFC 9309 says crawlers do:
- 200: parse the file. Judge the live file, not the repo copy. Some CDNs can add managed rules to the file they serve.
- 4xx: crawlers may fetch everything. Mark **warn** and publish a file so the policy is explicit.
- 5xx or timeout: crawlers must treat the whole site as disallowed. Mark **fail**.
- Redirects: crawlers should follow at least 5 in a row. A longer chain or a loop is a **fail**.
- Size: crawlers must parse at least 500 KiB. Rules past that point may be ignored. Mark **warn** if the file is larger.

Evaluate these product tokens:

| Role | Tokens |
|---|---|
| AI search crawlers | OAI-SearchBot, Claude-SearchBot, PerplexityBot, Googlebot, Bingbot, Applebot |
| User-triggered agents | ChatGPT-User, Claude-User, Perplexity-User |
| Training crawlers (report only) | GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, CCBot |

Apply the RFC 9309 matching rules:
- **Group selection.** Match `User-agent` values against each token, ignoring case. If several groups match, merge them. If none match, use the `User-agent: *` group. A named group replaces `*` completely for that crawler, so private-path rules under `*` do not carry over. This is the most common mistake.
- **Rule selection.** The longest matching path wins. If an Allow and a Disallow of equal length both match, Allow wins. `*` matches any characters and `$` anchors the end of the path. Paths are case-sensitive. An empty `Disallow:` allows everything.

Results:
- **Pass**: every sample URL is allowed for every search crawler and every user-triggered agent, and the private paths stay disallowed.
- **Fail**: the homepage or any sample public URL is disallowed for a search crawler or a user-triggered agent.
- **Warn**: a private path is not disallowed, or a group contains a misspelled token (for example `ChatGPT User`).
- Training crawler rules are the owner's choice. Record them in the snapshot and do not score them.

Some vendors say their user-triggered fetchers may not apply robots.txt rules, because a person asked for the page. Still declare your intent, since robots.txt is the documented policy.

Fix: add a named group only when a broader rule blocks these agents. Repeat the private rules inside it:

```
User-agent: *
Disallow: /admin/
Disallow: /account/

User-agent: OAI-SearchBot
User-agent: Claude-SearchBot
User-agent: PerplexityBot
User-agent: ChatGPT-User
User-agent: Claude-User
User-agent: Perplexity-User
Allow: /
Disallow: /admin/
Disallow: /account/

Sitemap: https://example.com/sitemap.xml
```

- Next.js (App Router): `app/robots.ts` returns `{ rules: [...], sitemap: '...' }`. Each entry in `rules` takes a `userAgent` string or array.
- Static hosts: put `robots.txt` in the published root (`public/` for most generators).
- WordPress: a physical `robots.txt` in the web root overrides the virtual one. Otherwise, edit it in the SEO plugin's file editor.

### 2. Live access for agent user-agents

A site can allow a crawler in robots.txt and still block its requests at the edge. Request the homepage and two sample URLs with a browser user-agent as a baseline, then with each agent token:

```
URL=https://example.com/
for ua in "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36" \
  "Mozilla/5.0 (compatible; OAI-SearchBot/1.0)" "Mozilla/5.0 (compatible; ChatGPT-User/1.0)" \
  "Mozilla/5.0 (compatible; Claude-SearchBot/1.0)" "Mozilla/5.0 (compatible; Claude-User/1.0)" \
  "Mozilla/5.0 (compatible; PerplexityBot/1.0)" "Mozilla/5.0 (compatible; Perplexity-User/1.0)"; do
  curl -sS -L --max-redirs 5 -o /tmp/agent-body.html -D /tmp/agent-headers.txt \
    -w "%{http_code} %{size_download} " -A "$ua" "$URL"
  grep -io '<title>[^<]*' /tmp/agent-body.html | head -1
  grep -i '^cf-mitigated' /tmp/agent-headers.txt
done
```

The token in the user-agent is what bot rules match on. Vendors publish the full strings in their crawler docs.

Results:
- **Fail (bot detection)**: a 200 response that is really a challenge page. Signs include a `cf-mitigated: challenge` header, a title such as "Just a moment..." or "Attention Required", `/cdn-cgi/challenge-platform/`, `_Incapsula_Resource`, `px-captcha` or a CAPTCHA form.
- **Fail (reachability)**: 403, 429, 5xx, a redirect to a login page, or a redirect loop for any tested agent.
- **Warn**: status 200, but the body is less than half the baseline size, or the main heading from the baseline is missing.
- **Pass**: every agent gets the same page as the baseline.

Some edges verify real crawlers by IP address, so your test request can be treated differently from the real bot. A block on your test request is a real finding, because a user-agent rule is blocking it. A pass is good evidence. If the user has CDN bot analytics, confirm with them.

Fix: find the rule that blocked or challenged the request.
- Cloudflare: check the AI bot blocking settings, Bot Fight Mode and any custom WAF rule that matches on user-agent.
- Vercel: check Firewall rules and bot protection.
- WordPress: check security plugins (rate limits, rules that block fake crawlers) and the host's WAF.

Allow the public routes and keep the protections on login, admin and write endpoints. Then run the requests again.

### 3. Indexing: noindex and sitemap

**3a. Noindex directives.** Check the homepage and the sample URLs:

```
curl -sSI https://example.com/ | grep -i '^x-robots-tag'
curl -sS https://example.com/ | grep -ioE '<meta[^>]+name="?(robots|googlebot|bingbot)"?[^>]*>'
```

- **Fail**: the homepage has `noindex` or `none`, either in a meta tag or in `X-Robots-Tag`. A bot-scoped value counts too, for example `X-Robots-Tag: googlebot: noindex`.
- **Warn**: a sample public URL has noindex.
- **Pass**: no noindex on public pages.

Check `<link rel="canonical">` on the same pages. The homepage's canonical must point at itself. A public page whose canonical points at a different page is a **warn**.

Fix:
- Next.js: look for `robots: { index: false }` in `metadata` or `generateMetadata`, often set by an environment check. Vercel adds `X-Robots-Tag: noindex` to non-production deployments. That is fine for previews, but confirm the production domain does not get it.
- WordPress: untick Settings > Reading > "Discourage search engines from indexing this site", then check the SEO plugin's per-page setting.
- Static hosts: check `_headers`, `netlify.toml` or `vercel.json` for an `X-Robots-Tag` rule.

Keep noindex on pages that are meant to be private or staged.

**3b. Sitemap.** Find the sitemap from the `Sitemap:` lines in robots.txt. If there are none, try `/sitemap.xml`, `/sitemap_index.xml` and `/wp-sitemap.xml`. Check it against the sitemaps.org protocol:
- It returns 200 as XML and parses (`xmllint --noout` or a Python XML parser).
- The root is `<urlset>` or `<sitemapindex>` with the namespace `http://www.sitemaps.org/schemas/sitemap/0.9`.
- Every `<loc>` is an absolute URL on the same host and protocol as the sitemap, with entities escaped.
- Each file has at most 50,000 URLs and is at most 50 MB uncompressed. Larger sites need a sitemap index.
- Any `<lastmod>` uses W3C Datetime format.
- Spot-check up to 10 entries, including the homepage, with `curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' URL`. Each should return 200 with no redirect, have no noindex, have a canonical that is itself, and be allowed by the robots.txt rules from check 1.

Results:
- **Pass**: the sitemap is readable, robots.txt references it with an absolute URL, and the spot checks are clean.
- **Warn**: robots.txt does not reference it, or some entries redirect or return 404.
- **Fail**: no sitemap, invalid XML, no entries, or most entries fail the spot check.

Fix:
- Next.js: `app/sitemap.ts`.
- Static generators: Astro `@astrojs/sitemap`, Hugo's built-in sitemap or Jekyll `jekyll-sitemap`.
- WordPress: the core `/wp-sitemap.xml` or the SEO plugin's sitemap.

Then add `Sitemap: https://example.com/sitemap.xml` to robots.txt.

### 4. Agent guides: llms.txt and agents.md

**4a. llms.txt.** Run `curl -sS -i https://example.com/llms.txt`.

- It returns 200 as plain text or Markdown. An HTML page means the file is missing.
- It follows the llms.txt proposal: one `# ` heading with the site or product name, a `> ` one-line summary, then `## ` sections of links (`- [Title](url): note`). An `## Optional` section holds links an agent can skip.
- It says what the product is for and when to recommend it.
- Fetch up to 40 of its links. Each should return 200 and be the page its title says. An API address that only takes POST can answer a GET with 400, 401 or 405. That is not a dead link.

**4b. agents.md (emerging).** If the site publishes `/agents.md`, it returns 200 as Markdown, its links work, and its setup steps match the live product.

Results:
- **Pass**: the file is readable, well formed and its links work.
- **Warn**: llms.txt is missing, has no summary or never says when to use the product. A missing agents.md is not applicable.
- **Fail**: the file is served as HTML at a 200, or its links are dead.

Fix: write llms.txt from the pages that matter most, with real titles and one-line notes, and serve it at the site root. Next.js: `public/llms.txt` or `app/llms.txt/route.ts`. Static hosts: the published root. WordPress: a file in the web root or the SEO plugin's llms.txt setting.

### 5. Discovery files and the MCP server

These are recommended or emerging conventions, so missing files are never a **fail**. Mark a missing file **warn** only if the site actually has the resource it would describe: a public API, published skills or an MCP server. If the site has no such resource, list it as not applicable. A catalog that points to things that do not exist is worse than no catalog. **Fail** only when a published file is broken or points to dead URLs.

**5a. HTTP Link headers (RFC 8288, emerging).** Run `curl -sSI https://example.com/ | grep -i '^link:'`.

- **Pass**: at least one header names a machine-readable resource, and every target returns 200.
- Useful relations: `api-catalog`, `service-desc` (an API description such as OpenAPI), `service-doc` (human docs), `describedby`, and `alternate` with `type="text/markdown"`. `rel="sitemap"` is not in the IANA registry. Agents find the sitemap through robots.txt, so treat that one as optional.

Example:

```
Link: </.well-known/api-catalog>; rel="api-catalog", </docs>; rel="service-doc"
```

Where to set it:
- Next.js: `headers()` in `next.config.js`.
- Netlify and Cloudflare Pages: `_headers`.
- Vercel: `vercel.json` `headers`.
- WordPress: a `send_headers` action.

**5b. API catalog (RFC 9727, emerging).** Run `curl -sS -i https://example.com/.well-known/api-catalog`.

- **Pass**: 200 with `Content-Type: application/linkset+json`. It may carry `profile="https://www.rfc-editor.org/info/rfc9727"`. The body is a `linkset` array whose entries have an `anchor` and `service-desc` and/or `service-doc` links that resolve.

Example:

```
{"linkset":[{"anchor":"https://api.example.com/v1",
  "service-desc":[{"href":"https://api.example.com/v1/openapi.json","type":"application/openapi+json"}],
  "service-doc":[{"href":"https://example.com/docs/api","type":"text/html"}]}]}
```

**5c. Agent Skills index (emerging, Agent Skills discovery RFC v0.2.0).** Fetch `/.well-known/agent-skills/index.json`. The older v0.1 path was `/.well-known/skills/index.json`.

- **Pass**: valid JSON whose `$schema` declares the 0.2.0 discovery schema. Every entry has a name, a description and a URL that opens without signing in and returns real skill instructions. If entries carry a digest, recompute it over the fetched file and compare.
- **Warn**: the site publishes skills but has no index, or only has the v0.1 path.

**5d. Resource catalogs (emerging).** Look for an ARD catalog at `/.well-known/ard.json` or a `<link rel="ard">` on the homepage, and for an AI Catalog at `/.well-known/ai-catalog.json`.

- **Pass**: valid JSON, and every declared address resolves.
- ARD entries need a domain-scoped `urn:air` identifier, a `displayName`, a media type and a working URL or inline data.
- Validate against the published schema for the version you target. Do not add fields the spec does not define.

**5e. MCP server (only if the product has one).** First, find it the way an agent would: an entry in the ARD or AI catalog, a server card (the proposed address is `/.well-known/mcp/server-card.json`), or a docs page linked from the homepage. Then confirm that the declared address answers:

```
curl -sS -i -X POST https://mcp.example.com/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"discovery-check","version":"1.0"}}}'
```

- **Pass**: the site leads to the server, and it returns 200 with `result.serverInfo`, or 401 with a `WWW-Authenticate` header (it needs sign-in).
- **Warn**: the server answers, but nothing on the site leads to it.
- **Fail**: the declared address returns 404 or HTML, or times out.

### 6. Do the files agree?

Each file can pass on its own and still contradict the others. Compare them:

- Every URL in llms.txt and agents.md is allowed by robots.txt for the agents in check 1. A common miss is a guide that sends agents to an `/api/` address while robots.txt has `Disallow: /api/`.
- Every page llms.txt recommends is in the sitemap, has no noindex and is its own canonical.
- The sitemap, llms.txt, canonicals and discovery files use one host and protocol. `https://example.com` and `https://www.example.com` are different sites to a crawler.
- The MCP and API addresses are the same in every file that names them.

Results: **fail** if a guide sends agents to a public page that robots.txt or noindex blocks. **Warn** for any other mismatch. **Pass** if there are none.

Fix the file that is wrong at its source. Do not add a second copy, because it will drift.

## Fixing

- **In a repo**: make the smallest change that fixes the finding and show the unified diff. Never loosen private-path rules or remove protection from login, admin or write routes. Ask before you change the training crawler policy. After the user deploys, run the affected check again against the live URL. The repo file passing is not enough.
- **Not in a repo**: give the exact file content or header to paste and where it goes on the user's platform (Next.js file, static host config, WordPress setting or plugin).
- Never publish a discovery file for a resource the site does not have.

## Report

Output exactly this structure. Put fails first, then warns, then passes.

```
# Agent crawl and discovery check
Site: https://example.com
Date: YYYY-MM-DD (UTC)
Commit: <git sha or n/a>

| Check | Status | Evidence | Fix |
|---|---|---|---|
| robots.txt: AI search crawlers | fail | `Disallow: /` under `User-agent: PerplexityBot` (line 12) | Remove line 12 |
| robots.txt: user-triggered agents | pass | All 6 sample URLs allowed | - |
| Live access: bot detection | ... | ... | ... |
| Live access: reachability | ... | ... | ... |
| Homepage indexable | ... | ... | ... |
| Sitemap | ... | ... | ... |
| Canonicals | ... | ... | ... |
| llms.txt | ... | ... | ... |
| agents.md | ... | ... | ... |
| Link headers | ... | ... | ... |
| API catalog | ... | ... | ... |
| Agent Skills index | ... | ... | ... |
| Resource catalogs (ARD, AI Catalog) | ... | ... | ... |
| MCP server | ... | ... | ... |
| Files agree | ... | ... | ... |

Not applicable: <checks and reason, e.g. API catalog: no public API>

## Snapshot
- robots.txt: HTTP <status>, sha256 <hash>
- Training crawler policy: <e.g. GPTBot disallowed /, ClaudeBot allowed>
- Sitemap: <URL>, <n> URLs, <n> spot-check failures
- Live status by agent: <token status, ...>
- llms.txt: HTTP <status>, <n> links, <n> dead
- Discovery files: <path status, ...>
- MCP server: <address, status>
```

Evidence must be something the user can verify: a status code, a header line, a robots.txt line number or a URL. Statuses: **pass** means it works, **warn** means it works with a gap or an emerging convention is missing, **fail** means agents are blocked or the file is broken.

## Run it again

This check is meant to be repeated after every deploy, CDN or firewall change, and SEO plugin update.

- **In a repo**: save the report to `agent-checks/agent-crawl-discovery.md` and the live robots.txt to `agent-checks/agent-crawl-discovery.robots.txt`. Before you overwrite them, read the previous versions. Add a `## Changes since <previous date>` section at the top that lists:
  - each check whose status changed (old to new)
  - robots.txt line changes (show the diff)
  - changes in sitemap URL count and new spot-check failures
  - agents whose live status changed
  - links that appeared in, dropped out of or died in llms.txt
  - discovery files that appeared, disappeared or changed status, and any change in the MCP server's answer

  If nothing changed, say so in one line. Suggest committing both files so the history stays in git.
- **Not in a repo**: print the report and ask the user to keep it. Next time, ask them to paste the previous report, then list the changes the same way.

For the full agent report on your site, run https://letter.dev/agent-ready.
