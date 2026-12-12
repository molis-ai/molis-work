import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { statusOf } from "./dom.js";
import { KIND_KEYS } from "./list.js";
import { isPending } from "./page.js";
import { issueNoteModels, issueNoteText } from "./note.js";
import type { Issue, IssuesPage } from "./types.js";

const t = globalThis.t;

const VIA_KEYS: Record<string, string> = { assistant: "issues.via.assistant", manual: "issues.via.manual", mcp: "issues.via.mcp" };

export function retainDraft(page: IssuesPage): void {
  const { current, edits } = page.state;
  if (!isPending(current)) return;
  current.text = page.el.detailInput.value;
  current.images = edits;
  current.card = { title: page.el.titleInput.value, type: page.el.editor.dataset.type ?? "" };
  page.remember();
}

export function reportUnreadable(page: IssuesPage, id: string, error: unknown, quiet = false): void {
  const status = statusOf(error);
  if (status !== 404 && status !== 403) throw error;
  if (!quiet || status === 403) {
    page.el.gone.textContent = status === 404 ? t.text("issues.detail.missing") : messageOf(error);
    page.el.gone.hidden = false;
  }
  page.el.root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
}

/** The saved record may have changed while the editor kept the person's original version. */
export async function returnToSavedIssue(page: IssuesPage, issue: Issue): Promise<void> {
  page.show(issue);
  await page.refreshDetail(page.scope.signal);
}

/** One record, or one capture that needs the person: reading it, editing it, saving it, and going back to the list. */
export function installDetail(page: IssuesPage): void {
  const { el, state, $ } = page;

  page.fill = (data) => {
    el.titleInput.value = data.title || "";
    page.pick(data.type);
    el.detailInput.value = data.text ?? data.description ?? "";
    state.edits = data.images || [];
    page.paint();
  };
  page.mode = () => {
    $("view").hidden = state.editing;
    el.editor.hidden = !state.editing;
    $("edit").hidden = $("delete").hidden = state.editing;
    $("redo").hidden = false;
    $("cancel").textContent = page.draft() ? t.text("issues.editor.discard") : t.text("issues.editor.cancel");
    if (!page.draft()) { page.primary("save"); page.primary("redo", false); }
    if (state.editing) page.scope.frame(() => page.fit(el.detailInput));
  };
  const draw = (issue: Issue) => {
    $("type").textContent = KIND_KEYS[issue.type] ? t.text(KIND_KEYS[issue.type]!) : issue.type;
    $("when").textContent = t.text("issues.detail.date", { time: dateArg(issue.created_at, "datetime") });
    $("title").textContent = issue.title;
    $("text").textContent = issue.description;
    $("view-shots").innerHTML = page.shots(issue.images, false);
    const recordedOn = issue.context?.page?.title;
    $("source").textContent = [recordedOn && t.text("issues.detail.recorded-on", { page: recordedOn }), VIA_KEYS[issue.entered_via] ? t.text(VIA_KEYS[issue.entered_via]!) : issue.entered_via,
      issue.version > 1 && t.text("issues.detail.edited-on", { time: dateArg(issue.updated_at, "datetime") })].filter(Boolean).join(" · ");
  };
  page.show = (issue) => {
    void page.stopReview();
    state.current = issue;
    state.editing = false;
    page.flag();
    el.home.hidden = true;
    el.detail.hidden = false;
    el.gone.hidden = true;
    draw(issue);
    page.mode();
    $("page").scrollTop = 0;
    $("back").focus();
  };
  page.refreshDetail = async signal => {
    const current = state.current, epoch = state.readEpoch;
    if (!current || isPending(current) || state.editing || state.saving) return;
    const stillReading = () => !signal.aborted && page.scope.alive && state.current === current && state.readEpoch === epoch && !state.editing && !state.saving;
    try {
      const latest = await page.read(current.id, signal);
      if (stillReading() && latest.version !== current.version) {
        state.current = latest;
        draw(latest);
      }
    } catch (error) {
      if (!stillReading()) return;
      if (statusOf(error) !== 404 && statusOf(error) !== 403) throw error;
      state.rows = state.rows.filter(row => row.id !== current.id);
      await page.back(signal);
      if (!signal.aborted && page.scope.alive && !state.current) reportUnreadable(page, current.id, error);
    }
  };
  page.open = async (id) => {
    if (state.saving) return;
    await page.stopReview();
    const item = state.pending.find((entry) => entry.id === id);
    if (item) {
      if (item.state === "organizing") { page.toast(t.text("issues.detail.still-organizing")); return; }
      state.current = item;
      state.editing = true;
      page.fill(item.card ? { ...item, ...item.card } : item);
      page.flag(issueNoteText(item.note, item.missingShots), issueNoteModels(item.note));
      el.home.hidden = true;
      el.detail.hidden = false;
      page.mode();
      // Asked for a fact: the words come first and Issue tries again. Failed: name it by hand.
      const asked = item.kind === "question";
      page.primary("redo", asked);
      page.primary("save", !asked);
      if (asked) { el.detailInput.focus(); el.detailInput.setSelectionRange(el.detailInput.value.length, el.detailInput.value.length); } else el.titleInput.focus();
      return;
    }
    const epoch = ++state.readEpoch;
    const issue = await page.read(id);
    if (epoch === state.readEpoch) page.show(issue);
  };
  page.back = async (signal = page.scope.signal) => {
    const current = state.current;
    if (isPending(current)) {
      retainDraft(page);
    } else if (state.editing && Object.keys(page.changed()).length && !await page.confirm(t.text("issues.editor.leave-title"), t.text("issues.editor.leave-text"), t.text("issues.editor.leave-ok"))) return;
    void page.stopReview();
    const id = current?.id;
    ++state.readEpoch;
    state.current = null;
    state.editing = false;
    el.detail.hidden = true;
    el.home.hidden = false;
    page.render();
    (el.list.querySelector<HTMLElement>('[data-issue-id="' + CSS.escape(id || "") + '"]') ?? el.desc).focus();
    if (state.dirtyRows.size) {
      const ids = state.dirtyRows;
      state.dirtyRows = new Set();
      await page.refreshList(signal, ids);
    }
  };
  page.save = async () => {
    if (state.saving || state.importing || !state.editing) return;
    await page.stopReview();
    const data = page.values(), focus = document.activeElement as HTMLElement | null;
    if (!data.title || !data.type) {
      page.flag(t.text("issues.editor.need-title-type"));
      (data.title ? el.editor.querySelector<HTMLElement>("[data-type]") : el.titleInput)?.focus();
      return;
    }
    const target = state.current;
    if (!target) return;
    const patch = isPending(target) ? {} : page.changed();
    if (!isPending(target) && !Object.keys(patch).length) { await returnToSavedIssue(page, target); return; }
    const saveButton = $<HTMLButtonElement>("save");
    state.saving = el.editor.inert = saveButton.disabled = true;
    try {
      if (isPending(target)) { await page.keep(target, data); return; }
      try {
        const issue = await page.api<Issue>("update", { id: target.id, expected_version: target.version, ...patch });
        state.rows = state.rows.map((row) => (row.id === issue.id ? issue : row));
        page.show(issue);
        page.toast(t.text("issues.editor.saved"));
      } catch (error) {
        if (statusOf(error) !== 409) throw error;
        // Someone else saved first: their fields stay, this person's edits go on top, and nothing is written until they save again.
        const latest = await page.read(target.id);
        state.current = latest;
        page.fill({ ...latest, ...patch });
        page.flag(t.text("issues.editor.merged"));
      }
    } finally {
      state.saving = el.editor.inert = saveButton.disabled = false;
      if (state.editing) focus?.focus();
    }
  };
}
