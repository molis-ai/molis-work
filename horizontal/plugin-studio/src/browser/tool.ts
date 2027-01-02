import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiEmbedMarkWay } from "@molis-ai/molis-work-contracts/platform/ui";
import { type PluginIconName, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { StudioSandboxPreview, StudioSpace, StudioSpacePreview } from "../actions.js";
import { doesSomething, type StudioFacts, type StudioStage, working } from "./facts.js";
import type { KeptData } from "./picked.js";
import { esc, glyph, press, type StudioCalls, type StudioHost, t } from "./page.js";
import { besideWords, cardView, dataView, nowView, type OnData, quoted, spaceTrouble } from "./views.js";

/** What stands beside the conversation: nothing yet, the draft in its sandbox, on a copy of one of the person's spaces, what QA looks at, or the plugin the person uses. */
type Shown = { readonly kind: "growing" } | { readonly kind: "preview"; readonly version: string } | { readonly kind: "copy"; readonly space: string; readonly version: string } | { readonly kind: "qa"; readonly address: string }
  | { readonly kind: "plugin"; readonly surface: string; readonly content: string; readonly trial: boolean };
const same = (a: Shown | null, b: Shown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** The elements a part may be said to be: any other name might be what the person keeps. */
const ELEMENTS: ReadonlySet<string> = new Set("a button input select textarea label img video canvas svg table tr td th ul ol li p h1 h2 h3 h4 h5 h6 span div section article header footer nav form fieldset details summary".split(" "));
type Look = readonly [facts: StudioFacts, at: StudioStage, qa: string | null, busy?: boolean];
/** One of the person's spaces that they try the draft on. */
export interface TriedSpace { readonly space: string; readonly name: string }

/** The tool as it stands. A build that failed changes nothing here: the last one that worked stays until the next does. */
export function toolPane(host: StudioHost, call: StudioCalls, root: HTMLElement, head: HTMLElement, { build_uuid, kept, trialChanged, tried }: {
  readonly build_uuid: string; readonly kept: KeptData; trialChanged(): void; /** The draft stands on a copy of this space. */ tried(on: TriedSpace): void;
}) {
  const tool = (act: string, icon: PluginIconName, label: string) => press(act, label, { icon, iconOnly: true, attrs: { title: label } });
  head.innerHTML = `<div class="as-cap" data-cap aria-live="polite"></div><span class="as-tools" data-data hidden>${press("data-again", t("plugin-builder.page.data.again"))}${press("data", t("plugin-builder.page.data.change"), { variant: "secondary" })}${press("data-back", t("plugin-builder.page.data.back"))}</span>`
    + `<span class="as-tools" data-show hidden>${tool("show-part", "pin", t("plugin-builder.page.tool.point"))}${tool("show-drawing", "edit", t("plugin-builder.page.tool.draw"))}${tool("open-plugin", "external", t("plugin-builder.page.open-plugin"))}</span>`;
  root.innerHTML = `<div class="as-told" role="status" data-told hidden></div><div class="as-stage"><div class="as-slot" data-place></div></div>`;
  const part = (from: HTMLElement, name: string) => from.querySelector<HTMLElement>(name)!;
  const cap = part(head, "[data-cap]"), tools = part(head, "[data-show]"), data = part(head, "[data-data]"), told = part(root, "[data-told]"), stage = part(root, ".as-stage");
  let shown: Shown | null = null, held: ReturnType<StudioHost["view"]["embed"]> | null = null, turn = 0, closed = false, last: Look | null = null;
  /** What it is tried with: what is really theirs (`own`) where they opened a plugin in use or pressed for it, and else the start data or a copy of a space. Nobody but them goes to what is really theirs: whatever else happens leaves it, or falls back on the start data. */
  let on: OnData = { kind: "own" }, anew = false, used: boolean | null = null, seen: string | null = null, pageless = false, agreed = false, leaving: Promise<unknown> = Promise.resolve();
  /** Something else stands in the tool's place, which waits behind it as it is: the list of what to try it with, or what the page lent the place for. */
  let cover: { readonly place: HTMLElement; readonly choosing: boolean; readonly cap: string } | null = null, words = "", drawn = "";
  const slot = () => root.querySelector<HTMLElement>("[data-place]")!;
  const bar = () => {
    const has = !!last?.[0].builds.length && !pageless, buttons = { "data-again": !cover && shown?.kind === "copy" && !making, data: !cover && has, "data-back": !!cover?.choosing };
    const line = cover ? cover.cap : words;
    if (line !== drawn) cap.innerHTML = drawn = line;
    for (const [act, is] of Object.entries(buttons)) part(data, `[data-act=${act}]`).hidden = !is;
    data.hidden = !Object.values(buttons).some(Boolean);
    tools.hidden = !!cover || !can;
    part(tools, "[data-act=open-plugin]").hidden = shown?.kind !== "plugin";
  };
  /** Whether the tool stands there and can be pointed at or drawn on, and whether a copy for it is being made. */
  let can = false, making = false, startFailed = false, wasBusy = false;
  const settled = (is: boolean) => { can = is; bar(); };
  const fresh = (): HTMLElement => { const next = document.createElement("div"); next.className = "as-slot"; next.dataset.place = ""; delete stage.dataset.card; held?.dispose(); held = null; slot().replaceWith(next); settled(false); return next; };
  /** `theirs`: it stands on a copy of the person's own. `went`: what was being tried came to something. */
  const say = (text: string, { trying = false, theirs = false, went = true }: { readonly trying?: boolean; readonly theirs?: boolean; readonly went?: boolean } = {}) => {
    // The trying is over: that is seen for a moment where it turned.
    const over = !trying && went && !!cap.querySelector(".mw-state-ring");
    words = text ? `${trying ? renderStateRing({ state: "running", label: "" }) : over ? `<i class="as-wired" aria-hidden="true">${glyph("check")}</i>` : ""}<span title="${esc(text)}"${theirs ? " data-theirs" : ""}>${esc(text)}</span>` : "";
    bar();
  };
  /** One line above the tool, about the data it stands on. */
  const tellOf = (html: string) => { told.innerHTML = html; told.hidden = !html; };
  /** Nothing to use stands there now: the tool's name on the page's own ground, and how it is with it. */
  const tell = (facts: StudioFacts, note: string, more = "") => { fresh().innerHTML = cardView(facts.draft.title, note, more); stage.dataset.card = ""; };
  const again = () => press("tool-again", t("plugin-builder.page.tool.again"), { variant: "secondary" });

  /** The workbench writes in the place why a view went, as when a newer version goes in. That is said here in its own words, and the next look at the draft puts the tool back. */
  let gone: MutationObserver | null = null;
  function mind(facts: StudioFacts, place: HTMLElement): void {
    gone?.disconnect();
    gone = new MutationObserver(() => {
      gone?.disconnect();
      if (closed || slot() !== place) return;
      const was = shown, copied = was?.kind === "copy" && on.kind === "space" ? on : null, plugin = was?.kind === "plugin";
      tell(facts, t(plugin && was.trial || copied && making ? "plugin-builder.page.tool.changing" : "plugin-builder.page.tool.opening"));
      // The build before goes as the next one comes, whose answer is on its way.
      if (copied && making) return;
      shown = null;
      const mine = turn += 1;
      if (plugin) trialChanged();
      if (copied) void standing().then(found => mine !== turn || closed ? undefined : found?.space === copied.space ? show(...last!) : lost(copied.name), () => {
        // Nobody could say whether it is still there: it is opened again as they press, or with the next build.
        if (mine === turn && !closed) { shown = was; say(""); tell(facts, t("plugin-builder.page.tool.cannot-show"), again()); }
      }).catch(() => undefined);
    });
    gone.observe(place, { childList: true, characterData: true, subtree: true });
  }
  async function embed(facts: StudioFacts, target: Parameters<StudioHost["view"]["embed"]>[1], mine: number): Promise<boolean> {
    const place = fresh(), one = host.view.embed(place, target);
    held = one;
    try {
      await one.ready;
      if (held === one) {
        mind(facts, place);
        if (shown?.kind !== "qa") settled(true);
        if (onTrial()) trialChanged();
      }
      return true;
    } catch { if (mine === turn && !closed) shown = null; return false; }
  }
  /** There is no page to show, only what it does for the assistant and for workflows. */
  function noPage(facts: StudioFacts, { actions }: StudioSandboxPreview): void {
    pageless = true;
    say(t("plugin-builder.page.tool.no-page"));
    tell(facts, t("plugin-builder.page.tool.no-page-note"), `<ul class="as-lines">${actions.map(action => `<li><span class="as-mark"></span><span class="as-line">${esc(action.title)}</span></li>`).join("")}</ul>`);
  }
  const startFailedWords = (busy: boolean) => t(busy ? "plugin-builder.page.tool.cannot-start" : "plugin-builder.page.tool.cannot-start-idle");
  async function preview(facts: StudioFacts, version: string, mine: number) {
    tell(facts, t("plugin-builder.page.tool.opening"));
    const found = await call<StudioSandboxPreview>("sandbox.preview", { build_uuid }).catch((error: unknown) => {
      // It was not opened, and nothing else opens it: the next build does, or the person's press.
      if (mine === turn && !closed) { say(""); tell(facts, t("plugin-builder.page.tool.cannot-show"), again()); }
      throw error;
    });
    if (mine !== turn || closed) return;
    if (!found.ok) { startFailed = true; say(""); tell(facts, startFailedWords(wasBusy), again()); return; }
    if (!found.has_client || !found.preview_url) { noPage(facts, found); return; }
    pageless = false;
    say(t("plugin-builder.page.data.start-cap"));
    if (!await embed(facts, { sandbox: found.preview_url, title: facts.draft.title }, mine) && mine === turn) tell(facts, t("plugin-builder.page.tool.cannot-show"), again());
    if (version !== found.version && mine === turn) shown = null;
  }

  // ── a copy of one of the person's spaces ──
  /** Another build goes in on the copy that stands, which is shown until it has: with one that does not start, it goes on as it is. */
  async function copy(facts: StudioFacts, { space, version }: Extract<Shown, { kind: "copy" }>, name: string, stood: boolean, mine: number) {
    const whole = anew, waits = stood && !whole;
    anew = false;
    tellOf("");
    making = true;
    if (waits) {
      // What they tried is on the copy that stands. Another in its place would be without it: that this one is gone is said instead.
      const there = await standing().catch(() => null);
      if (mine !== turn || closed) return;
      if (there !== null && there?.space !== space) { making = false; lost(name); return; }
      say(t("plugin-builder.page.data.swapping"), { trying: true });
    } else { say(t("plugin-builder.page.data.copy-cap", { name }), { theirs: true }); fresh().innerHTML = `<div class="as-card">${nowView(t("plugin-builder.page.data.copying", { name }))}</div>`; await leaving; if (mine !== turn || closed) return; }
    const found = await call<StudioSpacePreview>("spaces.try", { build_uuid, space, ...(whole ? { again: true } : {}) }).catch((error: unknown) => {
      if (mine !== turn || closed) return null;
      making = false;
      if ((error as { code?: unknown } | null)?.code === "actions.missing") { lost(name); return null; }
      say(""); tell(facts, t("plugin-builder.page.tool.cannot-show"), again());
      throw error;
    });
    if (!found || mine !== turn || closed) return;
    const stays = waits && !!found.stands;
    // Where nothing was copied there is no copy to speak of.
    making = false;
    say(found.ok || stays ? t("plugin-builder.page.data.copy-cap", { name }) : "", { theirs: true, went: found.ok });
    if (!found.ok) {
      const [why, way] = spaceTrouble(found, name, stays);
      if (stays) tellOf(`<span>${esc(why)}</span>${way}`); else tell(facts, why, way);
      return;
    }
    tried({ space, name });
    if (!found.has_client || !found.preview_url) { noPage(facts, found); return; }
    pageless = false;
    const beside = besideWords(found, name);
    tellOf(beside && `<span>${esc(beside)}</span>`);
    if (!await embed(facts, { sandbox: found.preview_url, title: facts.draft.title }, mine) && mine === turn) tell(facts, t("plugin-builder.page.tool.cannot-show"), again());
    if (version !== found.version && mine === turn) shown = null;
  }
  /** A copy nobody is on any more goes at once. */
  const letGo = () => { if (on.kind === "space") leaving = call("spaces.leave", { build_uuid, space: on.space }).catch(() => { /* It goes by itself once nobody looks at it. */ }); };
  /** What it is tried with from now on. The copy of another space takes the place of the one that stands by itself. */
  function turnTo(next: OnData): void {
    if (next.kind !== "space") letGo();
    on = next;
    kept.write(next);
    tellOf("");
  }
  const turnFrom = (name: string): void => { turnTo({ kind: "start" }); tellOf(`<span>${esc(t("plugin-builder.page.data.lost", { name }))}</span>`); };
  /** The person may not open that space any more, or its copy is gone for another reason. */
  function lost(name: string): void {
    turnFrom(name);
    shown = null;
    // What it cannot show then is said where it would stand.
    void show(...last!).catch(() => undefined);
  }
  const standing = async (): Promise<StudioSpace | undefined> => (await call<{ spaces: readonly StudioSpace[] }>("spaces.list", { build_uuid })).spaces.find(one => one.stands);

  function lay(choosing: boolean, text: string): HTMLElement {
    cover?.place.remove();
    const place = document.createElement("div");
    place.className = "as-slot";
    cover = { place, choosing, cap: text };
    stage.append(place);
    stage.dataset.covered = "";
    bar();
    return place;
  }
  function uncover(): void {
    cover?.place.remove();
    cover = null;
    delete stage.dataset.covered;
    bar();
  }

  // The installation may already have changed while its replacement frame is still opening.
  const onTrial = () => shown?.kind === "plugin" && shown.trial && !tools.hidden ? shown.content : null;
  async function show(...look: Look): Promise<void> {
    const [facts, at, qa, busy = working(facts)] = last = look, inUse = at === "trial" || at === "kept", builds = facts.builds[0], version = builds?.version ?? "";
    if (closed) return;
    // There is something else to choose from where the plugin is in use.
    if (used !== null && used !== inUse && cover?.choosing) uncover();
    used = inUse;
    // Until it is installed it is tried with the start data, and goes on with it when it is, unless they agreed to that here.
    if (inUse && agreed) { agreed = false; turnTo({ kind: "own" }); }
    else if (!inUse && on.kind === "own") turnTo({ kind: "start" });
    // What was said above the tool was said of the build before.
    if (seen !== null && seen !== version) tellOf("");
    seen = version;
    const next: Shown = on.kind === "space" && builds ? { kind: "copy", space: on.space, version: builds.version }
      : inUse && on.kind === "own" ? { kind: "plugin", surface: facts.draft.plugin_uuid, content: facts.installed!.content, trial: at === "trial" }
        : qa ? { kind: "qa", address: qa } : builds ? { kind: "preview", version: builds.version } : { kind: "growing" };
    if (same(shown, next) && !anew) {
      const flipped = startFailed && wasBusy !== busy;
      wasBusy = busy;
      if (flipped) tell(facts, startFailedWords(busy), again());
      bar();
      return;
    }
    const mine = ++turn, stood = shown?.kind === "copy" && next.kind === "copy" && shown.space === next.space && held !== null;
    startFailed = false;
    wasBusy = busy;
    shown = next;
    stage.dataset.shown = next.kind;
    switch (next.kind) {
      case "growing": say(""); tell(facts, t("plugin-builder.page.tool.growing")); return;
      case "qa": say(t("plugin-builder.page.tool.trying"), { trying: true }); await embed(facts, { sandbox: next.address, title: t("plugin-builder.page.tool.trying") }, mine); return;
      case "preview": return preview(facts, next.version, mine);
      case "copy": return copy(facts, next, (on as TriedSpace).name, stood, mine);
      case "plugin": {
        say(t(next.trial ? "plugin-builder.page.tool.on-trial" : "plugin-builder.page.data.real-cap"));
        if (await embed(facts, { surface: next.surface, title: facts.draft.title }, mine) || mine !== turn || closed) return;
        shown = next;
        say("");
        const spaces = await call<{ spaces: readonly StudioSpace[] }>("spaces.list", { build_uuid }).then(found => found.spaces, () => null);
        if (mine !== turn || closed) return;
        if (!spaces) { tell(facts, t("plugin-builder.page.tool.cannot-show"), again()); return; }
        if (spaces.some(one => one.space === PERSONAL_SPACE_PROJECT_ID && one.has)) {
          tell(facts, t("plugin-builder.page.tool.elsewhere"), press("open-plugin", t("plugin-builder.page.open-plugin"), { variant: "secondary" }));
          return;
        }
        const projects = spaces.filter(one => one.space !== PERSONAL_SPACE_PROJECT_ID && one.has);
        if (projects.length) tell(facts, t("plugin-builder.page.tool.in-projects", { names: quoted(projects.map(one => one.name)) }));
        else tell(facts, t("plugin-builder.page.tool.disabled"), again());
      }
    }
  }
  return {
    onTrial,
    /** Whether this stage has a tool to stand beside the conversation at all. */
    has: (at: StudioStage, facts: StudioFacts) => at === "make" || at === "trial" || at === "kept" || facts.builds.length > 0 && (at !== "pick" || doesSomething(facts)),
    show,
    /** `again`: the page was loaded again, and goes on with what the person was on, with a copy only if it still stands. Else they opened the draft themselves. */
    async open(again: boolean): Promise<void> {
      if (!again) { kept.write(on); return; }
      const was = await kept.read(), found = was.kind === "space" ? await standing().catch(() => undefined) : undefined;
      if (closed) return;
      if (was.kind !== "space") on = was;
      else if (found?.space === was.space) on = { kind: "space", space: found.space, name: found.name };
      else turnFrom(was.name);
    },
    /** They agreed here to use it: it is what they look at as soon as it is there, whatever they tried the draft with. */
    async agreed(): Promise<void> { agreed = true; if (used) await show(...last!); },
    /** The space may be gone by now, or the person out of it: its copy went with it. */
    async check(): Promise<void> {
      const mine = turn, was = on;
      if (was.kind !== "space" || shown?.kind !== "copy" || !held || !can) return;
      // That nobody could say just now is no loss.
      const found = await standing().catch(() => null);
      if (found !== null && mine === turn && !closed && on === was && found?.space !== was.space) lost(was.name);
    },
    /** The list of what to try it with, in the tool's place. */
    async choose(): Promise<void> {
      const [facts] = last!, place = lay(true, `<span>${esc(t("plugin-builder.page.data.choose"))}</span>`);
      const draw = (spaces: readonly StudioSpace[] | null) => { place.innerHTML = dataView({ spaces, on, installed: facts.installed !== null }); };
      draw(null);
      // What was pressed is gone with the tool: they go on from the list, which fills up around them.
      for (const [name, value] of Object.entries({ tabindex: "-1", role: "group", "aria-label": t("plugin-builder.page.data.title") })) place.setAttribute(name, value);
      place.focus();
      const spaces = await call<{ spaces: readonly StudioSpace[] }>("spaces.list", { build_uuid }).then(found => found.spaces, (error: unknown) => { if (cover?.place === place) uncover(); throw error; });
      if (cover?.place !== place || closed) return;
      draw([...spaces].sort((a, b) => Number(b.space === PERSONAL_SPACE_PROJECT_ID) - Number(a.space === PERSONAL_SPACE_PROJECT_ID)));
    },
    /** `value`: `own`, `start` or a space of the list, with its `name`. */
    async use(value: string, name = ""): Promise<void> {
      uncover();
      // What they press last is what counts, whatever they agreed to before.
      agreed = false;
      turnTo(value === "own" || value === "start" ? { kind: value } : { kind: "space", space: value, name });
      const shows = show(...last!);
      part(data, "[data-act=data]").focus();
      await shows;
    },
    /** The copy made anew, from the space as it is now. */
    async renew(): Promise<void> { agreed = false; anew = true; part(data, "[data-act=data]").focus(); await show(...last!); },
    back(): void { uncover(); part(data, "[data-act=data]").focus(); },
    again() { shown = null; },
    /** If the installed plugin failed to embed earlier (e.g. while disabled), try again when returning to Studio. */
    retryIfDown() { if (shown?.kind === "plugin" && !held) shown = null; },
    /** What the person shows on the tool: the part they press, or the tool with what they draw on it, as a file for the box. Null when they leave it. */
    async mark(way: UiEmbedMarkWay, signal: AbortSignal): Promise<File | null> {
      const copied = shown?.kind === "copy";
      // A picture of it has what they keep in it, and goes to the team.
      if (copied && way === "drawing") { tellOf(`<span>${esc(t("plugin-builder.page.data.draw"))}</span>${press("use", t("plugin-builder.page.data.to-start"), { variant: "secondary", value: "start" })}`); return null; }
      const mark = await held?.mark(way, signal);
      if (!mark) return null;
      if (mark.kind === "drawing") return new File([mark.picture], `${t("plugin-builder.page.tool.drawn")}.png`, { type: "image/png" });
      const file = (name: string, text: string) => new File([text], `${name.replace(/[\\/:*?"<>|]/gu, " ")}.txt`, { type: "text/plain" });
      // So have its words, its name and what its own page calls it: which kind of element it is, and which of them, is all that is told.
      if (copied) return file(t("plugin-builder.page.data.pointed"), `The person points at this part of the plugin's page.\n${ELEMENTS.has(mark.element) ? `It is a <${mark.element}>` : "It is an element of its own kind"}, number ${mark.nth} of those in view, in the order of the page.\nWhat is in it is the person's own and is not told here.\n`);
      return file(t("plugin-builder.page.tool.pointed", { part: mark.name }), `The person points at this part of the plugin's page.\nIts name: ${mark.name}\nIts element in the page: ${mark.path}\nThe words in it: ${mark.words}\n`);
    },
    /** The place for something else to stand in, such as the code, until `back`. */
    lend: (text: string, way: string): HTMLElement => lay(false, `${way}<span>${esc(text)}</span>`),
    /** `left`: the person went on to something else. Where only the page goes, a copy stays for the half minute in which it may be back. */
    close(left: boolean) {
      closed = true; gone?.disconnect(); turn += 1;
      if (left) { letGo(); kept.left(); }
      held?.dispose(); held = null; root.replaceChildren(); head.replaceChildren();
    },
  };
}
