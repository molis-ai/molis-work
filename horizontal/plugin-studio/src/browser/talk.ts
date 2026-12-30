import { agentRoundMessages, agentRoundOver, type AgentConversationBoardView, type AgentRunView, type AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { renderCollapsible, renderInteractionQuestion } from "@molis-ai/molis-work-plugin-sdk/ui";
import { paintReading } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { agentConversationWords, createSubtaskQuestions } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
import type { InteractionQuestionView } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AskedQuestion } from "./facts.js";
import { esc, glyph, key, type StudioCalls, type StudioHost, t } from "./page.js";

/** A draft's conversation as the page follows it: rounds that ended never change, the one that is on comes from the stream. */
export interface Following {
  readonly live: AgentRunView | null;
  readonly board: AgentConversationBoardView | null;
  /** The rounds before the latest, oldest first. */
  readonly ended: readonly AgentRunView[];
  /** What the session says now; the round that is on is followed from here. */
  read(session: AgentSessionView | null): Promise<void>;
  close(): void;
}

export function followConversation(host: StudioHost, call: StudioCalls, build_uuid: string, changed: (what: "round" | "board" | "over") => void): Following {
  const known = new Map<string, AgentRunView>();
  let live: AgentRunView | null = null, board: AgentConversationBoardView | null = null, ended: AgentRunView[] = [], round: { id: string; stop(): void } | null = null, tasks: (() => void) | null = null, closed = false;
  const letGo = () => { round?.stop(); round = null; };
  return {
    get live() { return live; }, get board() { return board; }, get ended() { return ended; },
    async read(session) {
      if (closed || !session) return;
      const { latest_run: latest, runs } = session;
      const before = await Promise.all(runs.filter(({ run_id }) => run_id !== latest?.ref.run_id).map(async ({ run_id }) => {
        const one = known.get(run_id) ?? (await call<{ round: AgentRunView }>("session.round", { build_uuid, run_id })).round;
        known.set(run_id, one);
        return one;
      }));
      if (closed) return;
      ended = before;
      tasks ??= host.boards.follow(session.session, view => { board = view; changed("board"); });
      if (!latest || agentRoundOver(latest)) { letGo(); live = null; return; }
      if (round?.id === latest.ref.run_id) return;
      letGo();
      const { run_id } = latest.ref;
      live = latest;
      const stop = host.runs.follow(session.session, latest.ref, view => { live = view; changed("round"); }, () => { if (round?.id === run_id) { round = null; live = null; } changed("over"); });
      round = { id: run_id, stop };
    },
    close() { closed = true; letGo(); tasks?.(); tasks = null; },
  };
}

export const saidView = (text: string, id = "said", files: readonly string[] = []): string => (files.length ? `<p class="as-files" translate="no" ${key(`${id}:files`)}>${files.map(name => `<span>${glyph("file")}${esc(name)}</span>`).join("")}</p>` : "")
  + `<p class="as-me" translate="no"${text.length > 64 ? " data-long" : ""} ${key(id)}>${esc(text)}</p>`;
/** What the person handed over with a message. The rest a turn is given (the draft, the plan) goes by names of the Studio's own, a file by the name the platform keeps it under (`CONVERSATION_ATTACHMENT_SUBJECT_KIND`). */
const filesOf = ({ frozen }: AgentRunView): string[] => [...frozen.text_materials, ...(frozen.image_materials ?? [])].flatMap(({ material_id, title }) => title && /^ca_[0-9a-f]{64}$/u.test(material_id) ? [title] : []);
/** What the person answered to the round's questions, each where it was asked. */
const answersOf = ({ activity }: AgentRunView) => activity.flatMap(({ call_id, sequence = 0, answers, answered_by_parent }) => {
  const text = answered_by_parent ? "" : (answers ?? []).flatMap(({ values }) => values).join("\n");
  return text.trim() ? [{ call_id, sequence, text }] : [];
});
/** One thing the person said that began a turn, with all that came of it until they said the next. */
interface Turn { readonly parts: { readonly html: string; readonly reply: boolean }[] }
/** Of several replies in a row the last says how it stands: the ones before it are folded, so that they do not push away what was made. */
function folded(parts: Turn["parts"]): string {
  let html = "";
  for (let at = 0; at < parts.length;) {
    let end = at;
    while (parts[end]?.reply) end += 1;
    if (end - at > 1) html += renderCollapsible({ summary: t("plugin-builder.page.thread.earlier", { count: end - at - 1 }), body: parts.slice(at, end - 1).map(part => part.html).join(""), className: "as-fold", attrs: { "data-reading-key": `earlier:${at}` } }) + parts[end - 1]!.html;
    else { end = Math.max(end, at + 1); html += parts[at]!.html; }
    at = end;
  }
  return html;
}
/**
 * What was said, as it reads, turn by turn: the person's words, their answers among them, and of the assistant's what each round came to. What
 * it wrote to itself on the way is not said. A round the team began by itself, and words said while one was on, belong to the turn they are in.
 */
export function threadTurns(rounds: readonly AgentRunView[]): string[] {
  // Over all of them at once: a round that goes on with what an earlier one was given does not say it again.
  const everything = agentRoundMessages(rounds).filter(({ text }) => text.trim()), turns: Turn[] = [];
  for (const round of rounds) {
    const messages = everything.filter(({ run }) => run.run_id === round.ref.run_id), last = messages.filter(({ kind }) => kind === "assistant").at(-1)?.turn_id;
    let files = filesOf(round);
    const said = messages.flatMap(({ kind, turn_id, sequence = 0, text, steer }) => {
      if (kind !== "user") return turn_id === last ? [{ sequence, begins: false, reply: true, html: `<div class="as-ai" translate="no" ${key(turn_id)}>${renderRichText(text)}</div>` }] : [];
      const html = saidView(text, turn_id, files);
      // The files came with what opened the turn.
      files = [];
      return [{ sequence, begins: !steer, reply: false, html: steer ? `${html}<div class="as-receipt" data-receipt="${esc(turn_id)}" ${key(`${turn_id}:receipt`)}></div>` : html }];
    });
    for (const { call_id, sequence, text } of answersOf(round)) {
      const at = said.findIndex(one => one.sequence > sequence);
      said.splice(at < 0 ? said.length : at, 0, { sequence, begins: false, reply: false, html: saidView(text, `answer:${call_id}`) });
    }
    for (const { begins, html, reply } of said) { if (begins || !turns.length) turns.push({ parts: [] }); turns.at(-1)!.parts.push({ html, reply }); }
  }
  return turns.map(({ parts }) => folded(parts));
}
/** The workbench's one receipt for words said while a turn is on (`host.receipts`, 120-3), as the Assistant and Coding draw it: whether they were read, by the runtime's own record. */
interface Receipts {
  line(owner: Element, turn: AgentRunView["turns"][number], round: { readonly run_id: string; readonly awaiting_input?: readonly unknown[] }): HTMLElement | null;
  release(owner: Element): void;
}
export const receiptsOf = (host: StudioHost): Receipts => (host as unknown as { readonly receipts: Receipts }).receipts;
export function paintThread(root: HTMLElement, rounds: readonly AgentRunView[], turn: string, receipts: Receipts): void {
  paintReading(root, turn);
  for (const place of root.querySelectorAll<HTMLElement>("[data-receipt]")) for (const { ref: { run_id }, turns, awaiting_input } of rounds) {
    const turn = turns.find(one => `${run_id}:${one.turn_id}` === place.dataset.receipt), line = turn && receipts.line(root, turn, { run_id, ...(awaiting_input ? { awaiting_input } : {}) });
    if (line && line.parentElement !== place) place.replaceChildren(line);
  }
}

/** The questions that wait for the person, each the platform's own card. */
export function questionCards(host: StudioHost, root: HTMLElement, answer: (question: AskedQuestion, given: { readonly text?: string; readonly answers?: unknown }) => Promise<string | null>) {
  const { text } = agentConversationWords(), cards = new Map<string, { at: HTMLElement; destroy(): void }>();
  const forms = createSubtaskQuestions({ drafts: host.drafts, interaction: host.interaction as never, text, render: question => {
    const { view } = question as { view?: InteractionQuestionView };
    return view && renderInteractionQuestion(view);
  } });
  return {
    show(build_uuid: string, questions: readonly AskedQuestion[]) {
      const view = { target: build_uuid, binding: "" } as Parameters<typeof forms.mount>[1], details = forms.remember(build_uuid, "", questions);
      const wanted = new Set(details.map(({ id }) => id));
      for (const [id, card] of cards) if (!wanted.has(id)) { card.destroy(); card.at.remove(); cards.delete(id); }
      for (const detail of details) {
        if (cards.has(detail.id)) continue;
        const question = questions.find(one => detail.id === `question:${one.pending_id}:${one.pending_revision}`), at = document.createElement("div");
        if (!question) continue;
        at.className = "as-question as-rise";
        root.append(at);
        const mounted = forms.mount(at, view, detail, async action => {
          const { text: said, answers } = JSON.parse(action.ref) as { text?: string; answers?: unknown };
          const refused = await answer(question, { ...(said === undefined ? {} : { text: said }), ...(answers === undefined ? {} : { answers }) });
          return refused === null ? { state: "applied" } : { state: "not-applied", reason: refused };
        });
        if (mounted) cards.set(detail.id, { at, destroy: () => mounted.destroy() }); else at.remove();
      }
      root.hidden = !cards.size;
    },
    clear() { for (const card of cards.values()) { card.destroy(); card.at.remove(); } cards.clear(); root.hidden = true; },
  };
}
