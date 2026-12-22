import {
  intakeMaterial, isDeliveredIntake, isFileContentSource,
  type ActionSubject, type ActionView, type FileContent, type FragmentOffersInput, type PersonIntake,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { readErrorWord, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { directEligible } from "../assistant/assistant-round-actions.js";
import { contextualErrors, invalid, offerFor, readEntry, readString, unavailableChoice, type ContextualDirectory } from "./contextual-service.js";

/**
 * Handing something over from outside the window (119-3): the desktop's edge wheel offers the entries that accept a file (`accepts`), and
 * what the person lets go on one is made there at once. The entry's own `prepare` computes the input, no model is asked, and the action's
 * `undo` takes it back, so there is no card in between. No plugin is named here.
 */
export interface HandOverPlace {
  readonly action: { readonly capability_id: string; readonly provider_id: string };
  readonly intake_id: string;
  /** What the person knows the place by, and what letting go there does. */
  readonly title: string;
  readonly hint: string;
}

type Place = ActionView & { action: { intake: PersonIntake } };

/** An entry that takes a file and can be taken back now. The SDK checked the declaration; whether its undo is offered is this moment's. */
function takesFile(view: ActionView, views: readonly ActionView[]): view is Place {
  const { intake } = view.action;
  return !!intake && !isDeliveredIntake(intake) && !!intakeMaterial(intake, "file") && view.availability.available && directEligible(view, views, new Set());
}

/** `GET /api/contextual/places`, in the order the directory lists them. `nameOf` is the entry's name in the reader's language. */
export const handOverPlaces = (views: readonly ActionView[], nameOf: (view: ActionView) => string | undefined): HandOverPlace[] => views.filter(view => takesFile(view, views)).map(view => {
  const { intake } = view.action as { intake: PersonIntake };
  return { action: { capability_id: view.capability_id, provider_id: view.provider.provider_id }, intake_id: intake.intake_id,
    title: nameOf(view) ?? intake.title, hint: intakeMaterial(intake, "file")!.hint };
});

type Fragment = FragmentOffersInput["fragment"];

/** Words dragged from another app: nothing here holds them, so they are said to come from the space itself. */
const words = (text: string, space: string): Fragment => ({ object: { kind: "project", id: space }, granularity: "range", targets: [{ kind: "text_range", text }] });

/** A file, read from its owner as the side panel reads it. What the owner keeps from plugins and AI is not handed on (C-03). */
async function fileOf(subject: ActionSubject, views: readonly ActionView[], actions: ContextualDirectory): Promise<Fragment> {
  const source = views.find(view => isFileContentSource(view.action) && view.availability.available && view.action.file_source?.kinds.some(entry => entry.kind === subject.kind));
  if (!source) throw contextualErrors.reference_unavailable("No owner reads this file", { key: "workbench.contextual.error.reference-unavailable" });
  const file = await actions.invoke({ capability_id: source.capability_id, provider_id: source.provider.provider_id }, { subject }) as FileContent;
  if (file.sensitive) throw contextualErrors.forbidden("Sensitive file is not handed to a plugin", { key: "workbench.shelf.error.sensitive-processing" }, { floor: "C-03" });
  const text = file.encoding === "utf8";
  return { object: { ...subject, version: file.revision, title: file.title }, granularity: "object",
    targets: [{ kind: "object", text: text ? file.data : "" }], file: { media_type: file.media_type, ...(text ? {} : { bytes_base64: file.data }) } };
}

/** What was let go, each to be read when its turn comes; a malformed request is refused before any of it is. */
function readGiven(space: string, { text, subjects }: Record<string, unknown>, views: readonly ActionView[], actions: ContextualDirectory): (() => Fragment | Promise<Fragment>)[] {
  if (text !== undefined && subjects === undefined) {
    const said = words(readString(text, "text"), space);
    return [() => said];
  }
  if (text !== undefined || !Array.isArray(subjects) || !subjects.length) throw invalid("subjects");
  return subjects.map((raw: unknown, index) => {
    if (!isRecord(raw)) throw invalid(`subjects[${index}]`);
    const subject = { kind: readString(raw.kind, `subjects[${index}].kind`), id: readString(raw.id, `subjects[${index}].id`) };
    return () => fileOf(subject, views, actions);
  });
}

export type HandedOver<Made> = Made | { readonly error: string };

/**
 * `POST /api/contextual/hand-over`: `{ action, intake_id, request_id }` with `text`, or with `subjects`, the files in the order they were
 * let go. Each file is its own Item: one that is refused says why and does not stop the others.
 */
export async function handOver<Made>(space: string, body: Record<string, unknown>, views: readonly ActionView[], context: { readonly actions: ContextualDirectory; readonly signal: AbortSignal },
  make: (view: ActionView, input: unknown) => Promise<Made>): Promise<{ made: HandedOver<Made>[] }> {
  const entry = readEntry(body), requestId = readString(body.request_id, "request_id");
  const view = views.find(item => item.capability_id === entry.capability_id && item.provider.provider_id === entry.provider_id && item.action.intake?.intake_id === entry.intake_id);
  if (view && !view.availability.available) throw unavailableChoice(view.availability);
  if (!view || !takesFile(view, views)) throw contextualErrors.stale("Creation entry no longer takes files", { key: "workbench.contextual.error.entry-missing" });
  const made: HandedOver<Made>[] = [];
  for (const [index, fragment] of readGiven(space, body, views, context.actions).entries()) {
    context.signal.throwIfAborted();
    try {
      const offer = await offerFor(view, views, context.actions, { fragment: await fragment(), request_id: `${requestId}:${index}` });
      if (!offer || offer.missing?.length) throw contextualErrors.not_offered("The entry has nothing to make from this", { key: "workbench.contextual.error.nothing-to-make", args: { place: view.provider.title } });
      context.signal.throwIfAborted();
      made.push(await make(view, offer.input));
    } catch (error) {
      context.signal.throwIfAborted();
      made.push({ error: resolveActionErrorText(error) ?? readErrorWord("common.error.unavailable") });
    }
  }
  return { made };
}
