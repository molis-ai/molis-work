import { questionEditors } from "./question-editors.js";
import { pendingMessages } from "./pending.js";
import { folderQuestion } from "@molis-ai/molis-work-contracts/services/assistant";
import { folderReceipt } from "./folders.js";
import type { RecordElement } from "./step-row.js";
import type { InteractionClient, InteractionClientHost } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import {
  assistantChildActivity, type AssistantWork, type AssistantWorkObject, type AssistantActivity, type AssistantMaterial,
} from "@molis-ai/molis-work-contracts/services/assistant";
import { ASSISTANT_REPLY_KIND } from "@molis-ai/molis-work-contracts/services/contextual";
import { createAssistantCodeGrow } from "../../scripts/client/assistant-code-grow.js";
import { historyFolds, searchableCode } from "./folds.js";
import { answerSources } from "./sources.js";
import { createMaterialTitle } from "./attachments.js";
import type { createConnection } from "./connection.js";
import type { createReceipts } from "./receipts.js";
import type { createReview } from "./review.js";
import { materialKindLabel } from "./side-context.js";
import type { createSideKit } from "./side-kit.js";
import { el, keyed, placer, setText } from "./stage.js";
import type { ReadText, Host, Session, Question, Round, View, Api, Review, Card, Put } from "./types.js";

interface Options {
  paintJump: (state: "following" | "detached") => void;
  reaskQuestion: (work: AssistantWork, round: Round, question: Question) => Promise<void>;
  showError: (error: unknown) => void;
  reviews: ReturnType<typeof createReview>;
  adoptView: (id: string, view: View) => boolean;
  poll: () => void;
  render: () => void;
  reload: () => Promise<void>;
  input: HTMLTextAreaElement;
  showWorkError: (id: string, error: unknown) => void;
  connection: ReturnType<typeof createConnection>;
  api: Api;
  readText: ReadText;
  redoWithSkills: (work: AssistantWork, round: Round, picks: NonNullable<Round["skills"]>) => void;
  when: (iso: string) => string;
  getWork: () => AssistantWork | null;
  host: Host;
  receipts: ReturnType<typeof createReceipts>;
  thread: HTMLElement;
  kit: ReturnType<typeof createSideKit>;
  session: Session;
}

export function createConversation({
  paintJump, reaskQuestion, showError, reviews, adoptView, poll, render, reload, input, showWorkError, connection,
  api, readText, redoWithSkills, when, getWork, host, receipts, thread, kit, session,
}: Options) {

  /* ─── Showing a thing: the side panel previews it when it is there, otherwise it opens where it lives ─── */
  // The side panel claims the request (preventDefault); unclaimed, the object opens in its own surface as before.
  // The highlighter is shared with the server and describes only the DOM operations it uses.
  const folds = historyFolds();
  const pending = pendingMessages(thread, session, readText, kit.spinner);
  const { bindMore, growCode, paint: paintCode } = createAssistantCodeGrow(globalThis.t.text, figure => searchableCode(figure as unknown as HTMLElement)) as unknown as {
    bindMore(figure: HTMLElement): void; paint(figure: HTMLElement): void;
    growCode(kept: Element, next: Element): boolean;
  };
  const sidePanelHere = () => document.body.hasAttribute("data-side-open");
  const sidePreview = (target: object) => !document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "files", target, focus: false }, cancelable: true }));
  // Where it cannot open in place (the project chooser has no tabs), an item opens on its project's page.
  const openOnItsPage = (open: NonNullable<AssistantWorkObject["open"]>, title: string, where: string) => { const url = new URL("/projects/" + encodeURIComponent(where) + "/", location.origin);
    url.searchParams.set("openPlugin", open.surface); url.searchParams.set("openItem", open.id); url.searchParams.set("openTitle", title); location.assign(url.pathname + url.search); };
  const showObject = (object: Pick<AssistantWorkObject, "subject" | "title" | "open">) => {
    if (sidePreview({ subject: object.subject, title: object.title, open: object.open })) return;
    if (object.open && host.openItem) host.openItem(object.open.surface, object.open.id, object.title); else if (object.open) openOnItsPage(object.open, object.title, (session.view && session.view.work.scope.project_id) || "personal");
  };

  /* The Host draws text and code from raw words; only reading interactions live here. A copy answers on its button through
     the design system's one copy feedback; a refusal also says how to copy by hand. */
  const copyFrom = (button: HTMLButtonElement, text: () => string) => window.molisCopy?.(button, text, { done: globalThis.t.text("workbench.assistant-conversation.copied"), failed: globalThis.t.text("workbench.assistant-conversation.could-not-copy") }).then((copied) => { if (!copied) host.showToast?.(globalThis.t.text("workbench.assistant-conversation.could-not-copy-select-text-instead")); });
  const bindReviewCode = (root: HTMLElement) => {
    root.querySelectorAll<HTMLElement>(".assistant-code:not([data-bound])").forEach((figure) => {
      figure.dataset.bound = ""; const copy = figure.querySelector<HTMLButtonElement>(".assistant-code-copy")!;
      copy.addEventListener("click", () => copyFrom(copy, () => figure.dataset.code!));
      bindMore(figure);
      if (figure.dataset.paint) paintCode(figure);
      else searchableCode(figure);
    });
  };
  const bindText = (root: HTMLElement) => {
    bindReviewCode(root);
    root.querySelectorAll<HTMLElement>("[data-assistant-object]:not([data-bound])").forEach((button) => {
      button.dataset.bound = ""; const object = session.view!.objects[Number(button.dataset.assistantObject)];
      if (!object || !host.openItem) { button.replaceWith(document.createTextNode(globalThis.t.text("workbench.assistant-conversation.quoted", { text: button.textContent }))); return; }
      button.prepend(kit.glyph(kit.objectGlyph(object)));
      button.addEventListener("click", () => showObject(object));
    });
  };

  /* ─── Rendering, updated in place so reading and focus are never disturbed ─ */
  let follow = null; const scrollOwner = () => follow ||= window.molisFollow?.(thread, { onChange: paintJump }), nearBottom = () => scrollOwner()?.state !== "detached";

  /* Questions, action cards and next steps come drawn by the Host (in the person's language); the page binds them with the
     shared client. A node is redrawn only when its key changes, so what the person is typing stays put. */
  const drawn = (node: RecordElement, html: string, handlers: InteractionClientHost, key = html) => {
    if (node.ixKey === key) return node.ix!;
    node.ix?.destroy(); node.innerHTML = html || ""; node.ixKey = key;
    node.ix = host.interaction(node, handlers); node.ixBase = JSON.stringify(node.ix.read());
    return node.ix!;
  };
  const { flushQuestions, saveRound, releaseQuestions, renderQuestion, fillFor, forgetQuestions } = questionEditors({
    session, api, host, readText, drawn, reaskQuestion, showError, adoptView, poll,
  });

  const removeReview = (card: Element) => {
    if (card.contains(document.activeElement) && input.getClientRects().length && !input.closest<HTMLElement>("[inert]")) input.focus({ preventScroll: true });
    card.remove();
  };

  const mountedReviews = new WeakMap<HTMLElement, ReturnType<typeof reviews.mountWorkReview>>();
  const renderReview = (card: HTMLElement, work: AssistantWork, review: Review) => {
    let mounted = mountedReviews.get(card);
    if (!mounted) {
      mounted = reviews.mountWorkReview(card, review, {
        current: () => card.isConnected,
        decide: (decision, version, remember) => api("/works/" + encodeURIComponent(work.work_id) + "/reviews/" + encodeURIComponent(review.review_id), "POST", { decision, version, ...(remember ? { remember } : {}) }),
        refresh: next => { if (adoptView(work.work_id, next)) poll(); }, error: (error) => showWorkError(work.work_id, error),
      });
      mountedReviews.set(card, mounted);
    } else mounted.update(review);
  };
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
      // Keyboard use keeps its place: after the card redraws, focus lands on it rather than the page.
      const hadFocus = node.contains(document.activeElement), neighbour = node.nextElementSibling || node.previousElementSibling;
      const lock = (on: boolean) => node.querySelectorAll<HTMLButtonElement>("[data-ix-action]").forEach((one) => { one.disabled = on; });
      lock(true);
      try {
        // "redo" only asks: the Assistant re-reads and offers a fresh card; nothing runs in this one's place.
        const next = await api<Card>("/works/" + encodeURIComponent(work.work_id) + "/cards/" + encodeURIComponent(card.card_id) + "/" + (run ? "run" : id), "POST", run ? { revision: card.revision, values: approved || client.read() } : {});
        if (id === "redo") { await reload(); poll(); return; }
        if (session.view && session.view.work.work_id === work.work_id) session.view.cards = session.view.cards.map((one) => one.card_id === next.card_id ? next : one);
        if (next.status === "done") window.dispatchEvent(new CustomEvent("molis:assistant-effect", { detail: { work_id: work.work_id, capability_id: next.capability_id } }));
        // The next steps are the Host's: read the work again so a card that ran is no longer offered (FLOW-04).
        if (session.curId === work.work_id) { render(); void reload(); }
        // A card set aside leaves the list: focus moves to the next card, or back to the input when none is left.
        // Staying in the conversation, focus is something to look at: the reread that follows adds the result under it and would
        // pin the end into view, carrying the card's head off the top (BL-033). Let go of following and show it where it is.
        const to = hadFocus && session.curId === work.work_id ? (node.isConnected ? node.querySelector<HTMLElement>("[data-ix-action], [data-ix-operation]") : (neighbour && neighbour.isConnected && neighbour.querySelector("button")) || input) : null;
        if (to && thread.contains(to)) { scrollOwner()?.release(); to.focus({ preventScroll: true }); to.scrollIntoView({ block: "nearest" }); }
        else to?.focus();
      } catch (error) { showWorkError(work.work_id, error); lock(false); if (hadFocus && button.isConnected) button.focus(); }
    } });
    if (node.querySelector<HTMLElement>("[data-assistant-adoption-confirm]")) host.records?.watchCard(node, work.work_id, card.card_id, card.revision);
    const pending = node.querySelector<HTMLElement>("[data-assistant-connection]");
    if (pending) connection.connectionCard(pending, work, card);
  };
  /** A card no round proposed: a page put it in (it names the page in from), or its round is not one of this work's. */
  const pageCard = (card: Card) => Boolean(card.from) || !card.run_id || !(session.view && session.view.rounds.some((round) => round.run_id === card.run_id));
  // Both round cards and page cards use the same Host-drawn view without deleting chronological siblings.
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
  const FILE_GLYPH: [RegExp, string][] = [[/\.(png|jpe?g|gif|webp|heic|svg)$/i, "image"], [/\.(csv|tsv|xlsx?)$/i, "database"], [/\.(md|markdown|txt|log)$/i, "note"],
    [/\.(js|mjs|ts|tsx|py|json|ya?ml|html?|css|sh|go|rs|java|c|cpp|sql)$/i, "code"]];
  const sources = answerSources(thread, session, host, api, readText, () => scrollOwner()?.release());
  const { readBack } = sources;
  const EXPIRED_IMAGE = "workbench.assistant-conversation.image-no-longer-kept-add-again";
  /** One thing a message carried: its kind at a glance, its name; an object opens where it lives. */
  const materialTitle = createMaterialTitle(readText);
  const attachmentChip = (material: AssistantMaterial, round: Round) => {
    const title = materialTitle(material);
    const icon = material.kind === "image" ? "image" : material.kind === "method" || material.kind === "capability" ? "zap" : material.kind === "selection" || material.kind === "text" ? "text"
      : material.object ? kit.objectGlyph({ subject: { kind: material.object.kind } }) : (FILE_GLYPH.find(([pattern]) => pattern.test(material.title)) || [null, "file"])[1];
    const surf = material.source && material.source.surface && material.source.surface !== "page" ? material.source.surface : "";
    const named = material.object && surf ? { subject: { kind: material.object.kind, id: material.object.id }, title: material.object.title || title, open: { surface:surf, id: material.object.id } } : null;
    const readable = !material.expired && material.kind !== "method" && material.kind !== "capability" && (!named || !!material.citation);
    const chip = el(readable || named ? "button" : "span", "assistant-attachment" + (material.draft ? " is-draft" : ""));
    if (readable || named) (chip as HTMLButtonElement).type = "button";
    if (readable) sources.bind(chip, round, round.materials.indexOf(material));
    else if (named) {
      chip.addEventListener("click", () => showObject(named));
      chip.setAttribute("aria-label", globalThis.t.text("workbench.assistant-conversation.open-named", { title }));
    }
    const name = material.draft ? globalThis.t.text("workbench.assistant-conversation.draft", { title }) : title;
    chip.append(kit.glyph(icon), el("span", "assistant-attachment-name", material.expired ? globalThis.t.text("workbench.assistant-conversation.no-longer-valid", { title: name }) : name));
    const kindLabel = materialKindLabel(material.kind);
    if (kindLabel && !readable) chip.title = kindLabel;
    if (material.expired) { chip.classList.add("is-expired"); chip.title = globalThis.t.text(EXPIRED_IMAGE); }
    return chip;
  };
  // A press on a Skill of a round's line asks the shell's 「依据」 panel; its answer runs the same words again with the chosen Skills.
  thread.addEventListener("click", (event) => {
    const button = (event.target as Element).closest?.<HTMLElement>("[data-skill-pick]"), line = button?.closest<HTMLElement>("[data-skill-round]");
    if (!line || !button) return;
    const box = button.getBoundingClientRect(), index = button.dataset.skillPick;
    document.dispatchEvent(new CustomEvent("molis:skill-pick-open", { cancelable: true, detail: { reply: "assistant:" + line.dataset.skillRound, consumer: "assistant",
      picks: JSON.parse(line.dataset.skillPicks || "[]"), index: index === "" ? null : Number(index), box: { x: box.left, y: box.top, width: box.width, height: box.height } } }));
  });
  document.addEventListener("molis:skill-redo", (event) => {
    const detail = (event as CustomEvent<{ reply: string; named?: Round["skills"] }>).detail || {}, round = session.view && session.view.rounds.find(one => "assistant:" + one.run_id === detail.reply), work = getWork();
    if (!round || !work) return;
    redoWithSkills(work, round, detail.named || []);
  }, { signal: session.signal });
  const displayed = new WeakMap<HTMLElement, string>();
  let lastBubble: { id: string; node: HTMLElement } | undefined;
  const drawReply = (bubble: HTMLElement, round: Round, turn: Round["turns"][number], live: boolean, stable?: import("./types.js").StableReply) => {
    const html = turn.html ?? "";
    const same = displayed.get(bubble) === html;
    lastBubble = { node: bubble, id: turn.turn_id };
    if (bubble.dataset.text === turn.text && same) return false;
    bubble.dataset.text = turn.text;
    if (window.molisStreamText) window.molisStreamText(bubble, html, { reveal: live && !document.hidden, grow: growCode, stable });
    else bubble.innerHTML = html;
    bindText(bubble);
    if (round.materials.length) sources.markers(bubble, round);
    displayed.set(bubble, html);
    return true;
  };
  const appendReply = (work: AssistantWork, round: Round, stable: import("./types.js").StableReply) => {
    const last = round.turns.at(-1);
    if (!lastBubble?.node.isConnected || last?.kind !== "assistant" || last.turn_id !== lastBubble.id ||
        lastBubble.node.dataset.replyId !== work.work_id + ":" + round.run_id + ":" + last.turn_id) return false;
    drawReply(lastBubble.node, round, last, true, stable);
    return true;
  };
  const renderRound = (work: AssistantWork, round: Round, live = false) => {
    const node = keyed(thread, "data-round", round.run_id, () => el("section", "assistant-round"));
    const put = placer(node);
    const update = round.trigger === "subtask-update";
    const opening = round.turns.find(turn => turn.kind === "user" && !turn.steer);
    // Automatic updates belong to the same sitting. Keep their time and
    // origin on the section without inserting a new date and a Host bubble.
    if (update) {
      node.setAttribute("aria-label", round.text);
      node.setAttribute("aria-description", when(round.started_at));
    } else if (session.view && session.view.rounds.indexOf(round) > 0) {
      const stamp = keyed(node, "data-entry", "time", () => el("p", "assistant-round-time"));
      setText(stamp, when(round.started_at));
      put(stamp);
    }
    const entries: ({ key: string; order: number } & ({ turn: Round["turns"][number] } | { turn?: undefined; item: AssistantActivity }))[] = [];
    const current = new Set<string>();
    const reports = new Map<string, string[]>();
    const children = new Set(round.activity.filter(item => item.verb === "child").map(item => item.call_id));
    round.turns.forEach((turn, index) => {
      if (update && turn === opening) return;
      // Keep the verified report intact with its original activity. Reports arriving in another run stand on their own.
      if (turn.kind === "notice" && turn.report_for && children.has(turn.report_for)) {
        const group = reports.get(turn.report_for) ?? [];
        group.push(turn.text);
        reports.set(turn.report_for, group);
        return;
      }
      const key = "t:" + turn.turn_id;
      entries.push({ key, order: turn.sequence ?? index, turn });
      current.add(key);
      if (turn.kind === "assistant") { current.add("copy:" + turn.turn_id); current.add("sources:" + turn.turn_id); }
      if (turn.kind === "user") { current.add("fold:" + key); current.add("receipt:" + turn.turn_id); }
    });
    // A corrected tail or reauthorised snapshot can be shorter. Retire the
    // matching controls as well, before placing the retained nodes in order.
    for (const child of [...node.children] as HTMLElement[]) {
      const key = child.dataset.entry;
      if (((key === "materials" && !round.folder) || key?.startsWith("sources:")) && !round.materials?.length) child.remove();
      if (key && (key.startsWith("t:") || key.startsWith("copy:") || key.startsWith("sources:") || key.startsWith("fold:t:") || key.startsWith("receipt:")) && !current.has(key)) child.remove();
    }
    const stepsShown = Boolean(round.steps && round.steps.length);
    const activity = assistantChildActivity(round, session.view?.sdk_subtasks?.children ?? []);
    const choosingFolder = round.awaiting_input.some(question => question.answerable && folderQuestion(question.questions));
    activity.forEach((item, index) => {
      if (stepsShown && item.verb === "todo" || choosingFolder && item.verb === "ask" && item.state === "started") return;
      entries.push({ key: "a:" + item.call_id, order: item.sequence ?? (1000 + index), item });
    });
    entries.sort((a, b) => a.order - b.order);
    // Which Agent ran this round, when the work changed hands.
    if (round.executor === "plugin") { const tag = keyed(node, "data-entry", "executor", () => el("p", "assistant-round-executor")); const carrier = getWork(); setText(tag, carrier && carrier.executor.kind === "plugin" ? globalThis.t.text("workbench.assistant-conversation.carried-name", { name: carrier.executor.title }) : globalThis.t.text("workbench.assistant-conversation.carried-executor-plugin")); put(tag); }
    else if (round.character) { const tag = keyed(node, "data-entry", "executor", () => el("p", "assistant-round-executor")); setText(tag, globalThis.t.text("workbench.assistant-conversation.carried-named", { title: round.character.title })); put(tag); }
    // What this round carried reads as a line under the person's own message; the side pane keeps the full list.
    let carried: HTMLElement | null = null, sourcesChanged = false;
    if (round.folder || round.materials?.length) {
      carried = keyed(node, "data-entry", "materials", () => el("div", "assistant-attachments"));
      const compositionHere = host.positions && work.scope.project_id === session.project?.id;
      const shown = (round.materials ?? []).filter(material => !material.object || !compositionHere);
      const signature = JSON.stringify([round.folder, compositionHere, round.materials?.map(material => [material.material_id, material.title, material.draft, material.citation, material.object?.version, material.expired])]);
      if (carried.dataset.signature !== signature) {
        sourcesChanged = carried.hasAttribute("data-signature");
        carried.dataset.signature = signature;
        carried.setAttribute("aria-label", readText("workbench.assistant-source.attached"));
        carried.replaceChildren(...shown.map(material => attachmentChip(material, round)));
        if (round.folder) carried.prepend(folderReceipt(round.folder, readText));
      }
    }
    if (update || !round.text) {
      if (carried) { put(carried); carried = null; }
    } else if (!round.turns.some(turn => turn.kind === "user")) {
      const own = keyed(node, "data-entry", "task", () => round.written_by === "host" ? el("div", "assistant-msg assistant-msg--host")
        : pending.take(round.submission_id) ?? el("div", "assistant-msg assistant-msg--user"));
      setText(own, round.text);
      put(own);
      if (carried) { put(carried); carried = null; }
    } else {
      const early = node.querySelector<HTMLElement>(':scope > [data-entry="task"]');
      if (early && opening) early.dataset.entry = "t:" + opening.turn_id;
      else early?.remove();
    }
    // Keep the first step's position while explanations and answers stay in
    // their original order. Superseding a call updates its row in place.
    const run = entries.flatMap(entry => entry.turn ? [] : [entry.item]);
    let process: ReturnType<typeof kit.proc.place> | undefined, skillsPut = false;
    if (run.length || !round.skills_html) node.querySelector(':scope > [data-entry="skills"]')?.remove();
    for (const entry of entries) {
      if (entry.turn) {
        const turn = entry.turn;
        // A supplement is the person's, even in a round the Host started.
        const kind = turn.kind === "user" ? (round.written_by === "host" && !turn.steer ? "host" : "user") : turn.kind === "assistant" ? "assistant" : "note";
        const bubble = keyed(node, "data-entry", entry.key, () =>
          (kind === "user" ? pending.take(turn.steer ? undefined : round.submission_id, turn.steer?.key) : undefined)
          ?? el("div", "assistant-msg assistant-msg--" + kind));
        // A reply is the Assistant's own object: what the person selects in it is in hand, named by the work it belongs to.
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
        } else if (bubble.dataset.text !== turn.text) { bubble.dataset.text = turn.text; bubble.textContent = turn.text; }
        put(bubble); receipts.line(thread, node, put, turn, round, work.executor.kind);
        // The Skills this round used, one line under its first reply (SKL-11; POLISH-19: none used, no line); drawn by the Host, opened by the shell's panel.
        if (kind === "assistant" && !run.length && round.skills_html && !skillsPut) {
          skillsPut = true;
          const line = keyed(node, "data-entry", "skills", () => el("div", "assistant-round-skills"));
          if (line.dataset.html !== round.skills_html) { line.dataset.html = round.skills_html; line.innerHTML = round.skills_html; }
          put(line);
        }
        if (kind === "assistant") {
          if (round.materials.length) {
            const list = sources.list(bubble, round, "sources:" + turn.turn_id, live && work.state === "running" && turn === round.turns.at(-1), changed || sourcesChanged);
            if (list) put(list);
          }
          // Copy, and 「…」: a reply that fell short can be kept as a question of the person's own (63-2b), 设置 › 评测 opening on what the round had.
          const keys = keyed(node, "data-entry", "copy:" + turn.turn_id, () => {
            const row = el("span", "assistant-reply-keys");
            const btnEl = el("button", "assistant-copy mw-btn mw-btn--ghost mw-btn--sm mw-btn--icon-only");
            btnEl.type = "button";
            btnEl.title = globalThis.t.text("common.control.copy");
            btnEl.setAttribute("aria-label", btnEl.title);
            btnEl.append(kit.glyph("copy"));
            btnEl.addEventListener("click", () => copyFrom(btnEl, () => sources.copy(bubble)));
            row.append(btnEl, replyMore(work.scope.project_id, work.work_id, round.run_id, kit.glyph("more")));
            return row;
          });
          put(keys);
        }
        if (kind === "user") {
          const sent = session.justSent;
          const fresh = sent?.work === work.work_id && (turn.steer ? turn.steer.key === "send." + sent.request : round.run_id === sent.run);
          if (fresh || live) bubble.dataset.fresh = "";
          if (!bubble.hasAttribute("data-fresh")) folds.observe(bubble);
          const more = bubble.nextElementSibling;
          if (more instanceof HTMLElement && more.dataset.entry === "fold:" + entry.key) put(more);
        }
        if ((kind === "user" || kind === "host") && carried) { put(carried); carried = null; }
      } else if (!process) {
        process = kit.proc.place(node, run, put, "work", round.phase, round.skills_html, reports);
        // The pending card is the whole interaction. Keep the original step
        // for the receipt, and keep a group with any other activity visible.
        process.box.hidden = run.length === 1 && entry.item.verb === "ask" && entry.item.state === "started"
          && round.phase === "awaiting-input" && !!round.awaiting_input.length && !round.skills_html;
      }
    }
    kit.proc.sweep(node);
    if (carried) put(carried);
    kit.proc.memory(node, round.memories_used, put);
    const status = keyed(node, "data-entry", "status", () => {
      const row = el("p", "assistant-round-status");
      row.append(el("span"));
      return row;
    });
    const phase = round.phase, statusText = status.lastElementChild as HTMLElement;
    status.dataset.phase = phase; status.dataset.mwState = ({starting:'starting',running:'running',compacting:'running',failed:'failed',stopped:'stopped',cancelled:'cancelled',paused:'paused','reconcile-required':'verify',unknown:'verify' } as Record<string, string>)[phase] || 'idle';
    const ownStop = round.stop_reason && round.stop_reason_code !== "person" ? round.stop_reason : "";
    const active = phase === "running" || phase === "starting" || phase === "compacting";
    const retry = active && round.retry_wait ? round.retry_wait : null;
    const activeStep = run.some(item => item.state === "started");
    const waiting = active && !activeStep && entries.at(-1)?.turn?.kind !== "assistant";
    const since = waiting ? run.at(-1)?.at || round.started_at : undefined;
    const label = globalThis.t.text("workbench.assistant-conversation.working");
    const clock = process?.time ?? statusText;
    if (process) kit.retries.mark(statusText, null);
    kit.retries.mark(clock, retry, since, process ? "" : label);
    if (process) setText(clock, retry || waiting ? kit.retries.line(clock) : "");
    setText(statusText, active ? process || (!waiting && !retry) ? "" : kit.retries.line(statusText)
      : phase === "failed" ? (round.stop_reason ? globalThis.t.text("workbench.assistant-conversation.did-not-finish-reason", { reason: round.stop_reason }) : globalThis.t.text("workbench.assistant-conversation.turn-did-not-finish"))
      : phase === "stopped" || phase === "cancelled" ? (ownStop || globalThis.t.text("workbench.assistant-conversation.turn-was-stopped-anything-already-done-not-undone"))
      : phase === "paused" ? globalThis.t.text("workbench.assistant-conversation.paused-click-continue-go")
      : phase === "reconcile-required" ? globalThis.t.text("workbench.assistant-conversation.operation-s-outcome-unconfirmed-check-first")
      : phase === "unknown" ? globalThis.t.text("workbench.assistant-conversation.turn-s-record-cannot-be-read-its-outcome") : "");
    status.hidden = !statusText.textContent;
    put(status);
    const pendingQuestions = round.awaiting_input || [];
    [...node.children as HTMLCollectionOf<HTMLElement>].forEach((card) => { if (card.dataset.question && !pendingQuestions.some((q) => q.pending_id === card.dataset.question)) { releaseQuestions(card); card.remove(); } });
    pendingQuestions.forEach((question) => {
      const card = keyed(node, "data-question", question.pending_id, () => el("div"));
      renderQuestion(card, work, round, question);
      put(card);
    });
    renderCards(node, work, ((session.view && session.view.cards) || []).filter((card) => card.run_id === round.run_id && !pageCard(card)), put);
    return node;
  };

  const reset = () => {
    if (!session.signal.aborted && session.works.some(work => work.work_id === session.curId)) flushQuestions();
    releaseQuestions();
    receipts.release(thread); connection.reset(); sources.reset(); lastBubble = undefined; folds.reset(); session.justSent = undefined;
  };
  const dispose = () => { reset(); pending.clear(); sources.dispose(); scrollOwner()?.dispose(); };
  return { reset, dispose, refreshSources: sources.refresh, saveRound, forgetQuestions, pending, removeReview, showObject, bindReviewCode, scrollOwner, nearBottom, pageCard, placeCard, appendReply, renderRound, renderReview, openOnItsPage, materialTitle, sidePanelHere, readBack, EXPIRED_IMAGE, fillFor, releaseQuestions, drawn, bindText };
}

/** The 「…」 under a reply, with 「存成一道题」 in it. Opening it goes to 设置 › 评测 on this reply, in the workbench's settings where it can. */
function replyMore(projectId: string, workId: string, runId: string, glyph: Element): HTMLElement {
  const wrap = document.createElement("span"), key = document.createElement("button"), menu = document.createElement("div");
  wrap.className = "assistant-reply-more";
  key.type = "button"; key.className = "assistant-copy mw-btn mw-btn--ghost mw-btn--sm mw-btn--icon-only"; key.setAttribute("aria-haspopup", "menu"); key.setAttribute("aria-expanded", "false");
  key.title = globalThis.t.text("workbench.assistant-dock.more"); key.setAttribute("aria-label", key.title); key.append(glyph);
  menu.className = "assistant-reply-menu"; menu.setAttribute("role", "menu"); menu.hidden = true;
  const item = document.createElement("button");
  item.type = "button"; item.setAttribute("role", "menuitem"); item.textContent = globalThis.t.text("workbench.settings-evaluation.save-as-question");
  menu.append(item);
  // A press anywhere else closes it; the page listens only while it is open.
  const outside = (event: Event) => { if (!wrap.contains(event.target as Node)) set(false); };
  const set = (open: boolean) => {
    menu.hidden = !open; key.setAttribute("aria-expanded", String(open));
    if (open) { document.addEventListener("pointerdown", outside, true); item.focus(); } else document.removeEventListener("pointerdown", outside, true);
  };
  key.addEventListener("click", () => set(menu.hidden));
  menu.addEventListener("keydown", (event) => { if (event.key === "Escape") { event.preventDefault(); set(false); key.focus(); } });
  item.addEventListener("click", () => {
    set(false);
    const href = new URL("/settings/evaluation?draft=" + encodeURIComponent([projectId, workId, runId].join(":")), location.origin).href;
    if (document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { detail: { href }, cancelable: true }))) location.assign(href);
  });
  wrap.append(key, menu);
  return wrap;
}
