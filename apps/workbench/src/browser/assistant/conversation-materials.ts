import type { AssistantMaterial, AssistantWorkObject } from "@molis-ai/molis-work-contracts/services/assistant";
import { madeVerb } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { escapeHtml, renderButton, renderMaterialList, renderRadioGroup, type MwMaterialRow, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createMaterialTitle } from "./attachments.js";
import type { createConversation } from "./conversation.js";
import type { createSideKit } from "./side-kit.js";
import type { createTurnActs, OpeningChoice } from "./turn-acts.js";
import { el } from "./stage.js";
import type { ReadText, Round, Session, Subject } from "./types.js";

interface Options {
  island: HTMLElement; thread: HTMLElement; session: Session; readText: ReadText; when(iso: string): string;
  kit: Pick<ReturnType<typeof createSideKit>, "surfaceName" | "objectGlyph" | "objectState" | "objectTitle">;
  acts: ReturnType<typeof createTurnActs>;
  conversation: Pick<ReturnType<typeof createConversation>, "readBack" | "materialGlyph" | "materialWhere" | "scrollOwner">;
  /** The information column stands beside the conversation: the list is there, and the header needs no key for it. */
  beside(): boolean;
  loadMore(): Promise<void>;
}
type Entry = { row: MwMaterialRow; press?: (trigger: HTMLElement) => void };

const keyOf = ({ kind, id }: Subject) => JSON.stringify([kind, id]);
const OPENING_WORD: Readonly<Record<OpeningChoice, string>> = { mix: "workbench.assistant-reading.opening-mix", peek: "workbench.assistant-reading.opening-peek", open: "workbench.assistant-reading.opening-open" };

/**
 * 「资料」: everything this conversation has to do with, by how it is related to it. What was made and what was given each say their turn; one that no
 * record ties to a turn says none and is never placed by its time or its name. The same list stands in the information column or under the header.
 */
export function createConversationMaterials({ island, thread, session, readText, when, kit, acts, conversation, beside, loadMore }: Options) {
  const key = island.querySelector<HTMLElement>("[data-assistant-library-key]")!, count = key.querySelector<HTMLElement>("[data-assistant-library-count]")!;
  const item = island.querySelector<HTMLElement>("[data-assistant-library-item]")!, more = island.querySelector<HTMLElement>("[data-assistant-more]")!;
  /** What the list hangs from, and where the focus goes back to. */
  const holder = () => key.checkVisibility() ? key : more;
  const card = island.querySelector<HTMLElement>("[data-info-library]")!, cardList = card.querySelector<HTMLElement>("[data-info-library-list]")!;
  const pop = el("div", "mw-popover assistant-library"); pop.popover = "auto"; pop.setAttribute("role", "dialog"); pop.setAttribute("aria-label", readText("workbench.assistant-reading.library"));
  const panel = key.closest<HTMLElement>(".assistant-panel")!;
  panel.append(pop);
  // The column comes and goes with the room there is: the list moves with it.
  const column = new MutationObserver(() => paint());
  column.observe(panel, { attributes: true, attributeFilter: ["data-side"] });
  const titleOf = createMaterialTitle(readText), presses = new Map<string, (trigger: HTMLElement) => void>();
  let settings = false, drawn = "";

  const turnOf = (round: Round | undefined): MwMaterialRow["turn"] => {
    if (!round) return undefined;
    // Turns are counted only where the first one is here; before that the time says which it was.
    const label = session.view!.earlier_rounds ? when(round.started_at) : readText("workbench.assistant-side-context.turn-n", { n: session.view!.rounds.indexOf(round) + 1 });
    return { label, title: readText("workbench.assistant-reading.go-to-turn"), attrs: { "data-library-turn": round.run_id } };
  };
  const objectRow = (object: AssistantWorkObject, meta: string, round: Round | undefined, from: "given" | "made"): Entry => {
    const state = kit.objectState(object), readable = object.state === "current" || object.state === "changed";
    return { row: { icon: kit.objectGlyph(object) as PluginIconName, name: kit.objectTitle(object), meta: [meta, state].filter(Boolean).join(" · "), ...(readable && object.open ? { open: {} } : {}), ...(round ? { turn: turnOf(round) } : {}) },
      press: trigger => { void acts.open(object.subject, trigger, from); } };
  };

  const collect = (): { made: Entry[]; given: Entry[]; linked: Entry[] } => {
    const view = session.view?.work.work_id === session.curId ? session.view : null, made: Entry[] = [], given: Entry[] = [], linked: Entry[] = [];
    if (!view) return { made, given, linked };
    const results = view.objects.filter(object => object.relation === "result");
    for (const object of results) {
      const at = [...view.rounds].reverse().find(round => round.made?.some(item => keyOf(item.subject) === keyOf(object.subject))), entry = at?.made!.find(item => keyOf(item.subject) === keyOf(object.subject));
      made.push(objectRow(object, [at ? madeVerb(entry!.change) : kit.surfaceName(object.open?.surface), at ? when(at.ended_at ?? at.started_at) : ""].filter(Boolean).join(" · "), at, "made"));
    }
    // One version of one thing is one row, at the last turn it came with; another version, or another thing of the same name, is its own.
    const seen = new Map<string, { round: Round; material: Round["materials"][number]; index: number }>();
    for (const round of view.rounds) round.materials.forEach((material, index) => {
      if (material.terminal || material.kind === "method" || material.kind === "capability") return;
      const same = material.object ? JSON.stringify([keyOf(material.object), material.object.version ?? null]) : JSON.stringify([material.material_id, material.citation?.anchor ?? null]);
      seen.delete(same); seen.set(same, { round, material, index });
    });
    const attached = new Set<string>();
    for (const { round, material, index } of seen.values()) {
      const object = material.object && view.objects.find(one => keyOf(one.subject) === keyOf(material.object!));
      if (material.object) attached.add(keyOf(material.object));
      if (object) { given.push(objectRow(object, conversation.materialWhere(round, index), round, "given")); continue; }
      const name = titleOf(material as AssistantMaterial), read = conversation.readBack(material, name, round.run_id);
      given.push({ row: { icon: conversation.materialGlyph(material) as PluginIconName, name, meta: material.expired ? readText("workbench.assistant-side-context.no-longer-valid") : conversation.materialWhere(round, index), ...(read ? { open: {} } : {}), turn: turnOf(round) }, ...(read ? { press: () => read() } : {}) });
    }
    for (const object of view.objects) if ((object.relation === "origin" || object.relation === "material") && !attached.has(keyOf(object.subject)) && !results.some(one => keyOf(one.subject) === keyOf(object.subject)))
      linked.push(objectRow(object, readText(object.relation === "origin" ? "workbench.assistant-reading.started-here" : view.earlier_rounds ? "workbench.assistant-reading.earlier-turn" : "workbench.assistant-reading.not-used"), undefined, "given"));
    return { made, given, linked };
  };

  const settingsHtml = () => {
    const now = acts.choice();
    return `<div class="assistant-library-settings">${renderRadioGroup({ legend: readText("workbench.assistant-reading.opening"), name: "assistant-opening", items: (["mix", "peek", "open"] as const).map(value => ({ value, label: readText(OPENING_WORD[value]), checked: value === now })) })}
      <small>${escapeHtml(readText("workbench.assistant-reading.opening-scope"))}</small>${now === "mix" ? "" : renderButton({ variant: "ghost", size: "sm", label: readText("workbench.assistant-reading.opening-reset"), attrs: { "data-library-reset": "" } })}</div>`;
  };
  const listHtml = () => {
    const { made, given, linked } = collect();
    presses.clear();
    const rows = (group: string, entries: Entry[]) => entries.map(({ row, press }, index) => { const id = `${group}:${index}`; if (press) presses.set(id, press); return { ...row, ...(row.open ? { open: { "data-library-open": id } } : {}) }; });
    const more = session.view?.objects_next_cursor ? renderButton({ variant: "ghost", size: "sm", label: readText("workbench.assistant-island.more-objects"), attrs: { "data-more-objects": "" } }) : "";
    const total = made.length + given.length + linked.length;
    return { total, html: renderMaterialList({ label: readText("workbench.assistant-reading.library"), groups: [
      { title: readText("workbench.assistant-reading.group-made"), rows: rows("made", made) }, { title: readText("workbench.assistant-reading.group-given"), rows: rows("given", given) }, { title: readText("workbench.assistant-reading.group-linked"), rows: rows("linked", linked) },
    ], foot: more + renderButton({ variant: "ghost", size: "sm", icon: "tune", label: readText("workbench.assistant-reading.display"), attrs: { "data-library-settings": "", "aria-expanded": String(settings) } }) + (settings ? settingsHtml() : "") }) };
  };

  const paint = () => {
    const { total, html } = listHtml(), side = beside();
    key.hidden = item.hidden = !total || side; card.hidden = !total || !side;
    const label = readText("workbench.assistant-reading.library-count", { n: total }); if (key.getAttribute("aria-label") !== label) { key.setAttribute("aria-label", label); key.title = label; }
    if (count.textContent !== String(total)) count.textContent = String(total);
    const next = JSON.stringify([html, side]);
    if (next === drawn) return;
    drawn = next;
    for (const box of [pop, cardList]) {
      const held = box.contains(document.activeElement) ? document.activeElement as HTMLElement : null, at = held && [...held.attributes].find(({ name }) => name.startsWith("data-library") || name === "data-more-objects"), value = held instanceof HTMLInputElement ? held.value : undefined;
      box.innerHTML = box === (side ? cardList : pop) ? html : "";
      if (held) (value !== undefined ? box.querySelector<HTMLElement>(`input[value="${CSS.escape(value)}"]`) : at && box.querySelector<HTMLElement>(`[${at.name}="${CSS.escape(at.value)}"]`))?.focus({ preventScroll: true });
    }
    if ((!total || side) && pop.matches(":popover-open")) pop.hidePopover();
  };
  const toTurn = (run: string) => {
    const round = [...thread.querySelectorAll<HTMLElement>("[data-round]")].find(node => node.dataset.round === run);
    if (!round) return;
    if (pop.matches(":popover-open")) pop.hidePopover();
    conversation.scrollOwner()?.release();
    round.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    round.tabIndex = -1; round.focus({ preventScroll: true }); round.dataset.found = ""; setTimeout(() => { delete round.dataset.found; }, 1400);
  };
  for (const box of [pop, cardList]) {
    box.addEventListener("click", event => {
      const hit = (event.target as Element).closest<HTMLElement>("[data-library-open],[data-library-turn],[data-library-settings],[data-library-reset],[data-more-objects]");
      if (!hit) return;
      if (hit.dataset.libraryTurn !== undefined) { toTurn(hit.dataset.libraryTurn); return; }
      if (hit.dataset.libraryOpen !== undefined) { const press = presses.get(hit.dataset.libraryOpen), back = box === pop ? holder() : hit; if (box === pop) pop.hidePopover(); press?.(back); return; }
      if (hit.dataset.librarySettings !== undefined) { settings = !settings; paint(); return; }
      if (hit.dataset.libraryReset !== undefined) { acts.choose("mix"); paint(); return; }
      hit.setAttribute("aria-busy", "true"); void loadMore().finally(() => { if (hit.isConnected) hit.removeAttribute("aria-busy"); });
    });
    box.addEventListener("change", event => { const input = event.target as HTMLInputElement; if (input.name === "assistant-opening") { acts.choose(input.value as OpeningChoice); paint(); } });
  }
  // A press outside an open list puts it away before the click comes: the press on its own key is then the one that closed it.
  let pressedOpen = false;
  key.addEventListener("pointerdown", () => { pressedOpen = pop.matches(":popover-open"); }, { signal: session.signal });
  const open = (event: MouseEvent) => {
    const closing = event.detail > 0 && pressedOpen; pressedOpen = false;
    if (pop.matches(":popover-open")) { pop.hidePopover(); return; }
    if (closing) return;
    settings = false; paint(); pop.showPopover();
    const box = holder().getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(innerWidth - pop.offsetWidth - 8, box.right - pop.offsetWidth)) + "px"; pop.style.top = box.bottom + 6 + "px";
    pop.style.maxHeight = Math.max(160, innerHeight - box.bottom - 18) + "px";
    (pop.querySelector<HTMLElement>("button") ?? pop).focus({ preventScroll: true });
  };
  for (const entry of [key, item]) entry.addEventListener("click", open, { signal: session.signal });
  pop.addEventListener("toggle", event => { const open = (event as ToggleEvent).newState === "open"; key.setAttribute("aria-expanded", String(open)); if (!open && (pop.contains(document.activeElement) || document.activeElement === document.body)) holder().focus({ preventScroll: true }); });
  session.signal.addEventListener("abort", () => { column.disconnect(); pop.remove(); }, { once: true });
  return { paint, close: () => { if (pop.matches(":popover-open")) pop.hidePopover(); } };
}
