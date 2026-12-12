import { readTodoPages } from "./request.js";
import { make } from "./dom.js";
import type { ReminderEntry, TodoPage } from "./types.js";

const uiText = globalThis.t;

/** Resolve both relative intervals and local dates when the person clicks. */
export function laterOptions(now = new Date()): [string, string, Date][] {
  const at = (hour: number, days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour);
  const tonight = at(20, 0);
  const options: [string, string, Date][] = [
    ["15m", uiText.text("todo.reminder.in-15-minutes"), new Date(now.getTime() + 15 * 60000)],
    ["1h", uiText.text("todo.reminder.in-1-hour"), new Date(now.getTime() + 60 * 60000)],
  ];
  if (tonight.getTime() - now.getTime() > 30 * 60000) options.push(["tonight", uiText.text("todo.reminder.tonight"), tonight]);
  options.push(["tomorrow", uiText.text("todo.reminder.tomorrow-morning"), at(9, 1)]);
  return options;
}

/** The reminders that came due: what to do with each (done, later, noted, switched off), and reading them from the Host. */
export function installReminders(page: TodoPage): void {
  const { el, state } = page;
  const button = (label: string, attrs: Record<string, string>) => {
    const node = make("button", "mw-btn mw-btn--ghost", label);
    node.type = "button";
    Object.assign(node.dataset, attrs);
    return node;
  };
  const renderRow = ({ item, late }: ReminderEntry) => {
    const row = make("div", "todo-reminder");
    row.dataset.todoReminder = item.id;
    const text = make("div", "todo-reminder-text");
    const title = make("button", "mw-btn mw-btn--link", item.title);
    title.type = "button";
    title.dataset.todoId = item.id;
    const time = item.remind_at ? page.timeLabel(item.remind_at) : "";
    text.append(title, make("small", "", late ? uiText.text("todo.reminder.missed", { time }) : time));
    const actions = make("div", "todo-reminder-actions");
    const later = make("details", "todo-reminder-later");
    const summaryNode = make("summary", "mw-btn mw-btn--ghost", uiText.text("todo.reminder.later"));
    const menu = make("div", "mw-menu");
    menu.setAttribute("role", "menu");
    for (const [key, label] of laterOptions()) {
      const option = button(label, { todoReminderLater: item.id, todoReminderAt: key });
      option.className = "mw-menu__item";
      menu.append(option);
    }
    later.append(summaryNode, menu);
    actions.append(button(uiText.text("todo.action.complete"), { todoReminderDone: item.id }), later, button(uiText.text("todo.reminder.ack"), { todoReminderAck: item.id }), button(uiText.text("todo.reminder.close"), { todoReminderClose: item.id }));
    row.append(text, actions);
    return row;
  };
  const renderReminders = () => {
    el.remindersBox.hidden = state.reminders.length === 0;
    const late = state.reminders.filter((entry) => entry.late).length;
    page.$("[data-todo-reminders-title]").textContent = late === state.reminders.length && late > 1 ? uiText.text("todo.reminder.missed-title", { count: late }) : uiText.text("todo.reminder.due-title");
    const rows = document.createDocumentFragment();
    for (const reminder of state.reminders) rows.append(renderRow(reminder));
    page.$("[data-todo-reminder-rows]").replaceChildren(rows);
  };
  page.renderReminders = renderReminders;
  page.loadReminders = async (signal) => {
    const seq = ++state.reminderSeq;
    const reminders = await readTodoPages<ReminderEntry>(page.request, "/reminders", signal);
    if (seq !== state.reminderSeq || signal?.aborted) return;
    if (signal && reminders.length === state.reminders.length && reminders.every(({ item, late }, i) => {
      const previous = state.reminders[i]!;
      return previous.item.id === item.id && previous.item.revision === item.revision && previous.late === late;
    })) return;
    state.reminders = reminders;
    renderReminders();
  };
}
