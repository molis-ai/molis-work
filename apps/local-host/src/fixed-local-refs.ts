import { ActionError, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { PUSH_POINTER_PATTERN, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PushLocalRefDeclaration } from "@molis-ai/molis-work-contracts/platform/push-publication";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { lineageIdOf } from "@molis-ai/molis-work-service-placement";

/** Resolving a local link must select the same publisher as publishing that subject. */
export function publisherOf(manifests: readonly PluginManifest[], kind: string) {
  for (const { plugin_uuid, push, artifacts } of manifests) {
    const declared = push?.kinds.find(item => item.kind === kind);
    if (declared) return { plugin_uuid, preview_action: declared.preview_action, continue_action: declared.continue_action,
      compare_action: artifacts?.produces?.find(type => type.pin?.capability_id === declared.pin_action)?.compare?.capability_id ?? null };
  }
  return null;
}

interface Correspondence {
  path: string;
  subjects: ActionSubject[];
  lineages: (string | null)[];
}

const subject = (value: unknown): value is ActionSubject => isRecord(value) && Object.keys(value).length === 2
  && typeof value.kind === "string" && value.kind.length > 0 && typeof value.id === "string" && value.id.length > 0;

/** A replica may describe local subjects, never supply an authority, a project or an arbitrary property path. */
export function validCorrespondence(json: unknown): boolean {
  if (json === null) return true;
  if (typeof json !== "string") return false;
  try {
    const data: unknown = JSON.parse(json);
    return Array.isArray(data) && data.every(item => isRecord(item) && Object.keys(item).length === 3
      && typeof item.path === "string" && PUSH_POINTER_PATTERN.test(item.path)
      && Array.isArray(item.subjects) && item.subjects.every(subject)
      && Array.isArray(item.lineages) && item.lineages.length === item.subjects.length && item.lineages.every(id => id === null || isUuid(id)));
  } catch { return false; }
}

export const relatedLineages = (json: string) => (JSON.parse(json) as Correspondence[]).flatMap(entry => entry.lineages);

function at(value: unknown, [field, ...tail]: readonly string[], replace: (item: unknown) => unknown): unknown {
  if (!isRecord(value) || !Object.hasOwn(value, field!)) return value;
  const { [field!]: item, ...others } = value;
  const next = tail.length ? at(item, tail, replace) : replace(item);
  return next === undefined ? others : { ...others, [field!]: next };
}

/** The owner compares against the original subjects. Project readers get only the portable bytes. */
export function restoreLocalSubjects(value: unknown, json: string): unknown {
  return (JSON.parse(json) as Correspondence[]).reduce((data, { path, subjects }) =>
    at(data, path.slice(1).split("/"), () => subjects), value);
}

export function portableContent(content: unknown, declarations: readonly PushLocalRefDeclaration[],
  owners: () => { spaceId: string; manifests: readonly PluginManifest[] }) {
  const mapping: Correspondence[] = [];
  let context: ReturnType<typeof owners> | undefined;
  const json = declarations.reduce((data, ref) => at(data, ref.path.slice(1).split("/"), items => {
    if (ref.on_push === "strip") return undefined;
    if (!Array.isArray(items) || !items.every(subject)) throw new ActionError("actions.input_invalid", "Expected related subjects at " + ref.path);
    context ??= owners();
    const { spaceId, manifests } = context;
    const lineages = items.map(({ kind, id }) => {
      const owner = publisherOf(manifests, kind)?.plugin_uuid;
      return owner ? lineageIdOf(spaceId, { owner, kind, id }) : null;
    });
    mapping.push({ path: ref.path, subjects: items, lineages });
    return lineages;
  }), content);
  return { json, correspondence: mapping.length ? JSON.stringify(mapping) : null };
}
