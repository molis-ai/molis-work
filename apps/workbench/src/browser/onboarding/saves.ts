import { api, contextPath } from "./api.js";
import type { Choices, Selection } from "./state.js";
import type { Journey } from "./types.js";

/** A selection or draft is snapshotted now, then written after the preceding save. */
export function createSaves(selection: Selection, choices: Choices) {
  let queue: Promise<unknown> = Promise.resolve();
  let inputTimer = 0;

  function save() {
    clearTimeout(inputTimer);
    const journey = selection.journey!;
    const id = journey.id;
    const sources = journey.sources.map(({ references, issues, error, skipped, held_secrets, reused_references, reading, ...s }) =>
      JSON.parse(JSON.stringify(s)),
    );
    const auto_start = journey.auto_start === true,
      previewed = journey.previewed === true;
    const next = queue
      .catch(() => {})
      .then(async () => {
        const saved = await api<Journey>(contextPath + "/" + id + "/selection", {
          sources,
          auto_start,
          previewed,
          ...(choices.draftsPicked ? { drafts_taker: choices.draftsPicked } : {}),
        });
        const current = selection.journey;
        if (current && current.id === id) {
          current.scope_delta = saved.scope_delta;
          current.stale_summary = saved.stale_summary;
          current.summary = saved.summary;
          for (const ss of saved.sources) {
            const cur = selection.source(ss.kind);
            if (cur) {
              cur.references = ss.references;
              cur.reused_references = ss.reused_references;
              cur.held_secrets = ss.held_secrets;
              cur.staged_digests = ss.staged_digests;
            }
          }
        }
        return saved;
      });
    queue = next;
    return next;
  }
  function scheduleSave(failed: (error: unknown) => void) {
    clearTimeout(inputTimer);
    inputTimer = window.setTimeout(() => {
      inputTimer = 0;
      save().catch(failed);
    }, 400);
  }
  function flushInput() {
    if (!inputTimer) return;
    clearTimeout(inputTimer);
    inputTimer = 0;
    return save();
  }
  function preserveEdits() {
    const summary = selection.journey!.summary;
    if (!summary) return;
    const name = document.getElementById("cx-project-title") as HTMLInputElement | null;
    const body = document.getElementById("cx-summary-editor") as HTMLTextAreaElement | null;
    if (name) summary.title = name.value;
    if (body) summary.body = body.value;
  }
  function saveDraft() {
    const { id, summary } = selection.journey!;
    const draft = { title: summary!.title, body: summary!.body };
    const next = queue.catch(() => {}).then(() => api(contextPath + "/" + id + "/draft", draft));
    queue = next;
    return next;
  }
  return { save, scheduleSave, flushInput, preserveEdits, saveDraft, pending: () => queue };
}
export type Saves = ReturnType<typeof createSaves>;
