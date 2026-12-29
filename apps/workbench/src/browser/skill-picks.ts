import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { SkillCatalogEntry, SkillPick, SkillPickConsumer, SkillState } from "@molis-ai/molis-work-contracts/services/skills";
import { renderSkillWhy, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { requestTransfer } from "./shell/spatial-transfer.js";

/**
 * What a page sends with `molis:skill-pick-open` (specs/prologue-strategies/skill.md §10): the round's Skills as its line shows them,
 * which one was pressed (null on 「选一个」), where the button is in the window, and the page's own mark for the round, which comes
 * back on `molis:skill-redo`. A framed page's box is moved into the window by its frame (plugin-frame/parent.ts).
 */
export interface SkillPickRequest {
  reply: string;
  consumer: SkillPickConsumer;
  picks: SkillPick[];
  index: number | null;
  box: { x: number; y: number; width: number; height: number };
}
/** The person's answer for another round of the same words: exactly these Skills (none: 「这次不用技能」), and no automatic ones. */
export interface SkillRedo { reply: string; named: Array<{ ref: SkillSelection; name: string }> }

interface Ports {
  /** The current partition, including personal space. Only a global page has no partition. */
  project: string | null;
  /** The shell's card toast, with its follow-up buttons (placement.ts). */
  card(title: string, detail: unknown, actions: Array<{ label: string; run(): void }>, tone: "done" | "error"): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node;
};
const same = (a: SkillSelection, b: SkillSelection) => JSON.stringify(a) === JSON.stringify(b);
const STATE = { off: "workbench.skill-picks.state-off", auto: "workbench.skill-picks.state-auto", manual: "workbench.skill-picks.state-manual" } as const;
/** What the toast says once a Skill's state was changed: the title and the line under it. */
const NOW = { off: "workbench.skill-picks.now-off", auto: "workbench.skill-picks.now-auto", manual: "workbench.skill-picks.now-manual" } as const;
const NOW_DETAIL = {
  off: "workbench.skill-picks.now-off-detail",
  auto: "workbench.skill-picks.now-auto-detail",
  manual: "workbench.skill-picks.now-manual-detail",
} as const;

/**
 * The 「依据」 panel of a round's Skills (SKL-11): why one was used, and what the person can do about it — run the round again with
 * another or with none, or change how the Skill is used from now on (仅手动, 停用; each can be undone from the toast). It belongs to
 * the shell: a plugin's page cannot change the person's Skill settings, so it asks with `molis:skill-pick-open` and hears the choice
 * for another round on `molis:skill-redo`. The catalog is read when the panel opens; nothing here is kept.
 */
export function mountSkillPicks(ports: Ports): void {
  const api = <T>(path: string, body: unknown, key?: string) =>
    molisWorkRequest<T>((ports.project ? "/projects/" + encodeURIComponent(ports.project) : "") + "/api/skills/" + path, { body, key, readOnly: path === "list" });
  const redo = (request: SkillPickRequest, named: SkillRedo["named"]) => {
    // Skills chosen for another round fly from the picker to the input carrying them (spatial transfer, T-21).
    if (named.length && request.box.width > 0 && request.box.height > 0) requestTransfer({
      from: { rect: request.box, layout: "chip", title: named[named.length - 1]!.name },
      to: { kind: "assistant-composer" },
      ...(named.length > 1 ? { count: named.length } : {}),
    });
    document.dispatchEvent(new CustomEvent<SkillRedo>("molis:skill-redo", { detail: { reply: request.reply, named } }));
  };

  const open = (request: SkillPickRequest): void => {
    document.querySelector("[data-skill-why]")?.remove();
    const pick = request.index === null ? null : request.picks[request.index] ?? null;
    const pop = el("div", "mw-popover mw-skill-why"); pop.setAttribute("popover", "auto"); pop.setAttribute("role", "dialog"); pop.dataset.skillWhy = "";
    pop.setAttribute("aria-label", pick ? pick.name : uiText.text("workbench.skill-picks.choose"));
    const body = el("div", "mw-skill-why__body"), fail = el("div", "mw-alert"); fail.hidden = true; fail.setAttribute("role", "alert");
    pop.append(body, fail); document.body.append(pop);
    const place = () => {
      const { box } = request, width = pop.offsetWidth, height = pop.offsetHeight, gap = 6, edge = 8;
      const below = innerHeight - (box.y + box.height) - gap - edge, above = box.y - gap - edge, up = height > below && above > below;
      pop.style.maxHeight = `${Math.max(160, up ? above : below)}px`;
      pop.style.left = `${Math.max(edge, Math.min(box.x, innerWidth - width - edge))}px`;
      pop.style.top = `${up ? Math.max(edge, box.y - gap - Math.min(height, above)) : box.y + box.height + gap}px`;
    };
    // The panel's inside is the SDK's markup (the component board shows the same); each action's id runs what was drawn with it.
    let runs = new Map<string, () => void>();
    const show = (options: Omit<Parameters<typeof renderSkillWhy>[0], "groups">, groups: Array<{ label?: string; empty?: string; actions: Array<{ label: string; detail?: string; run(): void }> }>) => {
      runs = new Map();
      body.innerHTML = renderSkillWhy({ ...options, groups: groups.map(group => ({ ...group, actions: group.actions.map(({ run, ...words }) => { const id = String(runs.size); runs.set(id, run); return { id, ...words }; }) })) });
      place();
      // The keyboard lands on the first thing that can be done; closing the panel gives focus back to the button (the popover's own rule).
      body.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });
    };
    body.addEventListener("click", event => { const id = (event.target as Element).closest<HTMLElement>("[data-skill-why-action]")?.dataset.skillWhyAction; if (id !== undefined) runs.get(id)?.(); });
    const close = () => pop.hidePopover();
    const failed = (cause: unknown, retry: () => void) => {
      fail.hidden = false;
      molisWorkRequest.show(fail, cause, uiText.text("workbench.skill-picks.failed"), { retry: () => { fail.hidden = true; retry(); } });
      place();
    };
    // The source of an inherited value isn't the destination of an edit.
    const scope = uiText.text(ports.project === PERSONAL_SPACE_PROJECT_ID ? "workbench.skill-picks.from-now-personal"
      : ports.project ? "workbench.skill-picks.from-now-project" : "workbench.skill-picks.from-now");
    let saving = false;
    const setState = async (entry: SkillCatalogEntry, state: SkillState, undo: boolean, key = crypto.randomUUID()): Promise<void> => {
      if (saving) return;
      saving = true;
      try {
        await api("set", { scope: ports.project ? "project" : "home", install_id: entry.ref.install_id, skill_id: entry.ref.skill_id,
          state: undo ? (entry.local_state ?? "inherit") : state }, key);
        if (undo) return ports.card(uiText.text("workbench.skill-picks.restored", { name: entry.name }), "", [], "done");
        if (pop.isConnected) close();
        ports.card(uiText.text(NOW[state], { name: entry.name }), scope + " · " + uiText.text(NOW_DETAIL[state]),
          [{ label: uiText.text("workbench.skill-picks.undo"), run: () => void setState(entry, state, true) }], "done");
      } catch (cause) {
        if (undo) ports.card(uiText.text("workbench.skill-picks.failed"), cause, [], "error"); else failed(cause, () => void setState(entry, state, false, key));
      } finally { saving = false; }
    };
    // 「换一个重做」 and 「选一个」: the other Skills this page's rounds can use here, each with what it is for.
    const others = (all: SkillCatalogEntry[], keep: SkillRedo["named"], back?: () => void) => {
      const rows = all.filter(entry => entry.state !== "off" && entry.availability.available && !request.picks.some(used => same(used.ref, entry.ref)));
      show({}, [...(back ? [{ actions: [{ label: "‹ " + uiText.text("common.control.back"), run: back }] }] : []),
        { label: uiText.text("workbench.skill-picks.others"), empty: uiText.text("workbench.skill-picks.no-others"), actions: rows.map(entry => ({ label: entry.name, detail: (entry.state === "manual" ? uiText.text("workbench.skill-picks.state-manual") + " · " : "") + (entry.when_to_use || entry.description),
          run: () => { close(); redo(request, [...keep, { ref: entry.ref, name: entry.name }]); } })) }]);
    };
    const draw = (all: SkillCatalogEntry[]) => {
      if (!pick) { others(all, request.picks.filter(used => used.picked === "named").map(({ ref, name }) => ({ ref, name }))); return; }
      const entry = all.find(row => same(row.ref, pick.ref));
      const facts = entry ? ([[uiText.text("workbench.skill-picks.what"), entry.description], [uiText.text("workbench.skill-picks.when"), entry.when_to_use], [uiText.text("workbench.skill-picks.from"), entry.pack.title], [uiText.text("workbench.skill-picks.setting"), uiText.text(STATE[entry.state])]] as const)
        .flatMap(([label, text]) => text ? [[label, text] as const] : []) : [];
      // The round again without this one: the Skills the person named stay, this one leaves, and the AI adds none of its own.
      const kept = request.picks.filter(used => used.picked === "named" && used !== pick).map(({ ref, name }) => ({ ref, name }));
      show({ title: pick.name, reason: uiText.text(pick.picked === "auto" ? "workbench.skill-picks.why-auto" : "workbench.skill-picks.why-named"), facts, ...(entry ? {} : { note: uiText.text("workbench.skill-picks.gone") }) }, [
        { label: uiText.text("workbench.skill-picks.this-round"), actions: [{ label: uiText.text("workbench.skill-picks.swap"), detail: uiText.text("workbench.skill-picks.swap-detail"), run: () => others(all, kept, () => draw(all)) }, { label: uiText.text("workbench.skill-picks.plain"), detail: uiText.text("workbench.skill-picks.plain-detail"), run: () => { close(); redo(request, []); } }] },
        ...(entry && entry.state !== "off" ? [{ label: scope, actions: [
          entry.state === "auto" ? { label: uiText.text("workbench.skill-picks.make-manual"), detail: uiText.text("workbench.skill-picks.make-manual-detail"), run: () => void setState(entry, "manual", false) }
            : { label: uiText.text("workbench.skill-picks.make-auto"), detail: uiText.text("workbench.skill-picks.make-auto-detail"), run: () => void setState(entry, "auto", false) },
          { label: uiText.text("workbench.skill-picks.turn-off"), detail: uiText.text("workbench.skill-picks.turn-off-detail"), run: () => void setState(entry, "off", false) },
          // Everything else about the Skill (its text, its files, who published it) is on the 「能力包」 page, not copied here.
          { label: uiText.text("workbench.skill-picks.details"), run: () => {
            const target = new URL((ports.project ? "/projects/" + encodeURIComponent(ports.project) : "") + "/settings/kit", location.origin);
            if (ports.project) {
              target.searchParams.set("install", entry.ref.install_id);
              target.searchParams.set("skill", entry.ref.skill_id);
            }
            const href = target.href;
            close();
            if (document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { detail: { href }, cancelable: true }))) location.assign(href);
          } }] }] : [])]);
    };
    pop.addEventListener("toggle", event => { if ((event as ToggleEvent).newState === "closed") pop.remove(); });
    show({ note: uiText.text("workbench.skill-picks.loading") }, []); pop.showPopover(); place();
    const load = () => api<{ skills: SkillCatalogEntry[] }>("list", { applies_to: request.consumer }).then(listed => { if (pop.isConnected) draw(listed.skills); }, cause => { if (pop.isConnected) { body.replaceChildren(); failed(cause, () => void load()); } });
    void load();
  };
  document.addEventListener("molis:skill-pick-open", event => {
    const request = (event as CustomEvent<SkillPickRequest>).detail;
    if (!request || !Array.isArray(request.picks) || !request.box) return;
    event.preventDefault(); open(request);
  });
}
