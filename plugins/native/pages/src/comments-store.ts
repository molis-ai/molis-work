import { randomUUID } from "node:crypto";
import type { PagesCommentAnchor, PagesCommentMessage, PagesCommentThread, PagesRecord } from "./contract.js";
import { pagesErrors } from "./error.js";
import type { AppendPagesComment } from "./action-schema.js";
import type { PagesSql } from "./store.js";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { readPage } from "./pagination.js";
import type { RecordChange } from "./refresh.js";

type StoredThread = Omit<PagesCommentThread, "detached">;

/** Reads the current document's marks; there is no text-search reattachment. */
export function pageAnnotations(body: PagesRecord["body"]): Map<string, { text: string; excerpt: string }> {
  const marks = new Map<string, { text: string; excerpt: string }>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    const node = value as { text?: string; marks?: Array<{ type: string; attrs?: { id?: string; text?: string } }>; content?: unknown[] };
    for (const mark of node.marks ?? []) if (mark.type === "comment" && mark.attrs?.id) {
      const previous = marks.get(mark.attrs.id);
      marks.set(mark.attrs.id, { text: String(mark.attrs.text ?? ""), excerpt: (previous?.excerpt ?? "") + (node.text ?? "") });
    }
    node.content?.forEach(visit);
  };
  visit(body);
  return marks;
}

/** The Pages-owned discussion log is independent of document versions, so replies cannot overwrite edits. */
export class PagesComments {
  constructor(private readonly db: PagesSql, private readonly atomically: <T>(run: () => T) => T,
    private readonly page: (id: string) => PagesRecord, private readonly changed?: RecordChange) {}

  list(pageId: string, request: PageRequest = {}): Page<PagesCommentThread> {
    const page = this.page(pageId);
    const marks = pageAnnotations(page.body);
    return readPage(this.db, request, "page_comments", ["created_at", "thread_id"],
      row => this.present(JSON.parse(String(row.body)) as StoredThread, marks), { filter: { column: "page_id", value: pageId } });
  }

  get(pageId: string, threadId: string): PagesCommentThread {
    const page = this.page(pageId);
    const row = this.db.get("SELECT body FROM page_comments WHERE page_id=? AND thread_id=?", [pageId, threadId]);
    if (!row) throw pagesErrors.not_found("Comment thread not found", { key: "pages.error.comment-not-found" });
    return this.present(JSON.parse(String(row.body)) as StoredThread, pageAnnotations(page.body));
  }

  append(input: AppendPagesComment): PagesCommentThread {
    return this.atomically(() => {
      const page = this.page(input.page_id);
      let thread = this.read(input.page_id, input.thread_id);
      const body = input.body.trim();
      if (!body) throw pagesErrors.invalid("Empty comment body", { key: "pages.error.comment-empty" });
      const prior = thread?.messages.find(message => message.author === "user" && message.request_id === input.request_id);
      if (prior) {
        if (prior.body !== body || prior.reply_to !== input.reply_to) throw pagesErrors.invalid("Comment or reply target changed on replay", { key: "pages.error.comment-changed" });
        return this.present(thread!, pageAnnotations(page.body));
      }
      if (!thread) {
        const asked = input.anchor ?? { kind: "document" };
        // Anchored on the body as it is now. A paragraph gone meanwhile keeps the comment, shown as 「原文已不在」 (`detached`).
        const mark = asked.kind === "text" ? pageAnnotations(page.body).get(asked.mark_id ?? "") : null;
        const picked = asked.kind === "text" ? asked.excerpt?.trim() ?? "" : "";
        const anchor: PagesCommentAnchor = { kind: asked.kind, excerpt: mark?.excerpt || picked || page.title,
          ...(asked.kind === "text" ? { mark_id: asked.mark_id } : {}) };
        thread = { thread_id: input.thread_id, page_id: page.id, revision: 0, anchor, messages: [] };
        // An explicit reply starts a discussion about an existing annotation; its text remains in the document.
        if (mark?.text) thread = { ...thread, messages: [{ message_id: `annotation-${asked.mark_id}`, author: "annotation",
          body: mark.text, created_at: page.updated_at, request_id: `annotation-${asked.mark_id}` }] };
      }
      if (input.reply_to && !thread.messages.some(message => message.message_id === input.reply_to)) throw pagesErrors.invalid("Reply target is missing from this thread", { key: "pages.error.reply-target-missing" });
      const next: StoredThread = { ...thread, revision: thread.revision + 1, messages: [...thread.messages, {
        message_id: randomUUID(), author: "user", body, request_id: input.request_id, created_at: new Date().toISOString(),
        ...(input.reply_to ? { reply_to: input.reply_to } : {}),
      }] };
      this.save(next);
      return this.present(next, pageAnnotations(page.body));
    });
  }

  reply(pageId: string, threadId: string, message: PagesCommentMessage): PagesCommentThread {
    return this.atomically(() => {
      const page = this.page(pageId);
      const thread = this.read(pageId, threadId);
      if (!thread) throw pagesErrors.not_found("Original comment thread not found", { key: "pages.error.comment-not-found" });
      const prior = thread.messages.find(item => item.author === "assistant" && item.request_id === message.request_id && item.run_id === message.run_id);
      if (prior) return this.present(thread, pageAnnotations(page.body));
      if (!message.body.trim() || !message.run_id || !message.work_id || !thread.messages.some(item => item.message_id === message.reply_to)) throw pagesErrors.invalid("Invalid assistant reply, source run or target message", { key: "common.error.invalid" });
      const next = { ...thread, revision: thread.revision + 1, messages: [...thread.messages, message] };
      this.save(next);
      return this.present(next, pageAnnotations(page.body));
    });
  }

  private read(pageId: string, threadId: string): StoredThread | null {
    const row = this.db.get("SELECT body FROM page_comments WHERE page_id=? AND thread_id=?", [pageId, threadId]);
    return row ? JSON.parse(String(row.body)) as StoredThread : null;
  }
  private save(thread: StoredThread): void {
    this.db.run("INSERT INTO page_comments(page_id,thread_id,body,created_at) VALUES (?,?,?,?) ON CONFLICT(page_id,thread_id) DO UPDATE SET body=excluded.body",
      [thread.page_id, thread.thread_id, JSON.stringify(thread), new Date().toISOString()]);
    this.changed?.("comments", thread.page_id);
  }
  private present(thread: StoredThread, marks: ReturnType<typeof pageAnnotations>): PagesCommentThread {
    return { ...thread, detached: thread.anchor.kind === "text" && !marks.has(thread.anchor.mark_id ?? "") };
  }
}
