import type { AssistantMaterial, AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { UiPageTerminal, UiTerminalView } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PageTerminalOptions } from "../../terminal/index.js";
import { accessLost } from "@molis-ai/molis-work-plugin-sdk/browser";
import { el, workApiPath } from "./stage.js";
import { workUrl } from "./work-stream.js";
import type { createSideKit } from "./side-kit.js";
import type { Api, Host, ReadText, Round, Session, View } from "./types.js";

const CLIENT = "/desktop/pty-client.js";
export const TERMINAL_VIEW_OWNER = "assistant-terminal";
/** How wide the column may grow while the terminal is in front. */
export const TERMINAL_WIDTH = 460;

/** The page's terminal, brought in the first time a person opens one: a workbench that opens none never loads it. */
function pageTerminal(): Promise<UiPageTerminal<HTMLElement>> {
  const ready = () => (globalThis as { molisPageTerminal?: UiPageTerminal<HTMLElement> }).molisPageTerminal;
  const found = ready();
  if (found) return Promise.resolve(found);
  return new Promise((resolve, reject) => {
    const script = document.querySelector<HTMLScriptElement>(`script[src$="${CLIENT}"]`) ?? document.head.appendChild(Object.assign(document.createElement("script"), { src: CLIENT }));
    const failed = () => { script.remove(); reject(new Error(globalThis.t.text("workbench.connection.could-not-connect-terminal"))); };
    script.addEventListener("load", () => { const terminal = ready(); if (terminal) resolve(terminal); else failed(); }, { once: true });
    script.addEventListener("error", failed, { once: true });
  });
}

interface Screen {
  readonly panelId: string; readonly node: HTMLElement;
  view?: UiTerminalView; gone: boolean;
  /** Resolved once the shell has printed something: what is put at its prompt before that would be printed twice. */
  readonly printed: Promise<void>;
  /** The person ran something here since they last spoke, and it has printed: there is something to carry on from. */
  entered: boolean; news: boolean;
}

interface Options {
  island: HTMLElement; session: Session; host: Host; api: Api; say: ReadText; signal: AbortSignal;
  getWork: () => AssistantWork | null; adoptView: (id: string, next: View) => boolean;
  kit: Pick<ReturnType<typeof createSideKit>, "glyph">; showError: (error: unknown) => void; reload: () => Promise<unknown>;
  /** Lay the conversation out again: which tab is in front, or whether there is one, has changed. */
  draw: () => void; render: () => void; input: HTMLTextAreaElement;
  /** The person has begun a message of their own: nothing is said for them, and it is not touched. */
  writing: () => boolean;
  /** Fold the conversation away: it would lie over the split the terminal goes to. */
  fold: () => void;
  /** Open the column beside the conversation if the person had closed it. */
  reveal: () => void;
}

/**
 * The person's own terminal of a conversation (decision 111): one ordinary shell, called up from the conversation's head. It stands
 * beside the conversation, in its place where there is no room, or in a split; those are one terminal, moved. The Assistant reads it
 * when the person says something here and never types in it.
 */
export function createTerminalPane({ island, session, host, api, say, signal, getWork, adoptView, kit, showError, reload, draw, render, input, writing, fold, reveal }: Options) {
  const pane = el("section", "assistant-terminal"); pane.id = "assistant-terminal"; pane.setAttribute("role", "tabpanel"); pane.setAttribute("aria-label", say("workbench.assistant-terminal.title")); pane.hidden = true;
  const ask = el("div", "assistant-terminal-ask"), askEnd = el("button", "mw-btn mw-btn--secondary mw-btn--sm", say("workbench.assistant-terminal.stop"));
  ask.setAttribute("role", "alertdialog"); ask.setAttribute("aria-label", say("workbench.assistant-terminal.end")); ask.hidden = true; askEnd.type = "button";
  ask.append(el("p", "", say("workbench.assistant-terminal.running")), askEnd);
  const holder = el("div", "assistant-terminal-screen"); pane.append(ask, holder);
  const screens = new Map<string, Screen>(), splits = new Map<string, { tab: string; root: HTMLElement }>();
  const keyNode = island.querySelector<HTMLButtonElement>("[data-assistant-terminal]"), splitNode = island.querySelector<HTMLButtonElement>("[data-assistant-terminal-split]");
  let front = false, opening = false, shownWork: string | null = null, wanted: string | null = null;

  const offered = () => { const work = getWork(); return work && session.view?.work.work_id === work.work_id && !work.archived && work.executor.kind === "assistant" && !work.reply_target && island.dataset.receiver !== "page" ? work : null; };
  const running = () => offered() ? session.view?.terminal?.panel_id : undefined;
  const inSplit = () => Boolean(session.curId && splits.has(session.curId));
  /** Whether the conversation in front shows a terminal of its own, beside it or in its place. */
  const on = () => !inSplit() && Boolean(running());

  const drop = (work: string) => {
    const screen = screens.get(work); if (!screen) return;
    screens.delete(work); screen.gone = true; screen.view?.dispose(); screen.node.remove();
  };
  /** While a round runs the view comes with its stream; whether the terminal runs is needed at once. */
  const take = (id: string, next: View) => {
    adoptView(id, next);
    const view = session.view; if (view?.work.work_id !== id) return;
    view.terminal = next.terminal; view.work.terminal_hidden = next.work.terminal_hidden;
  };
  const closeSplit = (work: string) => { if (splits.has(work)) document.dispatchEvent(new CustomEvent("molis-work:system-view-close", { detail: { owner: TERMINAL_VIEW_OWNER, id: work } })); };
  const mount = (work: string, panelId: string): Screen => {
    const kept = screens.get(work);
    if (kept?.panelId === panelId) return kept;
    drop(work);
    const node = el("div", "assistant-terminal-view"); let printed!: () => void;
    const screen: Screen = { panelId, node, gone: false, entered: false, news: false, printed: new Promise(resolve => { printed = resolve; }) };
    screens.set(work, screen);
    node.addEventListener("keydown", event => { if (event.key === "Enter" && !event.isComposing) screen.entered = true; }, { capture: true });
    void pageTerminal().then(terminal => {
      if (screen.gone) return undefined;
      const options: PageTerminalOptions = { panelId, plain: true, onEvent(event) {
        if (event.type === "data" || event.type === "spawned" && event.replay) printed();
        if (event.type === "data" && screen.entered && !screen.news) { screen.news = true; draw(); }
        if (event.type !== "exit" || screen.gone) return;
        drop(work); closeSplit(work);
        if (work === session.curId) { front = false; void reload().finally(draw); }
      } };
      return terminal.mount(node, options);
    }).then(view => { if (!view) return; if (screen.gone) view.dispose(); else { screen.view = view; if (wanted === work) { wanted = null; view.focus(); } } })
      .catch(error => { if (!screen.gone) { drop(work); showError(error); } });
    return screen;
  };
  /** A split of a layout the person comes back to. Its terminal may have ended meanwhile, and the page goes with it; one that could not be read stays and can be tried again. */
  const restoreSplit = async (work: string, root: HTMLElement): Promise<void> => {
    const here = () => !signal.aborted && splits.get(work)?.root === root;
    try {
      const { terminal } = await api<View>(workApiPath(work)); if (!here()) return;
      if (terminal) root.replaceChildren(mount(work, terminal.panel_id).node); else closeSplit(work);
    } catch (error) {
      if (!here()) return;
      if (accessLost(error)) { closeSplit(work); return; }
      const line = el("div", "assistant-terminal-note"); line.setAttribute("role", "alert");
      globalThis.molisWorkRequest.show(line, error, undefined, { retry: () => void restoreSplit(work, root) });
      root.replaceChildren(line);
    }
  };
  const focus = (work: string) => { const view = screens.get(work)?.view; if (view) view.focus(); else wanted = work; };

  /** Put the terminal where it is read: beside the conversation, in its place, or in its split. */
  const sync = () => {
    const work = offered(), id = work?.work_id ?? null, panelId = running();
    if (id !== shownWork) { shownWork = id; front = false; ask.hidden = true; }
    if (id && !panelId && screens.has(id)) { drop(id); closeSplit(id); }
    for (const key of [...screens.keys()]) if (key !== id && !splits.has(key)) drop(key);
    if (id && panelId) {
      const screen = mount(id, panelId), place = splits.get(id)?.root ?? holder;
      if (screen.node.parentElement !== place) place.replaceChildren(screen.node);
    }
    if (!on()) front = false;
    if (keyNode) { keyNode.hidden = !work; keyNode.setAttribute("aria-pressed", String(front || inSplit())); }
  };

  /** A conversation's details cover the column the terminal stands in; asked for, it comes out from under them. */
  const details = () => island.querySelector<HTMLElement>("[data-info-details]:not([hidden]) [data-info-details-close]");
  /** Starts it, or brings the running one to the front. False when it did not start. */
  const show = async (): Promise<boolean> => {
    const work = offered(); if (!work || opening) return false;
    if (inSplit()) { document.dispatchEvent(new CustomEvent("molis-work:system-view-open", { cancelable: true, detail: { owner: TERMINAL_VIEW_OWNER, id: work.work_id, title: say("workbench.assistant-terminal.title") } })); focus(work.work_id); return true; }
    if (!running()) {
      opening = true;
      try { take(work.work_id, await api<View>(workApiPath(work.work_id, "/terminal"), "POST", { kind: "open" })); }
      catch (error) { showError(error); return false; }
      finally { opening = false; }
      if (session.curId !== work.work_id || !running()) return false;
    }
    details()?.click(); front = true; draw(); reveal(); focus(work.work_id);
    return true;
  };
  const hide = () => { front = false; ask.hidden = true; draw(); input.focus(); };
  const end = async (sure = false) => {
    const work = offered(); if (!work) return;
    try {
      const next = await api<View>(workApiPath(work.work_id, "/terminal"), "POST", { kind: "end", ...(sure ? { stop: true } : {}) });
      const still = next.terminal; take(work.work_id, next);
      if (session.curId !== work.work_id) return;
      if (still) { front = true; ask.hidden = false; draw(); askEnd.focus(); return; }
      ask.hidden = true; front = false; draw(); host.showToast?.(say("workbench.assistant-terminal.ended")); input.focus();
    } catch (error) { showError(error); }
  };
  askEnd.addEventListener("click", () => { void end(true); });
  ask.addEventListener("keydown", event => { if (event.key !== "Escape") return; event.preventDefault(); event.stopPropagation(); ask.hidden = true; if (session.curId) focus(session.curId); });
  holder.addEventListener("focusin", () => { ask.hidden = true; });
  keyNode?.addEventListener("click", () => { if (front && pane.checkVisibility() && !details()) hide(); else void show(); });

  /** A split is a pane of the project's workspace: there is none before a project is entered, nor room for one on a phone. */
  const canSplit = () => window.innerWidth > 760 && Boolean(document.querySelector<HTMLElement>("[data-tab-panes]")?.checkVisibility());
  const toSplit = () => {
    const work = offered(); if (!work || !running() || !canSplit()) return;
    document.dispatchEvent(new CustomEvent("molis-work:system-view-open", { cancelable: true, detail: { owner: TERMINAL_VIEW_OWNER, id: work.work_id, title: say("workbench.assistant-terminal.title"), beside: true } }));
    fold(); focus(work.work_id);
  };
  splitNode?.addEventListener("click", toSplit);
  let written = false;
  input.addEventListener("input", () => { if (written !== (written = writing()) && session.curId && screens.get(session.curId)?.news) draw(); }, { signal });

  // A split is a page of the workspace, kept with its layout: the terminal goes into it, and out again when its tab closes.
  const marker = document.querySelector<HTMLElement>(`[data-system-view-owner="${TERMINAL_VIEW_OWNER}"]`) ?? document.body.appendChild(Object.assign(document.createElement("span"), { hidden: true }));
  marker.dataset.systemViewOwner = TERMINAL_VIEW_OWNER; marker.dataset.systemViewIcon = "terminal";
  document.addEventListener("molis-work:system-view-changed", event => {
    const open = ((event as CustomEvent<{ open?: Array<{ owner: string; id: string; tab_id: string }> }>).detail?.open ?? []).filter(tab => tab.owner === TERMINAL_VIEW_OWNER);
    let changed = false;
    for (const [work, split] of splits) if (!open.some(tab => tab.id === work && tab.tab_id === split.tab)) {
      // Its page closed and it still runs: it is back in the conversation, in front there.
      splits.delete(work); changed = true; if (work === session.curId) front = true;
    }
    for (const tab of open) {
      const root = document.querySelector<HTMLElement>(`[data-system-tab="${CSS.escape(tab.tab_id)}"]`);
      if (!root || splits.get(tab.id)?.root === root) continue;
      root.classList.add("assistant-terminal-split"); splits.set(tab.id, { tab: tab.tab_id, root }); changed = true;
      const screen = screens.get(tab.id);
      if (screen) root.replaceChildren(screen.node);
      else void restoreSplit(tab.id, root);
    }
    if (changed) { sync(); draw(); }
  }, { signal });
  signal.addEventListener("abort", () => { for (const key of [...screens.keys()]) drop(key); pane.remove(); }, { once: true });

  const see = async (seen: boolean) => { const work = getWork(); if (!work) return; take(work.work_id, await api<View>(workApiPath(work.work_id, "/terminal"), "POST", { kind: "see", on: seen })); draw(); render(); };

  const keptNote = () => {
    const line = el("div", "assistant-terminal-note"), look = el("button", "mw-btn mw-btn--secondary mw-btn--sm", say("workbench.assistant-terminal.let-see")); look.type = "button";
    look.addEventListener("click", async () => { look.disabled = true; try { await see(true); } catch (error) { showError(error); } finally { look.disabled = false; } });
    line.append(kit.glyph("terminal"), el("span", "", say("workbench.assistant-terminal.kept-from")), look); return line;
  };
  const readNote = (run: string, { id, lines: n, secrets }: { id: string; lines: number; secrets?: number }) => {
    const note = el("div", "assistant-terminal-note"), more = el("button", "assistant-terminal-read"), lines = el("pre", "assistant-terminal-lines"); more.type = "button"; more.setAttribute("aria-expanded", "false"); lines.hidden = true;
    more.append(kit.glyph("terminal"), el("span", "", secrets ? say("workbench.assistant-terminal.read-secrets", { n, secrets }) : say("workbench.assistant-terminal.read", { n })), kit.glyph("chevron-down"));
    more.addEventListener("click", async () => {
      const work = getWork(), open = lines.hidden; lines.hidden = !open; more.setAttribute("aria-expanded", String(open));
      if (!open || lines.dataset.read === "" || !work) return;
      lines.textContent = say("workbench.assistant-source.loading");
      try {
        const suffix = "/materials/" + encodeURIComponent(id);
        const { material } = await api<{ material?: AssistantMaterial }>(suffix, "GET", undefined, workUrl(work, session, host.route, suffix) + "?run=" + encodeURIComponent(run));
        lines.textContent = material?.text ?? ""; lines.dataset.read = "";
      } catch (error) { lines.hidden = true; more.setAttribute("aria-expanded", "false"); showError(error); }
    });
    note.append(more, lines); return note;
  };

  return {
    pane, on, sync, show, hide, end, toSplit, canSplit, running,
    /** Whether it is the tab in front, beside the conversation or in its place. */
    front: () => front && on(), setFront: (next: boolean) => { front = next; },
    /** The person's words are on their way: what the terminal printed goes with them, and in its place the conversation comes back. */
    said(beside: boolean) { const screen = session.curId ? screens.get(session.curId) : undefined; if (screen) screen.entered = screen.news = false; if (!beside && front) front = false; draw(); },
    /** What the person can say of it with one press; which of the two is meant is theirs to know. */
    hints(): string[] {
      const screen = session.curId ? screens.get(session.curId) : undefined;
      return screen?.news && !writing() && offered() && !getWork()?.terminal_hidden ? [say("workbench.assistant-terminal.hint-done"), say("workbench.assistant-terminal.hint-error")] : [];
    },
    /** Put a command at the prompt, as if the person had typed it, and stop there: Enter stays theirs. */
    async place(command: string) {
      if (!await show()) return;
      const work = session.curId!, screen = screens.get(work); if (!screen) return;
      await Promise.race([screen.printed, new Promise(resolve => setTimeout(resolve, 3000))]);
      if (screen.gone) return;
      await (await pageTerminal()).send({ type: "write", panelId: screen.panelId, data: command }).catch(showError);
      focus(work);
    },
    see,
    /** What a reply says of the terminal it read, over its words: how many lines, and on a press the lines exactly as it got them. */
    notes(box: HTMLElement, round: Round, last: boolean, input?: string): void {
      const read = round.materials.flatMap(material => material.terminal && material.terminal.input === input && (!material.terminal.hidden || last && getWork()?.terminal_hidden) ? [{ id: material.material_id, ...material.terminal }] : []);
      const signature = JSON.stringify(read); if (box.dataset.signature === signature) return;
      box.dataset.signature = signature; box.hidden = !read.length;
      box.replaceChildren(...read.map(one => one.hidden ? keptNote() : readNote(round.run_id, one)));
    },
  };
}
export type TerminalPane = ReturnType<typeof createTerminalPane>;
