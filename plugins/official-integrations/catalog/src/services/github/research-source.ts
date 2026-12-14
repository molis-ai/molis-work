import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import { readResearchLibrary } from "./research-library.js";

export function researchSource(manifest: PluginManifest) {
  return pollingSource({
    manifest,
    normalize: values => ({ ...values, repository: values.repository!.replace(/^https:\/\/github\.com\//u, "").replace(/\/$/u, "") }),
    createProvider: binding => ({
      type: "research-library",
      async health() { return { ok: true, status: "connected", message: "" }; },
      async sync(_, control) {
        const { repository, research_source: source_id } = binding.config.values as { repository: string; research_source: string };
        const { revision, readText } = await control.snapshot!();
        const entries = await readResearchLibrary({ repository, source_id, revision, readText });
        return { ok: true, mode: "live", cursor: { revision },
          details: { outcome: "completed", requirement_met: true, receipts: [{ repository, source_id, revision, verified_packages: true }], budget: {}, warnings: [] },
          items: entries.map(entry => ({
            externalId: repository + ":" + source_id + ":" + entry.id, version: String(entry.provenance.manifest_sha256),
            title: entry.title, summary: entry.summary, body: entry.body, url: entry.url, occurredAt: entry.published_at, tags: entry.tags, attention: false,
            material: { text: entry.body, content_type: "text/markdown", provenance: entry.provenance, published_at: entry.published_at },
          })) };
      },
    }),
  });
}
