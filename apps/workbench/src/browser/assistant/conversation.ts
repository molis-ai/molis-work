import { assistantChildActivity, folderQuestion, type AssistantActivity, type AssistantMaterial, type AssistantSendResult, type AssistantWork, type AssistantWorkObject } from "@molis-ai/molis-work-contracts/services/assistant";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_REPLY_KIND } from "@molis-ai/molis-work-contracts/services/contextual";
import { paintReading, setOriginalReply, takenPictures, type PictureData } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { escapeHtml, renderButton, renderNote, renderUnsettled } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { InteractionClient, InteractionClientHost } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { createAssistantCodeGrow } from "../../scripts/client/assistant-code-grow.js";
import { createMaterialTitle } from "./attachments.js";
import type { createConnection } from "./connection.js";
import { folderReceipt, questionEditors } from "./question-editors.js";
import { notedLines, notedSince } from "../memory/noted.js";
import { drawRound, goOnAction, settledWords, type ReadingContext } from "./reading.js";
import { answeredSince } from "./work-objects.js";
import { createRoundRelations } from "./round-relations.js";
import type { createReceipts } from "./receipts.js";
import type { createReview } from "./review.js";
import { asksForMore, mountReviewGroup } from "./review-group.js";
import { answerSources, materialKindLabel } from "./side-context.js";
import { surfaceWaitWords } from "./process.js";
import { inTool, toolParts } from "./tool-parts.js";
import { createWaits } from "./waits.js";
import type { createSideKit } from "./side-kit.js";
import { el, keyed, placer, setText, workApiPath } from "./stage.js";
import type { TerminalPane } from "./terminal.js";
import { createWorkCards } from "./work-cards.js";
import type { Api, Card, Host, Put, Question, ReadText, RecordElement, Review, Round, Session, StableReply, Subject, View } from "./types.js";

// CUI-03 and D-41 measure the laid out message, independent of script or line count.
const HISTORY_HEIGHT = 300;
/** How long a name may be in an address, as it is written there: Node takes 16 KB for the whole request's head. */
const ADDRESS_NAME_LIMIT = 8_000;
/** What a finished round's record says became of a material it was given. */
const USE_WORDS: Readonly<Record<NonNullable<AssistantMaterial["use"]>, string>> = {
  cited: "workbench.assistant-source.use-cited", opened: "workbench.assistant-source.use-opened", unopened: "workbench.assistant-source.use-unopened",
  clipped: "workbench.assistant-source.use-clipped", given: "workbench.assistant-source.use-given",
};
const EXPIRED_IMAGE = "workbench.assistant-conversation.image-no-longer-kept-add-again";
const FILE_GLYPH: [RegExp, string][] = [[/\.(png|jpe?g|gif|webp|heic|svg)$/i, "image"], [/\.(csv|tsv|xlsx?)$/i, "database"], [/\.(md|markdown|txt|log)$/i, "note"],
  [/\.(js|mjs|ts|tsx|py|json|ya?ml|html?|css|sh|go|rs|java|c|cpp|sql)$/i, "code"]];
const PHASE_RING: Record<string, string> = { starting: "starting", running: "running", compacting: "running", failed: "failed", stopped: "stopped", cancelled: "cancelled", paused: "paused", "reconcile-required": "verify", unknown: "verify" };

function splitAfter(content: HTMLElement, node: Text, offset: number) {
  const range = document.createRange();
  range.selectNodeContents(content);
  range.setStart(node, offset);
  const tail = el("span");
  tail.dataset.foldTail = "";
  tail.append(range.extractContents());
  content.append(tail);
  return tail;
}

function showTail(tail: HTMLElement, expanded: boolean) {
  if (expanded) tail.removeAttribute("hidden");
  else tail.setAttribute("hidden", "until-found");
}

function foldBoundary(box: HTMLElement) {
  const text = box.firstChild;
  if (!(text instanceof Text)) return;
  const range = document.createRange();
  range.setStart(text, 0);
  let lo = 0, hi = text.length;
  while (hi - lo > 1) {
    const mid = Math.floor((hi + lo) / 2);
    range.setEnd(text, mid);
    if (range.getBoundingClientRect().height < HISTORY_HEIGHT) lo = mid;
    else hi = mid;
  }
  if (lo > 0 && text.data.charCodeAt(lo) >= 0xdc00 && text.data.charCodeAt(lo) <= 0xdfff) lo--;
  return () => {
    const tail = splitAfter(box, text, lo);
    const more = el("button", "assistant-msg-more");
    more.type = "button";
    more.dataset.entry = "fold:" + box.dataset.entry;
    const fold = (closed: boolean, person = true) => {
      if (person) box.dataset.userToggled = "";
      box.toggleAttribute("data-folded", closed);
      if (closed) { box.dataset.overflowFade = "block"; box.dataset.more = "end"; }
      else { delete box.dataset.overflowFade; delete box.dataset.more; }
      showTail(tail, !closed);
      more.textContent = globalThis.t.text(closed ? "workbench.assistant-conversation.show-all" : "workbench.assistant-conversation.collapse");
      more.setAttribute("aria-expanded", String(!closed));
    };
    more.onclick = () => fold(!box.hasAttribute("data-folded"));
    tail.addEventListener("beforematch", () => fold(false));
    box.after(more);
    fold(true, false);
  };
}

function historyFolds() {
  const watching = new WeakSet<HTMLElement>();
  const size = new ResizeObserver(entries => {
    const apply: (() => void)[] = [];
    for (const entry of entries) {
      const box = entry.target as HTMLElement;
      if (!box.isConnected) { size.unobserve(box); continue; }
      if (entry.borderBoxSize[0].blockSize <= HISTORY_HEIGHT) continue;
      size.unobserve(box);
      const fold = foldBoundary(box);
      if (fold) apply.push(fold);
    }
    for (const fold of apply) fold();
  });
  return {
    observe(box: HTMLElement) { if (watching.has(box)) return; watching.add(box); size.observe(box); },
    reset() { size.disconnect(); },
  };
}

function searchableCode(figure: HTMLElement) {
  const code = figure.querySelector<HTMLElement>("pre > code");
  if (!code || !figure.hasAttribute("data-folded") || code.querySelector("[data-fold-tail]")) return;
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  let lines = Math.floor((HISTORY_HEIGHT - 20) / (12 * 1.55));
  for (let node = walker.nextNode(); node instanceof Text; node = walker.nextNode()) {
    for (let at = 0; at < node.length; at++) {
      if (node.data[at] !== "\n" && (node.data[at] !== "\r" || node.data[at + 1] === "\n")) continue;
      if (--lines) continue;
      const tail = splitAfter(code, node, at);
      showTail(tail, false);
      tail.addEventListener("beforematch", () => {
        if (figure.hasAttribute("data-folded")) figure.querySelector<HTMLButtonElement>(".assistant-code-more")?.click();
      });
      return;
    }
  }
}

/** Transient optimistic messages keyed by submission/input identity. */
function pendingMessages(thread: HTMLElement, session: Session, say: ReadText, spinner: (state: string) => HTMLElement) {
  const pending = new Map<string, { key: string; node: HTMLElement; bubble: HTMLElement; mark: HTMLElement; words: HTMLElement; here(): boolean; origin: string | null; work?: string }>();
  const finish = (id: string) => {
    const row = pending.get(id);
    if (!row) return;
    pending.delete(id); row.node.remove();
    return row.bubble;
  };
  const draw = () => {
    let shown = false, onItsWay = false;
    for (const row of pending.values()) {
      if (row.work ? session.curId !== row.work : !row.here()) { row.node.remove(); continue; }
      shown = true;
      // One whose outcome is not known is no longer on its way: what to do about it (check, send again) is the next step.
      onItsWay ||= row.mark.dataset?.mwState !== "verify";
      if (row.node.parentElement !== thread) thread.append(row.node);
    }
    thread.toggleAttribute("data-posting", shown);
    thread.toggleAttribute("data-sending", onItsWay);
  };
  return {
    draw,
    start(id: string, request: string, text: string, here: () => boolean) {
      const node = el("section", "assistant-round"), bubble = el("div", "assistant-msg assistant-msg--user", text);
      const feedback = el("div", "assistant-activity"), mark = spinner("running"), words = el("span", "", say("workbench.assistant-send.sending"));
      feedback.setAttribute("role", "status");
      node.dataset.pending = id; bubble.dataset.fresh = ""; bubble.dataset.text = text;
      feedback.append(mark, words); node.append(bubble, feedback);
      pending.set(id, { node, bubble, mark, words, here, origin: session.curId, key: "send." + request });
      draw();
    },
    settle(id: string, outcome?: AssistantSendResult | "unknown") {
      const row = pending.get(id);
      if (!row) return;
      if (outcome === "unknown") { row.mark.dataset.mwState = "verify"; row.words.textContent = say("workbench.assistant-send.check-first"); }
      else if (outcome && (outcome.outcome === "started" || outcome.outcome === "steered") && row.here()) {
        row.work = outcome.work.work_id; row.mark.dataset.mwState = "round-ended"; row.words.textContent = say("workbench.assistant-send.received");
      } else finish(id);
      draw();
    },
    take(id?: string, key?: string) {
      if (!pending.size) return;
      const found = key ? [...pending].find(([, row]) => row.key === key)?.[0] : id;
      const row = found && pending.get(found);
      if (!row || (row.work ? session.curId !== row.work : !row.here())) return;
      const bubble = finish(found); draw(); return bubble;
    },
    clear(work?: string) {
      for (const [id, row] of pending) if (!work || row.origin === work || row.work === work) finish(id);
      draw();
    },
  };
}

interface Options {
  /** What another AI found in what was handed out, under the answer it came back to. */
  looks: ReturnType<typeof import("./part-looks.js").createPartLooks>;
  /** What the night added, under the latest answer. */
  nightly: Pick<ReturnType<typeof import("../memory/night-line.js").nightLine>, "under">;
  paintJump: (state: "following" | "detached") => void;
  reaskQuestion: (work: AssistantWork, run_id: string, question: Question) => Promise<void>;
  showError: (error: unknown) => void;
  reviews: ReturnType<typeof createReview>;
  adoptView: (id: string, view: View, surfaceProblem?: boolean) => boolean;
  poll: () => void;
  render: () => void;
  reload: () => Promise<void>;
  /** Reads the conversation again even while it is followed: for a change no event of its own tells of. */
  refresh: () => Promise<void>;
  input: HTMLTextAreaElement;
  showWorkError: (id: string, error: unknown) => void;
  connection: ReturnType<typeof createConnection>;
  api: Api;
  readText: ReadText;
  redoWithSkills: (work: AssistantWork, round: Round, picks: NonNullable<Round["skills"]>) => void;
  reading: (reports: ReadonlyMap<string, readonly string[]>) => ReadingContext;
  /** A thing that came with a message: looked at or opened, as the person chose for this project. */
  openGiven: (subject: Subject, trigger: HTMLElement) => Promise<void> | void;
  /** The objects of the conversation, for a card that holds several of them. */
  objects: Parameters<typeof createWorkCards>[0]["objects"];
  inPartition: (project: string, path: string) => string;
  fold: () => void;
  /** Sends a new message that asks for this material to be opened. */
  readAgain: (material: AssistantMaterial, title: string) => void;
  when: (iso: string) => string;
  getWork: () => AssistantWork | null;
  host: Host;
  receipts: ReturnType<typeof createReceipts>;
  thread: HTMLElement;
  kit: ReturnType<typeof createSideKit>;
  session: Session;
  terminal: TerminalPane;
}

type RoundEntry = { key: string; order: number } & ({ turn: Round["turns"][number] } | { turn?: undefined; item: AssistantActivity });

function collectRoundEntries(node: HTMLElement, round: Round, view: View | null) {
  // What a round that went on by itself began with is said by the line of what came of its sub-task, or of what arrived.
  const update = round.trigger === "subtask-update" || round.trigger === "arrived" && !!round.arrived?.length, opening = round.turns.find(turn => turn.kind === "user" && !turn.steer);
  const entries: RoundEntry[] = [], current = new Set<string>(), reports = new Map<string, string[]>();
  const children = new Set(round.activity.filter(item => item.verb === "child").map(item => item.call_id));
  round.turns.forEach((turn, index) => {
    if (update && turn === opening) return;
    if (turn.kind === "notice" && turn.report_for && children.has(turn.report_for)) {
      const group = reports.get(turn.report_for) ?? []; group.push(turn.text); reports.set(turn.report_for, group); return;
    }
    const key = "t:" + turn.turn_id;
    entries.push({ key, order: turn.sequence ?? index, turn }); current.add(key);
    if (turn.kind === "assistant") { current.add("copy:" + turn.turn_id); current.add("sources:" + turn.turn_id); }
    if (turn.kind === "user") { current.add("fold:" + key); current.add("receipt:" + turn.turn_id); }
  });
  for (const child of [...node.children] as HTMLElement[]) {
    const key = child.dataset.entry;
    if (((key === "materials" && !round.folder) || key?.startsWith("sources:")) && !round.materials?.length) child.remove();
    if (key && (key.startsWith("t:") || key.startsWith("copy:") || key.startsWith("sources:") || key.startsWith("fold:t:") || key.startsWith("receipt:")) && !current.has(key)) child.remove();
  }
  const activity = assistantChildActivity(round, view?.sdk_subtasks?.children ?? []);
  const choosingFolder = round.awaiting_input.some(question => question.answerable && folderQuestion(question.questions));
  activity.forEach((item, index) => {
    if (choosingFolder && item.verb === "ask" && item.state === "started") return;
    entries.push({ key: "a:" + item.call_id, order: item.sequence ?? (1000 + index), item });
  });
  entries.sort((a, b) => a.order - b.order);
  return { update, opening, entries, reports };
}

/** What the line above the answer cannot say: the wait for a slow reply or a retry, and why a round that ended by itself did. */
function updateRoundStatus(
  node: HTMLElement, round: Round, run: AssistantActivity[], entries: RoundEntry[],
  kit: ReturnType<typeof createSideKit>, put: Put, unsettled: boolean, handBack: () => Promise<void>,
) {
  const status = keyed(node, "data-entry", "status", () => { const row = el("p", "assistant-round-status"), said = el("span"); said.dataset.said = ""; row.append(said); return row; });
  // It ended at a write nobody knew the outcome of, and the person has said: nothing is amiss any more.
  const phase = round.phase === "failed" && round.activity.some(item => item.said_at) ? "stopped" : round.phase, statusText = status.querySelector<HTMLElement>(":scope > [data-said]")!;
  status.dataset.phase = phase; status.dataset.mwState = PHASE_RING[phase] || "idle";
  const ownStop = round.stop_reason && round.stop_reason_code !== "person" ? round.stop_reason : "";
  const active = phase === "running" || phase === "starting" || phase === "compacting";
  const retry = active && round.retry_wait ? round.retry_wait : null;
  // The step that waits is under way, and says only that it looks: why it takes so long is said here.
  const held = active ? surfaceWaitWords(round.surface_wait) : "";
  const waiting = active && !run.some(item => item.state === "started") && entries.at(-1)?.turn?.kind !== "assistant";
  const since = waiting ? run.at(-1)?.at || round.started_at : undefined;
  kit.retries.mark(statusText, retry, since);
  setText(statusText, held ? held : active ? retry || waiting ? kit.retries.line(statusText) : ""
    : round.phase === "failed" ? (round.stop_reason ? globalThis.t.text("workbench.assistant-conversation.did-not-finish-reason", { reason: round.stop_reason }) : globalThis.t.text("workbench.assistant-conversation.turn-did-not-finish"))
    : phase === "stopped" || phase === "cancelled" ? ownStop
    // A step that is in doubt says so itself, with its own check. This is for a round whose record names none.
    : phase === "reconcile-required" && round.stop_reason_code !== "person" && !unsettled ? globalThis.t.text("workbench.assistant-conversation.operation-s-outcome-unconfirmed-check-first")
    : phase === "unknown" ? globalThis.t.text("workbench.assistant-conversation.turn-s-record-cannot-be-read-its-outcome") : "");
  status.hidden = !statusText.textContent;
  // They have what it waits for, and give it back right here.
  let back = status.querySelector<HTMLButtonElement>("[data-assistant-hand-back]");
  if (!(held && round.surface_wait?.for === "person")) back?.remove();
  else if (!back) {
    back = el("button", "mw-btn mw-btn--secondary mw-btn--sm");
    back.type = "button"; back.dataset.assistantHandBack = ""; back.textContent = globalThis.t.text("workbench.side-panel-browser.hand-back-assistant");
    const button = back;
    back.onclick = event => { if (!event.isTrusted || button.disabled) return; button.disabled = true; void handBack().finally(() => { button.disabled = false; }); };
    status.append(back);
  }
  put(status);
}

function createCardRenderer(
  opts: Pick<Options, "host" | "api" | "reload" | "poll" | "render" | "showWorkError" | "connection" | "input" | "thread" | "session">,
  drawn: (node: RecordElement, html: string, handlers: InteractionClientHost, key?: string) => InteractionClient,
  releaseScroll: () => void,
) {
  const { host, api, reload, poll, render, showWorkError, connection, input, thread, session } = opts;
  const renderCard = (node: HTMLElement, work: AssistantWork, card: Card) => {
    node.dataset.status = card.status;
    let approved: ReturnType<InteractionClient["read"]> | null = null;
    const client = drawn(node, card.html, { onAction: async (id, button) => {
      const confirmation = node.querySelector<HTMLElement>("[data-assistant-adoption-confirm]");
      if (id === "run" && confirmation) {
        approved = client.read();
        const rows = confirmation.querySelectorAll<HTMLElement>("[data-ix-summary] dd");
        for (const [index, field] of card.fields.entries()) {
          const choices = approved[field.key] as string[];
          const options = (field.options || []).filter(option => choices.includes(option.value));
          rows[index].textContent = globalThis.format.list.text(options.map(option => option.description && field.key === "adopt" ? option.label + " · " + option.description : option.label))
            || globalThis.t.text("workbench.automation-adoption.review-none");
        }
        (node.firstElementChild as HTMLElement).hidden = true; confirmation.hidden = false;
        confirmation.querySelector<HTMLElement>("[data-ix-preview]")!.focus();
        return;
      }
      if (id === "edit-adoption") {
        approved = null; confirmation!.hidden = true; (node.firstElementChild as HTMLElement).hidden = false;
        node.querySelector<HTMLElement>("[data-ix-action='run']")!.focus();
        return;
      }
      const run = id === "run" || id === "confirm-adoption";
      if (id === "confirm-adoption" && approved) host.records?.cardChoice(work.work_id, card.card_id, card.revision, (approved.adopt as string[]) || []);
      const hadFocus = node.contains(document.activeElement), neighbour = node.nextElementSibling || node.previousElementSibling;
      const lock = (on: boolean) => node.querySelectorAll<HTMLButtonElement>("[data-ix-action]").forEach((one) => { one.disabled = on; });
      lock(true);
      try {
        const next = await api<Card>("/works/" + encodeURIComponent(work.work_id) + "/cards/" + encodeURIComponent(card.card_id) + "/" + (run ? "run" : id), "POST", run ? { revision: card.revision, values: approved || client.read() } : {});
        if (id === "redo") { await reload(); poll(); return; }
        if (session.view && session.view.work.work_id === work.work_id) session.view.cards = session.view.cards.map((one) => one.card_id === next.card_id ? next : one);
        // A card that changed nothing and answered with a place was only the way there.
        if (run && next.status === "done" && next.effect === "read" && next.presentation?.link) { location.assign(next.presentation.link.href); return; }
        if (next.status === "done") window.dispatchEvent(new CustomEvent("molis:assistant-effect", { detail: { work_id: work.work_id, capability_id: next.capability_id } }));
        if (session.curId === work.work_id) { render(); void reload(); }
        const to = hadFocus && session.curId === work.work_id ? (node.isConnected ? node.querySelector<HTMLElement>("[data-ix-action], [data-ix-operation]") : (neighbour && neighbour.isConnected && neighbour.querySelector("button")) || input) : null;
        if (to && thread.contains(to)) { releaseScroll(); to.focus({ preventScroll: true }); to.scrollIntoView({ block: "nearest" }); }
        else to?.focus();
      } catch (error) { showWorkError(work.work_id, error); lock(false); if (hadFocus && button.isConnected) button.focus(); }
    } });
    if (node.querySelector<HTMLElement>("[data-assistant-adoption-confirm]")) host.records?.watchCard(node, work.work_id, card.card_id, card.revision);
    const pending = node.querySelector<HTMLElement>("[data-assistant-connection]");
    if (pending) connection.connectionCard(pending, work, card);
  };
  const pageCard = (card: Card) => Boolean(card.from) || !card.run_id || !(session.view && session.view.rounds.some((round) => round.run_id === card.run_id));
  const placeCard = (parent: HTMLElement, work: AssistantWork, card: Card, put: Put) => {
    const node = keyed(parent, "data-card", card.card_id, () => el("div"));
    renderCard(node, work, card);
    (put || ((one) => parent.append(one)))(node);
  };
  const renderCards = (parent: HTMLElement, work: AssistantWork, cards: Card[], put: Put) => {
    const shown = cards.filter((card) => card.status !== "dismissed");
    [...parent.children as HTMLCollectionOf<HTMLElement>].forEach((child) => { if (child.dataset.card && !shown.some((card) => card.card_id === child.dataset.card)) child.remove(); });
    shown.forEach((card) => placeCard(parent, work, card, put));
  };
  return { pageCard, placeCard, renderCards, renderCard };
}

function renderRoundHeader(
  node: HTMLElement, round: Round, view: View | null,
  opts: Pick<Options, "when" | "getWork" | "readText">,
  pending: ReturnType<typeof pendingMessages>,
  attachmentChip: (material: AssistantMaterial, round: Round) => HTMLElement, sayUse: (place: HTMLElement, material: AssistantMaterial) => void,
  update: boolean, opening: Round["turns"][number] | undefined, put: Put,
) {
  const { when, getWork, readText } = opts;
  if (update) { node.setAttribute("aria-label", round.text); node.setAttribute("aria-description", when(round.started_at)); }
  else if (view && view.rounds.indexOf(round) > 0) { const stamp = keyed(node, "data-entry", "time", () => el("p", "assistant-round-time")); setText(stamp, when(round.started_at)); put(stamp); }
  if (round.executor === "plugin") { const tag = keyed(node, "data-entry", "executor", () => el("p", "assistant-round-executor")); const carrier = getWork(); setText(tag, carrier && carrier.executor.kind === "plugin" ? globalThis.t.text("workbench.assistant-conversation.carried-name", { name: carrier.executor.title }) : globalThis.t.text("workbench.assistant-conversation.carried-executor-plugin")); put(tag); }
  // The Assistant answers for its own conversation whichever role it follows; a part is that role's.
  else if (round.character && getWork()?.delegated_by) { const tag = keyed(node, "data-entry", "executor", () => el("p", "assistant-round-executor")); setText(tag, globalThis.t.text("workbench.assistant-conversation.carried-named", { title: round.character.title })); put(tag); }
  let carried: HTMLElement | null = null, sourcesChanged = false;
  // The default folder goes without saying, except where the conversation was in another one before.
  const chosen = round.folder?.default && !round.folder.before ? undefined : round.folder;
  if (chosen || round.materials?.length) {
    carried = keyed(node, "data-entry", "materials", () => el("div", "assistant-attachments"));
    const shown = (round.materials ?? []).filter(material => !material.terminal);
    const signature = JSON.stringify([chosen, round.materials?.map(material => [material.material_id, material.title, material.draft, material.citation, material.object?.version, material.expired])]);
    if (carried.dataset.signature !== signature) {
      sourcesChanged = carried.hasAttribute("data-signature"); carried.dataset.signature = signature;
      carried.setAttribute("aria-label", readText("workbench.assistant-source.attached"));
      carried.replaceChildren(...shown.map(material => attachmentChip(material, round)));
      if (chosen) carried.prepend(folderReceipt(chosen, readText));
    }
    // What became of each comes as the round ends, while the person may be reading one of them: it is said on the thing itself.
    const places = [...carried.children].slice(chosen ? 1 : 0) as HTMLElement[];
    shown.forEach((material, index) => sayUse(places[index]!, material));
  }
  if (update || !round.text) { if (carried) { put(carried); carried = null; } }
  else if (!round.turns.some(turn => turn.kind === "user")) {
    const own = keyed(node, "data-entry", "task", () => round.written_by === "host" ? el("div", "assistant-msg assistant-msg--host") : pending.take(round.submission_id) ?? el("div", "assistant-msg assistant-msg--user"));
    setText(own, round.text); put(own);
    if (carried) { put(carried); carried = null; }
  } else {
    const early = node.querySelector<HTMLElement>(':scope > [data-entry="task"]');
    if (early && opening) early.dataset.entry = "t:" + opening.turn_id; else early?.remove();
  }
  return { carried, sourcesChanged };
}

function createAttachmentChips(
  kit: ReturnType<typeof createSideKit>, readText: ReadText,
  sources: ReturnType<typeof answerSources>, openGiven: (material: AssistantMaterial, trigger: HTMLElement) => void,
  readAgain: (material: AssistantMaterial, title: string) => void, canAsk: () => boolean,
) {
  const materialGlyph = (material: Pick<AssistantMaterial, "kind" | "title" | "object">) => material.kind === "image" ? "image" : material.kind === "method" ? "zap" : material.kind === "selection" || material.kind === "text" ? "text"
    : material.object ? kit.objectGlyph({ subject: { kind: material.object.kind } }) : FILE_GLYPH.find(([pattern]) => pattern.test(material.title))?.[1] ?? "file";
  const materialTitle = createMaterialTitle(readText);
  const attachmentChip = (material: AssistantMaterial, round: Round) => {
    const title = materialTitle(material);
    const icon = materialGlyph(material), named = material.object;
    const readable = !material.expired && material.kind !== "method" && (!named || !!material.citation);
    const chip = el(readable || named ? "button" : "span", "assistant-attachment" + (material.draft ? " is-draft" : ""));
    if (readable || named) (chip as HTMLButtonElement).type = "button";
    if (readable) sources.bind(chip, round, round.materials.indexOf(material));
    else if (named) { chip.addEventListener("click", () => openGiven(material, chip)); chip.setAttribute("aria-label", globalThis.t.text("workbench.assistant-reading.look-named", { title })); }
    const name = material.draft ? globalThis.t.text("workbench.assistant-conversation.draft", { title }) : title;
    chip.append(kit.glyph(icon), el("span", "assistant-attachment-name", material.expired ? globalThis.t.text("workbench.assistant-conversation.no-longer-valid", { title: name }) : name));
    const kindLabel = materialKindLabel(material.kind);
    if (kindLabel && !readable) chip.title = kindLabel;
    if (material.expired) { chip.classList.add("is-expired"); chip.title = globalThis.t.text(EXPIRED_IMAGE); }
    if (!mayAsk(material)) return chip;
    const pair = el("span", "assistant-attachment-pair"); pair.append(chip);
    return pair;
  };
  // Only what its owner or the platform can read again goes with a new message; pasted words are the person's to send again.
  const mayAsk = (material: AssistantMaterial) => !material.draft && Boolean(material.reference || material.file_attachment);
  const sayUse = (place: HTMLElement, material: AssistantMaterial) => {
    const title = materialTitle(material), asked = place.querySelector(".assistant-attachment-again"), offer = material.use === "unopened" && mayAsk(material) && canAsk();
    if (!offer) asked?.remove();
    else if (!asked) {
      const key = el("button", "assistant-attachment-again mw-btn mw-btn--link mw-btn--sm", readText("workbench.assistant-source.read-this")) as HTMLButtonElement;
      key.type = "button"; key.setAttribute("aria-label", globalThis.t.text("workbench.assistant-source.read-this-named", { title }));
      key.addEventListener("click", () => readAgain(material, title));
      place.append(key);
    }
    const chip = place.classList.contains("assistant-attachment") ? place : place.querySelector<HTMLElement>(".assistant-attachment")!;
    if (chip.dataset.use === material.use) return;
    // A later round may have read it since: what was said of it no longer holds, and nothing is said.
    if (!material.use) {
      chip.querySelector(".assistant-attachment-use")?.remove();
      if (chip.dataset.label) chip.setAttribute("aria-label", chip.dataset.label);
      delete chip.dataset.use;
      return;
    }
    chip.dataset.use = material.use;
    const use = keyed(chip, "data-part", "use", () => el("span", "assistant-attachment-use")), label = chip.dataset.label ??= chip.getAttribute("aria-label") ?? "";
    setText(use, readText(USE_WORDS[material.use]));
    if (label) chip.setAttribute("aria-label", globalThis.t.text("workbench.assistant-source.marker", { name: label, where: use.textContent! }));
  };
  return { materialTitle, materialGlyph, attachmentChip, sayUse };
}

function createReplyBindings(options: Pick<Options, "terminal" | "session" | "host" | "thread" | "kit" | "getWork" | "redoWithSkills">, sources: ReturnType<typeof answerSources>, showObject: (object: Pick<AssistantWorkObject, "subject" | "title" | "open">) => void) {
  const { session, host, thread, kit, getWork, redoWithSkills } = options;
  const { bindMore, growCode, paint: paintCode } = createAssistantCodeGrow(globalThis.t.text, figure => searchableCode(figure as unknown as HTMLElement)) as unknown as {
    bindMore(figure: HTMLElement): void; paint(figure: HTMLElement): void; growCode(kept: Element, next: Element): boolean;
  };
  const copyFrom = (button: HTMLButtonElement, text: () => string) => window.molisCopy?.(button, text, { done: globalThis.t.text("workbench.assistant-conversation.copied"), failed: globalThis.t.text("workbench.assistant-conversation.could-not-copy") }).then((copied) => { if (!copied) host.showToast?.(globalThis.t.text("workbench.assistant-conversation.could-not-copy-select-text-instead")); });
  const bindReviewCode = (root: HTMLElement) => {
    root.querySelectorAll<HTMLElement>(".assistant-code:not([data-bound])").forEach((figure) => {
      figure.dataset.bound = ""; const copy = figure.querySelector<HTMLButtonElement>(".assistant-code-copy")!;
      copy.addEventListener("click", () => copyFrom(copy, () => figure.dataset.code!));
      bindMore(figure); if (figure.dataset.paint) paintCode(figure); else searchableCode(figure);
    });
  };
  // One command only the person can run (a password, a login): put at the prompt of their terminal, where Enter is theirs.
  const bindCommand = (figure: HTMLElement) => {
    if (figure.querySelector("[data-terminal-paste]") || getWork()?.executor.kind !== "assistant") return;
    const paste = el("button", "assistant-code-copy assistant-code-paste", globalThis.t.text("workbench.assistant-terminal.paste")); paste.type = "button"; paste.dataset.terminalPaste = "";
    paste.addEventListener("click", () => { void options.terminal.place(figure.dataset.code!.trim().replace(/^\$ /u, "")); });
    figure.querySelector(".assistant-code-copy")!.before(paste);
  };
  const bindText = (root: HTMLElement) => {
    bindReviewCode(root);
    root.querySelectorAll<HTMLElement>(".assistant-code[data-command]").forEach(bindCommand);
    root.querySelectorAll<HTMLElement>("[data-assistant-object]:not([data-bound])").forEach((button) => {
      button.dataset.bound = ""; const object = session.view!.objects[Number(button.dataset.assistantObject)];
      if (!object) { button.replaceWith(document.createTextNode(globalThis.t.text("workbench.assistant-conversation.quoted", { text: button.textContent }))); return; }
      button.prepend(kit.glyph(kit.objectGlyph(object))); button.addEventListener("click", () => showObject(object));
    });
  };
  thread.addEventListener("click", (event) => {
    const button = (event.target as Element).closest?.<HTMLElement>("[data-skill-pick]"), line = button?.closest<HTMLElement>("[data-skill-round]");
    if (!line || !button) return;
    const box = button.getBoundingClientRect(), index = button.dataset.skillPick;
    document.dispatchEvent(new CustomEvent("molis:skill-pick-open", { cancelable: true, detail: { reply: "assistant:" + line.dataset.skillRound, consumer: "assistant", picks: JSON.parse(line.dataset.skillPicks || "[]"), index: index === "" ? null : Number(index), box: { x: box.left, y: box.top, width: box.width, height: box.height } } }));
  });
  document.addEventListener("molis:skill-redo", (event) => {
    const detail = (event as CustomEvent<{ reply: string; named?: Round["skills"] }>).detail || {}, round = session.view && session.view.rounds.find(one => "assistant:" + one.run_id === detail.reply), work = getWork();
    if (!round || !work) return;
    redoWithSkills(work, round, detail.named || []);
  }, { signal: session.signal });
  const displayed = new WeakMap<HTMLElement, string>();
  let lastBubble: { id: string; node: HTMLElement } | undefined;
  const drawReply = (bubble: HTMLElement, round: Round, turn: Round["turns"][number], live: boolean, stable?: StableReply) => {
    const html = turn.html ?? "", same = displayed.get(bubble) === html;
    const reveal = live && (round.phase === "running" || round.phase === "starting") && turn === round.turns.at(-1);
    lastBubble = { node: bubble, id: turn.turn_id };
    if (bubble.dataset.text === turn.text && same) {
      // A final snapshot often repeats the last delta. Settle its ink without rebinding the reply.
      if (!reveal && bubble.hasAttribute("data-streamed") && bubble.querySelector(".mw-fresh")) window.molisStreamText?.(bubble, html, { grow: growCode });
      return false;
    }
    bubble.dataset.text = turn.text;
    if (window.molisStreamText) window.molisStreamText(bubble, html, { reveal, grow: growCode, stable }); else bubble.innerHTML = html;
    bindText(bubble); if (round.materials.length) sources.markers(bubble, round); displayed.set(bubble, html);
    return true;
  };
  return {
    copyFrom, bindReviewCode, bindText, drawReply,
    clearBubble() { lastBubble = undefined; },
    appendReply(work: AssistantWork, round: Round, stable: StableReply) {
      const last = round.turns.at(-1);
      if (!lastBubble?.node.isConnected || last?.kind !== "assistant" || last.turn_id !== lastBubble.id || lastBubble.node.dataset.replyId !== work.work_id + ":" + round.run_id + ":" + last.turn_id) return false;
      drawReply(lastBubble.node, round, last, work.state === "running", stable); return true;
    },
  };
}

export function createConversation(options: Options) {
  const { paintJump, reaskQuestion, showError, reviews, adoptView, poll, refresh, input, showWorkError, connection, api, readText, host, receipts, thread, kit, session } = options;
  const folds = historyFolds(), pending = pendingMessages(thread, session, readText, kit.spinner);
  const sidePanelHere = () => document.body.hasAttribute("data-side-open");
  const sidePreview = (target: object) => !document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "files", target, focus: false }, cancelable: true }));
  const openOnItsPage = (open: NonNullable<AssistantWorkObject["open"]>, title: string, where: string) => {
    const url = new URL("/projects/" + encodeURIComponent(where) + "/", location.origin);
    url.searchParams.set("openPlugin", open.surface); url.searchParams.set("openItem", open.id);
    // A server refuses an address that is too long, and then nothing opens: the name is what can be left out.
    if (encodeURIComponent(title).length <= ADDRESS_NAME_LIMIT) url.searchParams.set("openTitle", title);
    location.assign(url.pathname + url.search);
  };
  let follow: ReturnType<NonNullable<typeof window.molisFollow>> | undefined;
  const scrollOwner = () => follow ??= window.molisFollow?.(thread, { onChange: paintJump });
  const nearBottom = () => scrollOwner()?.state !== "detached";
  const sources = answerSources(thread, session, host, api, readText, () => scrollOwner()?.release());
  const showObject = (object: Pick<AssistantWorkObject, "subject" | "title" | "open">) => {
    const origin = thread.closest("[data-max], [data-pair-requested]") && sidePanelHere() ? sources.objectOrigin() : undefined;
    if (sidePreview({ subject: object.subject, title: object.title, open: object.open, origin })) return;
    if (object.open && host.openItem) host.openItem(object.open.surface, object.open.id, object.title);
    else if (object.open) openOnItsPage(object.open, object.title, session.view?.work.scope.project_id || "personal");
  };
  const { copyFrom, bindReviewCode, bindText, drawReply, appendReply, clearBubble } = createReplyBindings(options, sources, showObject);
  const { materialTitle, materialGlyph, attachmentChip, sayUse } = createAttachmentChips(kit, readText, sources, ({ object }, trigger) => { if (object) void options.openGiven({ kind: object.kind, id: object.id }, trigger); }, options.readAgain, () => !options.getWork()?.archived);
  const drawn = (node: RecordElement, html: string, handlers: InteractionClientHost, key = html) => {
    if (node.ixKey === key) return node.ix!;
    node.ix?.destroy(); node.innerHTML = html || ""; node.ixKey = key;
    node.ix = host.interaction(node, handlers); node.ixBase = JSON.stringify(node.ix.read());
    return node.ix!;
  };
  const { flushQuestions, saveRound, releaseQuestions, renderQuestion, forgetQuestions } = questionEditors({ session, api, host, readText, drawn, reaskQuestion, showError, adoptView, poll, refresh });
  const removeReview = (card: Element) => {
    if (card.contains(document.activeElement) && input.getClientRects().length && !input.closest<HTMLElement>("[inert]")) input.focus({ preventScroll: true });
    card.remove();
  };
  const reviewText = (work: AssistantWork, asks: string | undefined) => async (review_id: string, at: string) =>
    (await api<{ text: string }>("/works/" + encodeURIComponent(asks ?? work.work_id) + "/reviews/" + encodeURIComponent(review_id) + "/text?at=" + encodeURIComponent(at))).text;
  const mountedReviews = new WeakMap<HTMLElement, ReturnType<typeof reviews.mountWorkReview>>();
  // One a sub-task asks is decided in that sub-task, whose own view comes back: this conversation is read again. What another tool asks is decided here.
  const reviewOwner = (review: Review) => {
    const from = review.delegated_from?.work_id;
    return session.view?.delegated?.some(one => one.work_id === from && inTool(one)) ? undefined : from;
  };
  const renderReview = (card: HTMLElement, work: AssistantWork, review: Review) => {
    let mounted = mountedReviews.get(card);
    const asks = reviewOwner(review);
    if (!mounted) {
      mounted = reviews.mountWorkReview(card, review, { current: () => card.isConnected, decide: async (decision, version, more) => {
        const works = "/works/" + encodeURIComponent(asks ?? work.work_id), next = await api<View>(works + "/reviews/" + encodeURIComponent(review.review_id), "POST", { decision, version, ...more });
        // The same switch as in 信息: undoing it turns it on again.
        if (more.remember === "conversation" && next.ask_each_step === false) window.molisToast?.(globalThis.t.text("workbench.assistant-review.step-no-more-now"), { undo: async () => {
          try { const back = await api<View>(works + "/ask-each-step", "POST", { on: true }); if (!asks) adoptView(work.work_id, back); } catch (error) { showWorkError(work.work_id, error); }
        } });
        return next;
      }, text: reviewText(work, asks),
      refresh: next => { if (asks) void refresh().then(poll); else if (adoptView(work.work_id, next)) poll(); }, error: (error) => showWorkError(work.work_id, error) });
      mountedReviews.set(card, mounted);
    } else mounted.update(review);
  };
  const mountedGroups = new WeakMap<HTMLElement, ReturnType<typeof mountReviewGroup>>();
  const renderReviewGroup = (card: HTMLElement, work: AssistantWork, review: Review) => {
    let mounted = mountedGroups.get(card);
    const asks = reviewOwner(review);
    if (!mounted) mountedGroups.set(card, mounted = mountReviewGroup(card, { readText, bind: root => reviews.bindDrawn(root, () => review.review_id, reviewText(work, asks)),
      answer: async (asked, decision, more) => { await api<View>("/works/" + encodeURIComponent(reviewOwner(asked) ?? work.work_id) + "/reviews/" + encodeURIComponent(asked.review_id), "POST", { decision, version: asked.version, ...more }); },
      settled: failure => { if (failure) showWorkError(work.work_id, failure); if (session.curId === work.work_id) void refresh().then(poll); } }));
    mounted.update(review);
  };
  /** What the person has to decide stands under the line of the round that needs it, with nothing it did not ask for in between. Without a round it stands at the end. */
  const putReviews = (parent: HTMLElement, work: AssistantWork, round: Round | null, put: Put) => {
    const asked = [...(session.view?.reviews ?? []).filter(review => round ? review.run_id === round.run_id : !session.view!.rounds.some(one => one.run_id === review.run_id)),
      ...(round ? [] : session.view?.delegated_reviews ?? [])];
    for (const card of [...parent.children] as HTMLElement[]) if (card.dataset.review && !asked.some(({ review_id }) => review_id === card.dataset.review)) removeReview(card);
    for (const review of asked) {
      const card = keyed(parent, "data-review", review.review_id, () => el("div", "assistant-card assistant-card--review"));
      if (asksForMore(review)) renderReviewGroup(card, work, review); else renderReview(card, work, review);
      put(card);
    }
  };
  const putQuestions = (parent: HTMLElement, work: AssistantWork, asked: Question[], runOf: (question: Question) => string, put: Put) => {
    for (const card of [...parent.children] as HTMLElement[]) if (card.dataset.question && !asked.some(({ pending_id }) => pending_id === card.dataset.question)) { releaseQuestions(card); card.remove(); }
    for (const question of asked) { const card = keyed(parent, "data-question", question.pending_id, () => el("div")); renderQuestion(card, work, runOf(question), question); put(card); }
  };
  /** What the person has to say to what works below this conversation, at its end: it stays where it is whatever this conversation goes on with. */
  const putTools = toolParts({ session, api, host, readText, adoptView, showWorkError, removed: removeReview });
  const putBelow = (parent: HTMLElement, work: AssistantWork | null, put: Put) => { putTools(parent, work, put); putAsked(parent, work, put); };
  const waits = createWaits({ session, api, host, thread, glyph: kit.objectGlyph, reload: options.reload, removed: removeReview, adoptView, showWorkError, showObject, preview: sidePreview });
  const putAsked = (parent: HTMLElement, work: AssistantWork | null, put: Put) => putQuestions(parent, work!, work ? session.view?.delegated_questions ?? [] : [], question => question.delegated_from!.run_id, put);
  const sayOfWrite = async (card: HTMLElement, work: AssistantWork, action: string) => {
    const row = card.querySelector<HTMLElement>(".assistant-card-actions")!, press = (busy: boolean) => { row.ariaBusy = String(busy); for (const one of row.querySelectorAll("button")) one.ariaDisabled = String(busy); };
    if (row.ariaBusy === "true") return;
    press(true);
    try {
      const project = work.scope.project_id;
      await api("", "POST", { review_id: card.dataset.unsettled, action }, (project === PERSONAL_SPACE_PROJECT_ID ? "" : "/projects/" + encodeURIComponent(project)) + "/api/agent/reviews/recovery");
      host.showToast?.(readText(action === "happened" ? "workbench.agent-review.said-happened" : "workbench.agent-review.said-not-happened"));
    } catch (error) { showWorkError(work.work_id, error); }
    // Said here or in another window meanwhile: the conversation tells which.
    if (session.curId === work.work_id) await refresh();
    if (card.isConnected) press(false);
  };
  /** Writes nobody knows the outcome of, each at the end of the conversation whichever round made it: nothing else is written until the person says. */
  const putUnsettled = (work: AssistantWork | null, put: Put) => {
    const writes = work && session.view?.unsettled_writes || [];
    for (const card of [...thread.children] as HTMLElement[]) if (card.dataset.unsettled && !writes.some(write => write.review_id === card.dataset.unsettled)) removeReview(card);
    for (const write of writes) {
      const card = keyed(thread, "data-unsettled", write.review_id, () => {
        const made = el("div", "assistant-card assistant-card--review");
        made.addEventListener("click", event => { const said = event.isTrusted && (event.target as Element).closest<HTMLElement>("[data-write-said]"); if (said) void sayOfWrite(made, work!, said.dataset.writeSaid!); });
        return made;
      });
      if (card.dataset.version !== write.version) { card.dataset.version = write.version; card.innerHTML = write.html; bindReviewCode(card); }
      put(card);
    }
    // Said of an earlier round's: its sentence is up there, and the way on is here, where the card stood.
    const said = work && answeredSince(session), at = said && session.view!.rounds.at(-1)?.run_id !== said.run_id ? said : undefined;
    for (const line of thread.querySelectorAll<HTMLElement>(":scope > [data-word-said]")) if (line.dataset.wordSaid !== at?.step.call_id) line.remove();
    if (at) {
      const line = keyed(thread, "data-word-said", at.step.call_id, () => el("div", "assistant-reading"));
      paintReading(line, renderUnsettled({ state: "settled", happened: at.step.settled === "completed", text: settledWords(at.step.settled as "completed" | "failed", at.step.target), action: goOnAction() })); put(line);
    }
  };
  const { pageCard: ofPage, placeCard, renderCards, renderCard } = createCardRenderer(options, drawn, () => scrollOwner()?.release());
  const workCards = createWorkCards({ session, api, host, readText, renderCard, render: options.render, fold: options.fold, showWorkError, inPartition: options.inPartition, objects: options.objects });
  const pageCard = (card: Card) => !workCards.holds(card) && ofPage(card);
  /** What was kept since the person last spoke, under the latest answer only. */
  const notedOf = (round: Round): string => {
    const view = session.view;
    if (!view) return "";
    const since = notedSince(view.rounds, round.run_id);
    if (since === undefined) return "";
    // Stopped, the person says it differently: what the night added waits for an answer that stands.
    const { scope } = view.work, night = round.phase === "completed" ? options.nightly.under({ kind: "assistant", id: view.work.work_id, project_id: scope.project_id }, since) : [];
    return notedLines([...view.memory_changes ?? [], ...night], since, { project_id: view.work.scope.project_id, title: session.project?.title });
  };
  /** The work item the platform put this conversation in by itself, said under the message that opened it (decision 151). */
  const putInOf = (round: Round): string => {
    const view = session.view;
    if (!view || view.earlier_rounds || view.rounds[0]?.run_id !== round.run_id) return "";
    return (view.undoable ?? []).flatMap(({ undo_id, put_in, state }) => {
      if (!put_in) return [];
      const out = state === "undone", text = globalThis.t.text(out ? "workbench.assistant-conversation.taken-out" : "workbench.assistant-conversation.put-in", { name: put_in.name }), undo = readText("workbench.assistant-island.undo");
      return `<div class="assistant-put-in">${renderNote({ icon: out ? "undo" : "check", text, attrs: { role: "status" } })}${out ? "" : renderButton({ label: undo, variant: "secondary", attrs: { "data-put-in-undo": undo_id, "aria-label": globalThis.t.text("workbench.assistant-conversation.put-in-undo", { name: put_in.name }) } })}</div>`;
    }).join("");
  };
  const relations = createRoundRelations();
  const renderRound = (work: AssistantWork, round: Round, live = false) => {
    const node = keyed(thread, "data-round", round.run_id, () => el("section", "assistant-round")), put = placer(node);
    const { update, opening, entries, reports } = collectRoundEntries(node, round, session.view);
    let { carried, sourcesChanged } = renderRoundHeader(node, round, session.view, options, pending, attachmentChip, sayUse, update, opening, put);
    const run = entries.flatMap(entry => entry.turn ? [] : [entry.item]);
    let terminalPut = false;
    const parts = drawRound(round, run, options.reading(reports));
    const slot = (name: string, markup: string) => {
      if (!markup && ![...node.children].some(child => child.getAttribute("data-entry") === name)) return;
      const box = keyed(node, "data-entry", name, () => el("div", "assistant-reading"));
      paintReading(box, markup); box.hidden = !markup; put(box);
    };
    // The line keeps its place from the first word of the round to its end: right under what the person said, before anything was answered.
    let processPut = false;
    const putProcess = () => { if (processPut) return; processPut = true; slot("put-in", putInOf(round)); slot("process", parts.process); putReviews(node, work, round, put); };
    // Over the reply to the words it came with: those that opened the round, or a message it was given while it ran.
    const putTerminal = (input?: string) => {
      // A message that waited for the next round is shown there; what it brought was kept with the round it was sent to.
      const brought = (one: Round) => one.materials.some(material => material.terminal && material.terminal.input === input), holder = brought(round) ? round : input && session.view?.rounds.find(brought);
      if (!holder) return;
      const box = keyed(node, "data-entry", "terminal" + (input ? ":" + input : ""), () => el("div", "assistant-terminal-notes")); options.terminal.notes(box, holder, round.run_id === session.view?.rounds.at(-1)?.run_id, input); put(box);
    };
    for (const entry of entries) {
      if (!terminalPut && (!entry.turn || entry.turn.kind !== "user")) { terminalPut = true; putTerminal(); waits.arrived(node, work, round.arrived, put); }
      if (entry.turn && (entry.turn.kind === "assistant" || entry.turn.steer)) putProcess();
      if (!entry.turn) continue;
      const turn = entry.turn, kind = turn.kind === "user" ? (round.written_by === "host" && !turn.steer ? "host" : "user") : turn.kind === "assistant" ? "assistant" : "note";
      const bubble = keyed(node, "data-entry", entry.key, () => (kind === "user" ? pending.take(turn.steer ? undefined : round.submission_id, turn.steer?.key) : undefined) ?? el("div", "assistant-msg assistant-msg--" + kind));
      if (kind === "assistant") {
        const replyId = work.work_id + ":" + round.run_id + ":" + turn.turn_id;
        if (bubble.dataset.replyId !== replyId) bubble.dataset.replyId = replyId;
        const reply = JSON.stringify({ plugin_id: "assistant", object: { kind: ASSISTANT_REPLY_KIND, id: replyId, title: work.title } });
        if (bubble.getAttribute("data-assistant-context") !== reply) bubble.setAttribute("data-assistant-context", reply);
      }
      let changed = false;
      if (kind === "assistant") {
        changed = drawReply(bubble, round, turn, live && work.state === "running");
        if (sourcesChanged) sources.markers(bubble, round, true);
        setOriginalReply(bubble, parts.originalReply);
      }
      else if (bubble.dataset.text !== turn.text) { bubble.dataset.text = turn.text; bubble.textContent = turn.text; }
      put(bubble);
      if (kind === "user") {
        const sent = session.justSent;
        if ((sent?.work === work.work_id && (turn.steer ? turn.steer.key === "send." + sent.request : round.run_id === sent.run)) || live) bubble.dataset.fresh = "";
        if (!bubble.hasAttribute("data-fresh")) folds.observe(bubble);
        const more = [...node.children].find((child): child is HTMLElement => child instanceof HTMLElement && child.dataset.entry === "fold:" + entry.key);
        if (more) put(more);
      }
      receipts.line(thread, node, put, turn, round);
      if (kind === "user" && turn.steer) putTerminal(turn.steer.key);
      if (kind === "assistant") {
        const keys = keyed(node, "data-entry", "copy:" + turn.turn_id, () => {
          const row = el("span", "assistant-reply-keys"), btnEl = el("button", "assistant-copy mw-btn mw-btn--ghost mw-btn--sm mw-btn--icon-only");
          btnEl.type = "button"; btnEl.title = globalThis.t.text("common.control.copy"); btnEl.setAttribute("aria-label", btnEl.title); btnEl.append(kit.glyph("copy"));
          btnEl.addEventListener("click", () => copyFrom(btnEl, () => sources.copy(bubble))); row.append(btnEl); return row;
        });
        put(keys);
        if (round.materials.length) { const list = sources.list(bubble, round, "sources:" + turn.turn_id, live && work.state === "running" && turn === round.turns.at(-1), changed || sourcesChanged); if (list) put(list); }
      }
      if ((kind === "user" || kind === "host") && carried) { put(carried); carried = null; }
    }
    if (carried) put(carried); if (!terminalPut) { putTerminal(); waits.arrived(node, work, round.arrived, put); } putProcess(); updateRoundStatus(node, round, run, entries, kit, put, parts.unsettled, async () => {
      const project = work.scope.project_id, wait = round.surface_wait?.surface;
      try { await api("", "POST", { hand_back: wait }, "/projects/" + encodeURIComponent(project) + "/api/agent/surface?" + new URLSearchParams({ session: work.session_id!, run: round.run_id })); }
      catch (error) { showWorkError(work.work_id, error); }
    });
    // What it took of a page for the person, under its reply. Each is read once, when it first shows.
    const taken = takenPictures(node, round.pictures ?? [], ({ picture_id }) => api<{ image: PictureData }>(workApiPath(work.work_id, `/rounds/${encodeURIComponent(round.run_id)}/pictures/${encodeURIComponent(picture_id)}`), "GET", undefined, undefined, session.signal).then(({ image }) => image),
      // The browser beside the page is this project's: a conversation of another one's has its page there.
      undefined, live && work.state === "running" && work.scope.project_id === document.body.dataset.projectId ? () => { document.dispatchEvent(new CustomEvent("molis:side-open", { cancelable: true, detail: { tab: "browser", focus: true } })); } : undefined);
    for (const one of taken) put(one);
    slot("after", parts.after); slot("looks", options.looks.html(round)); relations.draw(node, round, work.scope.project_id === document.body.dataset.projectId, put); slot("memory", notedOf(round));
    const missed = session.view?.rounds.at(-1)?.run_id === round.run_id ? session.view.not_handed : undefined;
    slot("not-handed", missed?.length ? `<p class="assistant-muted">${escapeHtml(globalThis.t.text("workbench.assistant-name.not-handed", { who: globalThis.format.list.text(missed.map(one => one.title)) }))}</p>` : "");
    putQuestions(node, work, round.awaiting_input, () => round.run_id, put);
    renderCards(node, work, (session.view?.cards || []).filter((card) => card.run_id === round.run_id && !workCards.holds(card) && !pageCard(card)), put);
    workCards.render(node, work, round.run_id, put);
    return node;
  };
  const reset = () => {
    if (!session.signal.aborted && session.works.some(work => work.work_id === session.curId)) flushQuestions();
    releaseQuestions(); receipts.release(thread); connection.reset(); sources.reset(); relations.dispose(); clearBubble(); folds.reset(); session.justSent = undefined;
  };
  return { reset, dispose: () => { reset(); pending.clear(); workCards.dispose(); sources.dispose(); scrollOwner()?.dispose(); }, refreshSources: sources.refresh, refreshWorkCards: workCards.refresh, saveRound, forgetQuestions, pending, removeReview, showObject, bindReviewCode, scrollOwner, nearBottom, pageCard, placeCard, appendReply, renderRound, putReviews, putBelow, putUnsettled, waits, openOnItsPage, materialTitle, materialGlyph, materialWhere: (round: Round, index: number) => sources.location(round, index), sidePanelHere, readBack: sources.readBack, EXPIRED_IMAGE, releaseQuestions, drawn, bindText };
}
