import { represented } from "./board-lines.js";
import { PERSONAL_SPACE_PROJECT_ID as personalSpaceId } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantWork, AssistantMaterial, AssistantHandover } from "@molis-ai/molis-work-contracts/services/assistant";
import type { createChoosers } from "./choosers.js";
import type { createLayout } from "./layout.js";
import type { createPermissions } from "./permissions.js";
import type { createSideKit } from "./side-kit.js";
import { el } from "./stage.js";
import type { createStrip } from "./strip.js";
import type { ReadText, Host, LineEvent, Session, Selection, Display, View, Api } from "./types.js";

interface Options {
  eventOf: () => LineEvent | null;
  host: Host;
  stripPending: () => { kind: AssistantMaterial["kind"]; title: string }[];
  display: Display;
  layout: ReturnType<typeof createLayout>;
  setPanel: (open: boolean) => void;
  getWork: () => AssistantWork | null;
  titleEl: HTMLElement;
  permissions: ReturnType<typeof createPermissions>;
  stateLabel: (state: string) => string;
  ringState: (state: string) => string;
  stateEl: HTMLElement;
  nowEl: HTMLElement;
  island: HTMLElement;
  stripPanel: ReturnType<typeof createStrip>;
  scopeLabel: (scope: AssistantWork["scope"], title?: string) => string;
  isLive: (state: string) => boolean;
  api: Api;
  adoptView: (id: string, view: View) => boolean;
  input: HTMLTextAreaElement;
  showWorkError: (id: string, error: unknown) => void;
  executorSession: (id: string) => string | null;
  kit: ReturnType<typeof createSideKit>;
  readText: ReadText;
  targeting: Selection;
  choices: ReturnType<typeof createChoosers>;
  paintAim: (sync?: boolean) => void;
  metaEl: HTMLElement;
  WAITING: Set<string>;
  session: Session;
  sideDot: HTMLElement;
}

export function createInfo({
  eventOf, host, stripPending, display, layout, setPanel, getWork, titleEl, permissions, stateLabel, ringState,
  stateEl, nowEl, island, stripPanel, scopeLabel, isLive, api, adoptView, input, showWorkError, executorSession,
  kit, readText, targeting, choices, paintAim, metaEl, WAITING, session, sideDot,
}: Options) {
  const contextCard = island.querySelector<HTMLElement>("[data-info-context]");
  function eventPlaceholder() {
    const about = eventOf(), live = about ? host.lineEvent?.(about.subject) : null, name = live?.title || about?.title || "";
    return readText(live?.group === "you" ? "workbench.assistant-island.reply-to-event" : live?.group === "now" ? "workbench.assistant-island.add-to-event" : "workbench.assistant-island.say-to-event", { name });
  }
  function paintContext(work: AssistantWork | null) { if (!contextCard) return;
    const offer = choices.modeOffer(), mode = offer && offer.modes.length ? choices.modeRows(offer).find((row) => row.id === ((work?.executor.kind === "plugin" ? work.executor.mode : targeting.nextMode) || offer.default_mode)) : null;
    const leave = island.querySelector<HTMLElement>("[data-assistant-permission-summary]");
    const who = work ? (work.executor.kind === "plugin" ? work.executor.title : work.character?.title || readText("workbench.common.assistant"))
      : targeting.nextExec !== "assistant" ? choices.executorChoices().find((one) => one.id === targeting.nextExec)?.label || "" : targeting.nextChar?.title || readText("workbench.common.assistant");
    const carried = stripPending().map((one) => one.title || ("name" in one ? String(one.name) : "") || "").filter(Boolean);
    const place = work ? scopeLabel(work.scope, work.scope_title) : targeting.nextScope === "personal" ? readText("workbench.assistant-island.personal") : session.project ? session.project.title || readText("workbench.assistant-island.project") : readText("workbench.assistant-island.personal");
    const values = { who, way: mode ? mode.label : leave && !leave.hidden ? leave.textContent.trim() : "", carry: carried.length ? globalThis.format.list.text(carried) : readText("workbench.work-line.context-carry-none"), place };
    for (const row of contextCard.querySelectorAll<HTMLElement>("[data-context-row]")) {
      const value = values[row.dataset.contextRow as keyof typeof values] || "", cell = row.querySelector<HTMLElement>("[data-context-value]")!;
      row.hidden = !value; if (cell.textContent !== value) { cell.textContent = value; cell.title = value; }
    }
  }
  // 「⋯ › 详情」: everything else known about the work (its path, what was agreed, where it runs, what it used) and the
  // choices of a new one take the information column's place; the back key, or Esc, returns to what the column showed.
  const detailsPane = island.querySelector<HTMLElement>("[data-info-details]"), infoColumn = island.querySelector<HTMLElement>("[data-assistant-side]");
  const setDetails = (open: boolean, back?: boolean) => { if (!detailsPane) return;
    if (open && !layout.spacious() && !display.drawerOpen) { display.drawerOpen = true; layout.paintLayout(); } // a phone's width: asking for the details asks for the column
    if (detailsPane.hidden === !open) return; detailsPane.hidden = !open; infoColumn?.toggleAttribute("data-details", open);
    if (open) { setPanel(true); detailsPane.querySelector<HTMLElement>("[data-info-details-close]")?.focus(); } else if (back) island.querySelector<HTMLElement>("[data-assistant-more]")?.focus();
  };
  island.querySelector<HTMLElement>("[data-info-details-open]")?.addEventListener("click", () => setDetails(true)); detailsPane?.querySelector<HTMLElement>("[data-info-details-close]")?.addEventListener("click", () => setDetails(false, true));
  detailsPane?.addEventListener("keydown", (event) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); setDetails(false, true); } });
  // The column was asked for something else (a tab, a list's key in the input, an event opened): the details give way.
  if (infoColumn && "MutationObserver" in window) {
    const observer = new MutationObserver(() => setDetails(false));
    observer.observe(infoColumn, { attributes: true, attributeFilter: ["data-info"] });
    session.signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  }
  const metaRow = (label: string, ...content: (string | Node)[]) => { const term = el("dt", "", label), detail = el("dd"); detail.append(...content); return [term, detail]; };
  // 上下文, the last card of 信息: who the words go to, how it works, what the next words carry, where the work is kept.
  // Read from what the input is set to; a row with nothing to say is left out.
  function paintSum() {
    const work = session.view && session.view!.work.work_id === session.curId ? session.view!.work : getWork();
    titleEl.textContent = work ? work.title : readText("workbench.assistant-island.new-work");
    permissions.paintPermissionSummary(work);
    stateEl.textContent = work ? stateLabel(work.state) : "";
    stateEl.dataset.state = work ? work.state : ""; if (work) stateEl.dataset.mwState = ringState(work.state); else stateEl.removeAttribute("data-mw-state");
    const summary = island.querySelector<HTMLElement>(".assistant-summary");
    if (summary) summary.dataset.tone = !work ? "" : WAITING.has(work.state) ? "waiting" : work.state === "running" ? "running" : work.state === "failed" || work.state === "stopped" ? "failed" : "";
    const now = stripPanel.nowLine(work);
    if (nowEl) { nowEl.textContent = now; nowEl.hidden = !now; }
    const state = work ? work.state : "idle";
    // The same controls sit in the summary and in the conversation's top line: both follow the state.
    const controls = (kind: string) => island.querySelectorAll<HTMLElement>('[data-assistant-control="' + kind + '"]');
    controls("pause").forEach((btnEl) => { btnEl.hidden = state !== "running"; });
    controls("resume").forEach((btnEl) => { btnEl.hidden = state !== "paused"; });
    /* Stop also reaches the sub-tasks it handed out, so it stays offered while any of them still runs. */
    const liveChildren = work && session.view && session.view!.delegated ? session.view!.delegated.filter((child) => isLive(child.state)).length : 0;
    controls("stop").forEach((btnEl) => { btnEl.hidden = btnEl.hasAttribute("data-keep-connections") ? state !== "waiting-input" || work!.executor.kind !== "assistant" : !isLive(state) && !liveChildren; });
    stripPanel.paintStrip(); paintContext(work);
    if (!metaEl) return;
    const signature = JSON.stringify([work?.work_id, work?.executor, work?.scope, work && isLive(work.state), choices.roleButtonLabel(),
      targeting.nextExec, targeting.nextScope, targeting.nextMode, choices.executors, choices.executorIssue(), executorSession(targeting.nextExec)]);
    if (metaEl.dataset.signature === signature) return;
    metaEl.dataset.signature = signature;
    kit.keepFocus(metaEl, () => {
      const rows = [];
      const characterPicker = () => {
        const button = el("button", "mw-btn mw-btn--secondary mw-btn--sm", choices.roleButtonLabel());
        button.type = "button"; button.addEventListener("click", choices.openRolePicker);
        button.setAttribute("aria-haspopup", "dialog"); button.dataset.assistantRolePicker = "";
        return button;
      };
      if (work) {
        rows.push(...metaRow(readText("workbench.assistant-island.part"), document.createTextNode(scopeLabel(work.scope, work.scope_title))));
        if (work.executor.kind === "plugin") {
          const offer = choices.modeOffer()!;
          rows.push(...metaRow(readText("workbench.assistant-island.who-will-do"), document.createTextNode(work.executor.title)));
          if (offer && offer.modes.length) rows.push(...metaRow(readText("workbench.assistant-island.mode"), kit.segmented(readText("workbench.assistant-island.mode-next-turn-same-setting-plugin-s-own"), choices.modeRows(offer), work.executor.mode || offer.default_mode, (id) => void choices.applyMode(id))));
        } else {
          rows.push(...metaRow(readText("workbench.assistant-island.who-will-do"), characterPicker()));
        }
        // The same work can change hands between rounds: to a plugin in its project, and back to the Assistant.
        const toPlugins = work.executor.kind === "assistant" ? choices.executors.filter((one) => !one.problem) : [];
        if (!isLive(work.state) && (toPlugins.length || work.executor.kind === "plugin")) {
          const handOver = (label: string, to: AssistantHandover["to"]) => {
            const hand = el("button", "assistant-side-action", label); hand.type = "button";
            hand.addEventListener("click", async () => { hand.disabled = true;
              try { const next = await api("/works/" + encodeURIComponent(work.work_id) + "/handover", "POST", { to }); if (adoptView(work.work_id, next)) input.focus(); }
              catch (error) { showWorkError(work.work_id, error); } finally { if (hand.isConnected) hand.disabled = false; } });
            rows.push(...metaRow("", hand)); };
          toPlugins.forEach((one) => handOver(readText("workbench.assistant-island.hand-name", { name: one.title }), { kind: "plugin", plugin_id: one.plugin_id }));
          if (work.executor.kind === "plugin") handOver(readText("workbench.assistant-island.back-assistant"), { kind: "assistant" });
        }
      } else {
        // A new work: who carries it and where it lives are chosen here, before its first message.
        const who = choices.executorChoices();
        rows.push(...metaRow(readText("workbench.assistant-island.who-will-do"), kit.segmented(readText("workbench.assistant-island.who-does"), who, targeting.nextExec, (id) => { if (id === targeting.nextExec) return; targeting.nextExec = id; targeting.nextMode = ""; if (id !== "assistant") targeting.nextChar = undefined; paintAim(); paintSum(); })));
        if (choices.allowsCharacter()) rows.push(...metaRow(readText("workbench.assistant-island.role"), characterPicker()));
        if (targeting.nextExec !== "assistant" && choices.modeOffer()) {
          const offer = choices.modeOffer()!;
          if (executorSession(targeting.nextExec)) rows.push(...metaRow(readText("workbench.assistant-island.mode"), document.createTextNode(readText("workbench.assistant-island.continues-session-that-open"))));
          else if (offer.modes.length) rows.push(...metaRow(readText("workbench.assistant-island.mode"), kit.segmented(readText("workbench.assistant-island.mode-first-turn"), choices.modeRows(offer), targeting.nextMode || offer.default_mode, (id) => void choices.applyMode(id))));
        }
        if (session.project && session.project.id !== personalSpaceId) {
          rows.push(...metaRow(readText("workbench.assistant-island.put"), kit.segmented(readText("workbench.assistant-island.new-work-goes"), [{ id: "project", label: session.project.title || readText("workbench.assistant-island.project") }, { id: "personal", label: readText("workbench.assistant-island.personal") }], targeting.nextScope,
            (id) => { if (id === targeting.nextScope) return; targeting.nextChar = undefined; targeting.nextExec = "assistant"; targeting.nextMode = ""; targeting.nextScope = id as Selection["nextScope"]; void choices.ensureExecutors(); paintAim(); paintSum(); })));
        }
      }
      metaEl.replaceChildren(...rows);
    });
  }
  // Something in the side pane wants a look (an object changed or gone, a sub-task waiting, or a suggestion).
  const paintSideDot = (work: AssistantWork | null) => {
    if (!sideDot) return;
    const objects = work && session.view!.objects ? session.view!.objects : [];
    const children = work && session.view!.delegated ? session.view!.delegated : [];
    const look = objects.some((o) => o.state !== "current") || children.some((child) => WAITING.has(child.state) && !represented(session, child.work_id))
      || Boolean(work && (session.view!.memory_candidates === null || session.view!.memory_candidates?.length));
    sideDot.hidden = !look;
  };

  return { eventPlaceholder, paintSum, paintSideDot, detailsPane, setDetails };
}
