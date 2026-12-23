import type { BrowserLifted, BrowserPicture } from "@molis-ai/molis-work-contracts/services/browser";
import type { CdpParams } from "./cdp.js";

/**
 * A drag a page has begun and the Host holds: `data` is Chrome's own record of it, given back unchanged with every step. `from`: where it was
 * pressed, which is also where it is called off: Chrome gives that to the frame at the point, and one of another site has to hear it itself.
 * `within`: the part of the page it stays in, when that is a frame of another site. Chrome lets nothing go from one site to another in a page,
 * and a frame that hears of such a drag all the same takes no more input afterwards.
 */
export interface PageDrag { readonly sessionId: string; readonly data: CdpParams; readonly from: Point; readonly within: Promise<Box | null>; over: boolean }
export interface Point { readonly x: number; readonly y: number }
export interface Box { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }
export const isIn = ({ left, top, right, bottom }: Box, { x, y }: Point) => x >= left && y >= top && x < right && y < bottom;

export const webAddress = (text: string): string | null => {
  try { const url = new URL(text); return url.protocol === "http:" || url.protocol === "https:" ? url.href : null; } catch { return null; }
};

/**
 * What a drag is of (`Input.DragData`). Chrome writes a link as its address, the address again as its text, and the element; a picture as its
 * address and the element with no text, or, in a link, as the link's address; words as text. `pictures`: where the picture may be loaded from, the likeliest first.
 */
export function liftedFrom(data: CdpParams, page: BrowserLifted["page"]): Omit<BrowserLifted, "picture"> & { readonly pictures?: readonly string[] } {
  const items = (Array.isArray(data.items) ? data.items : []) as readonly { readonly mimeType?: unknown; readonly data?: unknown; readonly title?: unknown }[];
  const item = (type: string) => items.find(one => one.mimeType === type && typeof one.data === "string" && one.data);
  const address = item("text/uri-list"), text = item("text/plain")?.data as string | undefined;
  const written = String(address?.data ?? "").split(/\r?\n/u).find(line => line && !line.startsWith("#")) ?? "", url = webAddress(written);
  const pictures = !text && address ? picturesIn(String(item("text/html")?.data ?? ""), written, page.url) : [];
  const title = typeof address?.title === "string" ? address.title.replace(/\s+/gu, " ").trim() : "";
  // A picture written into the page has no address of its own: what leads back to it is the page.
  const link = url ? { url, title: title || url } : pictures.length && webAddress(page.url) ? { url: page.url, title: title || page.title || page.url } : null;
  return { page, ...(link ? { link } : text?.trim() ? { text } : {}), ...(pictures.length ? { pictures } : {}) };
}

/**
 * Where the one picture of this markup may be loaded from: the address Chrome gives for it, which is the one on show unless it stands in a
 * link, then what the page offers to choose from, then its `src`, often only something small that stands there until the picture is in.
 */
function picturesIn(html: string, address: string, page: string): string[] {
  const image = imageIn(html);
  if (!image) return [];
  const offered = (image.get("srcset") ?? "").split(/,\s+|\s+(?:[\d.]+[wx])?\s*,?\s*/u), whole = (one: string) => { try { return new URL(one, page).href; } catch { return ""; } };
  const all = [address, ...offered.map(one => one && whole(one)), image.get("src") ?? ""].filter(one => /^(?:https?:\/\/|data:image\/|blob:)/iu.test(one));
  // Written into the page is the last to be tried: it is what stands in for a picture more often than the picture.
  return [...new Set([...all.filter(one => !/^data:/iu.test(one)), ...all.filter(one => /^data:/iu.test(one))])];
}

/** The attributes of a lone `<img>`, or null for any other markup. The page writes it, at any length: it is read once, from its start to its end. */
function imageIn(html: string): ReadonlyMap<string, string> | null {
  const tag = /^\s*(?:<meta[^>]*>\s*)?<img(?=[\s/>])/iu.exec(html);
  if (!tag) return null;
  const attribute = /\s+([^\s"'<>/=]+)(?:="([^"]*)")?/uy, found = new Map<string, string>();
  let end = attribute.lastIndex = tag[0].length;
  for (let one = attribute.exec(html); one; one = attribute.exec(html)) {
    end = attribute.lastIndex;
    const name = one[1]!.toLowerCase();
    if (!found.has(name)) found.set(name, (one[2] ?? "").replace(/&(quot|lt|gt|amp);/gu, (_all, mark: string) => ({ quot: "\"", lt: "<", gt: ">", amp: "&" })[mark]!));
  }
  return /^\s*\/?>\s*$/u.test(html.slice(end, end + 200)) ? found : null;
}

/** Run in the page: the box of the other site's frame that is at this point, or null. */
export const frameAt = ({ x, y }: Point) => `((x, y) => {
  let within = document, left = 0, top = 0;
  for (;;) {
    let at = within.elementFromPoint(x - left, y - top);
    for (let inner; (inner = at?.shadowRoot?.elementFromPoint(x - left, y - top)) && inner !== at;) at = inner;
    if (!at || !/^I?FRAME$/i.test(at.tagName)) return null;
    const box = at.getBoundingClientRect();
    left += box.left + at.clientLeft; top += box.top + at.clientTop;
    if (!at.contentDocument) return JSON.stringify({ left, top, right: left + at.clientWidth, bottom: top + at.clientHeight });
    within = at.contentDocument;
  }
})(${x}, ${y})`;

/** Run in the page: the words selected on it, else the link that has the focus. */
export const WHAT_IS_IN_HAND = `(() => {
  const text = String(getSelection?.() ?? "");
  if (text.trim()) return JSON.stringify({ text });
  let at = document.activeElement;
  while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
  const link = at?.closest?.("a[href]");
  if (!link || !/^https?:$/.test(link.protocol)) return "{}";
  return JSON.stringify({ link: { url: link.href, title: (link.innerText || link.getAttribute("aria-label") || link.querySelector("img")?.alt || "").replace(/\\s+/g, " ").trim() || link.href } });
})()`;

interface ResourceTree { readonly frame: { readonly id: string }; readonly childFrames?: readonly ResourceTree[]; readonly resources: readonly { readonly url: string; readonly mimeType: string }[] }
const EXTENSIONS: Readonly<Record<string, string>> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "image/avif": "avif", "image/bmp": "bmp", "image/x-icon": "ico" };

/**
 * The picture as the page already has it: nothing is fetched again. Of the places it may be loaded from, the first that the page has as a
 * picture. Null when it has none of them, which is also so for one inside a frame of another site.
 */
export async function pictureOf(places: readonly string[], send: (method: string, params?: CdpParams) => Promise<Record<string, unknown>>): Promise<BrowserPicture | null> {
  const loaded = new Map<string, { readonly frameId: string; readonly mime: string }>();
  if (places.some(place => !/^data:/iu.test(place))) {
    const { frameTree } = await send("Page.getResourceTree") as unknown as { frameTree: ResourceTree };
    for (const waiting = [frameTree]; waiting.length;) {
      const { frame, childFrames = [], resources } = waiting.pop()!;
      waiting.push(...childFrames);
      for (const { url, mimeType } of resources) if (mimeType.toLowerCase().startsWith("image/")) loaded.set(url, { frameId: frame.id, mime: mimeType.toLowerCase() });
    }
  }
  for (const url of places) {
    const written = /^data:(image\/[a-z0-9.+-]+)((?:;[^,;]*)*),(.*)$/isu.exec(url), found = loaded.get(url);
    if (written) {
      // Escapes are read one by one: a drawing may hold a bare `%`.
      const read = Buffer.concat(written[3]!.split(/(%[0-9a-f]{2})/iu).map(part => /^%[0-9a-f]{2}$/iu.test(part) ? Buffer.from([Number.parseInt(part.slice(1), 16)]) : Buffer.from(part, "utf8")));
      const bytes = /;base64$/iu.test(written[2]!) ? Buffer.from(read.toString("latin1"), "base64") : read;
      if (bytes.length) return pictureNamed("", written[1]!.toLowerCase(), bytes.toString("base64"));
    } else if (found) {
      const { content, base64Encoded } = await send("Page.getResourceContent", { frameId: found.frameId, url }) as { content: string; base64Encoded: boolean };
      const name = url.startsWith("blob:") ? "" : new URL(url).pathname.split("/").at(-1)!;
      if (content) return pictureNamed(name, found.mime, base64Encoded ? content : Buffer.from(content, "utf8").toString("base64"));
    }
  }
  return null;
}

function pictureNamed(written: string, mime: string, bytes_base64: string): BrowserPicture {
  let name = written;
  try { name = decodeURIComponent(written); } catch { /* A name that is no valid escape is kept as it is written. */ }
  const extension = EXTENSIONS[mime];
  // An address says little about what is behind it: the name ends as the kind of picture it is.
  return { name: !extension || new RegExp(`\\.(?:${extension}${extension === "jpg" ? "|jpeg" : ""})$`, "iu").test(name) ? name || "image" : `${name.replace(/\.[a-z0-9]{1,5}$/iu, "") || "image"}.${extension}`, mime, bytes_base64 };
}
