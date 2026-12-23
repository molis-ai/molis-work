import type { BrowserLifted, BrowserPicture } from "@molis-ai/molis-work-contracts/services/browser";
import type { CdpParams } from "./cdp.js";

/** A drag a page has begun and the Host holds: `data` is Chrome's own record of it, given back unchanged with every step. */
export interface PageDrag { readonly sessionId: string; readonly data: CdpParams; over: boolean }

const webAddress = (text: string): string | null => {
  try { const url = new URL(text); return url.protocol === "http:" || url.protocol === "https:" ? url.href : null; } catch { return null; }
};

/**
 * What a drag is of (`Input.DragData`). Chrome writes a link as its address, the address again as its text, and the element; a picture as its
 * address and the element with no text, or, in a link, as the link's address; words as text. `picture`: where the picture itself is loaded from.
 */
export function liftedFrom(data: CdpParams, page: BrowserLifted["page"]): Omit<BrowserLifted, "picture"> & { readonly picture?: string } {
  const items = (Array.isArray(data.items) ? data.items : []) as readonly { readonly mimeType?: unknown; readonly data?: unknown; readonly title?: unknown }[];
  const item = (type: string) => items.find(one => one.mimeType === type && typeof one.data === "string" && one.data);
  const address = item("text/uri-list"), text = item("text/plain")?.data as string | undefined;
  const source = !text && address ? pictureSource(String(item("text/html")?.data ?? "")) : null;
  const url = webAddress(String(address?.data ?? "").split(/\r?\n/u).find(line => line && !line.startsWith("#")) ?? "");
  const title = typeof address?.title === "string" ? address.title.replace(/\s+/gu, " ").trim() : "";
  // A picture written into the page has no address of its own: what leads back to it is the page.
  const link = url ? { url, title: title || url } : source && webAddress(page.url) ? { url: page.url, title: title || page.title || page.url } : null;
  return { page, ...(link ? { link } : text?.trim() ? { text } : {}), ...(source ? { picture: source } : {}) };
}

/** Where the one picture of this markup is loaded from. Chrome writes it with its whole address; anything but a lone `<img>` is no picture. */
function pictureSource(html: string): string | null {
  const source = /^\s*(?:<meta[^>]*>\s*)?<img\b[^>]*?\ssrc="([^"]+)"[^>]*>\s*$/iu.exec(html)?.[1]?.replace(/&quot;/gu, "\"").replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&amp;/gu, "&");
  return source && /^(?:https?:\/\/|data:image\/)/iu.test(source) ? source : null;
}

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

/** The picture as the page already has it: nothing is fetched again. Null when it is not among what the page has loaded, or is no picture. */
export async function pictureOf(url: string, send: (method: string, params?: CdpParams) => Promise<Record<string, unknown>>): Promise<BrowserPicture | null> {
  const written = /^data:(image\/[a-z0-9.+-]+)((?:;[^,;]*)*),(.*)$/isu.exec(url);
  if (written) {
    const base64 = /;base64$/iu.test(written[2]!), bytes = base64 ? Buffer.from(decodeURIComponent(written[3]!), "base64") : Buffer.from(decodeURIComponent(written[3]!), "utf8");
    return bytes.length ? pictureNamed("", written[1]!.toLowerCase(), bytes.toString("base64")) : null;
  }
  const { frameTree } = await send("Page.getResourceTree") as unknown as { frameTree: ResourceTree };
  for (const waiting = [frameTree]; waiting.length;) {
    const { frame, childFrames = [], resources } = waiting.pop()!, mime = resources.find(one => one.url === url)?.mimeType.toLowerCase();
    waiting.push(...childFrames);
    if (!mime?.startsWith("image/")) continue;
    const { content, base64Encoded } = await send("Page.getResourceContent", { frameId: frame.id, url }) as { content: string; base64Encoded: boolean };
    return content ? pictureNamed(new URL(url).pathname.split("/").at(-1)!, mime, base64Encoded ? content : Buffer.from(content, "utf8").toString("base64")) : null;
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
