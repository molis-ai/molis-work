import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ComposerDraftAdapter, InteractionClient, InteractionClientHost, InteractionValues } from "../page-globals.js";
import type { MwSubtaskDetail } from "../ui/subtask-conversation.js";
import { questionAnswer } from "../question-answers.js";
import type { SubtaskConversationOptions } from "./subtask-contract.js";
import { subtaskDraft } from "./subtask-draft.js";

type DrawnQuestion = AgentPendingQuestion & { unsaved?: InteractionValues };
interface SavedDraft {
  target: string;
  binding: string;
  id: string;
  adapter: ComposerDraftAdapter;
  flush(): Promise<unknown>;
  writing?: Promise<unknown>;
  failed?: { question: DrawnQuestion; values: InteractionValues };
}
/** The owner's original question renderer and interaction client inside the existing detail. No question is rebuilt from prose. */
export function createSubtaskQuestions(ports: {
  drafts: UiPageDrafts;
  render(question: AgentPendingQuestion): string | undefined;
  interaction(root: HTMLElement, host: InteractionClientHost): InteractionClient;
  /** A product with an existing question draft owner supplies it here. Otherwise use the page's draft store. */
  draft?(target: string, binding: string, question: AgentPendingQuestion): (ComposerDraftAdapter & { flush(): Promise<unknown> }) | undefined;
  /** Refresh the original target if a save fails after its controls have left. */
  refresh?(target: string): void;
  text(key: string): string;
}) {
  const questions = new Map<string, { binding: string; entries: Map<string, DrawnQuestion> }>(), drafts = new Map<string, SavedDraft>();
  const find = (target: string, binding: string, id: string) => {
    const list = questions.get(target);
    return list?.binding === binding ? list.entries.get(id) : undefined;
  };
  const draft = (target: string, binding: string, id: string, question: AgentPendingQuestion) => {
    const name = JSON.stringify([target, binding, id]); let saved = drafts.get(name);
    if (!saved) {
      const adapter = ports.draft?.(target, binding, question);
      const owner = adapter ? { adapter, flush: () => adapter.flush() } : subtaskDraft(ports.drafts, name);
      saved = { target, binding, id, adapter: owner.adapter, flush: owner.flush };
      drafts.set(name, saved);
    }
    return saved;
  };
  const mount: NonNullable<SubtaskConversationOptions["mountDetail"]> = (root, view, detail, submit) => {
    let question = find(view.target, view.binding, detail.id);
    if (!question) return;
    let release: (() => void) | undefined;
    const bind = (item: DrawnQuestion) => {
      release?.(); release = undefined;
      const html = ports.render(item);
      if (!html) return;
      root.innerHTML = html;
      if (item.answerable === false || !item.pending_revision) {
        // A history entry has no live draft owner. Keep its original values
        // and reason, without binding the current run to an older question.
        const fields = root.querySelector<HTMLFieldSetElement>("[data-ix-fields]");
        root.querySelector(".mw-ix-kicker")?.remove();
        if (fields) fields.disabled = !item.unsaved;
        if (item.unsaved) {
          const preview = ports.interaction(root, {});
          preview.write(item.unsaved);
          preview.destroy();
          const note = root.querySelector<HTMLElement>("[data-ix-note]");
          if (note) {
            note.textContent = ports.text("draft-unsaved");
            note.dataset.tone = "error";
            root.querySelector(".mw-ix-foot")?.replaceChildren(note);
          }
          // A local copy is selectable. It cannot submit, including on Enter.
          fields?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea").forEach(control => { control.readOnly = true; });
          fields?.querySelectorAll<HTMLButtonElement>("button").forEach(button => { button.disabled = true; });
          const form = root.querySelector<HTMLFormElement>("[data-ix-form]");
          if (form) form.onsubmit = event => event.preventDefault();
        } else root.querySelector(".mw-ix-foot")?.remove();
        root.querySelectorAll("[data-ix-action]").forEach(button => button.remove());
        return;
      }
      const saved = draft(view.target, view.binding, detail.id, item);
      const life = new AbortController();
      let edited = false, submitting = false;
      const problem = (text: string) => {
        const note = root.querySelector<HTMLElement>("[data-ix-note]");
        if (!life.signal.aborted && note) note.textContent = text;
      };
      const save = (values: InteractionValues) => {
        const writing = saved.adapter.write(JSON.stringify(values));
        saved.writing = writing;
        void writing.then(() => {
          if (saved.writing !== writing) return;
          saved.writing = undefined;
          if (saved.failed) { saved.failed = undefined; problem(""); }
        }, () => {
          if (saved.writing !== writing) return;
          saved.writing = undefined;
          saved.failed = { question: item, values };
          if (life.signal.aborted) ports.refresh?.(view.target);
          else problem(ports.text("draft-unsaved"));
        });
        return writing;
      };
      const editor: InteractionClient = ports.interaction(root, {
        onChange: () => {
          if (life.signal.aborted) return;
          edited = true;
          save(editor.read());
        },
        onSubmit: () => {
          if (life.signal.aborted || root.inert || submitting || editor.composing) return;
          const values = editor.read(), answer = questionAnswer(values);
          if (!answer) { problem(ports.text("answer-needed")); return; }
          // Keep this click bound to the same owner even if the card changes during the save.
          const action = { id: "answer", ref: JSON.stringify({ pending_id: item.pending_id, pending_revision: item.pending_revision, ...answer }), label: item.prompt };
          editor.showErrors({});
          submitting = true;
          void save(values).then(async () => {
            if (life.signal.aborted) return;
            const outcome = await submit(action);
            if (!life.signal.aborted && outcome?.state === "not-applied" && outcome.errors) editor.showErrors({ ...outcome.errors }, { focus: true });
          }).catch(() => problem(ports.text("draft-unsaved"))).finally(() => { submitting = false; });
        },
      });
      release = () => { life.abort(); editor.destroy(); };
      if (saved.failed) { editor.write(saved.failed.values); problem(ports.text("draft-unsaved")); }
      else void saved.adapter.read(life.signal).then(text => {
        if (text && !life.signal.aborted && !edited) editor.write(JSON.parse(text));
      }).catch(() => problem(ports.text("draft-unsaved")));
    };
    bind(question);
    return { update(next, item) {
      const latest = find(next.target, next.binding, item.id);
      if (!latest) return;
      // A draft echo is not a change of availability. Leave live controls alone.
      if (latest.unsaved !== question?.unsaved || latest.answerable !== question?.answerable || latest.unavailable_reason !== question?.unavailable_reason || latest.unavailable_code !== question?.unavailable_code) bind(latest);
      question = latest;
    }, destroy() { release?.(); } };
  };
  return {
    mount,
    /** An unverified read hides drafts until their owner can confirm or revoke visibility. */
    remember(target: string, binding: string, found: readonly DrawnQuestion[],
      visible: (prior: string) => boolean | undefined = prior => prior === binding): MwSubtaskDetail[] {
      const entries = new Map(found.map(question => [`question:${question!.pending_id}:${question!.pending_revision}`, structuredClone(question)]));
      // A peer can finish and continue before this window's save arrives.
      // Historical values are copy-only, even if the new run reuses an id.
      for (const [name, saved] of drafts) {
        if (saved.target !== target) continue;
        const allowed = visible(saved.binding);
        if (allowed === undefined) continue;
        if (!allowed) { saved.writing = undefined; drafts.delete(name); continue; }
        const current = saved.binding === binding && entries.get(saved.id);
        if (saved.failed && (!current || current.answerable === false)) {
          const key = current ? saved.id : "unsaved:" + name;
          entries.set(key, { ...saved.failed.question, unsaved: saved.failed.values, answerable: false });
        } else if (!saved.writing && !current) drafts.delete(name);
      }
      questions.set(target, { binding, entries });
      return [...entries].map(([id, question]) => ({ id, content: { text: question.prompt } }));
    },
    forget(target: string) {
      questions.delete(target);
      for (const [name, saved] of drafts) if (saved.target === target) { saved.writing = undefined; drafts.delete(name); }
    },
    async flush() { await Promise.all([...drafts.values()].map(one => one.flush())); },
  };
}
