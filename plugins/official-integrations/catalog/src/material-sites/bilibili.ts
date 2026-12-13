import { decodeMaterialHTMLEntities } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SiteReader, SiteResponse } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import { materialSourceErrors } from "@molis-ai/molis-work-contracts/services/materials";
import { array, desktopHeaders, publicHttps, domain, materialSourceEmbeddedJSON, object, pageHtml, safeReferer, siteErrors } from "./shared.js";

// R8: Bilibili catalog data. The public video reader's minimum usable transcript and processing budgets (E3).
const subtitlesPolicy = { minSegments: 30, minLetters: 200, maxSegments: 10_000, maxSegmentChars: 200_000, maxSeconds: 604_800, responseBytes: 2_000_000 };

// R8: third-party public video and short-link URL formats.
function matches(url: URL): boolean {
  return url.protocol === "https:" && (url.hostname === "b23.tv" || (domain(url.hostname, "bilibili.com") && url.pathname.startsWith("/video/")));
}
function responseJSON(response: SiteResponse): unknown { try { return JSON.parse(new TextDecoder().decode(response.data)); } catch { throw siteErrors.invalid_json("来源返回的数据无法解析；原链接保留"); } }
function metadata(html: string, property: string, decode: (text: string) => string): string | undefined {
  for (const match of html.matchAll(/<meta\b[^>]*>/giu)) {
    const tag = match[0]; const key = tag.match(/(?:property|name)\s*=\s*["']([^"']+)["']/iu)?.[1];
    if (key?.toLowerCase() === property.toLowerCase()) { const content = tag.match(/content\s*=\s*["']([^"']+)["']/iu)?.[1]; return content ? decode(content) : undefined; }
  }
  return undefined;
}
function apiData(response: SiteResponse): Record<string, unknown> {
  // R8: third-party player API status codes and response fields.
  const json = object(responseJSON(response)); if (typeof json.code === "number" && json.code !== 0) throw ([-403, 403, -101, -412].includes(json.code) ? materialSourceErrors.restricted : materialSourceErrors.unavailable)("B站公开接口未返回可读内容；不尝试登录或绕过限制");
  return object(json.data);
}
export const bilibili: SiteReader = {
  async read(source, response, ports) {
    if (!matches(new URL(source))) return null;
    const html = pageHtml(response);
    const final = new URL(response.final_url);
    if (!matches(final) || final.hostname === "b23.tv") throw siteErrors.redirect_mismatch("短链接未跳转到B站视频页");
    const state = object(materialSourceEmbeddedJSON(html, "__INITIAL_STATE__")); const video = object(state.videoData); const bvid = video.bvid ?? state.bvid; const cid = Number(video.cid ?? state.cid);
    if (typeof bvid !== "string" || !/^BV[A-Za-z\d]+$/u.test(bvid) || !Number.isSafeInteger(cid) || cid <= 0) throw materialSourceErrors.unavailable("B站公开页缺少视频身份；原链接保留");
    const query = new URLSearchParams({ bvid, cid: String(cid) }); const headers = { ...desktopHeaders, referer: safeReferer(response.final_url) };
    const player = apiData(await ports.fetch(`https://api.bilibili.com/x/player/v2?${query}`, { headers }));
    const preferred = new Intl.Locale(ports.locale);
    function rank(language: unknown): number {
      if (typeof language !== "string") return 2;
      // R8: Bilibili prefixes automatically generated subtitle language tags with "ai-".
      const tag = language.toLowerCase().replace(/^ai-/u, "");
      if (tag === preferred.baseName.toLowerCase()) return 0;
      return tag.split("-")[0] === preferred.language ? 1 : 2;
    }
    const subtitles = array(object(player.subtitle).subtitles).map(object).sort((a, b) => rank(a.lan) - rank(b.lan));
    for (const subtitle of subtitles) {
      ports.signal.throwIfAborted(); const subtitleURL = publicHttps(subtitle.subtitle_url); if (!subtitleURL) continue;
      try {
        const value = object(responseJSON(await ports.fetch(subtitleURL, { maxBytes: subtitlesPolicy.responseBytes, headers })));
        const body = array(value.body);
        const segments = body.slice(0, subtitlesPolicy.maxSegments).map(object).flatMap(row => {
          const text = typeof row.content === "string" ? row.content.trim().slice(0, subtitlesPolicy.maxSegmentChars) : "";
          const start = Number(row.from ?? 0), end = Number(row.to ?? start);
          if (!text || !Number.isFinite(start) || start < 0 || start > subtitlesPolicy.maxSeconds
            || !Number.isFinite(end) || end > subtitlesPolicy.maxSeconds) return [];
          return [{ start_seconds: start, end_seconds: Math.max(start, end), text }];
        });
        const letters = segments.reduce((count, segment) => count + (segment.text.match(/\p{L}/gu)?.length ?? 0), 0);
        if (segments.length < subtitlesPolicy.minSegments || letters < subtitlesPolicy.minLetters) continue;
        const issues = body.length > subtitlesPolicy.maxSegments
          ? [ports.text("workbench.material.subtitles-truncated", [{ name: "count", kind: "number", number: subtitlesPolicy.maxSegments }])] : [];
        return {
          text: segments.map(segment => `[${segment.start_seconds}–${segment.end_seconds} 秒] ${segment.text}`).join("\n"),
          title: typeof video.title === "string" ? video.title : metadata(html, "og:title", decodeMaterialHTMLEntities),
          source_url: source, status: response.status, provider: "bilibili", extractor: "bilibili-public-subtitles", segments,
          coverage: { processed_pages: 1, total_pages: 1, status: issues.length ? "partial" : "sufficient", issues },
        };
      } catch (error) {
        ports.signal.throwIfAborted();
        if (!(error instanceof ActionError) || !error.code.startsWith("material.source.") || error.kind === "forbidden" || error.kind === "cancelled") throw error;
      }
    }
    const key = "common.error.subtitles-missing";
    throw siteErrors.subtitles_missing(ports.text(key), undefined, { key });
  },
};
