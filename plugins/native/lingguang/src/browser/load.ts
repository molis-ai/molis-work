import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { LingguangPage, SparkSummary } from "./types.js";

const uiText = globalThis.t;

/** Loading the list: the read, the failure card with its retry, and the spark a link asked for. */
export function installLoad(page: LingguangPage): void {
  const { el, s, request, api } = page;
  // A list that cannot be read says so where the list is, with a way to try again (the note lives in the editor).
  page.listFailed = (error) => {
    el.empty.hidden = true;
    const box = document.createElement("div");
    box.className = "mw-empty mw-empty--error";
    box.setAttribute("role", "alert");
    box.innerHTML = '<span class="mw-empty__mark"><svg aria-hidden="true"><use href="#icon-circle-alert"></use></svg></span><strong></strong><p></p><button class="mw-btn mw-btn--secondary" type="button"></button>';
    const heading = box.querySelector("strong"), text = box.querySelector("p"), retry = box.querySelector("button");
    if (!heading || !text || !retry) return;
    heading.textContent = uiText.text("lingguang.list.failed-title");
    text.textContent = messageOf(error) || uiText.text("lingguang.list.failed-hint");
    retry.textContent = uiText.text("lingguang.list.retry");
    retry.addEventListener("click", () => {
      retry.disabled = true;
      void page.loadList().then(() => box.remove(), (next: unknown) => { retry.disabled = false; text.textContent = messageOf(next) || uiText.text("lingguang.list.failed-hint"); });
    });
    el.rowsEl.replaceChildren(box);
  };

  page.openWanted = async () => {
    const record = s.wantedId ? s.records.find((item) => item.id === s.wantedId) : undefined;
    if (!record) return;
    s.wantedId = null;
    s.wantedByLink = false;
    if (s.selected?.id === record.id) { page.resumeEditor(record.id); return; }
    if (s.selected) await page.save();
    s.picks = new Set([record.id]);
    await page.openRecord(record.id);
    page.renderList();
  };

  const moreButton = el.list.querySelector<HTMLButtonElement>("[data-lingguang-more]");
  moreButton?.addEventListener("click", () => {
    moreButton.disabled = true;
    void page.loadList(undefined, true).catch(error => page.showNote(messageOf(error), true)).finally(() => { moreButton.disabled = false; });
  }, { signal: page.life.signal });

  page.loadList = async (signal, more = false) => {
    const seq = ++s.listSeq;
    s.loadingFor = s.wantedId;
    const records = more ? [...s.records] : [];
    // Keep existing picks and a requested deep link reachable even if new sparks pushed them onto a later page.
    const held = new Set(s.picks);
    if (s.wantedId) held.add(s.wantedId);
    if (s.selected) held.add(s.selected.id);
    for (const item of records) held.delete(item.id);
    let cursor = more ? s.nextCursor : null;
    try {
      do {
        const query = new URLSearchParams();
        if (cursor !== null) query.set("cursor", cursor);
        else if (s.records.length > 50) query.set("page_size", String(s.records.length));
        const payload: Page<SparkSummary> = await request("GET", api + (query.size ? "?" + query : ""), undefined, signal);
        page.life.assertCurrent(signal);
        if (seq !== s.listSeq) return;
        for (const item of payload.items) { records.push(item); held.delete(item.id); }
        cursor = payload.next_cursor;
      } while (cursor !== null && held.size);
    } finally { if (seq === s.listSeq) s.loadingFor = null; }
    s.nextCursor = cursor;
    if (moreButton) moreButton.hidden = cursor === null;
    s.records = records;
    s.picks = new Set([...s.picks].filter((id) => s.records.some((item) => item.id === id)));
    if (s.selected && el.saveStatus.dataset.mwState === "saved" && !s.records.some((item) => item.id === s.selected?.id)) page.closeWorkspace();
    page.renderList();
    if (s.selected) {
      const open = s.selected, next = s.records.find((item) => item.id === open.id);
      if (next) page.markSelected(next.id);
    }
    // Whichever load fills the list settles a spark asked for by link (an overtaken load leaves it to the newer one).
    const wanted = s.wantedId;
    if (wanted && s.records.some((item) => item.id === wanted)) void page.openWanted().catch((error: unknown) => page.showNote(messageOf(error), true));
    else if (wanted && s.wantedByLink) {
      // A link from elsewhere (a todo's source, an old tab) can name one that was discarded: say so instead of opening nothing,
      // and tell the workbench so it does not carry it as what the person is looking at. A quiet reopen says nothing.
      const quiet = s.wantedByLink === "quiet";
      s.wantedId = null;
      s.wantedByLink = false;
      el.workbench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: wanted } }));
      if (!quiet) page.showNote(uiText.text("lingguang.error.gone"), true);
    }
  };
}
