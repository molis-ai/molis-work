import { isMaterialProxyConfigurationError, type MaterialWebsiteReader } from "@molis-ai/molis-work-contracts/services/materials";
import type { ShelfMaterialPorts } from "./contract.js";

/** Shelf's product representation; transport and parsing are supplied by the Host. */
export interface ShelfWebsiteCapture {
  readonly title: string;
  readonly url: string;
  readonly markdown: string;
  readonly captured: boolean;
  readonly status?: number;
}
export const WEBSITE_MIME = "text/x-shelf-website";

export async function captureWebsite(url: string, read?: ShelfMaterialPorts["readWebsite"], options: Parameters<MaterialWebsiteReader>[1] = {}): Promise<ShelfWebsiteCapture> {
  const trimmed = url.trim();
  options.signal?.throwIfAborted();
  let page: Awaited<ReturnType<MaterialWebsiteReader>> | undefined;
  let status: number | undefined;
  try { page = await read?.(trimmed, options); status = page?.status; }
  catch (error) {
    options.signal?.throwIfAborted();
    if (isMaterialProxyConfigurationError(error)) throw error;
    const failure = error as { code?: string; kind?: string; details?: { status?: number } } | null;
    if (failure?.kind === "forbidden" || failure?.kind === "cancelled" || failure?.code === "material.source.private_address" || failure?.code === "material.source.invalid_url") throw error;
    // An HTTP error keeps the original link and the upstream status. Offline failures have no status.
    status = failure?.details?.status;
  }
  options.signal?.throwIfAborted();
  const title = page?.title || hostOf(trimmed) || "page", body = page?.text ?? "";
  // A truncated extraction is useful, but its incompleteness must survive saving as Markdown.
  const content = page?.coverage.truncated ? `${body}\n\n（正文超过提取上限，仅保存了部分内容。）` : body;
  return { title, url: trimmed, markdown: websiteMarkdown(title, trimmed, content), captured: Boolean(body), status };
}

export function websiteMarkdown(title: string, url: string, body: string): string {
  const lines: string[] = [];
  if (title.trim()) lines.push(`# ${title.trim()}`, "");
  lines.push(url.trim());
  if (body.trim()) lines.push("", body.trim());
  else lines.push("", "没有抓到正文。链接还在，可以直接打开。");
  return `${lines.join("\n")}\n`;
}

export function websiteFilename(title: string, url: string): string {
  const seed = title.trim() || hostOf(url) || "page";
  const safe = seed.replaceAll(/[\\/:*?"<>|\u0000-\u001f]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, 60);
  return `${safe || "page"}.md`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}
