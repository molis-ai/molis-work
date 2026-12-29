import { isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { BlueprintSetup, BlueprintSetupSaveResult } from "@molis-ai/molis-work-contracts/services/blueprints";
import type { Blueprint } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { setupGroups, setupHolds, setupRows, setupWithout, toggledParts } from "../../setup-parts.js";
import type { AskHost, Pack } from "./ask.js";
import { btn, esc, say, type Render } from "./parts.js";
import { api, keepFailure, type Page } from "./state.js";

interface SetupsHost { page: Page; render: Render; packs(): readonly Pack[]; readPacks(): Promise<void>; words: AskHost["words"] }
type SavedPack = Pack & { source: Extract<Pack["source"], { kind: "saved" }> };
export const isSaved = (pack: Pack): pack is SavedPack => pack.source.kind === "saved";
/** What stands beside a scene's name: the package's own sentence, or what the person's saved one holds. */
export const packNote = (pack: Pack, words: AskHost["words"]): string => pack.work ? words(pack.work) : setupHolds(pack, say, words as Parameters<typeof setupHolds>[2]);

/** The person's own saved setups, put in order right where they are picked (118-4). Every change is done at once and can be taken back. */
export function createSetups({ page, render, packs, readPacks, words }: SetupsHost) {
  const at = "/api/blueprints/";
  const read = (id: string) => api<BlueprintSetup>(at + "setup?id=" + encodeURIComponent(id));
  const save = (blueprint: Blueprint, setup_id?: string) => api<BlueprintSetupSaveResult>(at + "save", { blueprint, ...(setup_id && { setup_id }) });
  const own = () => packs().filter(isSaved);
  const settled = async (focus?: string) => { await readPacks(); render(focus); };
  let last = Promise.resolve();
  const savedLeft = new Map<string, Set<string>>();
  /** One change after another, in the order they were made: each reads what the one before it left, and none is dropped because another is still being saved. */
  const inTurn = (work: () => Promise<void> | void): Promise<void> => last = last.then(async () => {
    page.error = "";
    try { await work(); } catch (error) { page.error = keepFailure(error); render(); }
  });
  const said = (text: string, takeBack: () => Promise<void>) => window.molisToast?.(text, { undo: () => inTurn(takeBack) });
  /** A new name on what is stored now, whatever else was changed about it. */
  const named = async (id: string, title: Blueprint["title"]) => {
    const { blueprint } = await read(id);
    await save({ ...blueprint, title }, id);
    if (page.sorting?.trim?.id === id) page.sorting.trim.whole = { ...page.sorting.trim.whole, title };
    await settled();
    return blueprint.title;
  };
  return {
    /** Once every change made so far is kept: a plan made from one of these is of what it is now. */
    kept: () => last,
    sort() {
      page.sorting = page.sorting ? null : { at: own()[0]?.source.setup_id ?? "", trim: null };
      render(page.sorting ? "su-name-" + page.sorting.at : "su-sort");
    },
    point(id: string) { if (page.sorting && page.sorting.at !== id) { page.sorting = { at: id, trim: page.sorting.trim && { ...page.sorting.trim, open: "" } }; render(); } },
    rename: (id: string, name: string) => inTurn(async () => {
      const literal = name.trim();
      if (!literal) return;
      const before = await named(id, { literal });
      if (words(before) !== literal) said(say("workbench.setups.renamed", { name: literal }), async () => { await named(id, before); });
    }),
    copy: (id: string) => inTurn(async () => {
      const { blueprint } = await read(id), { setup } = await save({ ...blueprint, title: { literal: say("workbench.setups.copy-name", { name: words(blueprint.title) }) } });
      page.sorting = { at: setup.source.setup_id, trim: null };
      await settled();
      document.querySelector<HTMLInputElement>(`#su-name-${CSS.escape(setup.source.setup_id)}`)?.select();
    }),
    remove: (id: string) => inTurn(async () => {
      const gone = await api<BlueprintSetup>(at + "delete", { setup_id: id });
      savedLeft.delete(id);
      await readPacks();
      const [next] = own();
      page.sorting = next ? { at: next.source.setup_id, trim: null } : null;
      render(next ? "su-name-" + next.source.setup_id : undefined);
      said(say("workbench.setups.deleted", { name: words(gone.blueprint.title) }), async () => {
        await save(gone.blueprint, id);
        if (page.sorting) page.sorting = { at: id, trim: null };
        await settled();
      });
    }),
    trim: (id: string) => inTurn(async () => {
      const { trim } = page.sorting ?? {};
      if (trim?.id !== id) savedLeft.set(id, new Set());
      page.sorting = { at: id, trim: trim?.id === id ? { ...trim, shown: !trim.shown } : { id, whole: (await read(id)).blueprint, left: new Set(), open: "", shown: true } };
      render();
    }),
    open(key: string) { const trim = page.sorting?.trim; if (trim) { trim.open = trim.open === key ? "" : key; render(); } },
    tick(parts: readonly string[], on: boolean) {
      const trim = page.sorting?.trim;
      if (!trim) return;
      const left = toggledParts(trim.left, parts, on), next = setupWithout(trim.whole, left);
      // A setup with nothing in it is no setup: the last thing stays, and deleting is its own press.
      if (!next.parts.length) return;
      const { id } = trim;
      if (!savedLeft.has(id)) savedLeft.set(id, trim.left);
      trim.left = left; render();
      void inTurn(async () => {
        const current = () => page.sorting?.trim?.id === id ? page.sorting.trim : null;
        try {
          // A name given while this waited is kept.
          const title = current()?.whole.title ?? trim.whole.title;
          await save({ ...next, title }, id);
          savedLeft.set(id, left);
          await settled();
        } catch (error) {
          const shown = current();
          if (shown && shown.left === left) shown.left = savedLeft.get(id) ?? new Set();
          throw error;
        }
      });
    },
  };
}
export type Setups = ReturnType<typeof createSetups>;

function sortRow(host: AskHost, pack: SavedPack): string {
  const { sorting } = host.page, id = pack.source.setup_id, name = host.words(pack.title), current = sorting!.at === id, trim = sorting!.trim?.id === id ? sorting!.trim : null, shown = Boolean(trim?.shown && current);
  const act = (key: string, label: string) => btn({ variant: "ghost", size: "sm", label, attrs: { [key]: id, "aria-label": label + " " + name } });
  return `<div class="su-edit${current ? " is-current" : ""}" id="su-edit-${esc(id)}"><div class="su-edit__row"><input class="su-name" data-mw-plain-input data-plain-field id="su-name-${esc(id)}" data-setup-name="${esc(id)}" value="${esc(name)}" aria-label="${esc(say("workbench.setups.name"))}" autocomplete="off" spellcheck="false"><span class="su-acts">${
    act("data-setup-trim", say("workbench.setups.trim"))}${act("data-setup-copy", say("workbench.setups.copy"))}${act("data-setup-delete", say("workbench.setups.delete"))}</span></div><div class="su-fold"${shown ? "" : " inert"}><div>${
    trim ? setupRows({ groups: setupGroups(trim.whole, say, host.words as Parameters<typeof setupGroups>[2]), left: trim.left, open: trim.open }, say, "su-" + id).replace('"su-rows"', '"su-rows is-small"') : ""}</div></div></div>`;
}

/** The scenes by their names alone: what one holds is said once it is pointed at. The person's own come first. */
export function packList(host: AskHost): string {
  const { packs, words, page } = host, all = packs(), own = all.filter(isSaved), ready = all.filter(pack => !isSaved(pack)), sorting = Boolean(page.sorting && own.length);
  const row = (pack: Pack, id: string) => { const name = words(pack.title), note = packNote(pack, words); return `<button type="button" class="su-pick" data-pack="${esc(id)}"><strong>${esc(name)}</strong><small>${esc(note)}</small></button>`; };
  const head = (text: string, action = "") => `<div class="su-list__head"><h2>${esc(text)}</h2>${action}</div>`;
  const sort = btn({ variant: "ghost", size: "sm", label: say(sorting ? "workbench.setups.sorted" : "workbench.setups.sort"), attrs: { "data-action": "setups-sort", id: "su-sort", "aria-pressed": String(sorting) } });
  if (!all.length) return "";
  return `<div class="su-list${sorting ? " is-sorting" : ""}">${own.length ? `<section>${head(say("workbench.setups.mine"), sort)}${own.map(pack => sorting ? sortRow(host, pack) : row(pack, pack.source.setup_id)).join("")}</section>` : ""}${
    ready.length ? `<section class="su-list__ready"${sorting ? " inert" : ""}>${head(say(own.length ? "workbench.setups.ready" : "workbench.arrange.packs"))}${ready.map(pack => row(pack, (pack.source as Extract<Pack["source"], { kind: "package" }>).plugin_id)).join("")}</section>` : ""}</div>`;
}

/**
 * The name the person pressed stays where it is while its plan is made, then settles as the plan's own title. Called back once the plan stands,
 * or with nothing to settle on, where it fades.
 */
export function carryName(button: Element): () => void {
  const name = button.querySelector<HTMLElement>("strong");
  if (!name || isCraftStill()) return () => {};
  // Read now: the button is gone, and its live style with it, by the time the plan stands.
  const from = name.getBoundingClientRect(), { fontSize, letterSpacing, lineHeight } = getComputedStyle(name), carried = document.createElement("strong");
  carried.className = "su-carried"; carried.textContent = name.textContent; carried.setAttribute("aria-hidden", "true");
  Object.assign(carried.style, { left: from.left + "px", top: from.top + "px", fontSize, letterSpacing, lineHeight });
  document.body.append(carried);
  return () => {
    const to = document.querySelector<HTMLElement>(".ob-mini-name"), done = () => carried.remove();
    if (!to) { carried.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160 }).finished.then(done, done); return; }
    // The page is still turning in: where the title ends up is where it stands now without that.
    const turn = new DOMMatrixReadOnly(getComputedStyle(to.closest(".stage-sheet") ?? to).transform).m41, box = to.getBoundingClientRect();
    const scale = parseFloat(getComputedStyle(to).fontSize) / parseFloat(fontSize), x = box.left - turn - from.left, y = box.top + box.height / 2 - (from.top + from.height / 2 * scale);
    to.animate([{ opacity: 0 }, { opacity: 0, offset: .92 }, { opacity: 1 }], { duration: 420 });
    carried.animate([{ transform: "none" }, { transform: `translate(${x}px, ${y}px) scale(${scale})` }], { duration: 420, easing: "cubic-bezier(.2, .8, .2, 1)", fill: "forwards" }).finished.then(done, done);
  };
}
