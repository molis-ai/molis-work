import type { ImConclusionPage, ImMessage } from "@molis-ai/molis-work-contracts/services/im";
import { accessEnded, el, imApi, nextButton, projectId, searchFailure, titleOf, wordsOf, type DiscussionState, type Room } from "./room.js";
import type { Trail } from "./trail.js";

const PAGE = 12;
/** The conclusions read so far, for one state of the room. */
interface Listed {
  /** The newest version of each when they were asked for: once that changes they are read again. */
  heads: string;
  items: readonly ImMessage[];
  next: string | null;
  failed: boolean;
}

/**
 * The newest version of each conclusion of the room, open questions included, under its topics. The room says at once whether
 * there is one; what they say is read when the list comes into view.
 */
export function createConclusionList(state: DiscussionState, rooms: Pick<Room, "readFailed">, trail: () => Trail) {
  const { t } = globalThis;
  let listed: Listed | null = null,
    asking = "";
  const drawn = new WeakMap<HTMLElement, Listed | null>(),
    watched = new WeakSet<HTMLElement>();
  const groups = () => document.querySelectorAll<HTMLElement>("[data-discussion-conclusions]");
  const heads = () => (state.room ? state.room.id + ":" + [...(state.conclusions?.values() ?? [])].map(({ message_id }) => message_id).join() : "");

  const read = async (from: string | null) => {
    const { room } = state,
      now = heads(),
      project = projectId(),
      // One was saved since: the list is read again from its start, down to the last one read before, so no row leaves it.
      cursor = listed?.heads === now ? from : null,
      before = cursor ? listed : null,
      order = [...(state.conclusions?.keys() ?? [])],
      size = before ? PAGE : Math.max(PAGE, ...(listed?.items ?? []).map(({ conclusion }) => order.indexOf(conclusion!.conclusion_id) + 1)),
      mine = now + (cursor ?? "");
    if (!room || asking === mine) return;
    asking = mine;
    const current = () => asking === mine && now === heads() && project === projectId();
    try {
      const page = await imApi<ImConclusionPage>(
        "/rooms/" + encodeURIComponent(room.id) + "/conclusions?page_size=" + size + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
      );
      if (current()) listed = { heads: now, items: [...(before?.items ?? []), ...page.items], next: page.next_cursor, failed: false };
    } catch (error) {
      if (!current()) return;
      if (accessEnded(error)) return rooms.readFailed(error);
      // What was read stays, with the way to ask again.
      listed = { heads: now, items: listed?.items ?? [], next: cursor, failed: true };
    } finally {
      if (asking === mine) asking = "";
      paint();
    }
  };

  const rowFor = (message: ImMessage) => {
    const row = el("button", "mw-disc-topic-item mw-disc-result"),
      thread = message.thread_id || "";
    row.type = "button";
    // The same row whichever version it shows: the way back finds it after a revision too.
    row.dataset.discussionAct = "conclusion-" + message.conclusion!.conclusion_id;
    row.append(
      el("span", "mw-disc-result-text", wordsOf(message)),
      el(
        "span",
        "mw-disc-msg-time",
        [
          message.conclusion?.open ? t.text("workbench.discussion.question-label") : "",
          titleOf(state, thread),
          t.text("workbench.discussion.conclusion-sources", { count: message.conclusion!.sources.length }),
          message.author?.display_name,
          globalThis.format.date(message.created_at, "datetime"),
        ]
          .filter(Boolean)
          .join(" · "),
      ),
    );
    row.addEventListener("click", () => trail().follow(thread, message.id, { message: "", act: row.dataset.discussionAct! }));
    return row;
  };
  const more = (label: string, next: string | null) =>
    nextButton(label, () => void read(next));

  function paint() {
    const any = Boolean(state.conclusions?.size);
    if (!any) listed = null;
    for (const group of groups()) {
      group.hidden = !any;
      if (!watched.has(group)) {
        watched.add(group);
        // The lists are folded away most of the time: opening them is what asks for what is in them.
        new ResizeObserver(paint).observe(group);
      }
      const list = group.querySelector<HTMLElement>("[data-discussion-conclusion-list]")!;
      if (!any) {
        drawn.delete(list);
        list.replaceChildren();
        continue;
      }
      if (group.checkVisibility() && listed?.heads !== heads()) void read(null);
      if (!listed || drawn.get(list) === listed) continue;
      const before = drawn.get(list)?.items.length ?? 0;
      drawn.set(list, listed);
      const held = list.contains(document.activeElement) ? ((document.activeElement as HTMLElement).dataset.discussionAct ?? "") : null,
        rows: HTMLElement[] = listed.items.map(rowFor);
      if (listed.failed) rows.push(searchFailure(t.text("workbench.discussion.read-failed"), more(t.text("common.control.retry"), listed.next)));
      else if (listed.next) rows.push(more(t.text("workbench.discussion.search-more"), listed.next));
      list.replaceChildren(...rows);
      if (held === null) continue;
      // The row that had the focus keeps it. The button for more gives it to the first of what it brought, or to the one to try again.
      const buttons = [...list.querySelectorAll<HTMLElement>("button")],
        at = held ? buttons.findIndex((button) => button.dataset.discussionAct === held) : before;
      (buttons[at] ?? buttons[0])?.focus({ preventScroll: true });
    }
  }
  return { paint };
}
export type ConclusionList = ReturnType<typeof createConclusionList>;
