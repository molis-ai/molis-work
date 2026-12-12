import { bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import { definePublishedKind } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { WORK_BRIEF_READ, workBriefActions } from "./actions.js";
import type { BriefPorts } from "./briefs.js";
import { workBriefErrors } from "./error.js";
import { BRIEF_ARTIFACT_TYPE_ID, BRIEF_KIND } from "./identity.js";
import type { BriefVersion } from "./model.js";

/** What a fixed version keeps: the words and what they stood on then. Everything is stored data; nothing is read again to show it. */
interface FixedPayload { title: string; version: number; as_of: string; claims: Array<{ text: string; cites: Array<{ kind: string; title: string; revision: string }>; supplied_by?: "owner" }>;
  sources: Array<{ name: string; read: string; read_at?: string }>; attention: Array<{ kind: string; why: string }>; next: Array<{ text: string; why: string }> }

function payloadOf(title: string, version: BriefVersion): FixedPayload {
  return { title, version: version.version, as_of: version.as_of,
    claims: version.claims.map(claim => ({ text: claim.text, cites: claim.cites.map(cite => ({ kind: cite.subject.kind, title: cite.title, revision: cite.revision })),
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
    const marks = claim.cites.map(cite => { notes.push(`${notes.length + 1}. ${cite.title} (${cite.kind}, r${cite.revision})`); return `[${notes.length}]`; }).join("");
    lines.push(`- ${claim.text}${marks ? " " + marks : ""}`);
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
    const shown = store.version(brief, version);
    if (!shown) throw workBriefErrors.not_found("这一版已不存在", { brief_id: id, version });
    return { brief, shown };
  });
  return [
    bindActionHandler(workBriefActions.fix, async ({ brief_id, version }) => {
      const { brief, shown } = read(brief_id, version);
      if (shown.fixed) return { brief, version: shown, artifact: { version_uuid: shown.fixed.version_uuid } };
      const title = brief.title || "Work Brief";
      const { artifact_type_id, schema_version } = briefPublication.produces;
      const kept = await versions.fix({ artifact_type_id, schema_version, object_kind: BRIEF_KIND, object_id: brief_id,
        source_revision: String(shown.version), title, content: { json: payloadOf(title, shown) } });
      const after = read(brief_id, shown.version);
      if (kept.created) ports.invalidate(after.brief, "pin");
      return { brief: after.brief, version: after.shown, artifact: { version_uuid: kept.ref.asset_uuid } };
    }),
    ...briefPublication.bind(versions, {
      snapshot(id) {
        const { brief, shown } = read(id);
        return payloadOf(brief.title || "Work Brief", shown);
      },
      sourceRevision: value => String(value.version),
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
        return { surface: "work-brief", id: saved.brief.brief_id, title: saved.brief.title };
      },
    }),
  ];
}
