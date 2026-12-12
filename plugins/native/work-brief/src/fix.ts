import {
  bindActionHandler, bindArtifactCompare, bindArtifactContinue, bindArtifactPreview, defineArtifactCompareAction,
  defineArtifactContinueAction, defineArtifactPinAction, defineArtifactPreviewAction, objectOrMissing, sameArtifactFields,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { WORK_BRIEF_READ, WORK_BRIEF_WRITE, workBriefActions } from "./actions.js";
import type { BriefPorts } from "./briefs.js";
import { workBriefErrors } from "./error.js";
import { BRIEF_ARTIFACT_SCHEMA_VERSION, BRIEF_ARTIFACT_TYPE_ID, BRIEF_KIND } from "./identity.js";
import type { BriefVersion } from "./model.js";

export const briefArtifactPreview = defineArtifactPreviewAction("work-brief.artifacts.preview", "简报", [...WORK_BRIEF_READ]);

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


const type = { artifact_type_id: BRIEF_ARTIFACT_TYPE_ID, schema_version: BRIEF_ARTIFACT_SCHEMA_VERSION };
export const briefPin = defineArtifactPinAction("work-brief.artifacts.pin", BRIEF_KIND, "简报", [...WORK_BRIEF_READ, "artifact:write"]);
export const briefCompare = defineArtifactCompareAction("work-brief.artifacts.compare", "简报", WORK_BRIEF_READ);
export const briefContinue = defineArtifactContinueAction("work-brief.artifacts.continue", "简报", WORK_BRIEF_WRITE, {
  item_kind: BRIEF_KIND, artifact_types: [type],
});

/** Both the version menu and publication pin the requested immutable edition. Its marks come from fixedVersions. */
export function createFixHandlers(ports: BriefPorts, versions: PluginFixedVersionsClient) {
  const read = (id: string, version?: number) => ports.read(store => {
    const brief = store.get(id);
    const shown = store.version(brief, version);
    if (!shown) throw workBriefErrors.not_found("这一版已不存在", { brief_id: id, version });
    return { brief, shown };
  });
  const fix = async (id: string, number?: number) => {
    const { brief, shown } = read(id, number);
    const previous = shown.fixed;
    if (previous) return { brief, version: shown, artifact: { version_uuid: previous.version_uuid }, recovered: true };
    const title = brief.title || "Work Brief";
    const kept = await versions.fix({ ...type, object_kind: BRIEF_KIND, object_id: id, source_revision: String(shown.version),
      title, content: { json: payloadOf(title, shown) } });
    const after = read(id, shown.version);
    if (kept.created) ports.invalidate(after.brief, "pin");
    return { brief: after.brief, version: after.shown, artifact: { version_uuid: kept.ref.asset_uuid }, recovered: !kept.created };
  };
  const readJson = (id: string) => versions.readJson(id);
  return [
    bindActionHandler(workBriefActions.fix, async ({ brief_id, version }) => {
      const { brief, artifact, version: edition } = await fix(brief_id, version);
      return { brief, version: edition, artifact };
    }),
    bindActionHandler(briefPin, async ({ subject_id }) => {
      const { artifact, recovered } = await fix(subject_id);
      return { artifact, recovered };
    }),
    bindArtifactPreview(briefArtifactPreview, BRIEF_ARTIFACT_TYPE_ID,
      (_, value) => ({ media_type: "text/markdown", text: markdownOf(value as FixedPayload) }), readJson),
    bindArtifactCompare(briefCompare, BRIEF_ARTIFACT_TYPE_ID,
      id => objectOrMissing(() => ({ version: read(id).shown.version })),
      (snapshot, current) => sameArtifactFields(snapshot, current, ["version"]), undefined, readJson),
    bindArtifactContinue(briefContinue, [BRIEF_ARTIFACT_TYPE_ID], async (artifact, caller, content, requestId) => {
      if (artifact.content_kind !== "reference" || artifact.content_ref !== artifact.version_uuid)
        throw workBriefErrors.invalid("需要简报的固定版本");
      const value = content as FixedPayload;
      const saved = await ports.write(caller, store => {
        const prior = requestId ? store.answered<string>(caller.actor_id, requestId, artifact.version_uuid) : null;
        if (prior) return { brief: store.get(prior), created: false };
        const at = ports.now();
        const topic = store.create({ brief_id: ports.newId("brief"), scope: "topic", title: value.title }, at);
        const brief = store.append(topic, topic.revision, {
          sources: [], attention: [],
          claims: [...value.claims.map(claim => claim.text), ...value.attention.map(item => item.why)]
            .map(text => ({ claim_id: ports.newId("claim"), text, cites: [], no_basis: true })),
          next: value.next.map(step => ({ ...step, option_id: ports.newId("option"), act: { kind: "unavailable" } })),
        }, { kind: "person" }, at);
        if (requestId) store.answer(caller.actor_id, requestId, artifact.version_uuid, brief.brief_id, at);
        return { brief, created: true };
      });
      if (saved.created) ports.invalidate(saved.brief, "version");
      return { surface: "work-brief", id: saved.brief.brief_id, title: saved.brief.title };
    }, readJson),
  ];
}
