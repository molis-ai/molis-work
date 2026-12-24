import { requiredHandoffFact, type AssistantHandoffCheck, type AssistantHandoffFact, type AssistantHandoffPreview } from "@molis-ai/molis-work-contracts/services/assistant";
import { el, workApiPath } from "./stage.js";
import type { Api, Problem, Put, ReadText, View } from "./types.js";

// Prologue DEFAULT_WORKING_WINDOW.triggerRatio, the point where compaction may start.
const HANDOFF_WINDOW = 0.75;

export function withdrawnCard(say: ReadText, summary: string) {
  const card = el("article", "assistant-card assistant-card--review");
  card.append(el("strong", "", summary), el("p", "", say("workbench.handoff.withdrawn")));
  return card;
}

function handoffLine(say: ReadText, names: Record<AssistantHandoffFact["kind"], string>, fact: AssistantHandoffFact, brought = false) {
  const text = el("span", "assistant-handoff-text");
  text.append(el("small", "", brought && fact.kind === "approval" ? say("workbench.handoff.again") : names[fact.kind]), document.createTextNode(fact.text));
  return text;
}

function createHandoffChecks(api: Api, say: ReadText, reload: () => Promise<void>, error: (cause: unknown) => void, currentId: () => string | undefined) {
  const checks = el("section", "assistant-handoff-checks");
  checks.setAttribute("aria-live", "polite");
  let checkStamp = "";
  return (view: View | null, put: Put) => {
    const items = view?.handoff_checks;
    if (!view || !items?.length) { checks.remove(); checkStamp = ""; return; }
    const current = JSON.stringify([currentId(), items, view.work.archived]);
    if (current !== checkStamp) {
      const pending = items.some(item => item.state === "pending");
      checks.toggleAttribute("data-pending", pending);
      checks.replaceChildren(el("strong", "", pending ? say("workbench.handoff.first") : say("workbench.handoff.checked")),
        el("div", "assistant-handoff-note", pending ? say("workbench.handoff.paused") : say("workbench.handoff.resumed")));
      items.forEach((item, index) => {
        const row = el("div", "assistant-handoff-operation");
        row.append(el("span", "assistant-handoff-text", item.title));
        if (item.state === "pending" && !view.work.archived) {
          const button = el("button", "mw-btn mw-btn--secondary mw-btn--sm", say("workbench.handoff.check"));
          const note = el("small", "assistant-handoff-note");
          button.type = "button";
          button.onclick = () => globalThis.molisBusy(button, async () => {
            const work = view.work;
            try {
              const route = "/projects/" + encodeURIComponent(work.scope.project_id) + "/api/assistant" + workApiPath(work.work_id, "/handoff-check");
              const result = await api<Pick<AssistantHandoffCheck, "state">>("", "POST", { index }, route);
              if (work.work_id !== currentId()) return;
              if (result.state === "pending") note.textContent = say("workbench.handoff.waiting");
              else await reload();
            } catch (cause) { if (work.work_id === currentId()) error(cause); }
          });
          row.append(button, note);
        } else {
          row.append(el("span", "assistant-handoff-result", item.state === "completed" ? say("workbench.handoff.completed")
            : item.state === "failed" ? say("workbench.handoff.failed") : say("workbench.handoff.unconfirmed")));
        }
        checks.append(row);
      });
      checkStamp = current;
    }
    put(checks);
  };
}

function buildHandoffChoices(
  preview: AssistantHandoffPreview, say: ReadText, changed: boolean,
  line: (fact: AssistantHandoffFact) => HTMLElement,
  onStay: () => void,
  onStart: (omit: number[], stay: HTMLButtonElement, start: HTMLButtonElement) => Promise<void>,
) {
  const fixed = el("div", "assistant-handoff-fixed"), rows = el("div", "assistant-handoff-rows");
  const omit = new Set<number>();
  preview.facts.forEach((fact, index) => {
    if (requiredHandoffFact(fact)) { fixed.append(line(fact)); return; }
    const label = el("label", "mw-check-row"), check = el("input", "mw-check");
    check.type = "checkbox"; check.checked = true;
    check.onchange = () => { if (check.checked) omit.delete(index); else omit.add(index); };
    label.append(check, line(fact)); rows.append(label);
  });
  const stay = el("button", "mw-btn mw-btn--ghost", say("workbench.handoff.stay"));
  const start = el("button", "mw-btn mw-btn--primary", say("workbench.handoff.start"));
  stay.onclick = onStay; start.disabled = preview.busy;
  start.onclick = () => onStart([...omit].sort((a, b) => a - b), stay, start);
  const actions = el("div", "assistant-folder-actions");
  actions.append(stay, start);
  const choices = el("div", "assistant-handoff-choices");
  choices.append(el("strong", "", say("workbench.handoff.pick")));
  if (changed) choices.append(el("p", "assistant-handoff-note", say("workbench.handoff.changed")));
  if (preview.facts.some(item => item.kind === "unknown")) choices.append(el("p", "assistant-handoff-note", say("workbench.handoff.explain")));
  if (fixed.childElementCount) { fixed.prepend(el("small", "", say("workbench.handoff.kept"))); choices.append(fixed); }
  choices.append(rows);
  if (preview.busy) choices.append(el("p", "", say("workbench.handoff.busy")));
  return { choices, actions, stay };
}

export function createHandoff(api: Api, say: ReadText, side: HTMLElement, panel: HTMLElement,
  switchTo: (id: string | null) => Promise<void>, reload: () => Promise<void>, error: (cause: unknown) => void, signal?: AbortSignal,
  flight?: { begin(source: string): void; end(source: string, succeeded: boolean): boolean },
  /** Brings a closed column into view for the choice, and returns what puts it away again. */
  reveal?: () => (() => void) | undefined) {
  const names: Record<AssistantHandoffFact["kind"], string> = {
    request: say("workbench.handoff.request"), later: say("workbench.handoff.later"), history: say("workbench.handoff.history"), decision: say("workbench.handoff.decision"),
    file: say("workbench.handoff.file"), todo: say("workbench.handoff.todo"), correction: say("workbench.handoff.correction"),
    approval: say("workbench.handoff.approval"), unknown: say("workbench.handoff.unconfirmed"),
  };
  const line = (fact: AssistantHandoffFact, brought = false) => handoffLine(say, names, fact, brought);
  const carried = el("details", "mw-disclosure assistant-handoff-carried"), end = el("div", "assistant-handoff-end");
  // Going on elsewhere is something done to the conversation, so it stands in its own menu; only a conversation that is nearly full says so at its end.
  const entry = panel.querySelector<HTMLButtonElement>("[data-assistant-handoff]"), open = el("button", "mw-btn mw-btn--ghost mw-btn--sm", say("workbench.handoff.open"));
  const reason = el("span", "", say("workbench.handoff.full"));
  const box = el("section", "assistant-handoff");
  box.setAttribute("aria-label", say("workbench.handoff.pick"));
  let putAway: (() => void) | undefined, wasMax = false, id: string | undefined, active = false, project: string | undefined, stamp = "";
  const showChecks = createHandoffChecks(api, say, reload, error, () => id);
  const place = () => {
    const split = active && panel.dataset.layout === "split";
    side.toggleAttribute("data-handoff", split);
    const full = end.hasAttribute("data-full");
    open.hidden = reason.hidden = active || !full;
    end.hidden = !full && (!active || split);
    if (!active) { putAway = undefined; box.remove(); return; }
    const target = split ? side : end;
    // The column can be closed on the way in: when the choice moves there, and when the sheet it stands in is maximized.
    const max = panel.hasAttribute("data-max"), entered = box.parentElement !== target || max !== wasMax;
    wasMax = max;
    if (!entered) return;
    if (box.parentElement !== target) target.append(box);
    if (split) putAway = reveal?.() ?? putAway;
  };
  if (!signal?.aborted) {
    const layout = new MutationObserver(place);
    layout.observe(panel, { attributes: true, attributeFilter: ["data-layout"] });
    signal?.addEventListener("abort", () => layout.disconnect(), { once: true });
  }
  const close = () => { const back = putAway; active = false; place(); back?.(); (open.hidden ? panel.querySelector<HTMLElement>("[data-assistant-more]") : open)?.focus({ preventScroll: true }); };
  open.onclick = () => previewHandoff();
  entry?.addEventListener("click", () => { void previewHandoff(); }, signal ? { signal } : {});
  async function previewHandoff(changed = false) {
    const source = id;
    if (!source || !project || open.disabled) return;
    const route = "/projects/" + encodeURIComponent(project) + "/api/assistant" + workApiPath(source, "/handoff");
    open.disabled = true;
    try {
      const preview = await api<AssistantHandoffPreview>("", "GET", undefined, route);
      if (source !== id) return;
      const { choices, actions, stay } = buildHandoffChoices(preview, say, changed, fact => line(fact), close, async (omit, stayBtn, startBtn) => {
        stayBtn.disabled = startBtn.disabled = true;
        flight?.begin(source);
        try {
          const next = await api<{ work_id: string }>("", "POST", { revision: preview.revision, omit }, route);
          const shouldSwitch = source === id;
          flight?.end(source, true);
          if (shouldSwitch) { active = false; place(); await switchTo(next.work_id); }
        } catch (cause) {
          if (flight?.end(source, false) || source !== id) return;
          close();
          const { code } = cause as Problem;
          if (code && ["assistant.stale", "assistant.busy", "assistant.conflict", "assistant.state", "actions.conflict"].includes(code)) await previewHandoff(true);
          else error(cause);
        } finally { stayBtn.disabled = startBtn.disabled = false; }
      });
      box.replaceChildren(choices, actions);
      active = true; place();
      (box.querySelector("input") ?? stay).focus({ preventScroll: true });
      if (box.parentElement === end) box.scrollIntoView({ block: "nearest" });
    } catch (cause) { if (source === id) error(cause); }
    finally { open.disabled = false; }
  }
  end.append(reason, open);
  return {
    before(view: View | null, put: Put) {
      if (view?.work.work_id !== id) {
        active = false; id = view?.work.work_id; project = view?.work.scope.project_id; stamp = ""; place();
      }
      if (!view?.rounds.length) showChecks(view, put);
      if (!view?.handoff?.length) { carried.remove(); return; }
      if (stamp !== id) {
        carried.open = !view.rounds.length;
        carried.replaceChildren(el("summary", "", say("workbench.handoff.brought")), ...view.handoff.map(fact => line(fact, true)));
        const source = view.handoff_source;
        if (source) {
          const original = el("button", "mw-btn mw-btn--ghost mw-btn--sm", say("workbench.handoff.original"));
          original.type = "button";
          original.onclick = async () => {
            original.disabled = true;
            try {
              const old = await api(workApiPath(source));
              if (id !== view.work.work_id) return;
              if (!old.withdrawn_reviews?.length) throw new Error(say("workbench.handoff.unavailable"));
              original.replaceWith(...old.withdrawn_reviews.map(review => withdrawnCard(say, review.summary)));
            } catch (cause) { if (id === view.work.work_id) error(cause); }
            finally { original.disabled = false; }
          };
          carried.append(original);
        }
        stamp = view.work.work_id;
      }
      put(carried);
    },
    after(view: View | null, put: Put) {
      const work = view?.work, last = view?.rounds.at(-1);
      if (last) showChecks(view, put);
      if (!work?.session_id || work.archived || work.executor.kind !== "assistant" || work.reply_target || work.delegated_by || !last) {
        active = false; place(); end.remove(); if (entry) entry.hidden = true; return;
      }
      const used = last.usage?.context, size = last.model?.window_tokens;
      end.toggleAttribute("data-full", !!size && !!used && used.coverage !== "unknown" && used.tokens >= size * HANDOFF_WINDOW);
      if (entry) entry.hidden = false;
      place(); put(end);
    },
  };
}
