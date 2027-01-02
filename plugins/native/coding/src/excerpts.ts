import { ActionError, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { PluginRouteBinding, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { canonicalJsonValue, isRecord, redactSecrets, sha256Json, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { CODING_TEXT_EXCERPT_SCHEMA_VERSION, CODING_TEXT_EXCERPT_TYPE, type CodingTextExcerpt } from "./artifacts.js";
import { type CodingActivation, selected } from "./route-activation.js";
import { CODING_EXCERPT_KIND, subjectRange } from "./route-actions.js";
import { bodyOf } from "./route-entry.js";
import { codingMaterialKey, savedMaterials, type CodingMaterial } from "./materials.js";
import { filled } from "./run-inputs.js";
import { codingText } from "./words.js";

/**
 * Passages the person let go over a session's box from elsewhere in the workbench (119-5): a selected paragraph of a document, a goal, an
 * Assistant's answer. They are somebody else's words, so they never go into the text of the box (S-13): Coding keeps each one as its own
 * process item with where it came from, and the box holds its reference, which the Host reads again as the round starts and gives the
 * model as a fenced material. Keeping one starts no round and sends nothing.
 */

const LINE = "coding-text-excerpt:", OPENING_CHARS = 40;
const digest = (value: unknown) => sha256Json(canonicalJsonValue(value));

/**
 * What it is called on the strip and in the round: where it is from and how it begins. Its own text is never cut. Other devices read the name, so keys are
 * taken out before it is cut: half of one would be known for none there (C-02).
 */
export function excerptTitle({ text, source }: CodingTextExcerpt): string {
  const words = redactSecrets(text).replace(/\s+/gu, " ").trim(), opening = words.length > OPENING_CHARS ? `${cutHead(words, OPENING_CHARS)}…` : words;
  return source.title ? codingText("coding.excerpt.title", { source: source.title, words: opening }) : opening;
}

function sourceOf(value: unknown): CodingTextExcerpt["source"] {
  const raw = isRecord(value) ? value : {}, optional = (key: "title" | "plugin_id") => typeof raw[key] === "string" && raw[key].trim() ? { [key]: raw[key].trim() } : {};
  return { kind: filled(raw.kind, "coding.field.excerpt"), id: filled(raw.id, "coding.field.excerpt"), ...optional("title"), ...optional("plugin_id") };
}

/** The same passage of the same thing, kept again for the same session, is the one already kept. */
export function keepExcerpt(context: PluginStartContext, excerpt: CodingTextExcerpt): { subject: ActionSubject; revision: string } {
  const items = context.services!.processItems!, revision = digest(excerpt), line = LINE + revision;
  const { version_uuid } = items.head(line) ?? items.record({ artifact_id: line, version: 1, artifact_type_id: CODING_TEXT_EXCERPT_TYPE, schema_version: CODING_TEXT_EXCERPT_SCHEMA_VERSION,
    content: { kind: "inline", payload: JSON.parse(JSON.stringify(excerpt)) }, metadata: { title: excerptTitle(excerpt), session_id: excerpt.session_id } }).artifact;
  return { subject: { kind: CODING_EXCERPT_KIND, id: version_uuid }, revision };
}

function readExcerpt(context: PluginStartContext, id: string): { excerpt: CodingTextExcerpt; revision: string } {
  const record = isUuid(id) ? context.services!.processItems!.readOwn({ version_uuid: id }) : null;
  if (!record || record.artifact_type_id !== CODING_TEXT_EXCERPT_TYPE || record.availability !== "available") {
    throw new ActionError("actions.subject_unavailable", "Excerpt is not kept in this project", { text_key: "coding.material.reason.deleted" });
  }
  const excerpt = record.payload as unknown as CodingTextExcerpt;
  return { excerpt, revision: digest(excerpt) };
}

export const excerptRoutes = (a: CodingActivation): PluginRouteBinding[] => [
  a.route("coding.excerpts", async (request, _api, execution, beforeWrite) => {
    const record = selected(a, request, execution), body = bodyOf(request);
    const excerpt: CodingTextExcerpt = { session_id: record.session_id, text: filled(body.text, "coding.field.excerpt", true), source: sourceOf(body.source) };
    await beforeWrite(); beforeWrite.assert_current();
    const { subject, revision } = keepExcerpt(a.context, excerpt);
    const kept: CodingMaterial = { ref: { subject, pin: { mode: "current", read_revision: revision } }, title: excerptTitle(excerpt) };
    if (body.bring === true) {
      const there = savedMaterials(a.context, record.session_id, "brought");
      if (!there.some(one => codingMaterialKey(one) === codingMaterialKey(kept))) a.context.services!.storage!.set(`brought:${record.session_id}`, JSON.stringify([...there, kept]));
    }
    return kept;
  }),
  a.route("coding.excerpt", async (request, _api, _execution, _beforeWrite, { reader }) => {
    const id = request.params.excerptId ?? "", { excerpt, revision } = readExcerpt(a.context, id);
    return subjectContextPage({ subject: { kind: CODING_EXCERPT_KIND, id }, revision, title: excerptTitle(excerpt), content: excerpt.text }, subjectRange(request), reader);
  }),
];
