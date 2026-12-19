import { ACTION_RECOVERY_SETTINGS } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantWork, AssistantRecovery } from "@molis-ai/molis-work-contracts/services/assistant";
import type { createConversation } from "./conversation.js";
import type { createHead } from "./head.js";
import type { createInfo } from "./info.js";
import { inputRound, type createReceipts } from "./receipts.js";
import type { createSideKit } from "./side-kit.js";
import type { createSidePath } from "./side-path.js";
import { el, keyed, placer } from "./stage.js";
import { withdrawnCard } from "./handoff.js";
import type { createSummary } from "./summary.js";
import type { ReadText, Host, Session, Round, StableReply, View, Api, PositionList, Put, Problem } from "./types.js";

export const problemOf = (error: unknown) => {
  const next = error as Problem;
  if (!next || typeof next !== "object") return next;
  const data = next.body?.details, recovery = next.recovery ?? next.body?.recovery;
  return data?.action || linkedRecovery(recovery) ? { ...next, name: next.name, message: next.message, action: next.action ?? data?.action, recovery } : next;
};

/** Shapes a server-localized work view problem (`{ message, action?, recovery? }`) so `molisWorkRequest.show` renders its message. */
export const viewProblem = (problem: NonNullable<View["problem"]>): Problem =>
  Object.assign(new Error(problem.message), problem);

/** A failure whose fix is elsewhere (`ACTION_RECOVERY_SETTINGS`): the model settings, or the service connections. */
export const linkedRecovery = (recovery: unknown): recovery is keyof typeof ACTION_RECOVERY_SETTINGS => recovery === "open_model_settings" || recovery === "reconnect";

/**
 * What the island adds below a failure: the step its details name, as words. The failure's own recovery (a settings link, a retry) is
 * the shared failure view's (`molisWorkRequest.show`), drawn once with the failure's words and diagnostic ID.
 */
export function problemAction(box: HTMLElement, shown: Pick<Problem, "action">) {
  if (shown.action) box.append(el("p", "assistant-muted", shown.action));
}

interface Options {
  panel: HTMLElement;
  host: Host;
  island: HTMLElement;
  pathPanel: ReturnType<typeof createSidePath>;
  surroundings: { paint(work: AssistantWork | null): void };
  sideContext: { paint(): void };
  results: ReturnType<typeof createSummary>;
  usagePane: { paint(work: AssistantWork | null): void };
  announceEffects: (work: AssistantWork, rounds: Round[]) => void;
  empty: HTMLElement | null;
  showError: (error: unknown) => void;
  eventHint: HTMLElement | null;
  receipts: ReturnType<typeof createReceipts>;
  kit: ReturnType<typeof createSideKit>;
  api: Api;
  adoptView: (id: string, view: View) => boolean;
  showWorkError: (id: string, error: unknown) => void;
  readText: ReadText;
  paintAim: (sync?: boolean) => void;
  paintList: () => void;
  info: ReturnType<typeof createInfo>;
  handoff: ReturnType<typeof import("./handoff.js").createHandoff>;
  conversation: ReturnType<typeof createConversation>;
  thread: HTMLElement;
  session: Session;
  heading: ReturnType<typeof createHead>;
  reading: ReturnType<typeof import("./reading.js").readingPlaces>;
  setPanel: (open: boolean) => void;
}

export function createRender({
  panel, host, island, pathPanel, surroundings, sideContext, results, usagePane, announceEffects, empty,
  showError, eventHint, receipts, kit, api, adoptView, showWorkError, readText, setPanel, paintAim, paintList,
  info, conversation, thread, session, heading, reading, handoff,
}: Options) {
  const recoveryList = (rounds: AssistantRecovery["rounds"]) => {
    const OUTCOMES = { completed: "workbench.assistant-island.happened", failed: "workbench.assistant-island.failed-did-not-happen", "not-dispatched": "workbench.assistant-island.not-executed", unknown: "workbench.assistant-island.outcome-unknown-check-where-would-have-happened" };
    const list = el("ul", "assistant-recovery");
    rounds.forEach((round) => {
      round.operations.forEach((op) => { const item = el("li", "", op.summary + " — " + readText(OUTCOMES[op.outcome] ? OUTCOMES[op.outcome] : "common.text.unavailable")); item.dataset.state = op.outcome; list.append(item); });
      if (!round.operations.length) list.append(el("li", "", readText("workbench.assistant-island.turn-recorded-no-operations")));
      round.blockers.forEach((why) => list.append(el("li", "assistant-muted", why)));
    });
    return list;
  };
  // Recovery records belong to the original run, never to a step guessed
  // from a similar title. Inspect only, with no write or implied retry.
  thread.addEventListener("click", async event => {
    const button = event.target instanceof Element && event.target.closest<HTMLButtonElement>("[data-check-step]");
    const work = session.curId;
    if (!button || !work || button.ariaDisabled === "true") return;
    const run = button.closest<HTMLElement>("[data-round]")?.dataset.round;
    const result = button.nextElementSibling as HTMLElement;
    const { signal } = pages;
    button.ariaDisabled = "true";
    try {
      const report = await api<AssistantRecovery>("/works/" + encodeURIComponent(work) + "/recovery", "GET", undefined, undefined, signal);
      if (signal.aborted || session.curId !== work || !button.isConnected) return;
      const own = report.rounds.filter(round => round.run_id === run);
      result.replaceChildren(own.length ? recoveryList(own) : readText("workbench.assistant-process.no-receipt"));
    } catch (error) {
      if (!signal.aborted && session.curId === work && button.isConnected) molisWorkRequest.show(result, error, readText("workbench.assistant-process.cannot-check"));
    } finally { button.ariaDisabled = null; }
  }, { signal: session.signal });
  const objectSurface = el("div", "assistant-conversation-objects"); objectSurface.dataset.assistantObjectSurface = "";
  let surfaceWork: string | null = null, conversationObjects: PositionList | null = null, conversationRevision = "";
  const conversationSurface = (work: AssistantWork | null, rounds: Round[], put: Put) => {
    const id = host.positions && work && work.scope.project_id === session.project?.id ? work.work_id : null;
    if (id !== surfaceWork) {
      conversationObjects?.destroy(); conversationObjects = null; surfaceWork = id; conversationRevision = "";
      if (id) {
        const path = "/api/assistant/works/" + encodeURIComponent(id) + "/surfaces";
        conversationObjects = host.positions!.mount(objectSurface, (body, signal) => host.positionRead!(path, body, signal), { source: () => ({}) });
      }
    }
    if (!conversationObjects) { objectSurface.remove(); return; }
    const signature = JSON.stringify([(session.view!.objects || []).map(object => [object.subject, object.relation, object.current_revision]),
      rounds.map(round => [round.run_id, (round.materials || []).filter(material => material.object).map(material => material.material_id)])]);
    put(objectSurface);
    if (signature !== conversationRevision) { conversationRevision = signature; void conversationObjects.update(); }
    else void conversationObjects.update(false);
  };
  // A reply that came while the conversation was closed is said once, by a dot on the key that opens it (§4「底栏第十三版」第 3 条).
  // (`work` is the work in front once its conversation is read: what it already held when first read is not news — unless
  // the person's own Send made that work, `askedIn`: its answer may be there by the first read, and it is the news.)
  let lastReply: { work: string | null; reply: string } = { work: null, reply: "" };
  const heardReply = (work: AssistantWork | null) => {
    const replies = thread.querySelectorAll<HTMLElement>(":scope > [data-round] > .assistant-msg--assistant[data-reply-id]"), last = replies[replies.length - 1];
    const reply = last && String(last.dataset.text || "").trim() ? last.dataset.replyId! : "", at = work ? work.work_id : null;
    if (at !== lastReply.work) { const asked = Boolean(at) && session.askedIn === at; lastReply = { work: at, reply: asked ? "" : reply }; if (!asked) { if (at) session.askedIn = null; return; } }
    if (reply && reply !== lastReply.reply) { lastReply.reply = reply; session.askedIn = null; if (panel && panel.hidden) host.lineConversation?.({ unread: true }); }
  };
  let shownRound: Round | undefined;
  let pages = new AbortController(), readingEarlier: Promise<void> | undefined;
  const resetPages = () => {
    pages.abort();
    pages = new AbortController();
    readingEarlier = undefined;
    for (const button of thread.querySelectorAll<HTMLButtonElement>("[data-earlier-rounds], [data-more-objects]")) button.disabled = false;
  };
  const render = () => {
    const work = session.view && session.view!.work.work_id === session.curId ? session.view!.work : null;
    if (work) {
      const index = session.works.findIndex((row) => row.work_id === work.work_id);
      if (index >= 0) session.works[index] = Object.assign({}, session.works[index], work, { draft: session.works[index].draft, draft_revision: session.works[index].draft_revision });
      else session.works.unshift(work);
    }
    const memoryButton = island.querySelector<HTMLAnchorElement>("[data-assistant-memory]");
    if (memoryButton) {
      memoryButton.hidden = !work;
      if (work) memoryButton.href = ("/projects/" + encodeURIComponent(work.scope.project_id))
        + "/settings/memory?memory_session_kind=assistant&memory_session_id=" + encodeURIComponent(work.work_id);
      else memoryButton.removeAttribute("href");
    }
    pathPanel.renderAttention(work); pathPanel.renderPath(work); surroundings.paint(work); sideContext.paint(); results.renderResults(work); usagePane.paint(work);
    if (empty) { empty.hidden = Boolean(session.curId || session.curEvent); empty.textContent = readText("workbench.assistant-dock.empty-line", { name: session.project ? session.project.title || readText("workbench.assistant-island.project") : readText("workbench.assistant-island.personal") }); }
    heading.paintEmpty(); receipts.paint(work && inputRound(session.view!));
    const rounds = work ? session.view!.rounds : [];
    if (work) announceEffects(work, rounds);
    [...thread.children as HTMLCollectionOf<HTMLElement>].forEach((node) => { if (node.dataset.round && !rounds.some((round) => round.run_id === node.dataset.round)) { conversation.releaseQuestions(node); node.remove(); } });
    const put = placer(thread);
    heading.eventSurface();
    if (empty) put(empty);
    handoff.before(work && session.view, put);
    let earlier = thread.querySelector<HTMLButtonElement>("[data-earlier-rounds]");
    if (work && session.view!.earlier_rounds) {
      if (!earlier) {
        earlier = el("button", "mw-btn mw-btn--ghost", readText("workbench.assistant-island.earlier-rounds"));
        earlier.type = "button"; earlier.dataset.earlierRounds = "";
        earlier.onclick = () => earlierPage();
      }
      put(earlier);
    } else earlier?.remove();
    let moreObjects = thread.querySelector<HTMLButtonElement>("[data-more-objects]");
    if (work && session.view!.objects_next_cursor) {
      if (!moreObjects) {
        moreObjects = el("button", "mw-btn mw-btn--ghost", readText("workbench.assistant-island.more-objects"));
        moreObjects.type = "button"; moreObjects.dataset.moreObjects = "";
        moreObjects.onclick = async () => {
          const id = session.curId!, cursor = session.view!.objects_next_cursor, { signal } = pages;
          moreObjects!.disabled = true;
          try {
            const page = await api<{ items: View["objects"]; next_cursor?: string }>("/works/" + encodeURIComponent(id) + "/objects?cursor=" + encodeURIComponent(cursor!), "GET", undefined, undefined, signal);
            if (signal.aborted || session.curId !== id || session.view?.objects_next_cursor !== cursor) return;
            session.view = { ...session.view!, objects: [...session.view!.objects, ...page.items], objects_next_cursor: page.next_cursor };
            render();
          } catch (error) { if (!signal.aborted && session.curId === id) showError(error); }
          finally { if (!signal.aborted) moreObjects!.disabled = false; }
        };
      }
      put(moreObjects);
    } else moreObjects?.remove();
    // An event in front with nothing said about it yet: one quiet line says whose conversation this is.
    const unsaid = session.curEvent && !session.curId ? heading.eventOf() : null;
    if (eventHint) { eventHint.hidden = !unsaid; if (unsaid) eventHint.textContent = readText("workbench.work-line.say-about-event", { name: unsaid.title }); put(eventHint); }
    const fromPages = work ? (session.view!.cards || []).filter((card) => card.status !== "dismissed" && conversation.pageCard(card)) : [];
    [...thread.children as HTMLCollectionOf<HTMLElement>].forEach((node) => { if (node.dataset.card && !fromPages.some((card) => card.card_id === node.dataset.card)) node.remove(); });
    let placed = 0;
    const putPageCards = (before: string | null) => {
      while (placed < fromPages.length && (before === null || fromPages[placed].created_at < before)) { conversation.placeCard(thread, work!, fromPages[placed], put); placed += 1; }
    };
    heading.placedRows(work, rounds, -1); heading.waitingRows(work, rounds); heading.waitingRows(work, rounds, -1, put);
    rounds.forEach((round, at) => { putPageCards(round.started_at); put(conversation.renderRound(work!, round)); heading.placedRows(work, rounds, at, put); heading.waitingRows(work, rounds, at, put); });
    putPageCards(null);
    conversation.refreshSources();
    if (work) conversation.forgetQuestions(work.work_id, true);
    conversationSurface(work, rounds, put);
    receipts.after(thread, put, work && session.view);
    const reviews = work ? session.view!.reviews : [];
    [...thread.children as HTMLCollectionOf<HTMLElement>].forEach((card) => { if (card.dataset.review && !reviews.some((r) => r.review_id === card.dataset.review)) conversation.removeReview(card); });
    reviews.forEach((review) => {
      const card = keyed(thread, "data-review", review.review_id, () => el("div", "assistant-card assistant-card--review"));
      conversation.renderReview(card, work!, review);
      put(card);
    });
    const withdrawn = work ? (session.view!.withdrawn_reviews ?? []) : [];
    [...thread.children as HTMLCollectionOf<HTMLElement>].forEach((card) => {
      if (card.dataset.withdrawn && !withdrawn.some((review) => review.review_id === card.dataset.withdrawn)) card.remove();
    });
    for (const review of withdrawn) {
      put(keyed(thread, "data-withdrawn", review.review_id, () => withdrawnCard(readText, review.summary)));
    }
    handoff.after(work && session.view, put);
    thread.querySelector<HTMLElement>(":scope > .assistant-problem")?.remove();
    const shown = session.problem || (work && session.view!.problem ? viewProblem(session.view!.problem) : null);
    if (shown) {
      const box = el("div", "assistant-problem"); box.setAttribute("role", "alert");
      const kicker = el("span", "assistant-card-kicker is-blocked"); kicker.append(kit.spinner("failed"), document.createTextNode(readText("workbench.assistant-island.something-went-wrong")));
      const message = el("p", "");
      molisWorkRequest.show(message, shown, readText("common.request-client.can-t-do-that-right-now-try-again"));
      // Its settings link opens the settings in this window: the island steps aside, unless the person opens them elsewhere.
      message.addEventListener("click", (event) => { if ((event.target as Element).closest?.("a[href]") && !event.metaKey && !event.ctrlKey) setPanel(false); });
      box.append(kicker, message);
      if (work && work.state === "needs-check") {
        // What the interrupted round really did, then an explicit close. Nothing is re-run.
        const check = el("button", "mw-btn mw-btn--secondary mw-btn--sm", readText("workbench.assistant-island.see-what-actually-happened")); check.type = "button";
        check.addEventListener("click", async () => {
          check.disabled = true;
          try {
            const report = await api<AssistantRecovery>("/works/" + encodeURIComponent(work.work_id) + "/recovery");
            if (session.curId !== work.work_id || !check.isConnected) return;
            const list = recoveryList(report.rounds), closes: HTMLButtonElement[] = [];
            report.rounds.forEach((round) => {
              if (round.can_close) {
                const close = el("button", "mw-btn mw-btn--primary mw-btn--sm", readText("workbench.assistant-island.checked-close-turn")); close.type = "button";
                close.addEventListener("click", async () => {
                  close.disabled = true;
                  try {
                    if (!await conversation.saveRound(round.run_id) || session.curId !== work.work_id || !close.isConnected) {
                      close.disabled = false;
                      return;
                    }
                    const next = await api("/works/" + encodeURIComponent(work.work_id) + "/recovery", "POST", { run_id: round.run_id, version: round.version });
                    adoptView(work.work_id, next);
                  } catch (error) { showWorkError(work.work_id, error); if (close.isConnected) close.disabled = false; }
                });
                closes.push(close);
              }
            });
            check.replaceWith(list, ...closes);
          } catch (error) { showWorkError(work.work_id, error); if (check.isConnected) check.disabled = false; }
        });
        box.append(check);
      }
      problemAction(box, shown);
      thread.append(box);
    }
    info.paintSum(); paintAim(); paintList(); heading.drawHead(); info.paintSideDot(work); heardReply(work);
    conversation.pending.draw();
    const latest = rounds.at(-1);
    if (!reading.show()) {
      if (conversation.nearBottom()) conversation.scrollOwner()?.pin();
      else if (shownRound && latest && (latest.run_id !== shownRound.run_id || latest.phase !== shownRound.phase ||
        latest.turns.at(-1)?.text !== shownRound.turns.at(-1)?.text || latest.activity.length !== shownRound.activity.length)) session.unseen = true;
    }
    shownRound = latest;
    heading.paintJump();
  };

  const readEarlier = async ({ signal }: AbortController) => {
    const before = session.view?.earlier_rounds, work = session.view?.work;
    const earlier = thread.querySelector<HTMLButtonElement>("[data-earlier-rounds]");
    if (!work || !before || !earlier || earlier.disabled) return;
    earlier.disabled = true;
    const { work_id: id } = work;
    try {
      const page = await api<Pick<View, "rounds" | "earlier_rounds">>("/works/" + encodeURIComponent(id) + "/rounds?before=" + encodeURIComponent(before), "GET", undefined, undefined, signal);
      if (signal.aborted || session.curId !== id || session.view?.earlier_rounds !== before) return;
      session.view = { ...session.view!, rounds: [...page.rounds, ...session.view!.rounds].sort((a, b) => a.started_at.localeCompare(b.started_at)), earlier_rounds: page.earlier_rounds };
      render();
    } catch (error) { if (!signal.aborted && session.curId === id) showError(error); }
    finally { if (!signal.aborted) earlier.disabled = false; }
  };
  // Restoring a place, locating a task and a manual click can all need the
  // same preceding page. A stale result cannot be applied on A → B → A.
  const earlierPage = () => {
    const owner = pages;
    return readingEarlier ??= readEarlier(owner).finally(() => { if (pages === owner) readingEarlier = undefined; });
  };
  const clearObjects = () => conversationObjects?.clear();
  const updateObjects = () => { void conversationObjects?.update(false); };

  const renderLive = (round: Round, textOnly: boolean, stable: StableReply) => {
    const work = session.view?.work;
    if (!work || work.work_id !== session.curId) return;
    shownRound = round;
    if (!textOnly || !conversation.appendReply(work, round, stable)) conversation.renderRound(work, round, true);
    if (!textOnly) {
      receipts.paint(round);
      heardReply(work);
      info.paintSum();
    }
    if (conversation.nearBottom()) conversation.scrollOwner()?.pin();
    else if (!session.unseen) { session.unseen = true; heading.paintJump(); }
  };
  return { render, renderLive, earlierPage, resetPages, clearObjects, updateObjects };
}
