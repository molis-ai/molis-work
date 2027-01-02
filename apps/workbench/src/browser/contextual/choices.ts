import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ContextualCandidate, ContextualDraft, ContextualLayoutPlan, SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import type { PlacementOpen } from "@molis-ai/molis-work-contracts/services/placement";
import {
  deliver,
  inHand,
  newRequestId,
  openAssistant,
  selectionMaterial,
  type ContextApi,
  type ContextHost,
  type InHand,
  type KnownSurfaces,
  type Prepared,
  type ShowError,
  type Source,
} from "./api.js";
import { tell, type Bar, type Bus, type Landing } from "./bus.js";
import { actionNote } from "./view.js";
import { readCreated, type IntakeReceipt } from "../plugin-frame/intake-receipts.js";
import { cardTarget } from "./card-target.js";
import { loadMake, type MadeReport, type MakeRect } from "./make-loader.js";

type Entry = Pick<ContextualCandidate, "key" | "title"> & { hint?: string; intake_id?: string };
interface CardAction { label: string; primary?: boolean; run(): Promise<void> }
interface Placement {
  openObject(open: PlacementOpen, title: string): void;
  card(title: string, detail: unknown, actions: CardAction[], tone: "done" | "error", onDismiss?: () => void): HTMLElement;
}

export function createCards(api: ContextApi, landing: Landing, error: ShowError) {
  // Repeated choices keep their request ID. Each completion card owns its own undo token.
  const made = new Map<string, { request_id: string; busy: boolean }>();

  async function suggest(focus: SurfaceFocus, candidate: Entry, offer: Prepared | ContextualDraft) {
    const source = { surface: focus.plugin_id, title: focus.object.title || "" };
    const card = {
      title: candidate.title, summary: offer.summary || candidate.hint, reference: offer.action, input: offer.input,
      ...(offer.editable ? { editable: offer.editable } : {}),
      ...(offer.missing?.length ? { missing: offer.missing.map(item => typeof item === "string"
        ? { field: item, question: globalThis.t.text("workbench.context-bus.fill-field", { field: item }) } : item) } : {}),
      source_object: focus.object, materials: [selectionMaterial(focus, globalThis.t.text("workbench.context-bus.selection"))],
    };
    const work_id = cardTarget(focus.object);
    const placed = await api.card({ source, card, ...(work_id ? { work_id } : {}) });
    openAssistant({ work_id: placed.work_id });
  }

  async function openCreated(subject: ActionSubject, receipt?: IntakeReceipt) {
    const place = (globalThis as typeof globalThis & { molisPlacement: Placement }).molisPlacement;
    const view = await readCreated(subject, receipt);
    if (!view.open) throw new Error(globalThis.t.text("common.error.subject-unavailable"));
    place.openObject(view.open, view.title);
  }

  async function create(focus: SurfaceFocus, candidate: Entry, requestId?: string, receipt?: IntakeReceipt) {
    const previous = receipt?.previous;
    if (previous) return openCreated(previous, receipt).catch(error);
    // A view click can reach us after the undo, including while the surface declaration loads.
    if (receipt?.openOnly) return;
    const id = focus.context_id + "\n" + candidate.key;
    const held = made.get(id) ?? { request_id: requestId || newRequestId(), busy: false };
    if (held.busy) return;
    made.set(id, held);
    held.busy = true;
    try {
      const out = await api.create({
        focus, ...landing.forFocus(focus), request_id: held.request_id,
        ...(candidate.intake_id ? { intake_id: candidate.intake_id } : { key: candidate.key }),
      });
      if (!out.created) {
        made.delete(id);
        await suggest(focus, candidate, out.draft);
        return;
      }
      const forget = out.subject && receipt?.remember(out.subject);
      finished({ title: globalThis.t.text("workbench.context-bus.done-verb", { verb: candidate.title || out.draft.title }),
        detail: out.draft.summary || "", made: [{ subject: out.subject, undo_token: out.undo_token }] }, () => { made.delete(id); forget?.(); });
    } catch (reason) {
      made.delete(id);
      error(reason);
    } finally {
      held.busy = false;
    }
  }
  /** Says what was made or added, with the way to it, back from it and to somewhere else. */
  function finished(report: MadeReport, undone?: () => void) {
    // Placement is mounted by the shell immediately after the context toolbar.
    const place = (globalThis as typeof globalThis & { molisPlacement: Placement }).molisPlacement;
    const { title, detail, elsewhere } = report, actions: CardAction[] = [];
    const subject = report.made.length === 1 ? report.made[0]!.subject : undefined;
    if (subject) actions.push({
      label: globalThis.t.text("common.control.open"), primary: true,
      run: () => openCreated(subject),
    });
    let tokens = report.made.flatMap(one => one.undo_token ?? []);
    if (tokens.length && tokens.length === report.made.length) actions.push({
      label: globalThis.t.text("workbench.context-bus.undo"),
      async run() {
        const held = tokens;
        tokens = [];
        if (!held.length) return;
        // Each is taken back by itself: one that has been changed since stays, and the card says it could not be.
        const kept: unknown[] = [];
        for (const token of held) await api.undo(token).catch(reason => { kept.push(reason); });
        if (!kept.length) undone?.();
        if (kept.length) place.card(globalThis.t.text("workbench.context-bus.could-not-undo"), kept[0], [], "error");
        else place.card(globalThis.t.text("workbench.context-bus.undone"), detail, [], "done");
      },
    });
    // The new panel takes the undo with it: what was made is taken back only once it has been made somewhere else.
    if (elsewhere) actions.push({ label: globalThis.t.text("workbench.make.move"), async run() { tokens = []; elsewhere(() => finished(report, undone)); } });
    const shown = elsewhere ? [detail, globalThis.t.text("workbench.make.move-hint")].filter(Boolean).join(" · ") : detail;
    place.card(title, shown, actions, "done", tokens.length ? () => { for (const token of tokens) void api.dismissUndo(token); } : undefined);
  }

  /** One line about what letting go did, with the way back, clear of the place it went to. */
  function said(message: string, undo: () => void, clearOf: string) {
    const place = (globalThis as typeof globalThis & { molisPlacement: Placement }).molisPlacement;
    place.card(message, "", [{ label: globalThis.t.text("workbench.context-bus.undo"), run: async () => undo() }], "done").dataset.clearOf = clearOf;
  }

  function failed(title: string, why: unknown) {
    (globalThis as typeof globalThis & { molisPlacement: Placement }).molisPlacement.card(title, why, [], "error");
  }

  /** 「建」: opens from the words in hand; the panel is fetched the first time. */
  function make(focus: SurfaceFocus, key: string, element: Element | null | undefined, closed: (put_away: boolean) => void) {
    const selection = getSelection(), range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0).cloneRange() : undefined;
    const held = document.activeElement;
    const rect = (): MakeRect | null => {
      const at = range?.startContainer.isConnected ? range.getBoundingClientRect() : focus.screen?.rect;
      return at && (at.right > at.left || at.bottom > at.top) ? at : element?.isConnected ? element.getBoundingClientRect() : null;
    };
    void loadMake().then(client => client.open({ api, rect, done: finished, failed, from: { focus, key, ...landing.forFocus(focus) }, back(to) {
      closed(to === "selection");
      if (!to) return;
      if (held instanceof HTMLElement && held.isConnected) held.focus({ preventScroll: true });
      if (to !== "selection" || !range?.startContainer.isConnected) return;
      const now = getSelection();
      now?.removeAllRanges(); now?.addRange(range);
    } }), reason => { closed(true); error(reason); });
  }
  return { create, suggest, make, finished, failed, said };
}

export type Cards = ReturnType<typeof createCards>;

export function createChoices(host: ContextHost, api: ContextApi, bus: Bus, bar: Bar, landing: Landing, cards: Cards, error: ShowError) {
  function prepare(focus: SurfaceFocus, key: string, pane_id: string) {
    return api.prepare({ pane_id, focus, key, request_id: newRequestId() });
  }

  function offerCard(focus: SurfaceFocus, candidate: ContextualCandidate, pane: string, fallback: InHand) {
    void prepare(focus, candidate.key, pane).then(offer => cards.suggest(focus, candidate, offer)).catch(() => openAssistant(fallback));
  }

  /** Only called for a person's choice on the toolbar or in the Assistant. */
  function settle(focus: SurfaceFocus, candidate: ContextualCandidate, source?: Source) {
    const pane = source?.pane ?? "assistant-start";
    bus.remember(candidate.key);
    // Attach and intake may also be records, but their owners handle preview and confirmation.
    if (candidate.origin === "attach") void landing.choose(focus, candidate);
    // A proposal is confirmed on the Assistant's card; anything else is shown, changed and made where the person is.
    else if (candidate.origin === "intake" && candidate.always_card) void cards.create(focus, candidate);
    else if (candidate.origin === "intake") { bar.stepAside(); cards.make(focus, candidate.key, source?.element, bar.stepBack); }
    else if (candidate.action.capability_id === "search.query" && host.openSearch) {
      void prepare(focus, candidate.key, pane).then(offer => host.openSearch?.((offer.input as { query?: string })?.query)).catch(error);
    } else if (candidate.apply === "record") {
      void prepare(focus, candidate.key, pane).then(offer => cards.suggest(focus, candidate, offer)).catch(error);
    } else if (source?.frame) {
      tell(source.frame, { type: "workbench-context-action-chosen", context_id: focus.context_id, candidate });
    } else {
      const offered = source ? candidate : { ...candidate, scope: "object" as const };
      void deliver(api, "main", focus, offered, source?.element).then(fallback => {
        if (fallback) offerCard(focus, candidate, pane, fallback);
      });
    }
  }

  function choose(key: string, plan: ContextualLayoutPlan | null = bar.plan) {
    const current = bus.current();
    if (!current || !plan) return;
    const { focus, source } = current;
    // A keystroke left the previous row visible. Update it without acting on that stale click.
    if (plan.context_id !== focus.context_id) { bus.flush(); return; }
    const candidate = plan.candidates.find(item => item.key === key);
    if (!candidate?.available) return;
    void api.signal(source.pane, focus, key, "accepted");
    settle(focus, candidate, source);
  }

  return {
    choose,
    chooseFrom(contextId: string, key: string) {
      if (bus.current()?.focus.context_id === contextId && typeof key === "string") choose(key, bar.plan ?? bar.published);
    },
    chooseObject: (focus: SurfaceFocus, candidate: ContextualCandidate) => settle(focus, candidate),
    unhandled(contextId: string, key: string, detail: InHand) {
      const current = bus.current(), candidate = bar.plan?.candidates.find(item => item.key === key);
      if (!current || !candidate || current.focus.context_id !== contextId) { openAssistant(detail); return; }
      offerCard(current.focus, candidate, current.source.pane, detail);
    },
    bringToAssistant() {
      const focus = bus.current()?.focus;
      if (focus) openAssistant({ ...inHand(focus), open: false });
    },
  };
}

export type Choices = ReturnType<typeof createChoices>;

type ObjectContext = { object?: SurfaceFocus["object"]; plugin_id?: string; draft_text?: string };

export function focusFor(context?: ObjectContext): SurfaceFocus | null {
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

function starterItems(plan: ContextualLayoutPlan, pluginId: string) {
  const byKey = new Map(plan.candidates.map(item => [item.key, item]));
  return [...plan.primary, ...plan.more.flatMap(group => group.keys)]
    .map(key => byKey.get(key)).filter((item): item is ContextualCandidate => !!item?.available).slice(0, 4)
    .map(item => ({ key: item.key, label: item.title, hint: item.hint, metered: Boolean(item.metered), kind: actionNote(item, pluginId, globalThis.t.text) || undefined }));
}

/** An Assistant starter reuses the passage plan, or asks only for rules for the open object. */
export function listenToStarters(
  records: ContextHost["records"], api: ContextApi, bus: Bus, bar: Bar, choices: Choices, error: ShowError,
) {
  let last: { plan: ContextualLayoutPlan; focus: SurfaceFocus; at: number } | undefined;
  let sequence = 0;

  function answer(request_id: string, object_key: string, suggestions: ReturnType<typeof starterItems>) {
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
      answer(id, active.context_id, starterItems(plan, active.plugin_id));
      return;
    }
    const focus = focusFor(detail?.context);
    if (!focus?.plugin_id) { answer(id, "", []); return; }
    if (last && last.focus.context_id === focus.context_id && Date.now() - last.at < 15000) {
      answer(id, focus.context_id, starterItems(last.plan, focus.plugin_id));
      return;
    }
    const seq = ++sequence;
    void api.candidates({ pane_id: "assistant-start", focus }).then(out => {
      if (seq !== sequence) return;
      last = { focus, plan: out.plan, at: Date.now() };
      answer(id, focus.context_id, starterItems(out.plan, focus.plugin_id));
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

/** A plugin page's 「说一句就建」 (`data-context-new`): the sentence is written in the platform's panel, over the page. */
export function listenToNew(api: ContextApi, cards: Cards, error: ShowError) {
  document.addEventListener("molis:context-new", event => {
    const detail = (event as CustomEvent<{ intake_id: string; plugin_id?: string; text?: string; rect?: MakeRect; made?: () => void }>).detail;
    const control = event.target instanceof Element ? event.target : null;
    // A plugin's frame is named by the page that mounted it; a page of the platform's own by its surface.
    const plugin_id = detail?.plugin_id ?? control?.closest("[data-work-surface]")?.getAttribute("data-work-surface"), intake_id = detail?.intake_id;
    if (!control || !plugin_id || typeof intake_id !== "string" || !intake_id) return;
    const held = document.activeElement;
    void loadMake().then(client => client.open({ api, from: { plugin_id, intake_id, text: String(detail.text || "") },
      rect: () => detail.rect ?? (control.isConnected ? control.getBoundingClientRect() : null),
      back: to => { if (to && held instanceof HTMLElement && held.isConnected) held.focus({ preventScroll: true }); },
      failed: cards.failed, done: report => { detail.made?.(); cards.finished(report); } }), error);
  });
  document.addEventListener("click", event => {
    const control = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-context-new]") : null;
    if (!control || control.disabled || event.defaultPrevented) return;
    event.preventDefault();
    control.dispatchEvent(new CustomEvent("molis:context-new", { bubbles: true, detail: { intake_id: control.dataset.contextNew, text: control.dataset.contextText,
      made: () => control.dispatchEvent(new CustomEvent("molis:context-made", { bubbles: true })) } }));
  });
}

/** The plugin control names an entry. The surface's declaration supplies the owner and object kind. */
export function listenToIntake(known: KnownSurfaces, cards: Cards, error: ShowError) {
  document.addEventListener("molis:context-intake", event => {
    const detail = (event as CustomEvent<{ intake_id: string; id: string; title?: string; text?: string; receipt?: IntakeReceipt }>).detail;
    const surface = event.target instanceof Element ? event.target.closest("[data-work-surface]") : null;
    const intake = typeof detail?.intake_id === "string" ? detail.intake_id : "", id = typeof detail?.id === "string" ? detail.id : "";
    if (!surface || !intake || !id) return;
    const title = String(detail.title || "").trim(), text = String(detail.text || "");
    void known().then(declared => {
      const entry = declared[surface.getAttribute("data-work-surface")!];
      if (!entry) throw new Error(globalThis.t.text("workbench.context-bus.page-has-not-declared-its-objects-so-cannot"));
      const focus = focusFor({ plugin_id: entry.plugin_id, object: { kind: entry.kind, id, ...(title ? { title } : {}) }, draft_text: text || title });
      if (!focus) throw new Error(globalThis.t.text("workbench.context-bus.there-nothing-put"));
      void cards.create(focus, { key: "intake:" + intake, intake_id: intake, title: "" }, ("intake:" + intake + ":" + entry.kind + ":" + id).slice(0, 120), detail.receipt);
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
