import { renderRunState, listArg, recurrenceTimingText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { TODO_PLUGIN_ID, type TodoChange, type TodoItem, type TodoLink, type TodoSource } from "../contract.js";
import { iconSvg, isoDay, make, monthDay, weekday, type AssistantWork, type TodoPage } from "./page.js";

const uiText = globalThis.t;

/** The status chip's colour and ring: the platform's pairing. */
const STATUS_TONES: Record<string, string> = { open: "idle", doing: "progress", waiting: "hold", done: "done", cancelled: "quiet" };
export const STATUS_RINGS: Record<string, string> = { open: "idle", doing: "running", waiting: "waiting", done: "done", cancelled: "cancelled" };

export const todayOf = (page: TodoPage) => page.state.today || isoDay(new Date());
const nearDay = (page: TodoPage, date: string) => {
  const diff = page.dayDiff(date);
  return diff === 0 ? uiText.text("todo.date.today") : diff === 1 ? uiText.text("todo.date.tomorrow") : diff === -1 ? uiText.text("todo.date.yesterday") : diff > 1 && diff < 7 ? weekday(date) : monthDay(date);
};
const fullDay = (page: TodoPage, date: string, time = "") => {
  const diff = page.dayDiff(date);
  const lead = diff === 0 ? uiText.text("todo.date.today") : diff === 1 ? uiText.text("todo.date.tomorrow") : weekday(date);
  return `${lead} ${monthDay(date)}${time ? ` ${time}` : ""}`;
};

/** What the editor holds for a date row, read from its fields (a save may still be on its way). */
export function dateOf(page: TodoPage, name: string): { date: string; time: string } {
  if (name === "due") return { date: page.field("due_date").value, time: page.field("due_time").value };
  if (name === "planned") return { date: page.field("planned_date").value, time: "" };
  if (name === "follow") return { date: page.field("waiting.follow_up_on").value, time: "" };
  if (name === "since") return { date: page.field("waiting.since").value, time: "" };
  const [date = "", time = ""] = page.field("remind_at").value.split("T");
  return { date, time };
}

export function sourceTitleOf(source: TodoSource): string {
  return source.title || (source.plugin_id === TODO_PLUGIN_ID && "key" in source.label_ref
    ? source.label_ref.key === "todo.source.assistant" ? uiText.text("todo.source.created-by-assistant")
      : source.label_ref.key === "todo.source.manual" ? uiText.text("todo.source.created-manually")
      : globalThis.say.text(source.label_ref)
    : globalThis.say.text(source.label_ref));
}

function paintFacts(page: TodoPage, closed: boolean): void {
  const item = page.state.selected, box = page.$("[data-todo-facts]");
  box.replaceChildren();
  if (!item) return;
  const fact = (text: string, quiet = false, icon = "") => {
    const node = make("span", `todo-fact${quiet ? " todo-fact--quiet" : ""}`);
    if (icon) node.innerHTML = iconSvg(icon);
    node.append(text);
    box.append(node);
    return node;
  };
  const flag = (text: string, tone: string, icon: string) => {
    const node = make("span", `mw-status mw-status--${tone} todo-flag`);
    node.innerHTML = iconSvg(icon);
    node.append(make("span", "", text));
    box.append(node);
  };
  if (closed) {
    if (item.status === "done" && item.completed_at) fact(uiText.text("todo.fact.done-at", { when: page.timeLabel(item.completed_at) }));
    return;
  }
  const due = dateOf(page, "due"), planned = dateOf(page, "planned").date;
  if (due.date) {
    const left = page.dayDiff(due.date), when = `${nearDay(page, due.date)}${due.time ? ` ${due.time}` : ""}`;
    if (left < 0) { flag(uiText.text("todo.fact.overdue", { count: -left }), "blocked", "circle-alert"); fact(uiText.text("todo.fact.was-due", { when: fullDay(page, due.date, due.time) }), true); }
    else if (left === 0) flag(uiText.text("todo.fact.due", { when }), "attention", "clock");
    else { fact(uiText.text("todo.fact.due", { when }), false, "calendar"); fact(uiText.text("todo.fact.days-left", { count: left }), true); }
  }
  if (planned) fact(uiText.text("todo.fact.planned", { when: nearDay(page, planned) }), true).dataset.optional = "";
  if (!box.childElementCount) fact(uiText.text("todo.fact.no-dates"), true);
}

/** Everything on the open todo that follows from its status and the editor's current values. */
export function paintDraft(page: TodoPage): void {
  const { state } = page, item = state.selected;
  if (!item) return;
  const closed = item.status === "done" || item.status === "cancelled";
  const chip = page.$('[data-todo-pop-open="status"]');
  chip.className = `mw-status mw-status--${STATUS_TONES[item.status] ?? "idle"} todo-state`;
  chip.dataset.mwState = STATUS_RINGS[item.status] ?? "idle";
  chip.setAttribute("aria-label", uiText.text("common.punctuation.label-value", { label: uiText.text("todo.field.status"), value: page.statusName(item.status) }));
  page.$("[data-todo-state-name]").textContent = page.statusName(item.status);
  page.el.workspace.querySelectorAll<HTMLElement>('[data-todo-pop="status"] [data-todo-status]').forEach((choice) => choice.setAttribute("aria-checked", String(choice.dataset.todoStatus === item.status)));
  page.field("title").toggleAttribute("data-closed", closed);
  page.$("[data-todo-important-flag]").hidden = !(page.field("important") as HTMLInputElement).checked;
  paintFacts(page, closed);
  const going = state.works.some(work => !["completed", "failed", "stopped"].includes(work.state));
  const needsYou = state.works.some(work => work.state === "waiting-review" || work.state === "waiting-input");
  page.$("[data-todo-delegate]").hidden = closed || going;
  const complete = page.$("[data-todo-complete]");
  complete.hidden = closed;
  complete.className = `mw-btn mw-btn--${needsYou ? "secondary" : "primary"}`;
  page.$("[data-todo-reopen]").hidden = !closed;
  const archivable = closed || Boolean(item.archived_at);
  const archiveLabel = uiText.text(item.archived_at ? "todo.action.restore" : "todo.action.archive");
  page.$("[data-todo-archive-here]").hidden = !archivable;
  page.$("[data-todo-archive-here-label]").textContent = archiveLabel;
  page.$<HTMLButtonElement>("[data-todo-archive-menu]").disabled = !archivable;
  page.$("[data-todo-archive-label]").textContent = archiveLabel;
  page.$("[data-todo-archive-hint]").textContent = uiText.text(item.archived_at ? "todo.archive.restore-hint" : archivable ? "todo.archive.hint" : "todo.archive.needs-closed");
  page.$("[data-todo-waiting]").hidden = item.status !== "waiting";
  const follow = dateOf(page, "follow").date;
  page.$("[data-todo-follow-label]").textContent = follow ? uiText.text("todo.wait.follow-up", { when: nearDay(page, follow) }) : uiText.text("todo.field.follow-up");
  const since = dateOf(page, "since").date;
  page.$("[data-todo-since-label]").textContent = since ? uiText.text("todo.wait.since", { when: nearDay(page, since), count: Math.max(0, -page.dayDiff(since)) }) : uiText.text("todo.field.since");
  const repeats = page.$("[data-todo-repeat-value]");
  repeats.textContent = item.repeat ? recurrenceTimingText({ rule: item.repeat.rule }) : uiText.text("todo.repeat.none");
  repeats.title = repeats.textContent;
  repeats.classList.toggle("is-unset", !item.repeat);
  page.$("[data-todo-repeat-here]").hidden = closed;
  for (const name of ["due", "planned", "remind"]) {
    const { date, time } = dateOf(page, name), node = page.$(`[data-todo-prop-value="${name}"]`);
    const label = date ? fullDay(page, date, time) : "";
    node.textContent = label || uiText.text("todo.prop.unset");
    node.classList.toggle("is-unset", !label);
    node.classList.toggle("is-late", name === "due" && !closed && Boolean(date) && page.dayDiff(date) < 0);
  }
}

interface Opens { readonly surface: string; readonly id: string }
const FIELD_KEYS: Record<string, string> = {
  title: "todo.field.title-name", other_title: "todo.field.title-name", notes_marks: "todo.field.notes", notes: "todo.field.notes", source_added: "todo.field.sources", source_removed: "todo.field.sources", due_date: "todo.field.due-date", due_time: "todo.field.due-time",
  planned_date: "todo.field.planned-date", remind_at: "todo.quick.remind", important: "todo.field.important", waiting: "todo.field.waiting", repeat: "todo.field.repeat",
};
const RESULT_STATE_KEYS: Record<string, string> = { changed: "todo.result.changed", missing: "todo.result.missing", unavailable: "todo.result.unavailable", moved: "todo.result.moved" };
const RELATION_KEYS: Record<string, string> = { blocked_by: "todo.relation.blocked-by", blocks: "todo.relation.blocks", split_from: "todo.relation.split-from", merged: "todo.relation.merged", related: "todo.relation.related" };

const opener = (name: HTMLElement, open: Opens, title: string) => { name.dataset.workbenchItemPlugin = open.surface; name.dataset.workbenchItemId = open.id; name.dataset.workbenchItemTitle = title; };
const tag = (kind: string, text: string) => { const node = make("span", "todo-tag", text); node.dataset.kind = kind; return node; };

/** The sources a todo came from, one card each; manual todos show one quiet line instead. */
export function renderSources(page: TodoPage, item: TodoItem): void {
  const box = page.$("[data-todo-sources]"), drawn = `${item.id}@${item.revision}@${page.projectId()}`;
  if (box.dataset.drawn === drawn) return;
  box.dataset.drawn = drawn;
  box.replaceChildren();
  const cards = item.sources.filter(source => !source.manually_entered);
  page.$("[data-todo-sources-count]").textContent = cards.length ? String(cards.length) : "";
  for (const source of item.sources.filter(entry => entry.manually_entered).slice(0, cards.length ? 0 : 1)) {
    const line = make("p", "todo-manual");
    line.innerHTML = iconSvg("edit");
    line.append(uiText.text("todo.source.manual-line", { when: page.timeLabel(source.added_at) }));
    box.append(line);
  }
  for (const source of cards) {
    const entry = make("article", "todo-source"), head = make("div", "todo-source-head");
    const { open, subject } = source, id = (open ?? subject)?.id, surface = open ? open.surface : subject && page.host.surfaceFor(subject.kind);
    const here = id && surface ? { surface, id } : null, title = sourceTitleOf(source);
    const name = here ? make("button", "mw-btn mw-btn--link", title) : make("strong", "", title);
    if (here && name instanceof HTMLButtonElement) { name.type = "button"; opener(name, here, title); name.title = uiText.text("todo.source.open-original"); }
    head.append(tag("source", globalThis.say.text(source.label_ref)), name, make("time", "", page.timeLabel(source.added_at)));
    entry.append(head);
    if (source.reason) entry.append(make("p", "", source.reason));
    if (source.excerpt) entry.append(make("blockquote", "", source.excerpt));
    box.append(entry);
  }
}

/** Works that could not be read again stay as they were last read, with why beside them: a failed read is not "no work". */
function paintWorksAlert(page: TodoPage): void {
  const { works, worksError } = page.state, text = page.$("[data-todo-works-alert-text]");
  page.$("[data-todo-works-section]").hidden = !works.length && !worksError;
  page.$("[data-todo-works-alert]").hidden = !worksError;
  if (!worksError) { text.textContent = ""; return; }
  molisWorkRequest.show(text, worksError);
  text.prepend(uiText.text("todo.work.refresh-failed"));
}

export function renderWorks(page: TodoPage): void {
  const { state } = page, box = page.$("[data-todo-works]");
  box.replaceChildren();
  paintWorksAlert(page);
  for (const work of state.works) {
    const yours = work.state === "waiting-review" || work.state === "waiting-input";
    const block = make("div", "todo-now"), line = make("div", "todo-work");
    block.dataset.kind = yours ? "you" : "ai";
    line.innerHTML = iconSvg("sparkles");
    const go = make("button", `mw-btn mw-btn--sm mw-btn--${yours ? "primary" : "ghost"}`, uiText.text(work.state === "waiting-review" ? "todo.work.review" : work.state === "waiting-input" ? "todo.work.answer" : "todo.work.continue"));
    go.type = "button";
    go.dataset.todoContinueWork = work.work_id;
    line.insertAdjacentHTML("beforeend", renderRunState(work.state));
    line.append(make("strong", "", work.title || uiText.text("todo.work.unnamed")), go);
    block.append(line);
    for (const result of work.results || []) {
      const row = make("div", "todo-out todo-work-result");
      const reachable = result.open && !["missing", "moved"].includes(result.state ?? "") ? result.open : null;
      const name = reachable ? make("button", "mw-btn mw-btn--link", result.title) : make("span", "", result.title);
      if (reachable && name instanceof HTMLButtonElement) { name.type = "button"; opener(name, reachable, result.title); }
      row.append(tag("draft", uiText.text("todo.work.output")), name);
      const note = result.state === "moved" && result.moved_to?.title ? uiText.text("todo.work.moved-to", { place: result.moved_to.title }) : result.state && RESULT_STATE_KEYS[result.state] ? uiText.text(RESULT_STATE_KEYS[result.state]!) : "";
      if (note) row.append(make("small", "todo-muted", note));
      block.append(row);
    }
    box.append(block);
  }
  page.paintDraft();
}

export function installWorks(page: TodoPage): void {
  const { state } = page;
  let sequence = 0, latest = Promise.resolve(false);
  const read = async (item: TodoItem, ticket: number, signal?: AbortSignal): Promise<boolean> => {
    const current = () => page.host.scope.alive && !signal?.aborted && state.selected?.id === item.id;
    let found: AssistantWork[];
    try { found = (await page.host.invokeAction<{ works: AssistantWork[] }>({ capability_id: "assistant.works.related" }, { kind: "todo_item", id: item.id, results: true }, { readOnly: true })).works; }
    catch (error) {
      if (ticket !== sequence) return latest;
      if (!current() || isAbort(error)) return false;
      state.worksError = error;
      paintWorksAlert(page);
      return false;
    }
    if (ticket !== sequence) return latest;
    if (!current()) return false;
    state.worksError = null;
    const unique = found.filter((work, index) => found.findIndex(other => other.work_id === work.work_id) === index);
    if (JSON.stringify(state.works) === JSON.stringify(unique)) paintWorksAlert(page);
    else { state.works = unique; renderWorks(page); }
    return true;
  };
  // One read overtaken by another answers as that one does.
  page.loadWorks = (item, signal) => latest = read(item, ++sequence, signal);
}

interface LinkRow { link?: TodoLink; text: string; target: string; kind: string; detail: string }

export function renderLinks(page: TodoPage, item: TodoItem): void {
  const { state } = page, box = page.$("[data-todo-links]");
  const drawn = JSON.stringify([item.id, item.revision, state.backlinks, state.related]);
  if (box.dataset.drawn === drawn) return;
  box.dataset.drawn = drawn;
  box.replaceChildren();
  const linkDetail = (link: TodoLink) => link.kind === "todo" ? (link.relation ? uiText.text(RELATION_KEYS[link.relation] ? RELATION_KEYS[link.relation]! : "todo.relation.related") : "")
    : link.kind === "outcome" ? uiText.text(link.outcome === "done" ? "todo.link.outcome-done" : "todo.link.outcome-draft")
    : link.kind === "goal" ? uiText.text("todo.link.kind-goal") : uiText.text(link.kind === "work" ? "todo.link.work" : "todo.source.material");
  const rows: LinkRow[] = [
    ...item.links.map(link => ({ link, text: link.title, target: link.kind === "todo" ? link.subject.id : "", kind: link.kind === "todo" ? link.relation ?? "related" : link.kind === "outcome" ? "draft" : link.kind === "work" ? "assistant" : "material", detail: linkDetail(link) })),
    ...state.backlinks.map(back => ({ text: back.title, target: back.item_id, kind: back.relation === "blocked_by" ? "blocks" : back.relation === "blocks" ? "blocked_by" : "related",
      detail: uiText.text(back.relation === "blocked_by" ? "todo.relation.blocked-by-reverse" : back.relation === "blocks" ? "todo.relation.blocked-by" : "todo.relation.related") })),
  ];
  page.$("[data-todo-links-count]").textContent = rows.length ? String(rows.length) : "";
  if (!rows.length) { box.append(make("p", "todo-none", uiText.text("todo.link.none"))); return; }
  const group = make("div", "todo-linked");
  for (const entry of rows) {
    const line = make("div", "todo-link");
    const opens = !entry.target && entry.link?.open ? entry.link.open : null;
    const name = entry.target || opens ? make("button", "mw-btn mw-btn--link", entry.text) : make("span", "", entry.text);
    if (name instanceof HTMLButtonElement) { name.type = "button"; if (entry.target) name.dataset.todoOpenLinked = entry.target; if (opens) opener(name, opens, entry.text); }
    line.append(tag(entry.kind, entry.detail), name);
    const other = entry.target ? state.related.find(todo => todo.id === entry.target) : undefined;
    if (other) { const status = make("small", "todo-link-status"); status.dataset.mwState = STATUS_RINGS[other.status] ?? "idle"; status.append(page.statusName(other.status)); line.append(status); }
    if (entry.link) {
      const remove = make("button", "mw-btn mw-btn--ghost mw-btn--icon-only todo-unlink");
      remove.type = "button";
      remove.dataset.todoUnlink = entry.link.link_id;
      remove.setAttribute("aria-label", uiText.text("todo.link.remove"));
      remove.title = uiText.text("todo.link.remove");
      remove.innerHTML = iconSvg("x");
      line.append(remove);
    }
    group.append(line);
  }
  box.append(group);
}

function describeChange(page: TodoPage, change: TodoChange): string {
  const after = change.after as { status?: string; link_added?: { title: string } };
  const actor = change.actor === "user" ? uiText.text("todo.actor.you") : change.actor === "assistant" ? uiText.text("todo.source.assistant") : uiText.text("todo.history.other");
  if (change.kind === "create") return uiText.text("todo.history.created", { actor });
  if (change.kind === "status") return uiText.text("todo.history.set-to", { actor, status: page.statusName(after.status ?? "") });
  if (change.kind === "archive") return uiText.text("todo.history.archived", { actor });
  if (change.kind === "unarchive") return uiText.text("todo.history.restored", { actor });
  if (change.kind === "link") return after.link_added ? uiText.text("todo.history.linked", { actor, title: after.link_added.title }) : uiText.text("todo.history.unlinked", { actor });
  if (change.kind === "revert") return uiText.text("todo.history.reverted", { actor });
  // The reminder each next todo starts with is kept in the repeat; only another rule is a change of the repeat to the person.
  const ruleOf = (fields: Readonly<Record<string, unknown>> | null) => JSON.stringify((fields?.repeat as TodoItem["repeat"] | undefined)?.rule);
  const names = Object.keys(change.after).filter(key => key !== "repeat" || ruleOf(change.before) !== ruleOf(change.after)).map(key => (FIELD_KEYS[key] ? uiText.text(FIELD_KEYS[key]) : "")).filter(Boolean);
  if (!names.length) return uiText.text("todo.history.updated", { actor });
  return uiText.text("todo.history.changed", { actor, fields: listArg([...new Set(names)]) });
}

export function renderHistory(page: TodoPage): void {
  const { state } = page, box = page.$("[data-todo-history]");
  box.replaceChildren();
  const latest = state.history.items.find(change => change.kind !== "revert"), newest = state.history.items[0];
  page.$("[data-todo-history-more]").hidden = state.history.next_cursor === null;
  page.$("[data-todo-history-fold]").hidden = !newest;
  page.$("[data-todo-history-summary]").textContent = newest ? uiText.text("todo.history.summary", { count: state.history.total ?? state.history.items.length, text: describeChange(page, newest), when: page.timeLabel(newest.at) }) : "";
  for (const change of state.history.items) {
    const entry = make("li", change.reverted_by ? "is-reverted" : ""), text = describeChange(page, change);
    entry.append(make("time", "", page.timeLabel(change.at)), make("span", "", change.reverted_by ? uiText.text("todo.history.undone", { text }) : text));
    if (change === latest && !change.reverted_by && state.selected && change.revision_after === state.selected.revision) {
      const button = make("button", "mw-btn mw-btn--link", change.kind === "create" ? uiText.text("todo.history.undo-create") : uiText.text("todo.action.undo"));
      button.type = "button";
      button.dataset.todoRevert = change.change_id;
      entry.append(button);
    }
    box.append(entry);
  }
}
