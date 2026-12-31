import type { UiEmbedMarkWay } from "@molis-ai/molis-work-contracts/platform/ui";
import type { StudioSandboxPreview } from "../actions.js";
import { doesSomething, type StudioFacts, type StudioStage } from "./facts.js";
import { type PluginIconName, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import { esc, glyph, press, type StudioCalls, type StudioHost, t } from "./page.js";
import { cardView } from "./views.js";

/** What stands beside the conversation: nothing yet, the draft in its sandbox, what QA looks at, or the plugin the person uses. */
type Shown = { readonly kind: "growing" } | { readonly kind: "preview"; readonly version: string } | { readonly kind: "qa"; readonly address: string } | { readonly kind: "plugin"; readonly surface: string; readonly content: string; readonly trial: boolean };
const same = (a: Shown | null, b: Shown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The tool as it stands. A build that failed changes nothing here: the last one that worked stays until the next does. */
export function toolPane(host: StudioHost, call: StudioCalls, root: HTMLElement, head: HTMLElement, trialChanged: () => void) {
  const tool = (act: string, icon: PluginIconName, label: string) => press(act, label, { icon, iconOnly: true, attrs: { title: label } });
  head.innerHTML = `<div class="as-cap" data-cap></div><span class="as-tools" data-show hidden>${tool("show-part", "pin", t("plugin-builder.page.tool.point"))}${tool("show-drawing", "edit", t("plugin-builder.page.tool.draw"))}${tool("open-plugin", "external", t("plugin-builder.page.open-plugin"))}</span>`;
  root.innerHTML = `<div class="as-stage"><div class="as-slot" data-place></div></div>`;
  const cap = head.querySelector<HTMLElement>("[data-cap]")!, tools = head.querySelector<HTMLElement>("[data-show]")!, stage = root.querySelector<HTMLElement>(".as-stage")!;
  let shown: Shown | null = null, held: ReturnType<StudioHost["view"]["embed"]> | null = null, turn = 0, closed = false;
  const slot = () => root.querySelector<HTMLElement>("[data-place]")!;
  /** The tool stands there and can be pointed at or drawn on. */
  const settled = (can: boolean) => { tools.hidden = !can; tools.querySelector<HTMLElement>("[data-act=open-plugin]")!.hidden = shown?.kind !== "plugin"; };
  const fresh = (): HTMLElement => { settled(false); const next = document.createElement("div"); next.className = "as-slot"; next.dataset.place = ""; delete stage.dataset.card; held?.dispose(); held = null; slot().replaceWith(next); return next; };
  const say = (words: string, trying = false) => {
    // The trying is over: that is seen for a moment where it turned.
    const over = !trying && !!cap.querySelector(".mw-state-ring");
    cap.innerHTML = words ? `${trying ? renderStateRing({ state: "running", label: "" }) : over ? `<i class="as-wired" aria-hidden="true">${glyph("check")}</i>` : ""}<span title="${esc(words)}">${esc(words)}</span>` : "";
  };
  /** Nothing to use stands there now: the tool's name on the page's own ground, and how it is with it. */
  const tell = (facts: StudioFacts, note: string, more = "") => { fresh().innerHTML = cardView(facts.draft.title, note, more); stage.dataset.card = ""; };

  /** The workbench writes in the place why a view went, as when a newer version goes in. That is said here in its own words, and the next look at the draft puts the tool back. */
  let gone: MutationObserver | null = null;
  function mind(facts: StudioFacts, place: HTMLElement): void {
    gone?.disconnect();
    gone = new MutationObserver(() => {
      gone?.disconnect();
      if (closed || slot() !== place) return;
      const trial = onTrial();
      shown = null;
      turn += 1;
      tell(facts, t("plugin-builder.page.tool.changing"));
      if (trial) trialChanged();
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
  async function preview(facts: StudioFacts, version: string, mine: number) {
    tell(facts, t("plugin-builder.page.tool.opening"));
    const again = press("tool-again", t("plugin-builder.page.tool.again"), { variant: "secondary" });
    const found = await call<StudioSandboxPreview>("sandbox.preview", { build_uuid: facts.draft.build_uuid }).catch((error: unknown) => {
      // It was not opened, and nothing else opens it: the next build does, or the person's press.
      if (mine === turn && !closed) { say(""); tell(facts, t("plugin-builder.page.tool.cannot-show"), again); }
      throw error;
    });
    if (mine !== turn || closed) return;
    if (!found.ok) { say(""); tell(facts, t("plugin-builder.page.tool.cannot-start")); return; }
    if (!found.has_client || !found.preview_url) {
      say(t("plugin-builder.page.tool.no-page"));
      tell(facts, t("plugin-builder.page.tool.no-page-note"), `<ul class="as-lines">${found.actions.map(action => `<li><span class="as-mark"></span><span class="as-line">${esc(action.title)}</span></li>`).join("")}</ul>`);
      return;
    }
    say(t("plugin-builder.page.tool.preview"));
    if (!await embed(facts, { sandbox: found.preview_url, title: facts.draft.title }, mine) && mine === turn) tell(facts, t("plugin-builder.page.tool.cannot-show"), again);
    if (version !== found.version && mine === turn) shown = null;
  }

  // The installation may already have changed while its replacement frame is still opening.
  const onTrial = () => shown?.kind === "plugin" && shown.trial && !tools.hidden ? shown.content : null;
  return {
    onTrial,
    /** Whether this stage has a tool to stand beside the conversation at all. */
    has: (at: StudioStage, facts: StudioFacts) => at === "make" || at === "trial" || at === "kept" || facts.builds.length > 0 && (at !== "pick" || doesSomething(facts)),
    async show(facts: StudioFacts, at: StudioStage, qa: string | null) {
      const next: Shown = at === "trial" || at === "kept" ? { kind: "plugin", surface: facts.draft.plugin_uuid, content: facts.installed!.content, trial: at === "trial" } : qa ? { kind: "qa", address: qa } : facts.builds[0] ? { kind: "preview", version: facts.builds[0].version } : { kind: "growing" };
      if (closed) return;
      if (next.kind === "plugin") say(at === "trial" ? t("plugin-builder.page.tool.on-trial") : "");
      if (same(shown, next)) return;
      const mine = ++turn;
      shown = next;
      stage.dataset.shown = next.kind;
      if (next.kind === "growing") { say(""); tell(facts, t("plugin-builder.page.tool.growing")); return; }
      if (next.kind === "qa") { say(t("plugin-builder.page.tool.trying"), true); await embed(facts, { sandbox: next.address, title: t("plugin-builder.page.tool.trying") }, mine); return; }
      if (next.kind === "preview") { await preview(facts, next.version, mine); return; }
      if (!await embed(facts, { surface: next.surface, title: facts.draft.title }, mine) && mine === turn) tell(facts, t("plugin-builder.page.tool.elsewhere"), press("open-plugin", t("plugin-builder.page.open-plugin"), { variant: "secondary" }));
    },
    again() { shown = null; },
    /** What the person shows on the tool: the part they press, or the tool with what they draw on it, as a file for the box. Null when they leave it. */
    async mark(way: UiEmbedMarkWay, signal: AbortSignal): Promise<File | null> {
      const mark = await held?.mark(way, signal);
      if (!mark) return null;
      if (mark.kind === "drawing") return new File([mark.picture], `${t("plugin-builder.page.tool.drawn")}.png`, { type: "image/png" });
      return new File([`The person points at this part of the plugin's page.\nIts name: ${mark.name}\nIts element in the page: ${mark.path}\nThe words in it: ${mark.words}\n`],
        `${t("plugin-builder.page.tool.pointed", { part: mark.name }).replace(/[\\/:*?"<>|]/gu, " ")}.txt`, { type: "text/plain" });
    },
    /** The place for something else to stand in, such as the code, until `again` and `show` put the tool back. */
    lend(words: string, way: string): HTMLElement {
      turn += 1;
      shown = null;
      stage.dataset.shown = "other";
      const place = fresh();
      cap.innerHTML = `${way}<span>${esc(words)}</span>`;
      return place;
    },
    close() { closed = true; gone?.disconnect(); turn += 1; held?.dispose(); held = null; root.replaceChildren(); head.replaceChildren(); },
  };
}
