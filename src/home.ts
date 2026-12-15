/**
 * The Agent Site's two formats, and which one a request gets, wherever the site is served (`createAgentSiteHandler`,
 * Letter's Worker).
 *
 * - bot (`index.html`): the plain page. Almost all text, no script, every question as a link with its answer and
 *   source, and one line on asking with a GET to `/ask?q=`.
 * - human (`preview.html`): the designed page in the site's brand.
 *
 * Each address has a default: bot on a live address, human on the preview link a person is handed (before claiming).
 * `?view=bot` and `?view=human` ask for either one on any address. Nothing else picks, never the user agent or
 * `Accept`, and nothing sits in between.
 *
 * No imports: Letter's Worker bundles this file on its own.
 */

/** The bot format: the default on every live address. */
export const PLAIN_PAGE = "index.html";
/** The human format: the default on the preview link. */
export const DESIGNED_PAGE = "preview.html";

export type AgentSiteView = "bot" | "human";

/** Where each format links to the other: one plain link on the bot page, and back from the human page's footer. */
export const VIEW_LINKS = {
  human: { href: "/?view=human", text: "View the human-optimized page" },
  bot: { href: "/?view=bot", text: "View the agent-optimized page" },
} as const;

/** The format asked for: `?view=bot` or `?view=human`, else the address's default (human only on a preview). */
export function viewOf(input: { preview: boolean; url: string | URL }): AgentSiteView {
  const asked = new URL(input.url).searchParams.get("view");
  if (asked === "bot" || asked === "human") return asked;
  return input.preview ? "human" : "bot";
}

/** The file `/` serves for a request: `DESIGNED_PAGE` for the human format, `PLAIN_PAGE` for the bot format. */
export function homePage(input: { preview: boolean; url: string | URL }): typeof PLAIN_PAGE | typeof DESIGNED_PAGE {
  return viewOf(input) === "human" ? DESIGNED_PAGE : PLAIN_PAGE;
}

/** True when `Accept` asks for HTML (a browser), not only a wildcard. Never used to pick a format. */
export function acceptsHtml(accept: string | null | undefined): boolean {
  for (const range of (accept ?? "").split(",")) {
    const [type, ...params] = range.trim().toLowerCase().split(";");
    if (type.trim() !== "text/html" && type.trim() !== "application/xhtml+xml") continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    if (!q || Number(q.slice(2)) > 0) return true;
  }
  return false;
}
