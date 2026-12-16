import type { ContextualCandidate, ContextualLayoutPlan, SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import { type ContextApi, newRequestId } from "./api.js";
import { type Bar, tell } from "./bar.js";
import type { Bus } from "./bus.js";
import type { Cards } from "./cards.js";
import { deliver, inHand, type InHand, openAssistant } from "./delivery.js";
import type { Landing } from "./landing.js";
import type { ContextHost, ShowError, Source } from "./types.js";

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
    else if (candidate.origin === "intake") void cards.create(focus, candidate);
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
