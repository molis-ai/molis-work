import type { AssistantWork, AssistantWorkCard } from "@molis-ai/molis-work-contracts/services/assistant";
import type { HomeFiguresAnswer, SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { WorkCardThing, WorkCardView } from "../home/work-card.js";
import { el, keyed, workApiPath } from "./stage.js";
import type { Api, Card, Host, Put, ReadText, Session, Subject, View } from "./types.js";

interface Options {
  session: Session; api: Api; host: Host; readText: ReadText;
  renderCard(node: HTMLElement, work: AssistantWork, card: Card): void;
  render(): void;
  /** Makes way for what is opened, where the conversation lies over the page. */
  fold(): void;
  showWorkError(id: string, error: unknown): void;
  /** An address in the space a work is in, whichever this page is of. */
  inPartition(project: string, path: string): string;
  objects: { row(subject: Subject): Promise<string | null>; peek(subject: Subject, trigger: HTMLElement): Promise<void> | void; here(): boolean };
}

/**
 * Several things on one card, in the round that made it (decision 132). Its actions are the round's own action cards, shown here instead of
 * under one another; its objects are looked at through the conversation's own list.
 */
export function createWorkCards({ session, api, host, readText, renderCard, render, fold, showWorkError, inPartition, objects }: Options) {
  const views = new Map<HTMLElement, WorkCardView>();
  const cardOf = (view: View | null, id: string) => view?.work_cards?.find(card => card.card_id === id);
  const adopt = (work: string, next: AssistantWorkCard) => {
    if (session.view?.work.work_id !== work) return;
    session.view.work_cards = session.view.work_cards?.map(card => card.card_id === next.card_id ? next : card);
    if (session.curId === work) render();
  };
  function mount(node: HTMLElement, work: AssistantWork, id: string): WorkCardView | undefined {
    const project = work.scope.project_id, held = () => cardOf(session.view, id), path = workApiPath(work.work_id, "/work-cards/" + encodeURIComponent(id));
    const cardFor = (card: string) => session.view?.cards.find(one => one.card_id === card);
    const titleHere = (subject: Subject) => session.view?.objects.find(object => object.subject.kind === subject.kind && object.subject.id === subject.id)?.title;
    return host.positions?.workCard?.(node, {
      async row(subject) {
        if (objects.here()) return objects.row(subject);
        // This page is of another space: the conversation's own record says what it is called, and pressing it goes there.
        const title = titleHere(subject);
        return title ? `<span class="mw-presentation__row-title" tabindex="0"><strong>${escapeHtml(title)}</strong></span>` : null;
      },
      look: (subject, trigger) => void objects.peek(subject, trigger),
      figures: async (figures, signal) => {
        const answer = await api<HomeFiguresAnswer & { surface_text?: SurfaceHomeDisplay["surface_text"] }>("", "query", { figures }, inPartition(project, "/api/host/surface-home"), signal);
        const { surface_text, ...rest } = answer;
        if (surface_text?.length) await globalThis.molisWorkSurfaceText?.keep(inPartition(project, "/api/ui/locales"), surface_text, signal).catch(() => undefined);
        return rest;
      },
      address: at => inPartition(project, at),
      stands({ id: action }) {
        const status = cardFor(action)?.status;
        return status === "ready" || status === "needs-input" ? { shown: false }
          : status === "dismissed" || !status ? { shown: false, note: readText("workbench.work-card.dismissed") } : { shown: true };
      },
      draw({ id: action }, place) { const card = cardFor(action); if (card) renderCard(place, work, card); },
      arrange: async items => adopt(work.work_id, await api<AssistantWorkCard>(path + "/arrange", "POST", { revision: held()!.revision, items })),
      failed: error => showWorkError(work.work_id, error),
      keep: { kept: () => Boolean(held()?.kept), keep: async () => adopt(work.work_id, await api<AssistantWorkCard>(path + "/keep", "POST", {})),
        async go() {
          const now = await api<AssistantWorkCard>(path + "/find", "POST", {});
          adopt(work.work_id, now);
          if (!now.kept) host.showToast?.(readText("workbench.work-card.not-there"));
          else if (session.project?.id === project && host.goHome) { fold(); host.goHome(now.kept); } else location.assign("/projects/" + encodeURIComponent(project) + "/");
        } },
    });
  }
  return {
    /** Whether an action card stands on one of these: it is shown there and nowhere else. */
    holds: (card: Card) => Boolean(card.on_card && host.positions?.workCard && cardOf(session.view, card.on_card)),
    render(parent: HTMLElement, work: AssistantWork, run: string, put: Put) {
      const cards = host.positions?.workCard ? (session.view?.work_cards ?? []).filter(card => card.run_id === run) : [];
      for (const child of [...parent.children] as HTMLElement[]) if (child.dataset.workCard && !cards.some(card => card.card_id === child.dataset.workCard)) child.remove();
      for (const [node, view] of views) if (!node.isConnected) { view.destroy(); views.delete(node); }
      for (const card of cards) {
        const node = keyed(parent, "data-work-card", card.card_id, () => el("section", "assistant-work-card")), view = views.get(node) ?? mount(node, work, card.card_id);
        if (!view) continue;
        views.set(node, view); node.setAttribute("aria-label", card.title);
        view.update({ title: card.title, said: card.summary, things: card.items.map((item): WorkCardThing => {
          if (item.kind !== "action") return item;
          const action = session.view!.cards.find(one => one.card_id === item.card_id);
          return { kind: "action", id: item.card_id, title: action?.title ?? "", summary: action?.summary ?? "", off: item.off };
        }) });
        put(node);
      }
    },
    /** What is on them may have changed. */
    refresh() { for (const view of views.values()) view.refresh(); },
    dispose() { for (const view of views.values()) view.destroy(); views.clear(); },
  };
}
