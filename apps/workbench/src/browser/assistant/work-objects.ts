import type { AssistantWorkObject, AssistantRelatedWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { Api, Subject, View } from "./types.js";

export const createWorkObjects = ({
  api, joined, open, current, repaint, signal,
}: { signal: AbortSignal; api: Api; joined: Set<string>; open(): boolean; current(): View | null; repaint(): void }) => {
    const objectKey = (object: Subject) => object.kind + ":" + object.id;
    const belongsToWork = (object: Subject) => { const view = current(); return Boolean(view && (view.objects || []).some((item) => item.subject.kind === object.kind && item.subject.id === object.id)); };
    const holds = (object: Subject) => belongsToWork(object) || joined.has(objectKey(object));
    // The strip shows one page object. A project change invalidates even
    // the same kind and id. Ignore replies already in flight on the old page.
    type Related = { key: string; request: AbortController; works: AssistantRelatedWork[]; failed: boolean; denied?: boolean };
    let related: Related | undefined;
    const forgetRelated = (object?: Subject) => {
      if (!related || object && related.key !== objectKey(object)) return;
      related.request.abort();
      related = undefined;
    };
    signal.addEventListener("abort", () => forgetRelated(), { once: true });
    const relatedWorks = (object: Subject) => {
      const key = objectKey(object);
      if (related?.key === key) return related;
      forgetRelated();
      const entry: Related = { key, request: new AbortController(), works: [], failed: false };
      related = entry;
      if (!signal.aborted) void api<{ works: AssistantRelatedWork[] }>("/related?kind=" + encodeURIComponent(object.kind) + "&id=" + encodeURIComponent(object.id),
        "GET", undefined, undefined, entry.request.signal).then(result => {
          if (entry !== related) return;
          entry.works = result.works;
          repaint();
        }, error => {
          if (entry !== related) return;
          entry.failed = true;
          entry.denied = error?.status === 403;
          repaint();
        });
      return entry;
    };
    document.addEventListener("molis:assistant-card-target", (event) => {
      const detail = (event as CustomEvent<{ object: Subject; reply(id: string): void }>).detail, object = detail && detail.object, view = current();
      if (!detail || typeof detail.reply !== "function" || !object || typeof object.kind !== "string" || typeof object.id !== "string") return;
      if (open() && view && view.work.executor?.kind !== "plugin" && holds(object)) detail.reply(view.work.work_id);
    }, { signal });
    let picked: HTMLElement | null = null;
    const say = (node: HTMLElement, focus: object | null) => node.dispatchEvent(new CustomEvent("molis:surface-focus", { bubbles: true, detail: focus }));
    const drop = () => { if (picked) { picked.removeAttribute("aria-current"); say(picked, null); picked = null; } };
    // Picking the card already in hand offers it again (the bar may have been put away): a new context, the same thing.
    const pick = (node: HTMLElement, object: AssistantWorkObject, title: string) => {
      if (picked !== node) { drop(); picked = node; node.setAttribute("aria-current", "true"); }
      const ref = { ...object.subject, title };
      say(node, { context_id: "pick:" + crypto.randomUUID(), plugin_id: "assistant", activity: "selecting", granularity: "object", object: ref,
        targets: [{ kind: "object", role: "object", ref, text: title }], screen: { rect: node.getBoundingClientRect().toJSON(), placement: "below" } });
    };
    document.addEventListener("pointerdown", (event) => { if (picked && !picked.contains(event.target as Node) && !(event.target as Element).closest<HTMLElement>(".mw-ctx, .mw-ctx-menu, .mw-ctx-panel")) drop(); }, { signal });
    const pickable = (node: HTMLElement, object: AssistantWorkObject, title: string) => {
      if (object.state !== "current" && object.state !== "changed") return node;
      // A group, not a button: the card holds its own buttons. Picked, it is the current one.
      node.tabIndex = 0; node.setAttribute("role", "group"); node.setAttribute("aria-label", globalThis.t.text("workbench.assistant-work-objects.pick-up-named", { title }));
      node.addEventListener("click", (event) => {
        const selection = getSelection();
        if ((event.target as Element).closest("button, a") || (selection && !selection.isCollapsed && node.contains(selection.anchorNode))) return;
        pick(node, object, title);
      });
      node.addEventListener("keydown", (event) => {
        if (event.target !== node) return;
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); pick(node, object, title); }
        else if (event.key === "Escape" && picked === node) { event.preventDefault(); event.stopPropagation(); drop(); }
      });
      return node;
    };
    return { objectKey, belongsToWork, holds, relatedWorks, pickable, forgetRelated };
  };
