import type { AssistantWorkObject, AssistantRelatedWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { Api, Subject, View } from "./types.js";

export const createWorkObjects = ({
  api, joined, open, current, repaint, signal,
}: { signal: AbortSignal; api: Api; joined: Set<string>; open(): boolean; current(): View | null; repaint(): void }) => {
    const objectKey = (object: Subject) => object.kind + ":" + object.id;
    const belongsToWork = (object: Subject) => { const view = current(); return Boolean(view && (view.objects || []).some((item) => item.subject.kind === object.kind && item.subject.id === object.id)); };
    const holds = (object: Subject) => belongsToWork(object) || joined.has(objectKey(object));
    // The works an object belongs to, kept for ten seconds; a change to the object forgets them.
    const relatedCache = new Map<string, { at: number; works: AssistantRelatedWork[] }>();
    const relatedWorks = (object: Subject) => {
      const key = objectKey(object), held = relatedCache.get(key);
      if (held && Date.now() - held.at < 10000) return held.works;
      relatedCache.set(key, { at: Date.now(), works: held ? held.works : [] });
      api<{ works: AssistantRelatedWork[] }>("/related?kind=" + encodeURIComponent(object.kind) + "&id=" + encodeURIComponent(object.id))
        .then((res) => { relatedCache.set(key, { at: Date.now(), works: res.works || [] }); repaint(); }).catch(() => {});
      return held ? held.works : [];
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
    return { objectKey, belongsToWork, holds, relatedWorks, pickable, forgetRelated: (object: Subject) => relatedCache.delete(objectKey(object)) };
  };
