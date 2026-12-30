import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ImConclusionPage, ImMessage } from "@molis-ai/molis-work-contracts/services/im";
import { conclusionKind, sourceLine, type Notes } from "./notes.js";
import type { Room } from "./room.js";
import { accessEnded, el, errorText, formatTime, imApi, projectId, today, searchFailure, smallButton, titleOf, wordsOf, type DiscussionState } from "./room-state.js";
import type { Trail } from "./trail.js";

const PAGE = 12;
/** The decisions read so far, for one state of the room. */
interface Listed {
  /** The newest version of each when they were asked for: once that changes they are read again. */
  heads: string;
  items: readonly ImMessage[];
  next: string | null;
  failure?: unknown;
}

/**
 * What was settled here and what is not yet, the most recent decision above the conversation, with open questions first in the full list.
 * Pressed, one shows what it rests on, and its author goes on with it from there.
 */
export function createConclusionList(
  state: DiscussionState,
  rooms: Pick<Room, "readFailed" | "selectTarget">,
  { trail, notes, ask, actions }: { trail(): Trail; notes(): Notes; ask(message: ImMessage): void; actions(row: HTMLElement, message: ImMessage): HTMLElement },
) {
  const { t } = globalThis;
  let anchor: HTMLElement | null = null,
    listed: Listed | null = null,
    asking = "",
    opened = "",
    expandedIn: string | null = null,
    drawn = "";
  const heads = () => (state.room ? state.room.id + ":" + [...(state.conclusions?.values() ?? [])].map(({ message_id }) => message_id).join() : "");

  const read = async (from: string | null) => {
    const { room } = state,
      now = heads(),
      project = projectId(),
      // One was saved since: the list is read again from its start.
      cursor = listed?.heads === now ? from : null,
      before = cursor ? listed : null,
      mine = now + (cursor ?? "");
    if (!room || asking === mine) return;
    asking = mine;
    const current = () => asking === mine && now === heads() && project === projectId();
    try {
      const page = await imApi<ImConclusionPage>(
        "/rooms/" + encodeURIComponent(room.id) + "/conclusions?page_size=" + PAGE + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
      );
      if (current()) listed = { heads: now, items: [...(before?.items ?? []), ...page.items], next: page.next_cursor };
    } catch (error) {
      if (!current()) return;
      if (accessEnded(error)) return rooms.readFailed(error);
      // What was read stays, with the way to ask again.
      listed = { heads: now, items: listed?.items ?? [], next: cursor, failure: error };
    } finally {
      if (asking === mine) asking = "";
      paint();
    }
  };

  const detail = (message: ImMessage) => {
    const { conclusion } = message,
      thread = message.thread_id || "",
      more = el("div", "mw-disc-decision-more"),
      acts = el("div", "mw-disc-step-acts"),
      follow = (source: ImMessage, act: string) => () => trail().follow(source.thread_id || "", source.id, { message: "", act });
    more.append(
      ...conclusion!.sources.map((source) => {
        const act = "decision-source-" + source.id,
          button = el("button", "mw-disc-msg-quote mw-disc-reference", source.deleted ? t.text("workbench.discussion.message-deleted") : sourceLine(source));
        button.type = "button";
        button.dataset.discussionAct = act;
        button.disabled = Boolean(source.deleted);
        button.addEventListener("click", follow(source, act));
        return button;
      }),
    );
    const where = el("button", "mw-disc-conclusion-lead", [message.author.display_name, globalThis.format.date(message.created_at, "datetime"), thread ? titleOf(state, thread) : ""].filter(Boolean).join(" · "));
    where.type = "button";
    where.title = t.text("workbench.discussion.view-original");
    where.dataset.discussionAct = "conclusion-" + conclusion!.conclusion_id;
    where.addEventListener("click", follow(message, where.dataset.discussionAct));
    if (message.author.id === state.member?.id) {
      const revise = smallButton(
        t.text(conclusion!.open ? "workbench.discussion.settle" : "workbench.discussion.conclusion-revise"),
        async () => {
          // It is written where it was said.
          if (thread !== state.target.threadId) await rooms.selectTarget(thread, message.id);
          if (thread === state.target.threadId) notes().revise(message, conclusion!.open);
        },
        "secondary",
      );
      revise.dataset.discussionAct = "decision-revise";
      acts.append(revise);
    }
    acts.append(smallButton(t.text("workbench.discussion.ask-assistant"), () => ask(message)));
    more.append(where, acts);
    return more;
  };
  const rowFor = (message: ImMessage, featured: boolean) => {
    const { open, conclusion_id } = message.conclusion!,
      row = el("li", "mw-disc-decision"),
      head = el("button", ""),
      on = opened === conclusion_id;
    row.dataset.decision = conclusion_id;
    row.toggleAttribute("data-open", open);
    head.type = "button";
    head.setAttribute("aria-expanded", String(on));
    if (featured) {
      row.dataset.featured = message.id;
      const meta = el("div", "mw-disc-msg-head");
      meta.append(...conclusionKind(message));
      meta.title = formatTime(message.created_at);
      if ((message.thread_id ?? "") === state.target.threadId) meta.append(actions(row, message));
      row.append(meta);
      if (state.members.length > 1 || message.thread_id && !state.target.threadId)
        row.append(el("div", "mw-disc-context", [message.author.display_name, message.thread_id && !state.target.threadId ? titleOf(state, message.thread_id) : ""].filter(Boolean).join(" · ")));
      head.append(el("span", "", wordsOf(message)));
      head.setAttribute("aria-label", wordsOf(message));
    } else {
      head.innerHTML = icon(open ? "circle" : "check");
      head.append(el("span", "", wordsOf(message)));
      if (open) head.append(el("span", "mw-disc-decision-open", t.text("workbench.discussion.question-label")));
    }
    head.addEventListener("click", () => {
      opened = on ? "" : conclusion_id;
      paint();
    });
    row.append(head);
    if (on) row.append(detail(message));
    else if (featured) {
      const sources = message.conclusion!.sources, source = sources[0];
      if (sources.length === 1 && source) {
        const act = "decision-source-" + source.id;
        const jump = smallButton(t.text(source.deleted ? "workbench.discussion.message-deleted" : "workbench.discussion.view-original"),
          () => trail().follow(source.thread_id || "", source.id, { message: "", act }));
        jump.dataset.discussionAct = act;
        jump.disabled = Boolean(source.deleted);
        row.append(jump);
      } else if (sources.length) {
        row.append(smallButton(t.text("workbench.discussion.conclusion-sources", { count: sources.length }), () => head.click()));
      }
    }
    return row;
  };
  const line = (button: HTMLElement) => {
    const row = el("li", "");
    row.append(button);
    return row;
  };

  function paint() {
    const group = document.querySelector<HTMLElement>("[data-discussion-conclusions]"),
      host = group?.querySelector<HTMLElement>("[data-discussion-conclusion-list]"),
      thread = state.target.threadId,
      total = [...(state.conclusions?.values() ?? [])].filter(item => !thread || item.thread_id === thread).length;
    if (!group || !host) return;
    if (!state.conclusions?.size) {
      listed = null;
      expandedIn = null;
      opened = "";
    }
    const all = expandedIn === thread;
    const items = (listed?.items ?? []).filter(message => !thread || message.thread_id === thread);
    const lead = items.find(message => !message.conclusion!.open) ?? items[0];
    // Keep the original in order for unread positions and location jumps. A seen copy only needs to be read once.
    const pinned = !all && lead && (lead.thread_id ?? "") === thread && (lead.author.id === state.member?.id || lead.sequence <= (state.positions?.[thread] ?? 0)) ? lead.id : "";
    if (anchor?.dataset.message !== pinned || !anchor?.isConnected) {
      anchor?.removeAttribute("data-pinned");
      anchor = pinned ? document.querySelector(`[data-discussion-messages] > [data-message="${CSS.escape(pinned)}"]`) : null;
      anchor?.setAttribute("data-pinned", "");
    }
    group.hidden = !total || (!lead && !listed?.failure);
    if (!total) {
      drawn = "";
      return host.replaceChildren();
    }
    if (listed?.heads !== heads() && !asking.startsWith(heads())) void read(null);
    if (!listed) return;
    // The service lists open questions first. Stop once this topic has a decision or all its entries are here.
    if (listed.next && !listed.failure && items.length < total && (all || !lead || lead.conclusion!.open)) void read(listed.next);
    const shown = all ? items : lead ? [lead] : [],
      now = JSON.stringify([thread, opened, all, today(), state.member?.id, state.members.length, listed.failure !== undefined, total, shown.map((message) => [message.id, message.conclusion!.sources.map(({ id, deleted, edited_at }) => [id, deleted, edited_at])])]);
    if (now === drawn) return;
    drawn = now;
    const active = document.activeElement as HTMLElement | null,
      held = host.contains(active) ? active!.closest<HTMLElement>("[data-decision]")?.dataset.decision ?? "" : null,
      rows: HTMLElement[] = shown.map(message => rowFor(message, !all));
    if (listed.failure !== undefined) {
      const { next } = listed;
      rows.push(line(searchFailure(errorText(listed.failure), smallButton(t.text("common.control.retry"), () => void read(next)))));
    } else if (total > 1) {
      const more = smallButton(all ? t.text("workbench.discussion.decisions-fewer") : t.text("workbench.discussion.decisions-more", { count: total }), () => {
        expandedIn = all ? null : thread;
        opened = "";
        paint();
      });
      more.dataset.decisionsMore = "";
      more.setAttribute("aria-expanded", String(all));
      const meta = rows[0]?.querySelector(".mw-disc-msg-head");
      if (meta && !all) meta.insertBefore(more, meta.querySelector(".mw-disc-msg-acts"));
      else rows.push(line(more));
    }
    host.replaceChildren(...rows);
    if (held === null) return;
    (host.querySelector<HTMLElement>(`[data-decision="${CSS.escape(held)}"] > button`) ?? host.querySelector<HTMLElement>("[data-decisions-more]") ?? host.querySelector("button"))?.focus({ preventScroll: true });
  }
  return { paint };
}
export type ConclusionList = ReturnType<typeof createConclusionList>;
