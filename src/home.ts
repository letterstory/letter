/**
 * Which page an Agent Site serves at `/`, wherever it is served (`createAgentSiteHandler`, Letter's Worker).
 *
 * The designed page (`preview.html`: the site's brand, an ask box, the claim banner) is for one person: whoever opens
 * the preview link before the site is claimed. Everyone else, and anything an agent fetches, gets the plain page
 * (`index.html`): semantic HTML that is almost all content, with no script. `?view=bot` always gets the plain page,
 * so anyone can check what an agent gets.
 *
 * No imports: Letter's Worker bundles this file on its own.
 */

/** The plain page: what every live site serves at `/`. */
export const PLAIN_PAGE = "index.html";
/** The designed page: served only on the preview link. */
export const DESIGNED_PAGE = "preview.html";

/** True when `Accept` asks for HTML (a browser), not only a wildcard. */
export function acceptsHtml(accept: string | null | undefined): boolean {
  for (const range of (accept ?? "").split(",")) {
    const [type, ...params] = range.trim().toLowerCase().split(";");
    if (type.trim() !== "text/html" && type.trim() !== "application/xhtml+xml") continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    if (!q || Number(q.slice(2)) > 0) return true;
  }
  return false;
}

/**
 * `DESIGNED_PAGE` only for a browser on the preview link without `?view=bot`; `PLAIN_PAGE` for everything else.
 * `preview` is whether this address is an unclaimed preview: the host decides it (Letter's Worker: the host's folder is
 * a preview's; `letter dev`: always), never what kind of tool deployed the site.
 */
export function homePage(input: {
  preview: boolean;
  accept: string | null | undefined;
  url: string | URL;
}): typeof PLAIN_PAGE | typeof DESIGNED_PAGE {
  if (!input.preview) return PLAIN_PAGE;
  if (new URL(input.url).searchParams.get("view") === "bot") return PLAIN_PAGE;
  return acceptsHtml(input.accept) ? DESIGNED_PAGE : PLAIN_PAGE;
}
