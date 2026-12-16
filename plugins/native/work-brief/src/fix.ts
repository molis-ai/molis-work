import { ActionError, bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import { definePublishedKind } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { say, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { WORK_BRIEF_READ, workBriefActions } from "./actions.js";
import { briefReader, isDirectBriefHuman, type BriefPorts } from "./briefs.js";
import { workBriefErrors } from "./error.js";
import { WORK_BRIEF_PLUGIN_ID, BRIEF_ARTIFACT_TYPE_ID, BRIEF_KIND } from "./identity.js";
import { briefFixed, type BriefVersion } from "./model.js";

/** What a fixed version keeps: the words and what they stood on then. Everything is stored data; nothing is read again to show it. */
type FixedCite = { kind: string; title: string; revision: string } | { gap: "gone" | "unreadable" };
interface FixedPayload { title: string; version: number; edition_id: string; as_of: string; claims: Array<{ text: string; cites: FixedCite[]; supplied_by?: "owner" }>;
  sources: Array<{ name: string; read: string; read_at?: string }>; attention: Array<{ kind: string; why: string }>; next: Array<{ text: string; why: string }> }

function payloadOf(title: string, version: BriefVersion): FixedPayload {
  return { title, version: version.version, edition_id: version.edition_id, as_of: version.as_of,
    claims: version.claims.map(claim => ({ text: claim.text, cites: claim.cites.map((cite): FixedCite => cite.owner_plugin_id
      ? { kind: cite.subject.kind, title: cite.title, revision: cite.revision } : { gap: cite.gap === "gone" ? "gone" : "unreadable" }),
      ...(claim.supplied_by ? { supplied_by: claim.supplied_by } : {}) })),
    // A fixed version is a document kept as it read when it was fixed (its preview and export are text), so a source's name goes in as words, in the language of the call that fixed it.
    sources: version.sources.map(row => ({ name: say.text(row.name), read: row.read, ...(row.read_at ? { read_at: row.read_at } : {}) })),
    attention: version.attention.map(item => ({ kind: item.subject.kind, why: item.why })), next: version.next.map(option => ({ text: option.text, why: option.why })) };
}

/** The fixed version as Markdown: sentences with their numbered bases, then what waited and what was proposed. Text only, no markup of its own. */
function markdownOf(payload: FixedPayload): string {
  const lines = [`# ${payload.title}`, "", `as of ${payload.as_of} · v${payload.version}`, ""];
  const notes: string[] = [];
  for (const claim of payload.claims) {
    const marks = claim.cites.map(cite => {
      const note = "gap" in cite
        ? cite.gap === "gone" ? t.text("work-brief.cite.gone") : t.text("work-brief.cite.unreadable")
        : `${cite.title} (${cite.kind}, r${cite.revision})`;
      notes.push(`${notes.length + 1}. ${note}`);
      return `[${notes.length}]`;
    }).join("");
    const status = claim.supplied_by === "owner" ? t.text("work-brief.claim.owner") : !marks ? t.text("work-brief.claim.no-basis") : "";
    lines.push(`- ${claim.text}${marks ? " " + marks : ""}${status ? " · " + status : ""}`);
  }
  if (payload.attention.length) lines.push("", ...payload.attention.map(item => `- ! ${item.why}`));
  if (payload.next.length) lines.push("", ...payload.next.map(option => `- → ${option.text}: ${option.why}`));
  if (payload.sources.length) lines.push("", ...payload.sources.map(row => `- ${row.name}: ${row.read}${row.read_at ? " @ " + row.read_at : ""}`));
  if (notes.length) lines.push("", ...notes);
  return lines.join("\n") + "\n";
}

export const briefPublication = definePublishedKind<FixedPayload>({
  kind: BRIEF_KIND, artifact_type_id: BRIEF_ARTIFACT_TYPE_ID, title: "简报", title_text: { key: "work-brief.artifacts.type-title" },
  read: WORK_BRIEF_READ, write: ["work-brief:write"],
});

/** Both the version menu and publication pin the requested immutable edition. Its marks come from fixedVersions. */
export function createFixHandlers(ports: BriefPorts, versions: PluginFixedVersionsClient) {
  const read = (id: string, version?: number) => ports.read(store => {
    const brief = store.get(id);
    const stored = store.version(brief, version);
    if (!stored) throw workBriefErrors.not_found("Brief version not found", { key: "work-brief.error.version-not-found" }, { brief_id: id, version });
    return briefReader(ports.directory(), stored).then(visibleToCaller => {
      const shown = visibleToCaller(stored);
      return { brief, shown, json: payloadOf(brief.title || "Work Brief", shown) };
    });
  });
  return [
    bindActionHandler(workBriefActions.fix, async ({ brief_id, version }, caller) => {
      if (!isDirectBriefHuman(caller)) throw new ActionError("actions.forbidden", "Pinning a brief version requires a direct human caller", { text_key: "work-brief.error.pin-person-only" });
      const { brief, shown, json } = await read(brief_id, version);
      const { artifact_type_id, schema_version } = briefPublication.produces;
      // The same edition can now show fewer sources. Let the platform compare what this caller can see.
      const kept = await versions.fix({ artifact_type_id, schema_version, object_kind: BRIEF_KIND, object_id: brief_id,
        source_revision: json.edition_id, title: json.title, content: { json } });
      if (kept.created) ports.invalidate(brief, "pin");
      const fixed = briefFixed(kept.version);
      return { brief: { ...brief, fixed: { ...brief.fixed, [shown.version]: fixed } }, version: { ...shown, fixed }, artifact: { version_uuid: fixed.version_uuid } };
    }),
    ...briefPublication.bind(versions, {
      snapshot: id => read(id).then(({ json }) => json),
      sourceRevision: value => value.edition_id,
      preview: value => ({ media_type: "text/markdown", text: markdownOf(value) }),
      async save(value, caller, copyId) {
        const saved = await ports.write(caller, store => {
          const prior = store.find(copyId);
          if (prior) return { brief: prior, created: false };
          const at = ports.now();
          const topic = store.create({ brief_id: copyId, scope: "topic", title: value.title }, at);
          const brief = store.append(topic, topic.revision, {
            sources: [], attention: [],
            claims: [...value.claims.map(claim => claim.text), ...value.attention.map(item => item.why)]
              .map(text => ({ claim_id: ports.newId("claim"), text, cites: [], no_basis: true })),
            next: value.next.map(step => ({ text: step.text, why: step.why, option_id: ports.newId("option"), act: { kind: "unavailable" } })),
          }, { kind: "person" }, at);
          return { brief, created: true };
        });
        if (saved.created) ports.invalidate(saved.brief, "version");
        return { surface: WORK_BRIEF_PLUGIN_ID, id: saved.brief.brief_id, title: saved.brief.title };
      },
    }),
  ];
}
