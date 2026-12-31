import { fileText } from "@molis-ai/molis-work-plugin-sdk/file-text";
import { createHash } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { ActionError, assertCallerCurrent, bindActionHandler, type ActionExecutionContext, type ActionHandlerBinding, type FileEntry, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  actionErrorKind, createActionDefinition, defineFileContentAction, defineFileEntriesAction, defineSubjectContextAction, fileContentOf, objectSchema, subjectContextPage, sha256Json, errorCode
} from "@molis-ai/molis-work-plugin-sdk";
import type { PluginBackgroundClient, PluginJobControl, PluginJobDeclaration, PluginMaterialsClient, PluginOwnerFilesClient, PluginOwnerFilesDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConnectorSourceClient } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { MATERIAL_FILE_MAX_BYTES, materialFormatOf, type MaterialSource } from "@molis-ai/molis-work-contracts/services/materials";
import type { FeedApplication } from "./application.js";
import { FEED_PLUGIN_ID } from "./constants.js";
import { feedErrors, type FeedAttachmentRecord } from "./contract/feed.js";
import { connectorSlotOf, feedDisplayTitle, integrationKeyOf } from "./helpers.js";
import { cursorPair } from "./page-schema.js";
import type { FeedItemRecord } from "./projection.js";
import {
  askForAttachment, attachmentFetches, dropLeftFetches, failedAttachments, findFeedAttachment, hasFeedAttachments, nextAskedAttachment, pageFeedAttachments, settleAttachment, type FeedAttachmentFailure,
} from "./store/attachments.js";
import type { FeedSql } from "./store/index.js";

// The files a message came with (124-5, the user's decisions of 2026-12-24): the original is kept on this computer, whatever its size, and its
// text is read only when the person asks about that file. Rules, judgments and other background reads get the names and nothing more.

const FOLDER = "attachments";
export const FEED_FILES_READ = "feed:files:read", FEED_FILES_WRITE = "feed:files:write";
export const FEED_OWNER_FILES: PluginOwnerFilesDeclaration = { entries: [{ name: FOLDER, kind: "directory" }], read_permission: FEED_FILES_READ, write_permission: FEED_FILES_WRITE };
export const FEED_ATTACHMENT_KIND = "feed_attachment";
const FETCH_PERMISSIONS = ["connections:use", "sources:pull_connector", FEED_FILES_READ, FEED_FILES_WRITE];

export const feedAttachmentsJob: PluginJobDeclaration = {
  job_id: "feed-attachments",
  reason: "把新来信的附件原件存到这台电脑",
  permissions: FETCH_PERMISSIONS,
};

/** Kinds the side panel draws itself. Its whole content travels to the page, so a larger one opens in the computer's own program. */
const SHOWN_BESIDE = new Set(["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "text/plain", "text/markdown", "text/csv", "application/json"]);
const BESIDE_BYTES = 32 * 1024 * 1024;

export interface FeedAttachmentView extends FeedAttachmentRecord {
  /** Here already, on its way, not fetched yet, or not here for a reason. */
  readonly state: "here" | "coming" | "listed" | FeedAttachmentFailure;
  /** Where 「打开」 shows it: beside the page, in the computer's own program, or nowhere (a program, or a kind nobody here knows). */
  readonly opens: "beside" | "program" | null;
  /** Whether its text can be read, so that it can be asked about. */
  readonly asks: boolean;
  /** Its place in Feed's own folder, for the desktop to open. */
  readonly file: string;
  readonly subject_id: string;
}

const subjectId = (itemId: string, attachmentId: string) => `${itemId}/${attachmentId}`;
function parseSubject(id: string): { item_id: string; attachment_id: string } {
  const at = id.indexOf("/");
  if (at <= 0 || at === id.length - 1) throw attachmentMissing();
  return { item_id: id.slice(0, at), attachment_id: id.slice(at + 1) };
}
const attachmentMissing = () => feedErrors.attachment_not_found("Attachment not found", { key: "feed.error.attachment-missing" });

/**
 * The Office kinds that by their own rule hold no program. `.doc`, `.xls`, `.ppt` and OpenDocument carry macros under their ordinary names, and
 * Word runs those of a `.doc` that was only renamed to `.rtf`: their text can be asked about, and none is handed to the computer's program.
 */
const OFFICE_WITHOUT_PROGRAMS: ReadonlySet<string> = new Set(["docx", "xlsx", "pptx", "epub"]);
/**
 * What may be opened from here, as its type: a document, a picture or a recording the platform knows. A program, a script, an archive or an
 * Office file that may have a program in it never is (C-06), and neither is a web page, which could be made to look like a sign-in.
 */
function openableType(name: string): string | null {
  const format = materialFormatOf(name), type = format?.mime;
  if (!type || type === "image/svg+xml" || format.office && !OFFICE_WITHOUT_PROGRAMS.has(format.office)) return null;
  return format.office || format.extractor && format.extractor !== "html" || /^(?:image|audio|video)\//u.test(type) ? type : null;
}

/** Named by the ids, never by what the sender called it. What may be opened keeps its ending, so that the computer knows with which program. */
function fileOf(itemId: string, attachment: Pick<FeedAttachmentRecord, "attachment_id" | "name">): string {
  const named = createHash("sha256").update(attachment.attachment_id).digest("hex").slice(0, 32);
  const ending = openableType(attachment.name) ? /\.[a-z0-9]{1,8}$/iu.exec(attachment.name)?.[0]?.toLowerCase() ?? "" : "";
  return `${FOLDER}/${itemId}/${named}${ending}`;
}

const mediaTypeOf = (attachment: FeedAttachmentRecord): string => materialFormatOf(attachment.name)?.mime ?? attachment.media_type;

function opensOf(attachment: FeedAttachmentRecord): FeedAttachmentView["opens"] {
  const type = openableType(attachment.name);
  if (!type) return null;
  if (SHOWN_BESIDE.has(type) && (attachment.byte_length ?? 0) <= BESIDE_BYTES) return "beside";
  // A program goes by what is in the file: an old workbook named `.csv` would be opened as the workbook it is, with its macros.
  return type.startsWith("text/") || type === "application/json" ? null : "program";
}
const asksOf = (attachment: FeedAttachmentRecord): boolean => { const format = materialFormatOf(attachment.name); return Boolean(format?.extractor || format?.office); };

const failureOf = (error: unknown): FeedAttachmentFailure => {
  const code = String((error as { code?: unknown } | null)?.code ?? "");
  if (code === "connector.source_pull.attachment_gone") return "gone";
  if (code === "host.owner_file_no_space") return "no_space";
  if (code === "connector.source_pull.account_unavailable" || code === "connector.plugin_requests.connection_unavailable") return "account";
  return "failed";
};
/**
 * How long the background rests after a download that failed and may work later: longer each time in a row, and the last over and over. A new
 * mail or a press ends the rest.
 */
const RETRY_AFTER_MS: readonly number[] = [5_000, 30_000, 120_000, 600_000, 3_600_000];
/** What would be answered the next time too. Everything else may pass: the network, a service out of order, a limit, an integration being changed. */
const LASTING = new Set(["connector.source_pull.provider_invalid", "connector.plugin_requests.content_refused", "connector.plugin_requests.origin_refused", "connector.plugin_requests.private_address"]);
/** Of the refusals, those that ask to come back later. Google gives its limits as 403 too. */
const LATER_STATUS = new Set([403, 408, 425, 429]);
function mayPass(error: unknown): boolean {
  const { code, details } = (error ?? {}) as { code?: unknown; details?: { status?: unknown } };
  const status = code === "connector.source_pull.attachment_refused" ? Number(details?.status) : 500;
  return !LASTING.has(String(code)) && (status >= 500 || LATER_STATUS.has(status));
}
const FAILURE_ERRORS = {
  gone: () => feedErrors.attachment_gone("Attachment is gone at the service", { key: "feed.attachment.gone" }),
  no_space: () => feedErrors.attachment_no_space("No space for the attachment", { key: "feed.attachment.no-space" }),
  account: () => feedErrors.attachment_account("Attachment account is unavailable", { key: "feed.attachment.account" }),
  failed: () => feedErrors.attachment_failed("Attachment could not be fetched", { key: "feed.attachment.failed" }),
} satisfies Record<FeedAttachmentFailure, () => ActionError>;

const id = { type: "string", minLength: 1, maxLength: 200 } as const;
const attachmentKinds = [{ kind: FEED_ATTACHMENT_KIND, title: "来信附件", surface: FEED_PLUGIN_ID }];
const attachmentInput = objectSchema({ item_id: id, attachment_id: id });
export const feedAttachmentActions = {
  save: createActionDefinition<InferActionInput<typeof attachmentInput>, { state: "here" }>("feed.attachments.save", "local_write", {
    title: "存下附件", description: "Keep one attachment of a message on this computer. It does not read the file.", scheduling: "concurrent", audiences: ["user"],
    invalidates: [], permissions: ["feed:read", "feed:write", ...FETCH_PERMISSIONS], subject_kinds: [],
    input_schema: attachmentInput, output_schema: objectSchema({ state: { const: "here" } }),
  }),
  read: defineSubjectContextAction("feed.attachments.read", FEED_ATTACHMENT_KIND, "message attachment", ["feed:read", "materials:read", FEED_FILES_READ]),
  entries: defineFileEntriesAction("feed.attachments.files", attachmentKinds, "来信附件", ["feed:read", FEED_FILES_READ]),
  content: defineFileContentAction("feed.attachments.content", attachmentKinds, "来信附件", ["feed:read", FEED_FILES_READ]),
} as const;

export interface FeedAttachmentPorts {
  readonly feed: Pick<FeedApplication, "getFeedItem" | "sources">;
  readonly projectId: string;
  readonly sql: FeedSql;
  readonly files: PluginOwnerFilesClient | undefined;
  readonly connector: PluginConnectorSourceClient | undefined;
  readonly materials: PluginMaterialsClient | undefined;
}
type Commit = <T>(body: () => T) => Promise<T>;

/** The whole text. A long PDF comes a window of pages at a time; each begins again at the last page of the one before, which may have been cut. */
async function wholeText(extract: NonNullable<PluginMaterialsClient["extract"]>, source: MaterialSource, signal: AbortSignal | undefined): Promise<{ text: string; truncated: boolean }> {
  const windows = materialFormatOf(source.file_name)?.extractor === "pdf", before: string[] = [];
  for (let startPage = 1; ;) {
    const { text, pages, coverage } = await extract(source, { limits: { maxBytes: MATERIAL_FILE_MAX_BYTES }, startPage, ...(signal ? { signal } : {}) });
    const last = pages.at(-1)?.number ?? startPage;
    if (!windows || !coverage.truncated || last <= startPage) return { text: [...before, text].filter(Boolean).join("\n\n"), truncated: coverage.truncated === true };
    before.push(...pages.slice(0, -1).map(page => page.text));
    startPage = last;
  }
}

export class FeedAttachments {
  /** Downloads under way, so that the person's press, the background and a question wait for the same one. */
  private readonly saving = new Map<string, Promise<void>>();
  /** Files whose last download failed in a way that may pass, the one that waited longest first. The background tries them after all others. */
  private readonly again = new Set<string>();
  private wakeJob: (() => void) | undefined;
  /** Whether the background fetches files here now: without the person's leave each is fetched by the press that asks, and by nothing else. */
  private kept = false;
  private asked = false;
  private untidy = true;
  /** The text last asked for: a question about a long file comes back for it part by part. A saved file never changes. */
  private lastRead: { file: string; text: string; truncated: boolean } | null = null;

  constructor(private readonly ports: FeedAttachmentPorts, private readonly retryAfterMs: readonly number[] = RETRY_AFTER_MS) {}

  /** New mail has files to fetch, or the person asks for one. It ends the background's rest, so nothing else calls it. */
  wake(): void { this.asked = true; this.wakeJob?.(); }
  /** Messages may be gone, and their files with them. */
  tidy(): void { this.untidy = true; this.wake(); }

  views(item: Pick<FeedItemRecord, "item_id" | "attachments">): FeedAttachmentView[] {
    const fetches = attachmentFetches(this.ports.sql, item.item_id);
    return item.attachments.map(attachment => {
      const file = fileOf(item.item_id, attachment), subject_id = subjectId(item.item_id, attachment.attachment_id), fetch = fetches.get(attachment.attachment_id);
      const state = this.saving.has(subject_id) || fetch === "waiting" && this.kept ? "coming" : !fetch || fetch === "waiting" ? "listed" : fetch;
      return { ...attachment, state, opens: opensOf(attachment), asks: asksOf(attachment), file, subject_id };
    });
  }

  private located(itemId: string, attachmentId: string): { item: FeedItemRecord; attachment: FeedAttachmentRecord; file: string } {
    const item = this.ports.feed.getFeedItem(this.ports.projectId, itemId), attachment = findFeedAttachment(this.ports.sql, itemId, attachmentId);
    if (!attachment) throw attachmentMissing();
    return { item, attachment, file: fileOf(itemId, attachment) };
  }

  /** Puts the file into Feed's folder when it is not there. Several asks at once share one download. `pressed`: the person asks, on a page they may leave. */
  async save(itemId: string, attachmentId: string, commit: Commit, signal?: AbortSignal, pressed = false): Promise<void> {
    const { files, sql } = this.ports, { item, file } = this.located(itemId, attachmentId), key = subjectId(itemId, attachmentId);
    for (;;) {
      if (files?.stat(file)?.kind === "file") {
        // Kept, but the app ended before it was noted.
        if (attachmentFetches(sql, itemId).get(attachmentId) !== "here") await this.settle(itemId, attachmentId, "here", commit);
        return;
      }
      const running = this.saving.get(key);
      if (!running) break;
      // When a download ends because whoever began it left, it is begun again here, by this caller.
      try { return await waitFor(running, signal); }
      catch (error) { if (signal?.aborted || isFetchFailure(error)) throw error; }
    }
    const download = this.download(item, attachmentId, file, commit, signal, pressed).finally(() => this.saving.delete(key));
    this.saving.set(key, download);
    return download;
  }

  private settle(itemId: string, attachmentId: string, state: "here" | FeedAttachmentFailure, commit: Commit, again = false): Promise<void> {
    const { sql } = this.ports, key = subjectId(itemId, attachmentId);
    this.again.delete(key);
    if (again) this.again.add(key);
    return commit(() => {
      settleAttachment(sql, itemId, attachmentId, state, new Date().toISOString());
      // The message itself is as it was; what is shown beside it is not.
      sql.changed?.("feed_item", itemId, ["self"], "same");
    });
  }

  private async download(item: FeedItemRecord, attachmentId: string, file: string, commit: Commit, signal: AbortSignal | undefined, pressed: boolean): Promise<void> {
    const { connector, feed, projectId, sql } = this.ports;
    const source = item.source_id === null ? null : feed.sources.get(projectId, item.source_id);
    const slot_id = source && connectorSlotOf(source), integration_id = source && integrationKeyOf(source);
    try {
      if (!connector?.saveAttachment || !source || !slot_id || !integration_id || !item.external_id) throw FAILURE_ERRORS.account();
      // Noted before it begins: when whoever pressed leaves the page, the background goes on with it.
      if (pressed && this.kept) {
        if (attachmentFetches(sql, item.item_id).get(attachmentId) !== "waiting") await commit(() => askForAttachment(sql, item.item_id, attachmentId));
        this.again.delete(subjectId(item.item_id, attachmentId));
        this.wake();
      }
      const scope = source.sync_kind === "gmail" && typeof source.config.scope === "string" ? { scope: source.config.scope } : undefined;
      await connector.saveAttachment({ slot_id, integration_id, record_key: source.source_id, item_id: item.external_id.slice(source.source_id.length + 1), attachment_id: attachmentId, file,
        ...(scope ? { settings: scope } : {}) }, signal ? { signal } : undefined);
    } catch (error) {
      // The call that asked is over: nothing is known of the file, so nothing is written of it.
      if (signal?.aborted || actionErrorKind(error) === "cancelled") throw error;
      const failure = error instanceof ActionError && error.code === "feed.attachment_account" ? "account" : failureOf(error);
      await this.settle(item.item_id, attachmentId, failure, commit, failure === "failed" && mayPass(error));
      throw FAILURE_ERRORS[failure]();
    }
    await this.settle(item.item_id, attachmentId, "here", commit);
  }

  /** The next file the background fetches, or null when there is none. */
  private next(): string | null {
    const { sql } = this.ports, waiting = nextAskedAttachment(sql, [...this.again]);
    if (waiting) return subjectId(waiting.item_id, waiting.attachment_id);
    for (const key of this.again) {
      const { item_id, attachment_id } = parseSubject(key);
      if (findFeedAttachment(sql, item_id, attachment_id)) return key;
      this.again.delete(key);
    }
    return null;
  }

  /** Until there is something new to do, or for this long. */
  private async rest(signal: AbortSignal, ms?: number): Promise<void> {
    if (!this.asked && !signal.aborted) await new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); this.wakeJob = undefined; resolve(); };
      const timer = ms === undefined ? undefined : setTimeout(done, ms);
      this.wakeJob = done; signal.addEventListener("abort", done, { once: true });
    });
    this.asked = false;
    signal.throwIfAborted();
  }

  /** Fetches what new mail came with, one file at a time, and clears away the files of messages that are gone. Nothing but a stop ends it. */
  private async work(control: PluginJobControl, commit: <T>(control: PluginJobControl, body: () => T) => Promise<T>): Promise<never> {
    const { sql } = this.ports, own: Commit = body => commit(control, body);
    await pause(0, undefined, { signal: control.signal });
    for (let faults = 0, begun = false; ;) {
      control.assert_authority_current();
      let key: string | null = null;
      try {
        // What failed before the app was last closed may work now.
        if (!begun) { for (const row of failedAttachments(sql)) this.again.add(subjectId(row.item_id, row.attachment_id)); begun = true; }
        if (this.untidy) { this.untidy = false; await this.clear(own); }
        key = this.next();
        if (key !== null) { const { item_id, attachment_id } = parseSubject(key); await this.save(item_id, attachment_id, own, control.signal); }
        faults = 0;
      } catch (error) {
        assertCallerCurrent(control);
        // Written beside the file, for the person: the next one goes on. Whatever else went wrong, the file goes to the back of the line.
        if (key !== null && isFetchFailure(error) && !this.again.has(key)) { faults = 0; continue; }
        if (key !== null) { this.again.delete(key); this.again.add(key); }
        await this.rest(control.signal, this.retryAfterMs[Math.min(faults++, this.retryAfterMs.length - 1)]);
        continue;
      }
      if (key === null) await this.rest(control.signal);
    }
  }

  /** Keeps the job that fetches by itself, when the person lets Feed use the account for that. */
  keep(background: PluginBackgroundClient | undefined, commit: <T>(control: PluginJobControl, body: () => T) => Promise<T>): void {
    if (!background || !this.ports.files || !this.ports.connector) return;
    try {
      const { done } = background.keep(feedAttachmentsJob.job_id, control => this.work(control, commit));
      this.kept = true;
      const ended = () => { this.kept = false; };
      done.then(ended, ended);
    } catch (error) {
      // The person does not let Feed use the account by itself: files are fetched when they are opened, each by the person's own press.
      if (errorCode(error) !== "plugin.grant_denied") throw error;
    }
  }

  private async clear(commit: Commit): Promise<void> {
    const { files, sql } = this.ports;
    const left = files!.list(FOLDER).filter(({ name }) => !hasFeedAttachments(sql, name)).map(({ name }) => name);
    if (left.length) await files!.write(writer => { for (const name of left) writer.removeTree(`${FOLDER}/${name}`); });
    await commit(() => dropLeftFetches(sql));
  }

  handlers(commit: <T>(caller: ActionExecutionContext, body: () => T) => Promise<T>): ActionHandlerBinding[] {
    const { files, materials, sql } = this.ports;
    const here = async (subject: string, signal: AbortSignal | undefined) => {
      const { item_id, attachment_id } = parseSubject(subject), found = this.located(item_id, attachment_id);
      for (let left = false; files?.stat(found.file)?.kind !== "file";) {
        const running = this.saving.get(subject), fetch = attachmentFetches(sql, item_id).get(attachment_id);
        if (running) {
          // Whoever began it left the page; the background takes it up, and this question goes on waiting.
          try { await waitFor(running, signal); }
          catch (error) { if (signal?.aborted || isFetchFailure(error)) throw error; left = true; }
        } else if (left && this.kept && fetch === "waiting" && !this.again.has(subject)) await pause(100, undefined, signal ? { signal } : {});
        else if (left && fetch && fetch !== "waiting" && fetch !== "here") throw FAILURE_ERRORS[fetch]();
        else throw feedErrors.attachment_not_here("Attachment is not on this computer", { key: "feed.error.attachment-not-here" });
      }
      return { ...found, files: files! };
    };
    return [
      bindActionHandler(feedAttachmentActions.save, async (input, caller) => {
        await this.save(input.item_id, input.attachment_id, body => commit(caller, body), caller.signal, true);
        return { state: "here" as const };
      }),
      bindActionHandler(feedAttachmentActions.read, async (input, caller) => {
        const { item, attachment, file, files } = await here(input.subject_id, caller.signal);
        // The person can ignore the message while the file is downloading or its text is being extracted.
        const assertReadable = () => {
          const latest = this.located(item.item_id, attachment.attachment_id);
          if (latest.file !== file) throw attachmentMissing();
          if (latest.item.disposition === "archived") throw new ActionError("actions.subject_unavailable", "Feed material is archived", { text_key: "feed.error.material-archived" });
        };
        assertReadable();
        const blob = files.open(file);
        if (!blob || !materials?.extract) throw feedErrors.attachment_not_here("Attachment cannot be read", { key: "feed.error.attachment-not-here" });
        let read = this.lastRead;
        if (read?.file !== file) {
          read = { file, ...await wholeText(materials.extract, { file_name: attachment.name, blob }, caller.signal) };
          assertReadable();
        }
        if (!read.text.trim()) throw feedErrors.attachment_no_text("Attachment has no readable text", { key: "feed.error.attachment-no-text" });
        this.lastRead = read;
        return subjectContextPage({ subject: { kind: FEED_ATTACHMENT_KIND, id: input.subject_id }, revision: String(blob.info.size), title: attachment.name, content: read.text, truncated: read.truncated,
          attached_to: [{ kind: "feed_item", id: item.item_id }], open: { surface: FEED_PLUGIN_ID, id: item.item_id } }, input, caller);
      }),
      bindActionHandler(feedAttachmentActions.entries, input => {
        const rows = pageFeedAttachments(sql, input.cursor === null ? ["", ""] : cursorPair(input.cursor), input.limit + 1);
        const page = rows.slice(0, input.limit), last = page.at(-1);
        const entries = page.flatMap((row): FileEntry[] => files?.stat(fileOf(row.item_id, row))?.kind === "file" ? [{ subject: { kind: FEED_ATTACHMENT_KIND, id: subjectId(row.item_id, row.attachment_id) },
          revision: `${row.item_id}:${row.byte_length ?? ""}`, title: row.name, folder: [feedDisplayTitle(row)], media_type: mediaTypeOf(row), size: row.byte_length, updated_at: row.updated_at,
          open: { surface: FEED_PLUGIN_ID, id: row.item_id } }] : []);
        return { entries, next_cursor: rows.length > page.length && last ? JSON.stringify([last.item_id, last.attachment_id]) : null,
          collection_revision: sha256Json(entries.map(entry => [entry.subject.id, entry.revision])) };
      }),
      bindActionHandler(feedAttachmentActions.content, async (input, caller) => {
        const { attachment, file, files } = await here(input.subject.id, caller.signal), media_type = mediaTypeOf(attachment);
        const size = files.open(file)?.info.size ?? 0, about = { subject: input.subject, revision: String(size), title: attachment.name, media_type };
        // Said either way: the person may let it go on a plugin that takes files, which gets nothing its owner keeps quiet about (C-03).
        const sensitive = isCredentialPath(attachment.name);
        if (input.name_only) return { ...fileContentOf({ ...about, bytes: new Uint8Array() }), sensitive };
        if (size > BESIDE_BYTES || !SHOWN_BESIDE.has(media_type)) throw feedErrors.attachment_not_shown("Attachment is not shown beside the page", { key: "feed.error.attachment-not-shown" });
        const bytes = files.read(file)!, text = media_type.startsWith("text/") || media_type === "application/json" ? fileText(bytes) : null;
        return { ...fileContentOf({ ...about, ...(text === null ? { bytes } : { text }) }), sensitive };
      }),
    ];
  }
}

const isFetchFailure = (error: unknown): boolean => String((error as { code?: unknown } | null)?.code ?? "").startsWith("feed.attachment_");

/** Waits for a download somebody else began, for as long as this caller is there. */
async function waitFor(running: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return running;
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    signal.addEventListener("abort", stop, { once: true });
    running.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}
