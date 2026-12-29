import { ARTIFACT_SUBJECT_KIND } from "../modules/artifacts.js";
import { actionInputSubject, actionResultSubject } from "./action-presentation.js";
import { type ActionSubject, actionDotPathValue as at } from "./action-types-meta.js";
import type { ActionDefinition } from "./actions.js";
import { isArtifactContinueAction, isArtifactPinAction } from "./intake-file-types.js";
import { isObjectCopier, isObjectMover, isObjectPutter, isObjectRemover, isPlacementRelationPart } from "./placement-review-types.js";

/** One object a finished command made, changed or took away, with its new version where the answer says it. */
export interface ChangedObject { readonly subject: ActionSubject; readonly revision?: string }

const text = (value: unknown): value is string => typeof value === "string" && value !== "";
const object = (kind: unknown, id: unknown): ChangedObject[] => text(kind) && text(id) ? [{ subject: { kind, id } }] : [];
/** A value that names an object whole, by its kind and id. */
const named = (value: unknown): ChangedObject[] => object(at(value, "kind"), at(value, "id"));

/**
 * The objects a command that ended well changed, for the record of the call: what its declaration says (`result_subject`, else `input_subject`),
 * and what the platform's own shapes say where one declaration cannot. No plugin is named here. Those shapes are: a new object made from a saved
 * version, an object carried between spaces, both ends of a relation, both objects of a link between two of its kind (`from_<kind>_id` and
 * `to_<kind>_id`, given or in the `relation` it answers), and a saved version. A command that writes several at once names them where it writes
 * (`services.ui.invalidate`), which is not seen here. What only reads changes nothing.
 *
 * A record that names the wrong object is worse than one that names none, so an undeclared `id` is not read where it is known to be of something
 * else: what was sent to an outside service has its id there, and an `id` given beside a `kind` of its own is of that kind.
 */
export function changedObjects(definition: Pick<ActionDefinition, "operation" | "action">, input: unknown, output: unknown): ChangedObject[] {
  const { operation, action } = definition, [kind] = action.subject_kinds;
  if (operation !== "command" || action.effect === "read") return [];
  // Fixing a version leaves the object as it was: what there is anew is the version.
  if (isArtifactPinAction(action)) return object(ARTIFACT_SUBJECT_KIND, at(output, "artifact.version_uuid"));
  if (isArtifactContinueAction(action)) return object(action.intake?.item_kind, at(output, "open.id"));
  if (isPlacementRelationPart(action, "bind") || isPlacementRelationPart(action, "release")) return [...named(at(input, "subject")), ...named(at(input, "target"))];
  if (isPlacementRelationPart(action, "create")) return [...named(at(input, "subject")), ...named(at(output, "targets.0"))];
  if (isObjectRemover(action)) return at(output, "removed") === true ? named(at(output, "subject")) : [];
  if (isObjectPutter(action) || isObjectMover(action) || isObjectCopier(action)) {
    const revision = at(output, "revision");
    return named(at(output, "subject")).map(one => text(revision) ? { ...one, revision } : one);
  }
  if (action.subject_kinds.length !== 1) {
    const result = actionResultSubject(action, input, output);
    return result ? [{ subject: result.subject, ...(result.revision === null ? {} : { revision: result.revision }) }] : [];
  }
  for (const link of [input, at(output, "relation")]) {
    const ends = [...object(kind, at(link, `from_${kind}_id`)), ...object(kind, at(link, `to_${kind}_id`))];
    if (ends.length === 2) return ends;
  }
  const declared = action.result_subject !== undefined || action.input_subject !== undefined;
  if (!declared && action.effect === "external_send") return [];
  const other = !declared && text(at(input, "kind")) && at(input, "kind") !== kind, given = other ? undefined : input;
  const made = actionResultSubject(action, given, output);
  if (made) return [{ subject: made.subject, ...(made.revision === null ? {} : { revision: made.revision }) }];
  const asked = actionInputSubject(action, given);
  if (asked) return [{ subject: asked }];
  return kind === ARTIFACT_SUBJECT_KIND ? object(kind, at(output, "version_uuid")) : [];
}
