import { assistantMaterialVersion, type AssistantMaterial, type AssistantMaterialText, type AssistantWorkObject } from "@molis-ai/molis-work-contracts/services/assistant";
import { citedLineRange, sourceList, sourcePreviews } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Preview as FilePreview } from "../side-tools/files/sources.js";
import { createMaterialTitle } from "./attachments.js";
import type { createSideKit } from "./side-kit.js";
import { el, keyed, type el as element } from "./stage.js";
import type { Api, Host, ReadText, Round, Session, View } from "./types.js";
import { workUrl } from "./work-stream.js";
import { toastFailure } from "../browser-utils.js";

const MATERIAL_KIND = {
  image: "workbench.assistant-island.material-kind-image", file: "workbench.assistant-island.material-kind-file", method: "workbench.assistant-island.material-kind-method",
  capability: "workbench.assistant-island.material-kind-capability", text: "workbench.assistant-island.material-kind-text", selection: "workbench.assistant-island.material-kind-selection", object: "workbench.assistant-island.material-kind-object",
};
export const materialKindLabel = (kind: AssistantMaterial["kind"]) => MATERIAL_KIND[kind] ? globalThis.t.text(MATERIAL_KIND[kind]) : "";

type Preview = Pick<AssistantMaterial, "kind" | "title"> & Partial<AssistantMaterial>;
type Kit = Pick<ReturnType<typeof createSideKit>, "tile" | "glyph" | "group" | "sideAct" | "paintBlock" | "keepFocus" | "openObject" | "objectState" | "objectTitle" | "objectDetail" | "objectGlyph" | "surfaceName">;
export const createSideContext = ({ readText, el, tile, glyph, group, sideAct, paintBlock, keepFocus, current, pending, sidePanelHere,
  readBack, openObject, objectState, objectTitle, objectDetail, objectGlyph, surfaceName, pickFile, addFiles, expired, block }: Kit & {
  readText: ReadText; el: typeof element; current(): View | null; pending(): Preview[]; sidePanelHere(): boolean;
  readBack(material: Preview, title: string, run?: string): (() => void) | null; pickFile(): void; addFiles(files: File[]): void;
  expired: string; block(): HTMLElement;
}) => {
  const GLYPH = { image: "image", file: "file", method: "zap", capability: "zap", text: "note", selection: "text", object: "file" };
  const objectTile = (object: AssistantWorkObject, round?: number) => {
    const state = objectState(object), open = openObject(object);
    const box = el("div", "assistant-tile" + (open ? " is-openable" : "") + (state ? " is-attention" : ""));
    box.append(tile(objectGlyph(object), state ? "attention" : ""));
    if (open) { const name = el("button", "assistant-item-title", object.title); name.type = "button"; name.setAttribute("aria-label", globalThis.t.text("workbench.assistant-side-context.open-named", { title: object.title })); name.addEventListener("click", () => { void open(); }); box.append(name); }
    else box.append(el("span", "assistant-item-title", objectTitle(object)));
    box.append(el("span", "assistant-item-sub" + (state ? " is-attention" : ""), [state || surfaceName(object.open && object.open.surface) || globalThis.t.text("workbench.assistant-side-context.quote"),
      round ? globalThis.t.text("workbench.assistant-side-context.turn-n", { n: round }) : ""].filter(Boolean).join(" · ")));
    box.title = objectDetail(object);
    return box;
  };
  const materialTitle = createMaterialTitle(readText);
  const materialTile = ({ material, round, run }: { material: Preview; round?: number; run?: string }) => {
    const box = el("div", "assistant-tile"), name = materialTitle(material);
    const readable = readBack(material, name, run);
    const title = el(readable ? "button" : "span", "assistant-item-title", name);
    if (readable) { (title as HTMLButtonElement).type = "button"; title.setAttribute("aria-label", globalThis.t.text("workbench.assistant-side-context.preview-named", { name })); box.classList.add("is-openable"); title.addEventListener("click", readable); }
    box.append(tile(GLYPH[material.kind] || "file", ""), title, el("span", "assistant-item-sub", [materialKindLabel(material.kind) || globalThis.t.text("workbench.assistant-side-context.material"),
      round ? globalThis.t.text("workbench.assistant-side-context.turn-n", { n: round }) : "", material.expired ? globalThis.t.text("workbench.assistant-side-context.no-longer-valid") : ""].filter(Boolean).join(" · ")));
    if (material.expired) box.title = expired;
    return box;
  };
  const tiles = (items: HTMLElement[]) => { const box = el("div", "assistant-tiles"); items.forEach((one) => box.append(one)); return box; };
  let references: HTMLElement | undefined;
  const paint = () => {
    const view = current(), work = view ? view.work : null, rounds = work ? view!.rounds : [];
    const latest = rounds.length ? rounds[rounds.length - 1] : null, since = latest ? Date.parse(latest.started_at) : Infinity;
    const objects = work && view!.objects ? view!.objects.filter((o) => o.relation === "material") : [];
    // Each material once, at the latest round that used it.
    const used = new Map<string, { material: Preview; run: string; round: number; now: boolean }>();
    // A round's selection is what it saw of the page, the same as what was handed over; its page object is a material object.
    const seen = (round: Round): Preview[] => [...(round.materials || []).filter((material) => !material.object && !material.terminal),
      ...(round.context && round.context.selection ? [{ kind: "selection" as const, title: round.context.selection.text.replace(/\s+/g, " ").slice(0, 28) }] : [])];
    rounds.forEach((round, index) => seen(round).forEach((material) => {
      const key = material.material_id ? JSON.stringify([material.material_id, material.citation?.anchor]) : "selection:" + round.run_id;
      used.delete(key);
      used.set(key, { material, run: round.run_id, round: index + 1, now: round === latest });
    }));
    const at = new Map<string, number>();
    rounds.forEach((r, i) => (r.materials || []).forEach((m) => m.object && at.set(m.object.kind + ":" + m.object.id, i + 1)));
    const roundOf = (o: AssistantWorkObject) => at.get(o.subject.kind + ":" + o.subject.id), usedNow = (o: AssistantWorkObject) => roundOf(o) ? roundOf(o) === rounds.length : Date.parse(o.recorded_at) >= since;
    const waiting = pending();
    const now = [...objects.filter(usedNow).map((o) => objectTile(o)), ...[...used.values()].filter((one) => one.now).map((one) => materialTile({ material: one.material, run: one.run }))];
    const before = [...objects.filter((o) => !usedNow(o)).map((o) => objectTile(o, roundOf(o))), ...[...used.values()].filter((one) => !one.now).map(materialTile)];
    const node = block();
    const signature = JSON.stringify([!!references, typeof document !== "undefined" ? document.documentElement?.lang : "", work && work.work_id, sidePanelHere(), waiting.map((one) => one.kind + ":" + one.title),
      objects.map((o) => [o.subject.id, o.state, o.title, o.current_revision, o.recorded_at, roundOf(o)]), Array.from(used, ([key, { material, round }]) => [key, material.title, material.expired, round]), latest && latest.run_id]);
    if (!node || node.dataset.signature === signature) return;
    node.dataset.signature = signature;
    keepFocus(node, () => {
      // Keep the full drop zone and history in Details. The working column uses the same readers and object permissions.
      if (references) {
        const items: HTMLElement[] = [
          ...waiting.map(material => materialTile({ material })),
          ...objects.map(object => objectTile(object, roundOf(object))),
          ...[...used.values()].reverse().map(materialTile),
        ];
        // The conversation already names each of these where it was read or made: here they are one line and a count until asked for.
        const listed = items.length;
        if (!listed) items.push(sideAct(readText("workbench.assistant-side-context.add-files"), readText("workbench.assistant-side-context.carried-next-message"), pickFile, false, "ghost", "paperclip"));
        paintBlock(references, readText("workbench.assistant-workspace.references"), "paperclip", tiles(items), listed ? String(listed) : "", false, false, listed > 0);
      }
      const zone = el("div", "assistant-drop");
      zone.append(el("p", "assistant-drop-label", globalThis.t.text("workbench.assistant-side-context.send")));
      const hint = el("div", "assistant-drop-hint");
      hint.append(glyph("upload"), el("span", "", globalThis.t.text("workbench.assistant-side-context.drop-files-here-bring-capability")), sideAct(globalThis.t.text("workbench.assistant-side-context.add-files"), globalThis.t.text("workbench.assistant-side-context.carried-next-message"), async () => { pickFile(); }, false, "secondary"));
      zone.append(hint);
      if (waiting.length) zone.append(tiles(waiting.map((one) => materialTile({ material: one }))));
      zone.addEventListener("dragover", (event) => { if ([...(event.dataTransfer?.types || [])].includes("Files")) event.preventDefault(); });
      window.molisDropZone?.(zone, (on) => { if (on) zone.dataset.dropping = "true"; else delete zone.dataset.dropping; }, undefined, globalThis.t.text("workbench.assistant-side-context.kind-content-can-t-be-dropped-here"));
      zone.addEventListener("drop", (event) => { const dropped = [...(event.dataTransfer?.files || [])]; if (!dropped.length) return; event.preventDefault(); void addFiles(dropped); });
      const content = el("div", "assistant-group-list");
      content.append(zone);
      if (now.length) content.append(group(globalThis.t.text("workbench.assistant-side-context.used-turn"), tiles(now)));
      if (before.length) content.append(group(globalThis.t.text("workbench.assistant-side-context.used-before"), tiles(before)));
      const changed = objects.filter((o) => o.state !== "current").length;
      paintBlock(node, globalThis.t.text("workbench.assistant-dock.context"), "paperclip", content, changed ? changed + " " + globalThis.t.text("workbench.assistant-side-context.changed") : waiting.length ? waiting.length + " " + globalThis.t.text("workbench.assistant-side-context.send-2") : now.length + before.length ? String(now.length + before.length) : "", changed > 0);
    });
  };
  // The ordinary floating pane only owns the full material history in Details.
  const placeReferences = (before: HTMLElement | null) => {
    if (before) {
      references = el("section", "assistant-block");
      references.dataset.assistantBlock = "references";
      before.before(references);
    } else {
      references?.remove();
      references = undefined;
    }
    paint();
  };
  return { paint, placeReferences, materialKindLabel };
};

type SourceMaterial = Pick<AssistantMaterial, "kind" | "title"> & Partial<AssistantMaterial>;
type MaterialReading = { image?: { media_type: string; data: string }; material?: AssistantMaterialText };

export function answerSources(thread: HTMLElement, session: Session, host: Host, api: Api, t: ReadText, release: () => void) {
  const previews = sourcePreviews(thread, { loading: t("workbench.assistant-source.loading"), open: t("workbench.assistant-source.open"),
    close: t("workbench.assistant-source.close"), failed: error => molisWorkRequest.text(error, t("workbench.assistant-source.failed")), onReading: release });
  const titleOf = (item: Pick<SourceMaterial, "title" | "terminal">) => item.terminal ? t("workbench.assistant-terminal.title") : item.title;
  let side: { controller: AbortController; available(): boolean } | undefined;
  function closeSide() { side?.controller.abort(); side = undefined; }
  const reset = () => { previews.dismiss(); closeSide(); };
  // An object read from the full conversation uses the file panel's normal Back action, like an attachment.
  function objectOrigin(): FilePreview["origin"] {
    closeSide();
    const controller = new AbortController(), id = session.curId, trigger = document.activeElement;
    side = { controller, available: () => session.curId === id };
    return { signal: controller.signal, back() {
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    } };
  }
  function refresh() {
    previews.refresh();
    if (side && !side.available()) closeSide();
  }
  const location = (round: Round, index: number, line?: number) => {
    const version = assistantMaterialVersion(round.materials, index);
    const edition = version !== undefined ? t("workbench.assistant-source.version", { version })
      : t("workbench.assistant-source.attachment", { n: index + 1 });
    return line ? t("workbench.assistant-source.line", { edition, n: line }) : edition;
  };
  function reader(item: SourceMaterial, title: string, run?: string, line?: number) {
    const work = session.view?.work;
    if (!work || !item.material_id || item.expired || item.kind === "method") return;
    // A later snapshot can withdraw one edition while keeping the conversation open.
    const available = () => work.work_id === session.curId && (!run || !!session.view?.rounds.find(round => round.run_id === run)
      ?.materials.some(other => other.material_id === item.material_id && !other.expired && other.citation?.anchor === item.citation?.anchor
        && other.object?.version === item.object?.version));
    function start() {
      closeSide();
      const controller = new AbortController();
      side = { controller, available };
      return controller.signal;
    }
    const suffix = "/materials/" + encodeURIComponent(item.material_id);
    const url = (part = "") => workUrl(work, session, host.route, suffix + part) + (run ? "?run=" + encodeURIComponent(run) : "");
    const read = async (signal: AbortSignal): Promise<FilePreview> => {
      const { image, material } = await api<MaterialReading>(suffix, "GET", undefined, url(item.kind === "image" ? "/image" : ""), signal);
      signal.throwIfAborted();
      if (image) return { title, media_type: image.media_type, url: "data:" + image.media_type + ";base64," + image.data };
      if (typeof material?.text !== "string") return { title, problem: t("workbench.assistant-conversation.material-has-no-text-preview") };
      const mark = line ? citedLineRange(material.text, line) : undefined;
      if (line && (!mark || mark.start === mark.end)) return { title, problem: t("workbench.assistant-source.changed") };
      return { title, text: material.text, media_type: "text/plain", truncated: material.truncated, source_url: material.url, mark,
        url: material.original_available ? url("/original") : undefined };
    };
    function open(preview: FilePreview, back: () => void, trigger?: HTMLElement) {
      if (!available() || trigger && !trigger.isConnected) return;
      release();
      const signal = start();
      const top = trigger?.getBoundingClientRect().top;
      const origin = { signal, back() {
        if (signal.aborted || session.curId !== work?.work_id) return;
        requestAnimationFrame(() => {
          if (signal.aborted || session.curId !== work?.work_id) return;
          if (trigger?.isConnected && top !== undefined) thread.scrollTop += trigger.getBoundingClientRect().top - top;
          back();
        });
      } };
      const event = new CustomEvent("molis:side-open", { detail: { tab: "files", focus: false, target: { preview: { ...preview, origin } } }, cancelable: true });
      if (document.dispatchEvent(event)) { closeSide(); host.showToast?.(t("workbench.assistant-source.unavailable"), true); }
    }
    return { read, open, start, available };
  }
  const bind = (trigger: HTMLElement, round: Round, index: number, line?: number) => {
    const item = round.materials[index];
    const source = reader(item, titleOf(item), round.run_id, line);
    if (!source) return false;
    const where = location(round, index, line);
    trigger.setAttribute("aria-label", t("workbench.assistant-source.marker", { name: titleOf(item), where }));
    previews.bind(trigger, { title: titleOf(item), available: source.available, async read(signal) {
      const preview = await source.read(signal);
      if (preview.problem) return { problem: preview.problem, location: where };
      const { text, mark } = preview;
      return { location: where, excerpt: mark ? text?.slice(mark.start, mark.end) : text,
        open: (back) => source.open({ ...preview, meta: where }, back, trigger) };
    } });
    return true;
  };
  const readBack = (material: SourceMaterial, title: string, run?: string) => {
    const source = reader(material, title, run);
    if (!source) return null;
    return async () => {
      if (!source.available()) return;
      const signal = source.start();
      const trigger = document.activeElement as HTMLElement | null;
      try {
        const preview = await source.read(signal);
        if (!signal.aborted) source.open(preview, () => trigger?.focus({ preventScroll: true }), trigger ?? undefined);
      } catch (error) { if (!signal.aborted) toastFailure(error); }
    };
  };
  /** Copy the rendered words for an annotated answer; the original Markdown stays with the turn. */
  function copy(bubble: HTMLElement) {
    if (!bubble.querySelector(".mw-citation")) return bubble.dataset.text || "";
    bubble.setAttribute("data-copy-words", "");
    try { return bubble.innerText; }
    finally { bubble.removeAttribute("data-copy-words"); }
  }
  function markers(bubble: HTMLElement, round: Round, refresh = false) {
    for (const marker of bubble.querySelectorAll<HTMLElement>(refresh ? ".mw-citation" : ".mw-citation:not([data-mw-source])")) {
      const index = Number(marker.dataset.sourceIndex), item = round.materials[index];
      if (item?.citation) bind(marker, round, index, Number(marker.dataset.sourceLine));
    }
  }
  function list(bubble: HTMLElement, round: Round, key: string, live: boolean, changed: boolean) {
    const parent = bubble.parentElement!;
    const old = Array.from(parent.children).find(child => (child as HTMLElement).dataset.entry === key) as HTMLDetailsElement | undefined;
    if (old && !changed && !live) return old;
    const links = !live && Array.from(bubble.querySelectorAll<HTMLElement>(".mw-citation[data-mw-source]"));
    if (!links || !links.length) { old?.remove(); return; }
    const box = old ?? keyed(parent, "data-entry", key, () => el("details", "assistant-sources"));
    sourceList(box, links, round.materials.map((item, index) => item.kind === "method" ? null
      : { name: t("workbench.assistant-source.marker", { name: titleOf(item), where: location(round, index) }), preview: button => bind(button, round, index) }),
    { cited: t("workbench.assistant-source.cited"), attached: t("workbench.assistant-source.attached"), jump: (name, count) => t("workbench.assistant-source.jump", { name, count }) });
    return box;
  }
  return { bind, readBack, objectOrigin, markers, list, copy, reset, refresh, location, dispose() { reset(); previews.dispose(); } };
}
