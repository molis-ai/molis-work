import type { ContextualCandidate, ContextualLayoutPlan, SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import type { ContextApi } from "./api.js";
import type { Bar } from "./bar.js";
import type { Bus } from "./bus.js";
import type { Cards } from "./cards.js";
import type { Choices } from "./choices.js";
import type { KnownSurfaces } from "./surfaces.js";
import type { ContextHost, ShowError } from "./types.js";

type ObjectContext = { object?: SurfaceFocus["object"]; plugin_id?: string; draft_text?: string };

function focusFor(context?: ObjectContext): SurfaceFocus | null {
  const object = context?.object;
  if (!object || typeof object.kind !== "string" || typeof object.id !== "string" || !object.kind || !object.id) return null;
  const text = typeof context.draft_text === "string" && context.draft_text.trim() ? context.draft_text : object.title || "";
  return {
    context_id: ("start:" + object.kind + ":" + object.id + ":" + (object.version === undefined ? "" : String(object.version))).slice(0, 240),
    plugin_id: String(context.plugin_id || ""), activity: "browsing", granularity: "object",
    object: { kind: object.kind, id: object.id, ...(object.version !== undefined ? { version: object.version } : {}),
      ...(object.title ? { title: String(object.title) } : {}) },
    targets: [{ kind: "object", role: "object", text: String(text) }],
  };
}

function items(plan: ContextualLayoutPlan, pluginId: string) {
  const byKey = new Map(plan.candidates.map(item => [item.key, item]));
  return [...plan.primary, ...plan.more.flatMap(group => group.keys)]
    .map(key => byKey.get(key)).filter((item): item is ContextualCandidate => !!item?.available).slice(0, 4)
    .map(item => ({ key: item.key, label: item.title, hint: item.hint,
      ...(item.source.provider_id !== pluginId ? { kind: item.provider_title } : {}) }));
}

/** An Assistant starter reuses the passage plan, or asks only for rules for the open object. */
export function listenToStarters(
  records: ContextHost["records"], api: ContextApi, bus: Bus, bar: Bar, choices: Choices, error: ShowError,
) {
  let last: { plan: ContextualLayoutPlan; focus: SurfaceFocus; at: number } | undefined;
  let sequence = 0;

  function answer(request_id: string, object_key: string, suggestions: ReturnType<typeof items>) {
    if (records && suggestions.length) records.record({
      fact: "ui.candidates", stage: "presented", work: { work_ref: "ui:starters:" + request_id.slice(0, 200) },
      subjects: suggestions.map(item => records.subject("context_action", item.key)),
      detail: { list: "starters", count: suggestions.length },
    });
    document.dispatchEvent(new CustomEvent("molis:assistant-starters", { detail: { request_id, object_key, items: suggestions } }));
  }

  document.addEventListener("molis:assistant-starters-request", event => {
    const detail = (event as CustomEvent<{ context?: ObjectContext; request_id?: string }>).detail;
    const id = typeof detail?.request_id === "string" ? detail.request_id : "";
    const plan = bar.plan ?? bar.published, active = bus.current()?.focus;
    if (active && plan?.context_id === active.context_id) {
      answer(id, active.context_id, items(plan, active.plugin_id));
      return;
    }
    const focus = focusFor(detail?.context);
    if (!focus?.plugin_id) { answer(id, "", []); return; }
    if (last && last.focus.context_id === focus.context_id && Date.now() - last.at < 15000) {
      answer(id, focus.context_id, items(last.plan, focus.plugin_id));
      return;
    }
    const seq = ++sequence;
    void api.candidates({ pane_id: "assistant-start", focus }).then(out => {
      if (seq !== sequence) return;
      last = { focus, plan: out.plan, at: Date.now() };
      answer(id, focus.context_id, items(out.plan, focus.plugin_id));
    }).catch(() => { if (seq === sequence) answer(id, focus.context_id, []); });
  });
  document.addEventListener("molis:assistant-starter-choose", event => {
    const detail = (event as CustomEvent<{ object_key: string; key: string }>).detail;
    if (typeof detail?.object_key !== "string" || typeof detail.key !== "string") return;
    const { object_key, key } = detail;
    if (bus.current()?.focus.context_id === object_key) { choices.chooseFrom(object_key, key); return; }
    const candidate = last?.focus.context_id === object_key ? last.plan.candidates.find(item => item.key === key) : null;
    if (!last || !candidate?.available) {
      error(new Error(candidate ? candidate.reason || globalThis.t.text("workbench.context-bus.unavailable")
        : globalThis.t.text("workbench.context-bus.action-no-longer-offered-what-have-open")));
      return;
    }
    choices.chooseObject(last.focus, candidate);
  });
}

/** The plugin control names an entry. The surface's declaration supplies the owner and object kind. */
export function listenToIntake(known: KnownSurfaces, cards: Cards, error: ShowError) {
  document.addEventListener("molis:context-intake", event => {
    const detail = (event as CustomEvent<{ intake_id: string; id: string; title?: string; text?: string }>).detail;
    const surface = event.target instanceof Element ? event.target.closest("[data-work-surface]") : null;
    const intake = typeof detail?.intake_id === "string" ? detail.intake_id : "", id = typeof detail?.id === "string" ? detail.id : "";
    if (!surface || !intake || !id) return;
    const title = String(detail.title || "").trim(), text = String(detail.text || "");
    void known().then(declared => {
      const entry = declared[surface.getAttribute("data-work-surface")!];
      if (!entry) throw new Error(globalThis.t.text("workbench.context-bus.page-has-not-declared-its-objects-so-cannot"));
      const focus = focusFor({ plugin_id: entry.plugin_id, object: { kind: entry.kind, id, ...(title ? { title } : {}) }, draft_text: text || title });
      if (!focus) throw new Error(globalThis.t.text("workbench.context-bus.there-nothing-put"));
      void cards.create(focus, { key: "intake:" + intake, intake_id: intake, title: "" }, ("intake:" + intake + ":" + entry.kind + ":" + id).slice(0, 120));
    }).catch(error);
  });
  document.addEventListener("click", event => {
    const control = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-context-intake]") : null;
    if (!control || control.disabled || event.defaultPrevented) return;
    event.preventDefault();
    const data = control.dataset;
    control.dispatchEvent(new CustomEvent("molis:context-intake", { bubbles: true, detail: {
      intake_id: data.contextIntake, id: data.contextId, title: data.contextTitle, text: data.contextText,
    } }));
  });
}
