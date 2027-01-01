import { UI_ITEM_TITLE_LIMIT } from "@molis-ai/molis-work-contracts/platform/ui";
import { createAndOpen, createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { LingguangPage, Spark } from "./page.js";

const uiText = globalThis.t;

type Detail = { from?: { kind?: string; id?: string } };

async function discardSparks(page: LingguangPage, ids: string[]): Promise<void> {
  if (!ids.length) return;
  if (!await page.ask(ids.length > 1 ? uiText.text("lingguang.discard.many") : uiText.text("lingguang.discard.one"), uiText.text("lingguang.action.discard"))) return;
  const open = page.s.selected && ids.includes(page.s.selected.id) ? page.s.selected.id : null;
  await page.request("POST", `${page.api}/discard`, { ids });
  // The person discarded the open spark: the editor closes with it, and so does a save of it still waiting or failing.
  if (open && page.s.selected?.id === open) page.closeWorkspace();
  ids.forEach(id => page.s.picks.delete(id));
  await page.loadList();
}

async function convertSpark(page: LingguangPage, target: Element): Promise<void> {
  const open = page.s.selected;
  if (!open) return;
  await page.save();
  if (page.s.selected?.id !== open.id || !page.life.alive) return;
  const goal = Boolean(target.closest("[data-lingguang-to-goal]")), jelly = Boolean(target.closest("[data-lingguang-to-jelly]"));
  if (goal && typeof page.host.surfaceFor === "function" && !page.host.surfaceFor("goal")) return;
  page.s.fates.delete(open.id);
  // Everywhere else a spark can go is the platform's list, which leaves out what has a button here.
  if (target.closest("[data-lingguang-to-other]")) {
    window.dispatchEvent(new CustomEvent("molis:placement-convert", { detail: { source: { kind: "lingguang_spark", id: open.id }, except: ["lingguang", "pages", "jelly", "goal"], note: uiText.text("lingguang.convert.other-note") } }));
    return;
  }
  window.dispatchEvent(new CustomEvent("molis:placement-convert", { detail: { source: { kind: "lingguang_spark", id: open.id },
    ...(goal ? { attach_kind: "goal" } : { station: jelly ? "jelly" : "pages" }),
    note: goal ? uiText.text("lingguang.convert.goal-note") : jelly ? uiText.text("lingguang.convert.jelly-note") : uiText.text("lingguang.convert.doc-note") } }));
}

function bindOpenRequests(page: LingguangPage, back: () => Promise<void>): void {
  const { el, s } = page;
  // A tab or a workflow step can ask for one spark; it opens as soon as the list knows it.
  const owner = el.workbench.dataset.workSurface;
  if (owner && owner !== page.host.pluginId) return;
  const open = (id: string, quiet: boolean, signal?: AbortSignal) => {
    s.wantedId = id;
    s.wantedByLink = quiet ? "quiet" : true;
    return page.openWanted(signal);
  };
  const off = page.host.onOpenRecord?.((request, signal) => {
    if (!request.id || (request.kind && request.kind !== "lingguang_spark")) return false;
    const chosen = s.wantedId ?? (el.workspace.hidden ? undefined : s.selected?.id);
    if (request.reason === "restore" && chosen && chosen !== request.id) return false;
    return open(request.id, request.reason === "restore", signal);
  });
  if (off) page.life.own(off);
  el.workbench.addEventListener("molis-work:select-item", event => {
    // The plugin shown without an item (the workbench also says so while a page loads): nothing new to open, and a
    // spark asked for by link that is still loading is not cancelled by it.
    const detail = (event as CustomEvent<{ itemId?: string | null; quiet?: boolean; intent?: string } | null>).detail;
    if (detail && "directory" in detail) {
      event.preventDefault();
      void back().catch(error => page.showFailure(error));
      return;
    }
    if (!detail?.itemId) {
      if (detail?.intent === "reset") s.wantedId = null;
      page.leaveOnFold();
      return;
    }
    event.preventDefault();
    void open(detail.itemId, detail.quiet ?? detail.intent === "restore");
  }, { signal: page.life.signal });
}

/** What a click on the workbench means, in the order the buttons are tried; the first match answers. */
export function installCommands(page: LingguangPage): void {
  const { el, s, request, api } = page;
  const capture = async () => {
    s.wantedId = null;
    if (!await page.leaveEditing() || !page.life.alive) return;
    await createAndOpen(() => request<{ spark: Spark }>("POST", api, {}), payload => {
      if (!page.life.alive) return;
      s.fresh.set(payload.spark.id, payload.spark.title);
      page.fillEditor(payload.spark);
      el.titleInput.focus();
      el.titleInput.select();
      page.placed({ verb: "created", title: payload.spark.title, object: { kind: "lingguang_spark", id: payload.spark.id } });
    }, () => page.loadList(), el.note, result => page.life.alive && s.selected?.id === result.spark.id);
  };
  const openInOtherPane = async () => {
    const base = s.editorBase;
    if (!base || s.composing || s.wantedId) return;
    await page.save();
    if (!page.life.alive || s.editorBase !== base || s.saveState !== "saved" || s.composing || s.wantedId) return;
    const { host } = page, { id, title } = base.record;
    const label = title.length <= UI_ITEM_TITLE_LIMIT ? title : undefined;
    if (host.side) host.openItem(host.pluginId, id, label);
    else host.openBeside(host.pluginId, id, label);
  };
  const readLink = async () => {
    await page.save();
    const url = await (page.host.pickMaterialText ? page.host.pickMaterialText() : page.askLink());
    if (!url) return;
    const reading = await page.readMaterial(`${api}/source`, { url });
    if (reading) await page.keepReading(reading, url, uiText.text("lingguang.reading.origin-link", { url }));
  };
  const back = () => page.work.inTurn(async () => {
    s.wantedId = null;
    if (!await page.leaveEditing() || !page.life.alive) return;
    const left = s.selected?.id;
    page.closeWorkspace();
    await page.dropBlank(left);
    await page.loadList();
  });

  // What each button does. The first one the click is inside answers; a row opens through the list's own selection (list.ts).
  const commands: readonly (readonly [selector: string, run: (found: Element) => unknown])[] = [
    ["[data-lingguang-capture]", capture],
    ["[data-lingguang-previous]", () => page.step(-1)],
    ["[data-lingguang-next]", () => page.step(1)],
    ["[data-lingguang-to-doc], [data-lingguang-to-goal], [data-lingguang-to-jelly], [data-lingguang-to-other]", found => convertSpark(page, found)],
    ["[data-lingguang-import-file]", async () => { await page.save(); el.fileInput.click(); }],
    ["[data-lingguang-read-link]", readLink],
    ["[data-lingguang-discard-current]", () => s.selected && discardSparks(page, [s.selected.id])],
    ["[data-lingguang-discard]", () => discardSparks(page, [...s.picks])],
    ["[data-lingguang-ask-toggle]", () => { const open = el.askForm.hidden; page.showAsk(open); if (open) el.askInput.focus(); }],
    ["[data-lingguang-ask-cancel]", () => page.showAsk(false)],
    ["[data-lingguang-ask-bring]", () => page.handOver("suggest", "")],
    ["[data-lingguang-text]", () => page.closeBrainstorm()],
    ["[data-lingguang-brainstorm-current]", () => s.selected && !s.conversation && page.openBrainstorm([s.selected.id])],
    ["[data-lingguang-brainstorm]", () => page.openBrainstorm([...s.picks])],
    ["[data-lingguang-other-pane]", openInOtherPane],
    ["[data-lingguang-dispatch-current]", async button => { await page.save(); if (s.selected) await page.copySparks(button, [s.selected.id]); }],
    ["[data-lingguang-dispatch]", button => page.copySparks(button, [...s.picks])],
    ["[data-lingguang-back]", back],
  ];

  el.workbench.addEventListener("click", async event => {
    const target = event.target as Element;
    // A pressed menu item has been answered: its menu closes and the focus goes back to the menu's own button.
    const menu = target.closest<HTMLDetailsElement>(".plugin-stage-more-actions")?.parentElement as HTMLDetailsElement | undefined;
    if (menu && target.closest("button")) { menu.open = false; menu.querySelector("summary")?.focus(); }
    for (const [selector, run] of commands) {
      const found = target.closest(selector);
      if (!found) continue;
      // One press, one spark: the pressed button waits until what it started is done.
      // The pager sets its own disabled state at either end. A busy button would restore the old state on return.
      const button = target.closest("[data-lingguang-steps]") ? null : target.closest<HTMLButtonElement>("button");
      try { await page.work.press(button, () => page.work.track(async () => { await run(found); })); }
      catch (error) { page.showFailure(error); }
      return;
    }
  });
  const titleIme = createImeGuard();
  titleIme.bind(el.titleInput, page.life.signal);
  el.titleInput.addEventListener("keydown", event => {
    if (event.key !== "Enter" || titleIme.isActive(event)) return;
    event.preventDefault();
    el.bodyInput.focus();
  }, { signal: page.life.signal });
  el.workspace.addEventListener("input", event => {
    if ((event.target as Element).closest("[data-lingguang-title], [data-lingguang-body]")) {
      page.queueSave();
    }
  });

  // Before the bar moves this spark, store what has been typed. A failed save cancels the move.
  window.addEventListener("molis:placement-flush", event => {
    const detail = (event as CustomEvent<{ mode?: string; object?: { kind?: string; id?: string }; settle?: Promise<unknown>[] }>).detail;
    if (detail?.mode === "move" && detail.object?.kind === "lingguang_spark" && s.selected?.id === detail.object.id) detail.settle?.push(page.save());
  }, { signal: page.life.signal });
  // Placement owns the destination label. A derived object can change it without changing the spark.
  window.addEventListener("molis:placement-changed", event => {
    const from = (event as CustomEvent<Detail | null>).detail?.from;
    if (from?.kind !== "lingguang_spark" || !from.id) return;
    s.fates.delete(from.id);
    page.renderList();
  }, { signal: page.life.signal });

  bindOpenRequests(page, back);
}
