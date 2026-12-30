import {
  intakeMaterial, isDeliveredIntake, isFileContentSource, takesSelectedText,
  type ActionSubject, type ActionView, type FileContent, type FragmentOffersInput, type PersonIntake,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord, isExactAction, actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { directEligible } from "@molis-ai/molis-work-service-assistant";
import { contextualErrors, invalid, offerFor, prepareQuery, readEntry, readString, unavailableChoice, type ContextualDirectory } from "./contextual-service.js";

/**
 * Handing something over from outside the window (119-3): the desktop's edge wheel offers the entries that accept a file (`accepts`), and
 * what the person lets go on one is made there at once. The entry's own `prepare` computes the input, no model is asked, and the action's
 * `undo` takes it back, so there is no card in between. No plugin is named here.
 */
export interface HandOverPlace {
  readonly action: { readonly capability_id: string; readonly provider_id: string };
  readonly intake_id: string;
  /** What the person knows the place by, and what letting a file go there does. */
  readonly title: string;
  readonly hint: string;
  /** What letting words go there does. Absent: the place takes files only. */
  readonly text_hint?: string;
  /** It works from the name alone, so a file of any size and a folder can go there. */
  readonly name_only?: true;
}

type Place = ActionView & { action: { intake: PersonIntake } };

/** An entry that takes a file and can be taken back now. The SDK checked the declaration; whether its queries and undo are offered is this moment's. */
function takesFile(view: ActionView, views: readonly ActionView[]): view is Place {
  const { intake } = view.action;
  return !!intake && !isDeliveredIntake(intake) && !!prepareQuery(view, views, "file") && view.availability.available && directEligible(view, views, () => true);
}

/** `GET /api/contextual/places`, in the order the directory lists them. `nameOf` is the entry's name in the reader's language. */
export const handOverPlaces = (views: readonly ActionView[], nameOf: (view: ActionView) => string | undefined): HandOverPlace[] => views.filter(view => takesFile(view, views)).map(view => {
  const { intake } = view.action as { intake: PersonIntake }, file = intakeMaterial(intake, "file")!;
  return { action: actionReferenceOf(view), intake_id: intake.intake_id,
    title: nameOf(view) ?? intake.title, hint: file.hint, ...(file.name_only ? { name_only: true } : {}), ...(takesSelectedText(intake) && prepareQuery(view, views, "text") ? { text_hint: intake.verb } : {}) };
});

type Fragment = FragmentOffersInput["fragment"];

/** Whose files of this kind are, where they can be read now. */
export const fileSourceOf = (kind: string, views: readonly ActionView[]): ActionView | undefined =>
  views.find(view => isFileContentSource(view.action) && view.availability.available && view.action.file_source?.kinds.some(entry => entry.kind === kind));

/** Words dragged from another app: nothing here holds them, so they are said to come from the space itself. */
const words = (text: string, space: string): Fragment => ({ object: { kind: "project", id: space }, granularity: "range", targets: [{ kind: "text_range", text }] });

/**
 * A file, read from its owner as the side panel reads it. Only a file its owner says is not sensitive is handed on, and only whole: an
 * owner that keeps it (C-03), says nothing about it, or can only show the start of it, keeps it where it is. For an entry that works from
 * the name alone, the owner is asked only that, and whatever content it answers with all the same goes no further.
 */
async function fileOf(subject: ActionSubject, nameOnly: boolean, views: readonly ActionView[], actions: ContextualDirectory): Promise<Fragment> {
  const source = fileSourceOf(subject.kind, views);
  if (!source) throw contextualErrors.reference_unavailable("No owner reads this file", { key: "workbench.contextual.error.reference-unavailable" });
  const file = await actions.invoke(actionReferenceOf(source), { subject, ...(nameOnly ? { name_only: true } : {}) }) as FileContent;
  if (file.sensitive !== false) throw contextualErrors.forbidden("Sensitive file is not handed to a plugin", { key: "workbench.contextual.error.file-kept", args: { name: file.title } }, { floor: "C-03" });
  if (nameOnly) {
    return { object: { ...subject, version: file.revision, title: file.title }, granularity: "object", targets: [{ kind: "object", text: "" }], file: { media_type: file.media_type } };
  }
  if (file.truncated) throw contextualErrors.reference_unavailable("Only part of this file can be read", { key: "workbench.contextual.error.reference-unavailable" });
  const text = file.encoding === "utf8";
  return { object: { ...subject, version: file.revision, title: file.title }, granularity: "object",
    targets: [{ kind: "object", text: text ? file.data : "" }], file: { media_type: file.media_type, ...(text ? {} : { bytes_base64: file.data }) } };
}

/** What was let go, read when it is asked for: a malformed request is refused before anything is. */
function readGiven(space: string, { text, subject }: Record<string, unknown>, views: readonly ActionView[], actions: ContextualDirectory): (nameOnly: boolean) => Fragment | Promise<Fragment> {
  if (text !== undefined && subject === undefined) {
    const said = words(readString(text, "text"), space);
    return () => said;
  }
  if (text !== undefined || !isRecord(subject)) throw invalid("subject");
  const file = { kind: readString(subject.kind, "subject.kind"), id: readString(subject.id, "subject.id") };
  return nameOnly => fileOf(file, nameOnly, views, actions);
}

/**
 * `POST /api/contextual/hand-over`: `{ action, intake_id, request_id }` with `text`, or with `subject`, one file. Several files are several
 * requests, so each answers for itself: what was made keeps its undo whatever becomes of the next. `notice` is what the entry could not carry over.
 */
export async function handOver<Made extends object>(space: string, body: Record<string, unknown>, views: readonly ActionView[], context: { readonly actions: ContextualDirectory; readonly signal: AbortSignal },
  make: (view: ActionView, input: unknown) => Promise<Made>): Promise<Made & { notice?: string }> {
  const entry = readEntry(body), requestId = readString(body.request_id, "request_id"), given = readGiven(space, body, views, context.actions);
  const view = views.find(item => isExactAction(item, entry) && item.action.intake?.intake_id === entry.intake_id);
  if (view && !view.availability.available) throw unavailableChoice(view.availability);
  if (!view || !takesFile(view, views)) throw contextualErrors.stale("Creation entry no longer takes files", { key: "workbench.contextual.error.place-gone" });
  const offer = await offerFor(view, views, context.actions, { fragment: await given(intakeMaterial(view.action.intake, "file")?.name_only === true), request_id: requestId });
  if (!offer || offer.missing?.length) throw contextualErrors.not_offered("The entry has nothing to make from this", { key: "workbench.contextual.error.nothing-to-make", args: { place: view.provider.title } });
  context.signal.throwIfAborted();
  return { ...await make(view, offer.input), ...(offer.notice ? { notice: offer.notice } : {}) };
}
