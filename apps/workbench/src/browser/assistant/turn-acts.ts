import type { AssistantChanges, AssistantRecovery, AssistantWork, AssistantWorkObject } from "@molis-ai/molis-work-contracts/services/assistant";
import { bindReadingChanges } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { compareChange, renderDiff, type DiffViewLabels } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { bindDiffFolds } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml, icon, renderMenuItem, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { presentationWord } from "../project-home-render.js";
import type { ReadingContext, StepAnswer } from "./reading.js";
import type { createSideKit } from "./side-kit.js";
import type { AssistantTaskPage } from "./subtask-entry.js";
import { el, moveFocusByArrow, workApiPath } from "./stage.js";
import { answeredSince, goOnAfterAnswer } from "./work-objects.js";
import { workProjectRoute } from "./work-stream.js";
import type { Api, Host, ReadText, Session, Subject, View } from "./types.js";

interface Options {
  thread: HTMLElement; panel: HTMLElement; session: Session; api: Api; host: Host; readText: ReadText;
  kit: Pick<ReturnType<typeof createSideKit>, "surfaceName" | "objectGlyph">;
  showObject(object: Pick<AssistantWorkObject, "subject" | "title" | "open">): void;
  fold(): void;
  /** What the conversation's objects say may no longer be so. */
  objectsChanged(): void;
  /** A plugin's own conversation, in front. */
  openThere: AssistantTaskPage["openSession"];
  adoptView(id: string, view: View): boolean; reload(): Promise<void>; render(): void;
  /** The person is about to read something here: the page lets go of the end of the conversation. */
  release(): void;
}

const sameSubject = (a: Subject, b: Subject) => a.kind === b.kind && a.id === b.id;
const DIFF_WORDS: DiffViewLabels = { insert: "workbench.settings-web-service.add", delete: "common.control.delete", same: "workbench.kit.diff-same", reveal: "workbench.kit.diff-reveal", identical: "workbench.kit.diff-identical",
  coarse: "workbench.kit.diff-coarse", partial: "workbench.kit.diff-partial", mismatch: "workbench.kit.diff-mismatch", created: "workbench.kit.diff-created", removed: "workbench.kit.diff-removed", comment_before: "workbench.kit.diff-comment-line", comment_after: "workbench.kit.diff-comment-line" };
const SIDE = { workspace_id: "", workspace_name: "", path: "", source_plugin_id: "", content_version: 0 };

/**
 * What can be done with the things a round was given, made or left undecided, wherever the conversation names them. Looking at one, placing it and
 * handing it over go through the position's own guarded list (`/surfaces`); opening it is the page's ordinary way there.
 */
export function createTurnActs(options: Options) {
  const { thread, panel, session, api, host, readText, kit, showObject, openThere, adoptView, reload, render, release } = options;
  const asked = new Map<string, StepAnswer>(), dismissedAiRead = new Set<string>();
  let listed: ReturnType<NonNullable<NonNullable<Host["positions"]>["objects"]>> | undefined, listedWork: string | null = null, signature = "";
  let rows: typeof listed;
  let choice: AbortController | undefined;
  const choose = () => {
    choice?.abort();
    choice = new AbortController();
    return choice.signal;
  };
  const work = (): AssistantWork | undefined => session.view?.work.work_id === session.curId ? session.view?.work : undefined;
  const here = () => { const current = work(); return !!current && !!host.positions?.objects && current.scope.project_id === session.project?.id; };

  /** Follows the conversation in front: another one's objects are never asked for, and one whose objects changed is read again when next asked. */
  const sync = () => {
    const current = work(), local = here(), cards = session.view?.work_cards;
    const id = current && host.positions?.objects && (local || cards?.length) ? current.work_id : null;
    if (id !== listedWork) {
      choice?.abort();
      rows?.destroy(); rows = listed = undefined; listedWork = id; signature = "";
      if (id && current) {
        const path = "/api/assistant" + workApiPath(id, "/surfaces");
        // A card may be the only place that names the object. Read its work's list even away from home,
        // without offering the current page any of the other project's actions.
        rows = host.positions!.objects!(thread, local ? (body, signal) => host.positionRead!(path, body, signal)
          : (_body, signal) => api("", "POST", { expanded: true }, workProjectRoute(current.scope.project_id, session, host.route, path), signal),
        { source: () => ({}), onNavigate: options.fold, onChange: options.objectsChanged });
        if (local) listed = rows;
      }
    }
    const next = rows ? JSON.stringify([cards?.map(card => card.card_id), (session.view!.objects ?? []).map(object => [object.subject, object.relation, object.current_revision, object.state])]) : "";
    if (next !== signature) { signature = next; rows?.invalidate(); }
  };

  /** An object by the round's own record of it: its owner says now what it is called and where it opens. */
  const objectOf = (subject: Subject) => session.view?.objects.find(object => sameSubject(object.subject, subject) && object.open) ?? session.view?.objects.find(object => sameSubject(object.subject, subject));
  const peek = async (subject: Subject, trigger: HTMLElement) => {
    const signal = choose(), id = work()?.work_id;
    const current = () => !session.signal.aborted && !signal.aborted && id && work()?.work_id === id;
    release();
    try { if (await listed?.act("peek", subject, trigger, signal)) return; }
    catch (error) { if (current()) host.showToast?.(error, true); return; }
    // Leaving the conversation also ends act() with false. Only the original view may fall back to opening.
    if (!current()) return;
    // Its owner offers no look, or this page belongs to another project: the thing itself is what there is to see.
    const object = objectOf(subject);
    if (object?.open) showObject(object); else host.showToast?.(readText("workbench.assistant-reading.no-look"), true);
  };
  /** Pressing a name looks at what was given and opens what was made (decision 120). */
  const open = (subject: Subject, trigger: HTMLElement, from: "given" | "made") => {
    const object = objectOf(subject);
    if (from === "given" || !object?.open) return peek(subject, trigger);
    choice?.abort();
    showObject(object);
  };

  // ── the row's other actions ──
  const menu = el("div", "mw-menu mw-anchored-menu assistant-made-menu"); menu.popover = "auto"; menu.setAttribute("role", "menu"); menu.setAttribute("aria-label", readText("workbench.assistant-dock.more"));
  panel.append(menu);
  let from: HTMLElement | undefined;
  menu.addEventListener("toggle", event => { if ((event as ToggleEvent).newState === "closed") { from?.setAttribute("aria-expanded", "false"); if (menu.contains(document.activeElement) || document.activeElement === document.body) from?.focus({ preventScroll: true }); from = undefined; } });
  menu.addEventListener("keydown", event => {
    if (event.key === "Tab") { menu.hidePopover(); return; }
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && moveFocusByArrow([...menu.querySelectorAll<HTMLElement>("[role=menuitem]:not(:disabled)")], document.activeElement, event.key)) event.preventDefault();
  });
  const undoOf = (run: string, subject: Subject) => session.view?.undoable?.filter(one => one.state === "available" && one.made?.run_id === run && sameSubject(one.made, subject)).at(-1);
  const takeBack = async (undo: string) => {
    const current = work();
    if (!current) return;
    try {
      const next = await api(workApiPath(current.work_id, "/undo/" + encodeURIComponent(undo)), "POST", {}), taken = next.undoable?.find(one => one.undo_id === undo);
      if (taken?.state === "undone" && taken.capability_id) window.dispatchEvent(new CustomEvent("molis:assistant-effect", { detail: { work_id: current.work_id, capability_id: taken.capability_id } }));
      host.showToast?.(taken?.state === "undone" ? readText("workbench.assistant-island.undone") : taken?.detail || readText("workbench.assistant-island.could-not-undo"), taken?.state !== "undone");
      adoptView(current.work_id, next);
    } catch (error) { host.showToast?.(error, true); }
  };
  thread.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-put-in-undo]");
    if (!button) return;
    button.disabled = true;
    void takeBack(button.dataset.putInUndo!).finally(() => { button.disabled = false; });
  }, { signal: session.signal });
  const openMenu = async (button: HTMLElement, subject: Subject, run: string) => {
    if (from === button) { menu.hidePopover(); return; }
    const signal = choose();
    button.setAttribute("aria-busy", "true");
    const offers = await listed?.offers(subject).catch(() => []) ?? [];
    button.removeAttribute("aria-busy");
    if (signal.aborted || !button.isConnected) return;
    const rows: [label: string, glyph: PluginIconName, run: () => unknown][] = [];
    if (offers.includes("peek")) rows.push([readText("workbench.assistant-reading.look"), "eye", () => peek(subject, button)]);
    for (const kind of ["place", "hand_off"] as const) if (offers.includes(kind)) rows.push([presentationWord(kind), kind === "place" ? "folder" : "arrow", () => listed?.act(kind, subject, button).catch(error => host.showToast?.(error, true))]);
    // The latest is taken back first: the words are of that one, not of how the round came to the object.
    const undo = undoOf(run, subject);
    if (undo) rows.push([readText(undo.made?.change === "created" ? "workbench.assistant-reading.undo-created" : "workbench.assistant-reading.undo-updated"), "undo", () => takeBack(undo.undo_id)]);
    if (!rows.length) { host.showToast?.(readText("workbench.assistant-reading.no-more")); return; }
    menu.innerHTML = rows.map(([label, glyph], index) => renderMenuItem({ label, iconName: glyph, attrs: { "data-act": String(index) } })).join("");
    menu.onclick = event => { const at = (event.target as Element).closest<HTMLElement>("[data-act]")?.dataset.act; if (at === undefined) return; menu.hidePopover(); void rows[Number(at)]![2](); };
    from = button; button.setAttribute("aria-expanded", "true"); menu.showPopover();
    const box = button.getBoundingClientRect(), { offsetWidth: width, offsetHeight: height } = menu;
    menu.style.left = Math.max(8, Math.min(innerWidth - width - 8, box.right - width)) + "px";
    menu.style.top = (box.bottom + height + 12 > innerHeight ? Math.max(8, box.top - height - 4) : box.bottom + 4) + "px";
    menu.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });
  };

  // ── what became of a step nobody saw end ──
  const check = async (button: HTMLElement) => {
    const current = work(), run = button.closest<HTMLElement>("[data-round]")?.dataset.round, call = button.dataset.checkStep!;
    if (!current || !run || asked.get(run + ":" + call) === "checking") return;
    // What a plugin did is known where it did it, in its own conversation, and is answered there: the Assistant keeps no receipt of that round.
    if (session.view?.rounds.find(round => round.run_id === run)?.executor === "plugin") {
      const { executor } = current, sessions = session.view.objects.filter(object => object.relation === "session" && object.open);
      const there = sessions.find(object => executor.kind === "plugin" && object.subject.id === executor.session_id) ?? sessions.at(-1);
      if (there) openThere(there.open!, there.title, current.scope.project_id); else host.showToast?.(readText("workbench.assistant-reading.no-look"), true);
      return;
    }
    const id = current.work_id, key = run + ":" + call;
    asked.set(key, "checking"); render();
    try {
      const { steps } = await api<AssistantRecovery>(workApiPath(id, "/recovery"), "POST", { check: run });
      // An id the round used for two calls names neither of them.
      const twice = (session.view?.rounds.find(round => round.run_id === run)?.activity.filter(item => item.call_id === call).length ?? 0) > 1;
      const outcome = twice ? "unknown" : steps.find(step => step.call_id === call)?.outcome ?? "unknown";
      // Said where the question was. The Host keeps it with the step too, where the step is an action's: the round is read again for that.
      asked.set(key, outcome === "unknown" ? "no-word" : outcome === "not-dispatched" ? "not-run" : outcome);
      if (session.curId === id && outcome !== "unknown") await reload();
    } catch (error) { asked.delete(key); if (session.curId === id) host.showToast?.(error, true); }
    finally { if (session.curId === id) render(); }
  };

  const goOn = async (button: HTMLButtonElement) => {
    const id = session.curId;
    button.disabled = true;
    try { await api("/send", "POST", goOnAfterAnswer(session)); if (session.curId === id) await reload(); }
    catch (error) { if (session.curId === id) host.showToast?.(error, true); }
    finally { button.disabled = false; }
  };

  const subjectAt = (node: HTMLElement): Subject => ({ kind: node.dataset.madeKind!, id: node.dataset.madeId! });
  thread.addEventListener("click", event => {
    const target = event.target as Element, button = target.closest?.<HTMLElement>("[data-check-step],[data-word-go-on],[data-ai-permit-skip],[data-made-open],[data-made-more]");
    if (!button || !thread.contains(button)) return;
    if (button.dataset.checkStep !== undefined) { void check(button); return; }
    if (button.dataset.wordGoOn !== undefined) { void goOn(button as HTMLButtonElement); return; }
    if (button.dataset.aiPermitSkip !== undefined) { dismissedAiRead.add(button.dataset.aiPermitSkip); render(); return; }
    if (button.dataset.madeOpen !== undefined) { void open(subjectAt(button), button, "made"); return; }
    void openMenu(button, subjectAt(button), button.closest<HTMLElement>("[data-round]")?.dataset.round ?? "");
  }, { signal: session.signal });

  const difference = ({ before, after }: { before: string; after: string }) => renderDiff({ view: { ...compareChange(null, { before: SIDE, after: SIDE }, { before, after }), mode: "unified" }, sides: false, fold_context: 2, labels: DIFF_WORDS,
    primitives: { escape: escapeHtml, icon: name => icon(name as PluginIconName), text: (key, values) => readText(key, values) } });
  const changes = bindReadingChanges(thread, {
    opening: release,
    async read(id, signal) {
      const current = work(), [what, run, ...rest] = id.slice(0, id.lastIndexOf("@")).split(":"), made = session.view?.rounds.find(round => round.run_id === run)?.made?.find(one => `${one.subject.kind}:${one.subject.id}` === rest.join(":"));
      if (!current || what !== "files" && !made) return "";
      const query = new URLSearchParams(made ? { run: run!, kind: made.subject.kind, id: made.subject.id } : { run: run!, files: "1" });
      const read = await api<AssistantChanges>(workApiPath(current.work_id, "/changes?" + query), "GET", undefined, undefined, signal);
      return read.changes.map(change => (read.changes.length > 1 || what === "files" ? `<p class="assistant-change-name">${escapeHtml(change.name)}</p>` : "") + difference(change)).join("");
    },
    words: { loading: readText("workbench.assistant-tabs.loading"),
      failed: error => molisWorkRequest.text(error, readText("workbench.assistant-reading.changes-failed")), empty: readText("workbench.assistant-reading.no-changes") },
  });
  bindDiffFolds(thread, { signal: session.signal });
  session.signal.addEventListener("abort", () => { choice?.abort(); changes.dispose(); rows?.destroy(); menu.remove(); }, { once: true });

  /** An object in one line, for a card that holds it among other things. */
  const row = async (subject: Subject) => { sync(); return await rows?.row(subject) ?? null; };

  return { sync, peek, open, row, canPeek: here,
    clear: () => { choice?.abort(); rows?.clear(); if (menu.matches(":popover-open")) menu.hidePopover(); },
    reading: (reports: ReadonlyMap<string, readonly string[]>): ReadingContext => ({ objects: session.view?.objects ?? [], surface: kit.surfaceName, glyph: kit.objectGlyph, asked, askedByCard: run => session.view?.unsettled_writes?.filter(one => one.run_id === run).length ?? 0, goesOn: run => session.view?.rounds.at(-1)?.run_id === run && answeredSince(session)?.run_id === run, undone: (run, subject) => session.view?.undoable?.filter(one => one.state === "undone" && one.made?.run_id === run && sameSubject(one.made, subject)).length ?? 0, reports, dismissedAiRead }) };
}
