import { ARTIFACT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { toastFailure } from "../browser-utils.js";
import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import { createContextApi, visible, type ContextApi, type ContextHost, type InHand, type KnownSurface, type KnownSurfaces, type SelectionOnly, type ShowError, type SideFrame } from "./api.js";
import { createBar, createBus, createLanding, tell, type Bar, type Bus, type Landing } from "./bus.js";
import { atEdge, barAsking, carriesWords, CARRY_EDGE_EVENT, fileField, filesFromOutside, isCarriedItem, isCarryStep, isDroppedFiles, MOST_ROWS, putIn, reportCarry, rowOf, stepIn, type CarriedItem, type CarriedRow, type CarryDetail, type CarryStep, type DroppedFiles } from "./carry-source.js";
import { createCarrying, loadCarry, type CarryClient, type CarryPorts, type Carrying } from "./carry-loader.js";
import { createCards, createChoices, focusFor, listenToIntake, listenToNew, listenToStarters, type Cards, type Choices } from "./choices.js";
import { listenToSelection, observeObjects, type MakeToolbar } from "./view.js";

type FromPane =
  | { type: "workbench-surface-focus"; focus: SurfaceFocus | null }
  | { type: "workbench-context-action-unhandled"; context_id: string; key: string; detail: InHand }
  | { type: "workbench-context-action-choose"; context_id: string; key: string }
  | { type: "workbench-context-carry"; context_id: string; step: CarryStep }
  | { type: "workbench-context-put"; plugin: unknown; put: unknown }
  | { type: "workbench-context-files"; dropped: DroppedFiles | null }
  | { type: "workbench-context-new"; id: number; plugin_id?: string; intake_id: string; text?: string; rect?: { left: number; top: number; bottom: number } }
  | { type: "workbench-context-assistant" | "workbench-context-dismiss" | "workbench-context-summon"; context_id: string }
  | { type: "workbench-context-places"; context_id: string; x: number; y: number }
  | { type: "workbench-context-hold"; context_id: string; interacting?: boolean; pinned?: string[]; pointed?: string[] };

function carryPorts({ route, publish = () => null }: ContextHost, api: ContextApi, landing: Landing, cards: Cards, error: ShowError): CarryPorts {
  return {
    api, route, publish, finished: cards.finished, make: (focus, key) => cards.make(focus, key, null, () => undefined),
    put: (focus, way, at) => void landing.choose(focus, way, at),
    said: cards.said, refused: cards.failed, failed: error,
  };
}

/** The places a drag could reach from here, as a list under the bar, which a side view draws in its own document and says where. */
function listenToCarryKey(bus: Bus, bar: Bar, landing: Landing, ports: CarryPorts) {
  const ask = (under: Parameters<CarryClient["places"]>[3]) => {
    const current = bus.current();
    if (!current) return;
    const { screen, ...focus } = current.focus;
    void loadCarry().then(client => client.places(focus, landing.placeFor(focus), ports, under, () => bus.current() === current, bar.idle)).catch(ports.failed);
  };
  document.addEventListener("keydown", event => {
    const toolbar = barAsking(event);
    if (!toolbar || !bus.current()) return;
    event.preventDefault();
    ask(toolbar);
  });
  return ask;
}

/** What a tab or a row stands for, or several picked together: of a surface that opens several kinds, its owner is asked which each one is. Null for what is no object. */
const objectOf = (route: ContextHost["route"], known: KnownSurfaces, { plugin, more = [], ...row }: CarriedItem) => known().then(async all => {
  const one = async ({ id, title, kind }: CarriedRow) => {
    const found = !kind && all[plugin] || (await molisWorkRequest<{ object: KnownSurface | null }>(route("/api/contextual/object"), { body: { surface: plugin, id, ...(kind ? { kind } : {}) }, readOnly: true })).object;
    // A tab or a row of the 成果库 goes by the version's address, an object by its id.
    return found && focusFor({ plugin_id: found.plugin_id, object: { kind: found.kind, id: found.kind === ARTIFACT_SUBJECT_KIND ? id.split("/").at(-1)! : id, title } });
  };
  const [first, ...others] = await Promise.all([row, ...more].map(one));
  if (!first || !others.length) return first;
  return others.every(other => other !== null) ? { ...first, granularity: "objects" as const, targets: [first, ...others].map(({ object }) => ({ kind: "object" as const, role: "object" as const, text: object.title || object.id, ref: object })) } : null;
});

/** What is dragged is what its own document last said is in hand; a step from anywhere else is not this drag. */
function listenToCarry(route: ContextHost["route"], bus: Bus, bar: Bar, landing: Landing, carrying: Carrying, known: KnownSurfaces, ports: CarryPorts, sayWords: () => void) {
  let aside = false, watch = 0, origin: Element | null = null, edged = false;
  const go = (step: CarryStep) => {
    if (step.phase === "drop" || step.phase === "cancel") { clearInterval(watch); origin = null; }
    // Once each time it gets there: a page that hands over files takes it on from here, as the system's own drag.
    else if (edged !== atEdge(step) && (edged = !edged) && origin) {
      if (origin.matches("iframe[data-side-frame]")) tell(origin as HTMLIFrameElement, { type: "workbench-context-edge" });
      else origin.dispatchEvent(new CustomEvent(CARRY_EDGE_EVENT));
    }
    carrying.step(step);
    // Put back, it is in hand as before, and so is the bar beside it. Let go somewhere, the bar is done with it.
    if (aside && step.phase !== "move") { aside = false; if (step.phase === "cancel") bar.stepBack(true); else bus.rest(); }
  };
  /** A page that is put away, or taken down, while something is dragged from it says no more: the drag ends with it. */
  const from = (source: EventTarget | null) => {
    clearInterval(watch);
    origin = source instanceof Element ? source : null;
    edged = false;
    if (source instanceof Element) watch = window.setInterval(() => { if (!visible(source)) go({ phase: "cancel" }); }, 250);
  };
  document.addEventListener("molis:context-carry", event => {
    const step = (event as CustomEvent<CarryDetail>).detail, current = bus.current();
    const item = "item" in step ? step.item : undefined, link = "link" in step ? step.link : undefined, many = (item?.more?.length ?? 0) >= MOST_ROWS;
    // Named by itself: a tab or a row, a link, or what the side panel's browser gave up. Anything else is what is in hand.
    const given = many ? Promise.resolve(null) : item ? objectOf(route, known, item) : link ? loadCarry().then(client => client.linked(link, { home: route("/"), known, item: one => objectOf(route, known, one) })) : "held" in step ? step.held : undefined;
    if (given) {
      const nothing = many ? globalThis.t.text("workbench.carry.too-many", { count: MOST_ROWS }) : globalThis.t.text("workbench.carry.no-object");
      if (step.phase !== "put") { from(event.target); carrying.start(given, null, step, nothing, "picture" in step ? step.picture : undefined); }
      else void Promise.all([loadCarry(), given]).then(([client, focus]) => !focus ? ports.refused(nothing, "")
        : step.to ? client.send(focus, step.to, landing.placeFor(focus), ports)
          : client.places(focus, landing.placeFor(focus), ports, step.at ?? (item && document.querySelector(`.tab-item[data-item-id="${CSS.escape(item.id)}"]`)) ?? document.body)).catch(ports.failed);
      return;
    }
    if (step.phase === "put") return;
    if (step.phase !== "start") { go(step); return; }
    if (!current || !(event.target instanceof Node) || !current.source.element?.contains(event.target)) return;
    const { screen, ...focus } = current.focus;
    aside = true;
    bar.stepAside();
    from(current.source.element);
    carrying.start(focus, current.source.element, step);
  });
  // A link goes on in the hand when what it stands in is drawn again, as a reply still being written is: only a frame can fall silent.
  reportCarry((step, from) => {
    if (carriesWords(step)) sayWords();
    ("link" in step && step.link ? document : from ?? document).dispatchEvent(new CustomEvent<CarryDetail>("molis:context-carry", { bubbles: true, detail: step }));
  });
}

/** Files from another app: over this page, or over a plugin's, which says so and hands on what its own page has no use for. */
function listenToFiles(ports: CarryPorts) {
  const bring = (dropped?: Parameters<CarryClient["files"]>[1]) => void loadCarry().then(client => client.files(ports, dropped)).catch(ports.failed);
  const outside = filesFromOutside();
  window.addEventListener("dragover", event => { if (outside(event)) bring(); }, true);
  // Where nobody takes them they go nowhere: left to the browser, a file is opened in place of the workbench.
  for (const type of ["dragover", "drop"] as const) window.addEventListener(type, event => {
    if (event.defaultPrevented || !outside(event) || fileField(event.target)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
  });
  document.addEventListener("molis:files", event => bring((event as CustomEvent).detail ?? undefined));
}

function listenToSideViews(sideFrame: SideFrame, bus: Bus, bar: Bar, choices: Choices, askWhere: ReturnType<typeof listenToCarryKey>) {
  let dragging: HTMLIFrameElement | null = null;
  window.addEventListener("message", (event: MessageEvent<FromPane>) => {
    // S-30 uses the side panel's one check of both origin and actual sender.
    const frame = sideFrame(event), data = event.data;
    if (!frame) return;
    if (data.type === "workbench-surface-focus") {
      bus.report({ pane: "side", element: frame, frame }, data.focus);
      return;
    }
    if (data.type === "workbench-context-new") {
      const { id, plugin_id, intake_id, text, rect } = data, at = frame.getBoundingClientRect();
      frame.dispatchEvent(new CustomEvent("molis:context-new", { bubbles: true, detail: { plugin_id, intake_id, text,
        ...(rect ? { rect: { left: at.left + rect.left, top: at.top + rect.top, bottom: at.top + rect.bottom } } : {}),
        made: () => tell(frame, { type: "workbench-context-made", id }) } }));
      return;
    }
    if (data.type === "workbench-context-put") {
      const put = putIn(data.put, data.plugin, frame.getBoundingClientRect());
      if (put) frame.dispatchEvent(new CustomEvent<CarryDetail>("molis:context-carry", { bubbles: true, detail: put }));
      return;
    }
    if (data.type === "workbench-context-files") {
      const { dropped } = data, { left, top } = frame.getBoundingClientRect();
      if (dropped === null || isDroppedFiles(dropped)) frame.dispatchEvent(new CustomEvent("molis:files", { bubbles: true, detail: dropped && { files: dropped.files, x: dropped.x + left, y: dropped.y + top } }));
      return;
    }
    const current = bus.current(), stale = current?.source.frame !== frame || data.context_id !== current.focus.context_id;
    if (data.type === "workbench-context-carry") {
      if (!isCarryStep(data.step)) return;
      const step = stepIn(data.step, frame.getBoundingClientRect()), begins = step.phase === "start", { item } = data.step as { item?: unknown };
      const named = begins && isCarriedItem(item) ? { item: { plugin: item.plugin, ...rowOf(item) } } : null;
      // It begins with what is in hand, or with a row or a link of its page; how it goes on and ends is heard whatever is in hand by then.
      if (step.phase === "start" ? stale && !named && !step.link : dragging !== frame) return;
      dragging = begins || step.phase === "move" ? frame : null;
      frame.dispatchEvent(new CustomEvent<CarryDetail>("molis:context-carry", { bubbles: true, detail: { ...step, ...named } }));
      return;
    }
    if (stale) return;
    if (data.type === "workbench-context-action-unhandled" && data.detail) choices.unhandled(data.context_id, data.key, data.detail);
    else if (data.type === "workbench-context-action-choose") choices.chooseFrom(data.context_id, data.key);
    else if (data.type === "workbench-context-assistant") choices.bringToAssistant();
    else if (data.type === "workbench-context-dismiss") bus.dismiss();
    else if (data.type === "workbench-context-summon") bar.summon(true);
    else if (data.type === "workbench-context-places") {
      const { left, top } = frame.getBoundingClientRect();
      if (Number.isFinite(data.x) && Number.isFinite(data.y)) askWhere({ x: data.x + left, y: data.y + top });
    }
    else if (data.type === "workbench-context-hold") {
      const pinned = Array.isArray(data.pinned) ? data.pinned.filter(key => typeof key === "string").slice(0, 8) : [];
      bar.hold({ interacting: !!data.interacting, pinned }, Array.isArray(data.pointed) ? data.pointed.slice(0, 16) : []);
    }
  });
}

/** The main workbench owns one bus. Its toolbar and side documents only report gestures. */
export function mount(host: ContextHost | SelectionOnly, makeToolbar: MakeToolbar, sideFrame: SideFrame) {
  const sayWords = listenToSelection();
  if ("surfaceOnly" in host) return;
  const api = createContextApi(host.route);
  const known = observeObjects(host.route);
  const error: ShowError = reason => toastFailure(reason, globalThis.t.text("workbench.context-bar.can-t-do-that-right-now-try-again"));
  const landing = createLanding(api, error);
  const bar: Bar = createBar(host, makeToolbar, {
    current: () => bus.current(), choose: key => choices.choose(key), assistant: () => choices.bringToAssistant(),
    dismiss: () => bus.dismiss(), leave: () => bus.leave(), hint: landing.hint,
  });
  const bus = createBus(api, bar, landing, error);
  const cards = createCards(api, landing, error);
  const choices = createChoices(host, api, bus, bar, landing, cards, error);
  listenToIntake(known, cards, error);
  listenToNew(api, cards, error);
  listenToStarters(host.records, api, bus, bar, choices, error);
  const ports = carryPorts(host, api, landing, cards, error);
  listenToCarry(host.route, bus, bar, landing, createCarrying(ports), known, ports, sayWords);
  const askWhere = listenToCarryKey(bus, bar, landing, ports);
  listenToFiles(ports);
  listenToSideViews(sideFrame, bus, bar, choices, askWhere);
  return { current: () => bus.current()?.focus ?? null, plan: () => bar.plan };
}
