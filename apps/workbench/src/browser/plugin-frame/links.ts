import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { readRefusedResponse } from "@molis-ai/molis-work-ui-host";
import type { FrameScope } from "./types.js";

/** The most characters a file name saved from a plugin page may have. */
const FILE_NAME_LIMIT = 200;

/**
 * Whole characters, not UTF-16 units (a two-unit character such as an emoji is one), and a cut keeps the extension: a dot and up to ten
 * ASCII letters or digits at the very end, which is why only the last 11 units are looked at. A name from a page has no limit of its own,
 * so only a bounded piece is spread into characters. A name that fits comes back unchanged.
 */
function savedFileName(name: string): string {
  const extension = /\.[A-Za-z0-9]{1,10}$/u.exec(name.slice(-11))?.[0] ?? "";
  return cutCharacters(name.slice(0, name.length - extension.length), FILE_NAME_LIMIT - extension.length) + extension;
}

/** Downloads use the page's exact read authority. The plugin never receives the owner's blob URL. */
export async function downloadFrameFile(url: URL, pageId: string, scope: FrameScope): Promise<void> {
  if (url.origin !== location.origin) throw new Error("Download refused");
  const response = await molisWorkRequest<Response>(url.href, { headers: { "x-molis-plugin-page": pageId }, as: "response", scope, signal: scope.signal });
  if (!response.ok) {
    const failure = await readRefusedResponse(response, molisWorkRequest.text(null));
    scope.assertCurrent();
    throw failure;
  }
  const blob = await response.blob(); scope.assertCurrent();
  downloadPageBlob(blob, responseFileName(response), scope);
}

/** The name a download response gives its file (`filename*` before `filename`). */
export function responseFileName(response: Response): string {
  const disposition = response.headers.get("content-disposition") ?? "", encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  return encoded ? decodeURIComponent(encoded) : /filename="([^"]+)"/i.exec(disposition)?.[1] ?? "download";
}

/** Saves a blob as a file; its address is released with whoever owns the save (a plugin page's scope, or the shell's page). */
export function downloadPageBlob(blob: Blob, filename: string, owner: Pick<FrameScope, "own">): void {
  const address = URL.createObjectURL(blob), link = document.createElement("a");
  link.download = savedFileName(filename);
  link.href = address; link.hidden = true; document.body.append(link); link.click(); link.remove();
  owner.own(() => URL.revokeObjectURL(address));
}
