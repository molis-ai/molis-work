import { bindArtifactPreview, defineArtifactPreviewAction, type KeptVersionReader } from "@molis-ai/molis-work-contracts/platform/actions";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { FEED_CAPTURE_ARTIFACT_TYPE_ID } from "./identity.js";

/** A captured message as Markdown (specs/artifact-positioning A4): its title, summary, source and link as captured. */
export const feedArtifactPreview = defineArtifactPreviewAction("feed.artifacts.preview", "Captured message", ["feed:read"]);
export const feedArtifactPreviewHandler = (kept: KeptVersionReader) => bindArtifactPreview(feedArtifactPreview, FEED_CAPTURE_ARTIFACT_TYPE_ID, (artifact, content) => {
  const payload = (content ?? {}) as { title?: unknown; summary?: unknown; url?: unknown; source?: { source_label?: unknown } };
  const lines = [`# ${artifact.title}`];
  if (typeof payload.summary === "string" && payload.summary.trim()) lines.push("", payload.summary.trim());
  const source = typeof payload.source?.source_label === "string" ? payload.source.source_label : "";
  if (source) lines.push("", tryUiText("feed.preview.source", { source }) ?? `Source: ${source}`);
  if (typeof payload.url === "string") {
    try {
      const parsed = new URL(payload.url);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        const safeHref = parsed.href.replaceAll("(", "%28").replaceAll(")", "%29").replaceAll("<", "%3C").replaceAll(">", "%3E");
        lines.push("", `[${tryUiText("feed.preview.open-original") ?? "Open original"}](${safeHref})`);
      }
    } catch { /* Malformed external URLs are omitted from preview links. */ }
  }
  return { media_type: "text/markdown", text: lines.join("\n") + "\n" };
}, kept);
