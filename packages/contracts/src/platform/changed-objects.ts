import { ARTIFACT_SUBJECT_KIND } from "../modules/artifacts.js";
import { actionInputSubject, actionResultSubject } from "./action-presentation.js";
import { type ActionSubject, actionDotPathValue as at } from "./action-types-meta.js";
import type { ActionDefinition } from "./actions.js";
import { isArtifactContinueAction } from "./intake-file-types.js";
import { isObjectCopier, isObjectMover, isObjectPutter, isObjectRemover, isPlacementRelationPart } from "./placement-review-types.js";

/** One object a finished command made, changed or took away, with its new version where the answer says it. */
export interface ChangedObject { readonly subject: ActionSubject; readonly revision?: string }

const text = (value: unknown): value is string => typeof value === "string" && value !== "";
const object = (kind: unknown, id: unknown): ChangedObject[] => text(kind) && text(id) ? [{ subject: { kind, id } }] : [];
/** A value that names an object whole, by its kind and id. */
const named = (value: unknown): ChangedObject[] => object(at(value, "kind"), at(value, "id"));

/**
 * The objects a command that ended well was about, for the record of the call: what its declaration says (`result_subject`, else `input_subject`),
 * and what the platform's own shapes say where one declaration cannot. No plugin is named here. Those shapes are: a new object made from a saved
 * version, an object carried between spaces, both ends of a relation, both objects of a link between two of its kind (`relation`, with
 * `from_<kind>_id` and `to_<kind>_id`), a saved version, and an input that names its object whole (`subject`). A command that writes several at
 * once names them where it writes (`services.ui.invalidate`), which is not seen here. What only reads changes nothing.
 */
export function changedObjects(definition: Pick<ActionDefinition, "operation" | "action">, input: unknown, output: unknown): ChangedObject[] {
  const { operation, action } = definition, [kind] = action.subject_kinds;
  if (operation !== "command" || action.effect === "read") return [];
  if (isArtifactContinueAction(action)) return object(action.intake?.item_kind, at(output, "open.id"));
  if (isPlacementRelationPart(action, "bind") || isPlacementRelationPart(action, "release")) return [...named(at(input, "subject")), ...named(at(input, "target"))];
  if (isPlacementRelationPart(action, "create")) return [...named(at(input, "subject")), ...named(at(output, "targets.0"))];
  if (isObjectRemover(action)) return at(output, "removed") === true ? named(at(output, "subject")) : [];
  if (isObjectPutter(action) || isObjectMover(action) || isObjectCopier(action)) {
    const revision = at(output, "revision");
    return named(at(output, "subject")).map(one => text(revision) ? { ...one, revision } : one);
  }
  const made = actionResultSubject(action, input, output);
  if (made) return [{ subject: made.subject, ...(made.revision === null ? {} : { revision: made.revision }) }];
  const asked = actionInputSubject(action, input);
  if (asked) return [{ subject: asked }];
  if (action.subject_kinds.length === 1) {
    const link = [...object(kind, at(output, `relation.from_${kind}_id`)), ...object(kind, at(output, `relation.to_${kind}_id`))];
    if (link.length) return link;
    if (kind === ARTIFACT_SUBJECT_KIND) return object(kind, at(output, "version_uuid") ?? at(output, "artifact.version_uuid"));
  }
  return named(at(input, "subject"));
}
