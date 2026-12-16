import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ContextualCandidate, ContextualDraft, SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import type { PlacementOpen } from "@molis-ai/molis-work-contracts/services/placement";
import { type ContextApi, newRequestId, type Prepared } from "./api.js";
import { cardTarget } from "./card-target.js";
import { openAssistant, selectionMaterial } from "./delivery.js";
import type { Landing } from "./landing.js";
import type { ShowError } from "./types.js";

type Entry = Pick<ContextualCandidate, "key" | "title"> & { hint?: string; intake_id?: string };
interface CardAction { label: string; primary?: boolean; run(): Promise<void> }
interface Placement {
  describe(subject: ActionSubject & { project_id?: string }, fresh: boolean): Promise<{ open: PlacementOpen | null }>;
  openObject(open: PlacementOpen): void;
  card(title: string, detail: unknown, actions: CardAction[], tone: "done" | "error", onDismiss?: () => void): void;
}

export function createCards(api: ContextApi, landing: Landing, error: ShowError) {
  // Repeated choices keep their request ID. Each completion card owns its own undo token.
  const made = new Map<string, { request_id: string; busy: boolean }>();

  async function suggest(focus: SurfaceFocus, candidate: Entry, offer: Prepared | ContextualDraft) {
    const source = { surface: focus.plugin_id, title: focus.object.title || "" };
    const card = {
      title: candidate.title, summary: offer.summary || candidate.hint, reference: offer.action, input: offer.input,
      ...(offer.editable ? { editable: offer.editable } : {}),
      ...(offer.missing?.length ? { missing: offer.missing.map(item => typeof item === "string"
        ? { field: item, question: globalThis.t.text("workbench.context-bus.fill-field", { field: item }) } : item) } : {}),
      source_object: focus.object, materials: [selectionMaterial(focus, globalThis.t.text("workbench.context-bus.selection"))],
    };
    const work_id = cardTarget(focus.object);
    const placed = await api.card({ source, card, ...(work_id ? { work_id } : {}) });
    openAssistant({ work_id: placed.work_id });
  }

  async function create(focus: SurfaceFocus, candidate: Entry, requestId?: string) {
    const id = focus.context_id + "\n" + candidate.key;
    const held = made.get(id) ?? { request_id: requestId || newRequestId(), busy: false };
    if (held.busy) return;
    made.set(id, held);
    held.busy = true;
    try {
      const out = await api.create({
        focus, ...landing.forFocus(focus), request_id: held.request_id,
        ...(candidate.intake_id ? { intake_id: candidate.intake_id } : { key: candidate.key }),
      });
      if (!out.created) {
        made.delete(id);
        await suggest(focus, candidate, out.draft);
        return;
      }
      // Placement is mounted by the shell immediately after the context toolbar.
      const place = (globalThis as typeof globalThis & { molisPlacement: Placement }).molisPlacement;
      const title = out.draft.summary || "", actions: CardAction[] = [];
      const subject = out.subject;
      if (subject) actions.push({
        label: globalThis.t.text("common.control.open"), primary: true,
        async run() {
          const view = await place.describe({ ...subject, project_id: document.body.dataset.projectId }, true);
          if (view.open) place.openObject(view.open);
        },
      });
      let undoToken = out.undo_token;
      if (undoToken) actions.push({
        label: globalThis.t.text("workbench.context-bus.undo"),
        async run() {
          const token = undoToken;
          undoToken = undefined;
          if (!token) return;
          try {
            await api.undo(token);
            made.delete(id);
            place.card(globalThis.t.text("workbench.context-bus.undone"), title, [], "done");
          } catch (reason) {
            place.card(globalThis.t.text("workbench.context-bus.could-not-undo"), reason, [], "error");
          }
        },
      });
      place.card(globalThis.t.text("workbench.context-bus.done-verb", { verb: candidate.title || out.draft.title }),
        title, actions, "done", undoToken ? () => { if (undoToken) void api.dismissUndo(undoToken); } : undefined);
    } catch (reason) {
      made.delete(id);
      error(reason);
    } finally {
      held.busy = false;
    }
  }
  return { create, suggest };
}

export type Cards = ReturnType<typeof createCards>;
