import { renderRunState, listArg, recurrenceTimingText } from "@molis-ai/molis-work-plugin-sdk/ui";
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
  const item = page.state.selected!, due = dateOf(page, "due"), reminder = dateOf(page, "remind");
  const dueButton = page.$<HTMLButtonElement>('[data-todo-pop-open="due"]');
  const left = due.date ? page.dayDiff(due.date) : null;
  const label = due.date ? fullDay(page, due.date, due.time) : "";
  page.$("[data-todo-due]").textContent = due.date ? uiText.text("todo.fact.due", { when: monthDay(due.date) + (due.time ? " " + due.time : "") }) : uiText.text("todo.detail.add-due");
  dueButton.hidden = closed && !due.date;
  dueButton.disabled = !!item.archived_at;
  dueButton.classList.toggle("is-late", !closed && left !== null && left < 0);
  dueButton.title = left === null ? "" : left > 0 && !closed ? uiText.text("todo.fact.days-left", { count: left }) : label;
  page.$("[data-todo-facts]").textContent = closed && item.completed_at ? uiText.text("todo.fact.done-at", { when: page.timeLabel(item.completed_at) })
    : !closed && left !== null && left < 0 ? uiText.text("todo.fact.overdue", { count: -left }) : "";
  page.$('[data-todo-pop-open="remind"]').hidden = closed || (item.status === "waiting" && !reminder.date);
  page.$("[data-todo-remind]").textContent = reminder.date ? uiText.text("todo.detail.remind", { when: nearDay(page, reminder.date) + " " + reminder.time }) : uiText.text("todo.detail.add-reminder");
}

function paintWaiting(page: TodoPage): void {
  const editing = !page.$("#todo-wait-edit").hidden;
  const who = page.field("waiting.who").value.trim(), what = page.field("waiting.what").value.trim();
  const follow = dateOf(page, "follow").date, since = dateOf(page, "since").date;
  const edit = page.$("[data-todo-edit-wait]");
  edit.setAttribute("aria-expanded", String(editing));
  edit.textContent = uiText.text(editing ? "todo.wait.collapse" : "todo.wait.edit");
  page.$("[data-todo-draft-wait]").hidden = !who || editing;
  page.$("[data-todo-wait-title]").textContent = who && what ? uiText.text("todo.wait.summary", { who, what })
    : who ? uiText.text("todo.review.waiting-who", { who }) : what || uiText.text("todo.wait.label");
  const date = follow ? uiText.text("todo.wait.follow-up", { when: nearDay(page, follow) }) : uiText.text("todo.wait.no-follow");
  page.$("[data-todo-wait-time]").textContent = since ? uiText.text("todo.wait.timing", { date, since: monthDay(since) }) : date;
  page.$("[data-todo-follow-label]").textContent = follow ? date : uiText.text("todo.field.follow-up");
  page.$("[data-todo-since-label]").textContent = since ? uiText.text("todo.wait.since", { when: nearDay(page, since), count: Math.max(0, -page.dayDiff(since)) }) : uiText.text("todo.field.since");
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
  const important = (page.field("important") as HTMLInputElement).checked;
  page.$("[data-todo-important-flag]").hidden = !important || !!item.archived_at;
  page.$("[data-todo-flag] span").textContent = uiText.text(important ? "todo.detail.unflag" : "todo.detail.flag");
  page.$("[data-todo-flag]").hidden = page.$("[data-todo-dates]").hidden = !!item.archived_at;
  page.$<HTMLButtonElement>('[data-todo-pop-open="status"]').disabled = !!item.archived_at;
  paintFacts(page, closed);
  const going = state.works.some(work => !["completed", "failed", "stopped"].includes(work.state));
  const needsYou = state.works.some(work => work.state === "waiting-review" || work.state === "waiting-input");
  const action = uiText.text(going ? "todo.detail.view-work" : "todo.detail.delegate");
  for (const button of page.el.workspace.querySelectorAll<HTMLElement>("[data-todo-delegate]")) {
    button.hidden = closed;
    button.querySelector("span")!.textContent = action;
  }
  const complete = page.$("[data-todo-complete]");
  complete.hidden = closed;
  complete.className = `mw-btn mw-btn--${needsYou ? "secondary" : "primary"}`;
  page.$("[data-todo-reopen]").hidden = !closed || !!item.archived_at;
  const archive = page.$("[data-todo-archive-here]");
  archive.hidden = !closed;
  page.$("[data-todo-archive-here] span").textContent = uiText.text(item.archived_at ? "todo.action.restore" : "todo.action.archive");
  archive.toggleAttribute("data-restore", !!item.archived_at);
  archive.title = uiText.text(item.archived_at ? "todo.archive.restore-hint" : "todo.archive.hint");
  page.$<HTMLButtonElement>("[data-todo-archive-menu]").disabled = !closed;
  page.$("[data-todo-archive-hint]").textContent = uiText.text(closed ? "todo.archive.hint" : "todo.archive.needs-closed");
  page.$("[data-todo-waiting]").hidden = item.status !== "waiting";
  if (item.status === "waiting") paintWaiting(page);
  const repeats = page.$("[data-todo-repeat-value]");
  repeats.textContent = item.repeat ? recurrenceTimingText({ rule: item.repeat.rule }) : uiText.text("todo.repeat.none");
  page.$("[data-todo-repeat-label]").hidden = !item.repeat || closed;
  page.$("[data-todo-repeat-label] span").textContent = repeats.textContent;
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
  title: "todo.field.title-name", notes: "todo.field.notes", due_date: "todo.field.due-date", due_time: "todo.field.due-time",
  planned_date: "todo.field.planned-date", remind_at: "todo.quick.remind", important: "todo.field.important", waiting: "todo.field.waiting", repeat: "todo.field.repeat",
};
const RESULT_STATE_KEYS: Record<string, string> = { changed: "todo.result.changed", missing: "todo.result.missing", unavailable: "todo.result.unavailable", moved: "todo.result.moved" };
const RELATION_KEYS: Record<string, string> = { blocked_by: "todo.relation.blocked-by", blocks: "todo.relation.blocks", split_from: "todo.relation.split-from", merged: "todo.relation.merged", related: "todo.relation.related" };

const opener = (name: HTMLElement, open: Opens, title: string) => { name.dataset.workbenchItemPlugin = open.surface; name.dataset.workbenchItemId = open.id; name.dataset.workbenchItemTitle = title; };
const tag = (kind: string, text: string) => { const node = make("span", "todo-tag", text); node.dataset.kind = kind; return node; };

/** Original titles stay visible. Supporting evidence can be expanded underneath each title. */
export function renderSources(page: TodoPage, item: TodoItem): void {
  const box = page.$("[data-todo-sources]"), drawn = `${item.id}@${item.revision}@${page.projectId()}`;
  if (box.dataset.drawn === drawn) return;
  box.dataset.drawn = drawn;
  box.replaceChildren();
  const cards = item.sources.filter(source => !source.manually_entered);
  for (const source of item.sources.filter(entry => entry.manually_entered).slice(0, cards.length ? 0 : 1)) {
    const line = make("p", "todo-manual");
    line.innerHTML = iconSvg("edit");
    line.append(uiText.text("todo.source.manual-line", { when: page.timeLabel(source.added_at) }));
    box.append(line);
  }
  for (const source of cards) {
    const entry = make("article", "todo-source");
    const { open, subject } = source, id = (open ?? subject)?.id, surface = open ? open.surface : subject && page.host.surfaceFor(subject.kind);
    const here = id && surface ? { surface, id } : null, title = sourceTitleOf(source);
    const head = here ? make("button", "todo-source-head mw-btn mw-btn--link") : make("div", "todo-source-head");
    if (here && head instanceof HTMLButtonElement) { head.type = "button"; opener(head, here, title); head.title = uiText.text("todo.source.open-original"); }
    head.innerHTML = iconSvg("link");
    head.append(make("strong", "todo-ref-name", title), tag("source", uiText.text("todo.source.title")), make("small", "todo-ref-value", globalThis.say.text(source.label_ref)));
    if (here) head.insertAdjacentHTML("beforeend", iconSvg("external"));
    entry.append(head);
    if (source.reason || source.excerpt) {
      const details = make("details", "todo-evidence");
      const summary = make("summary", "");
      summary.innerHTML = iconSvg("chevron-right");
      summary.append(uiText.text("todo.detail.source-info"));
      details.append(summary);
      if (source.reason) details.append(make("p", "", source.reason));
      if (source.excerpt) details.append(make("blockquote", "", source.excerpt));
      details.append(make("time", "", page.timeLabel(source.added_at)));
      entry.append(details);
    } else entry.title = page.timeLabel(source.added_at);
    box.append(entry);
  }
}

export function renderWorks(page: TodoPage): void {
  const { state } = page, box = page.$("[data-todo-works]");
  box.replaceChildren();
  page.$("[data-todo-works-section]").hidden = !state.works.length;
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
  let sequence = 0;
  page.loadWorks = async (item, signal) => {
    const ticket = ++sequence;
    const found = await page.host.invokeAction<{ works: AssistantWork[] }>({ capability_id: "assistant.works.related" }, { kind: "todo_item", id: item.id, results: true })
      .then(read => read.works, () => []);
    const unique = found.filter((work, index) => found.findIndex(other => other.work_id === work.work_id) === index);
    if (ticket !== sequence || signal?.aborted || state.selected?.id !== item.id || JSON.stringify(state.works) === JSON.stringify(unique)) return;
    state.works = unique;
    renderWorks(page);
  };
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
  if (!rows.length) return;
  const group = make("div", "todo-linked");
  for (const entry of rows) {
    const line = make("div", "todo-link");
    const opens = !entry.target && entry.link?.open ? entry.link.open : null;
    const name = entry.target || opens ? make("button", "mw-btn mw-btn--link todo-ref-name", entry.text) : make("span", "todo-ref-name", entry.text);
    if (name instanceof HTMLButtonElement) { name.type = "button"; if (entry.target) name.dataset.todoOpenLinked = entry.target; if (opens) opener(name, opens, entry.text); }
    line.innerHTML = iconSvg(entry.target ? "list" : "link");
    line.append(tag(entry.kind, entry.detail), name);
    const other = entry.target ? state.related.find(todo => todo.id === entry.target) : undefined;
    if (other) { const status = make("small", "todo-ref-value"); status.dataset.mwState = STATUS_RINGS[other.status] ?? "idle"; status.append(page.statusName(other.status)); line.append(status); }
    if (entry.link && !item.archived_at) {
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
  return uiText.text("todo.history.changed", { actor, fields: listArg([...new Set(names)]) });
}

export function renderHistory(page: TodoPage): void {
  const { state } = page, box = page.$("[data-todo-history]");
  box.replaceChildren();
  const latest = state.history.items.find(change => change.kind !== "revert"), newest = state.history.items[0];
  page.$("[data-todo-history-more]").hidden = state.history.next_cursor === null;
  page.$("[data-todo-history-fold]").hidden = !newest;
  page.$("[data-todo-history-count]").textContent = uiText.text("todo.history.count", { count: state.history.total ?? state.history.items.length });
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
