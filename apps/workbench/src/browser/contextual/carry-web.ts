import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import { WEB_PAGE_KIND, webPageAddress } from "@molis-ai/molis-work-contracts/platform/object-link";

/**
 * Something of the web in hand (119-4): a link, wherever it stands, or words of the page in the side panel's browser. Nobody here owns a
 * page of the web: it is named by its address, a document takes it as a link to there, and wherever words go it is its name and that address.
 */
const OWNER = "browser", MAX_ID = 240;
const inHand = (address: string, title: string, about: string, rest: Pick<SurfaceFocus, "activity" | "granularity" | "targets" | "selection_text">): SurfaceFocus =>
  ({ context_id: ("web:" + about + ":" + address).slice(0, MAX_ID), plugin_id: OWNER, object: { kind: WEB_PAGE_KIND, id: address, title: title || address }, ...rest });

export const webLink = (address: string, title: string): SurfaceFocus =>
  inHand(address, title, "link", { activity: "browsing", granularity: "object", targets: [{ kind: "object", role: "object", text: title || address }] });

/** Words of a page, exactly as they are on it. */
export function webWords(page: { readonly url: string; readonly title: string }, text: string): SurfaceFocus {
  const parts = text.split(/\r\n|[\r\n]/).map(part => part.trim()).filter(Boolean);
  return inHand(page.url, page.title, "words:" + text.length, { activity: "selecting", granularity: parts.length > 1 ? "blocks" : "range",
    targets: parts.map(part => ({ kind: "text_range", role: "paragraph", text: part })), selection_text: text.trim() });
}

/** Where a link leads, when it is a link to the web that is in hand, and not words of such a page. */
export const linkedPage = (focus: SurfaceFocus): string | null => focus.granularity === "object" ? webPageAddress(focus.object) : null;
/** What is in hand, as words: a link to the web is its name and, under it, its address. */
export function asWords(focus: SurfaceFocus): SurfaceFocus {
  const address = linkedPage(focus), { title } = focus.object;
  if (!address) return focus;
  const text = title && title !== address ? title + "\n" + address : address;
  return { ...focus, activity: "selecting", granularity: "range", targets: [{ kind: "text_range", role: "paragraph", text }], selection_text: text };
}
