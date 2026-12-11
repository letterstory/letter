---
description: Initialize, build, check, and deploy an Agent Site with @letterstory/letter (and optionally wire Next.js middleware)
---

Set up an Agent Site for the current repository (or for the URL in $ARGUMENTS when there is no repo) using the letter-agent-site skill's workflow:

1. Find the production URL and name in the repo. If it only has a placeholder like `example.com`, ask the user.
2. `npx @letterstory/letter init --url <siteUrl> --name "<Site Name>"`, or `npx @letterstory/letter init <url>` with no repo. Skip if `letter.config.mjs` exists.
3. `npx @letterstory/letter build`, then compare the built routes in `.letter/dist/manifest.json` with the site's public pages. Switch to crawl mode if key pages are missing or private/staff/draft pages are included.
4. `npx @letterstory/letter test "<question>"` to show a grounded answer.
5. `npx @letterstory/letter check`.
6. `npx @letterstory/letter deploy`. Report the preview URL and claim link, and that `/ask` and `/mcp` stay off and `letter.<domain>` links stay dead until the site is claimed and its CNAME added.
7. If `deploy` or `connect` prints a Letter visitor script (`lettervisit.com/v.js`, or the user provides a `lv_pub_...` key), add it to the site's root `<head>` (if not already present) and set `visitorKey` in `letter.config.mjs`.
8. Only if the user asks for first-party Next.js routing, wire `createNextAgentSiteProxy` as the skill describes.
