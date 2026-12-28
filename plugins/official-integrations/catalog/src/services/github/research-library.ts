import { createHash } from "node:crypto";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import { githubSays } from "./notification-words.js";

const errors = defineErrorCodes("research", { unpublished: "unavailable", hash_mismatch: "invalid", invalid_package: "invalid" });

export interface ResearchLibraryEntry {
  id: string;
  title: string;
  summary: string;
  body: string;
  url: string;
  published_at: string;
  tags: string[];
  provenance: Record<string, unknown>;
}

/** Reads only published, hash-checked packages at one immutable Git revision. */
export async function readResearchLibrary(input: {
  repository: string;
  source_id: string;
  revision: string;
  readText(path: string): Promise<string>;
}): Promise<ResearchLibraryEntry[]> {
  const registry = object(JSON.parse(await input.readText("sources.json")));
  if (!Array.isArray(registry.sources)) throw errors.invalid_package("Research library has no source list", { key: "common.error.invalid" });
  const [source, duplicate] = objects(registry.sources).filter(row => row.id === input.source_id);
  if (duplicate) throw errors.invalid_package("Duplicate research source ID", { key: "common.error.invalid" });
  if (!source || source.publication_state !== "ENABLED") throw errors.unpublished("Research source is not published", { key: "common.error.unavailable" });
  const catalog = object(JSON.parse(await input.readText("catalog.json")));
  if (!Array.isArray(catalog.packages)) throw errors.invalid_package("Research library has no publication index", { key: "common.error.invalid" });
  const entries: ResearchLibraryEntry[] = [];
  const packages = objects(catalog.packages).filter((row) => row.source_id === input.source_id);
  const packageIds = new Set<string>();
  for (const pkg of packages) {
    const packageId = string(pkg.id);
    const path = `packages/${input.source_id}/${packageId}`;
    if (!/^[a-zA-Z0-9_-]+$/.test(packageId) || pkg.path !== path) throw errors.invalid_package("Invalid research package path", { key: "common.error.invalid" });
    if (packageIds.has(packageId)) throw errors.invalid_package("Duplicate research package ID", { key: "common.error.invalid" });
    packageIds.add(packageId);
    const manifestText = await input.readText(`${path}/manifest.json`);
    verify(manifestText, pkg.manifest_sha256, "manifest.json");
    const manifest = object(JSON.parse(manifestText));
    if (manifest.id !== packageId || manifest.source_id !== input.source_id) throw errors.invalid_package("Research package identity does not match the index", { key: "common.error.invalid" });
    const researchText = await input.readText(`${path}/research.json`);
    const reportText = await input.readText(`${path}/report.md`);
    const files = objects(manifest.files);
    verify(researchText, files.find((file) => file.path === "research.json")?.sha256, "research.json");
    verify(reportText, files.find((file) => file.path === "report.md")?.sha256, "report.md");
    const research = object(JSON.parse(researchText));
    if (!Array.isArray(research.source_records) || !Array.isArray(research.findings)) throw errors.invalid_package("Research package lacks source records or findings", { key: "common.error.invalid" });
    if (!Number.isFinite(Date.parse(string(pkg.published_at)))) throw errors.invalid_package("Invalid research package publication date", { key: "common.error.invalid" });
    const sources = new Map<string, Record<string, unknown>>();
    for (const record of objects(research.source_records)) {
      const id = string(record.id);
      if (!id || sources.has(id)) throw errors.invalid_package("Missing or duplicate research source record ID", { key: "common.error.invalid" });
      sources.set(id, record);
    }
    const findings = objects(research.findings);
    const seen = new Set<string>();
    for (const finding of findings) {
      const id = string(finding.id);
      if (!id || seen.has(id)) throw errors.invalid_package("Missing or duplicate research finding ID", { key: "common.error.invalid" });
      seen.add(id);
      const references: unknown = finding.source_ids === undefined ? [] : finding.source_ids;
      if (!Array.isArray(references)) throw errors.invalid_package("Invalid research source references", { key: "common.error.invalid" });
      const refs = references.map((ref: unknown) => {
        const row = sources.get(string(ref));
        if (!row) throw errors.invalid_package("Research finding references a missing source", { key: "common.error.invalid" });
        return row;
      });
      const claim = string(finding.claim);
      if (!claim) throw errors.invalid_package("Research finding has no claim", { key: "common.error.invalid" });
      const url = `https://github.com/${input.repository}/blob/${input.revision}/${path}/report.md`;
      const usage = string(pkg.usage) || string(manifest.usage);
      const limitations = [...strings(manifest.limitations), ...strings(research.unknowns)];
      const body = [
        `${githubSays("github.research.finding-heading")}\n${claim}`,
        `${githubSays("github.research.support-heading")}\n${string(finding.support) || githubSays("github.research.no-support")}`,
        `${githubSays("github.research.boundary-heading")}\n${githubSays("github.research.usage-level", { usage })}\n${string(finding.boundary)}\n${limitations.map((line) => `- ${line}`).join("\n")}`,
        `${githubSays("github.research.sources-heading")}\n${refs.map((ref) => [
          `### ${string(ref.title) || string(ref.id)}`,
          sourceLink(ref.url), string(ref.summary),
          string(ref.read_scope_detail)
            ? githubSays("github.research.read-scope", { scope: string(ref.read_scope), detail: string(ref.read_scope_detail) })
            : githubSays("github.research.read-scope-only", { scope: string(ref.read_scope) }),
          githubSays("github.research.evidence-boundary", { boundary: string(ref.boundary) }),
        ].join("\n")).join("\n\n")}`,
        `${githubSays("github.research.version-heading")}\n${githubSays("github.research.source-label", { name: string(source.name) })}\n${githubSays("github.research.package-label", { package: packageId })}\n${githubSays("github.research.revision-of", { revision: string(pkg.revision_of) || githubSays("github.research.none") })}\n[${githubSays("github.research.open-report")}](${url})`,
      ].join("\n\n");
      entries.push({
        id: `${packageId}:${id}`, title: claim, summary: claim, body, url,
        published_at: string(pkg.published_at), tags: ["research-library", input.source_id, usage],
        provenance: { repository: input.repository, source_id: input.source_id, package_id: packageId,
          finding_id: id, revision: input.revision, revision_of: pkg.revision_of ?? null,
          manifest_sha256: pkg.manifest_sha256, usage, limitations,
          source_records: refs, finding },
      });
    }
  }
  return entries;
}

function verify(text: string, expected: unknown, label: string): void {
  if (typeof expected !== "string" || createHash("sha256").update(text).digest("hex") !== expected) {
    throw errors.hash_mismatch(`Invalid published hash for ${label}`, { key: "common.error.invalid" });
  }
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw errors.invalid_package("Expected a research library object", { key: "common.error.invalid" });
  return value as Record<string, unknown>;
}
function objects(value: unknown): Record<string, unknown>[] { return Array.isArray(value) ? value.map(object) : []; }
function string(value: unknown): string { return typeof value === "string" ? value : ""; }
function strings(value: unknown): string[] { return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []; }
function sourceLink(value: unknown): string {
  const url = URL.parse(string(value));
  if (!url || !["https:", "http:"].includes(url.protocol)) return "";
  if (url.username || url.password) throw errors.invalid_package("Research source URL contains credentials", { key: "common.error.invalid" });
  return `[${githubSays("github.research.open-source")}](${url.href.replaceAll("(", "%28").replaceAll(")", "%29")})`;
}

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
