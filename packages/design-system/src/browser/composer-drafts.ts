import { composerLocalDraft } from "./composer-storage.js";
import type { ComposerRetained } from "./composer-retained.js";
import { formatMessage } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Composer } from "./composer-state.js";
import type { UiDraftFlushDetail } from "@molis-ai/molis-work-contracts/platform/ui";

/**
 * Drafts (specs/unified-input-voice/implementation-plan.md §3.4): the platform's on this machine, keyed by project, installation,
 * entry and conversation and written at most every 500ms, or the owner's own through its adapter. A draft is put back only into an
 * empty box, with a line saying when it was written; storage that refuses is said in the status line and the text stays.
 */

export interface ComposerDrafts { load(): void; save(): void; clear(): void; stop(): void; sent(revision: number): boolean }

export function composerDrafts(c: Composer, retained: ComposerRetained): ComposerDrafts {
  const { options, signal, field } = c;
  const local = composerLocalDraft(c.root, options);
  const adapter = options.draft && "adapter" in options.draft ? options.draft.adapter : null;
  let timer = 0, edited = false, pending: string | undefined;
  const loadedAt = retained.revision();
  const restore = (text: string, at?: string) => {
    if (signal.aborted || edited || retained.revision() !== loadedAt || !text.trim() || field.value.trim()) return;
    if (options.newDraftOnSend && retained.submitted()?.revision === loadedAt) return;
    field.value = text;
    retained.restore(text);
    window.molisFit?.(field);
    c.restored = at ? formatMessage("{time}", [{ name: "time", kind: "date", at, style: "relative" }], c.lang) : "";
    c.paint();
    field.dispatchEvent(new CustomEvent("molis-work:composer-draft-restored"));
  };
  // A box whose draft is kept is not text a page reload would lose (language switch, `unsaved-inputs.ts`), until its storage refuses.
  const kept = (yes: boolean) => { field.toggleAttribute("data-draft-kept", yes); };
  if (local || adapter) kept(true);
  const refused = (now: boolean) => { if (!signal.aborted && c.unsaved !== now) { c.unsaved = now; kept((local || adapter) !== null && !now); c.paint(); } };
  // Capture the edit before the owner changes the field for another conversation. Leaving the page or mount flushes it too, and
  // so does the page asking before a reload (`molis-work:draft-flush`).
  let writing: Promise<void> | undefined;
  const persist = (send: () => Promise<void>) => {
    // An owner with its own queue must see the submitted edit before submit captures its revision.
    // Other adapters rely on the composer to keep writes in order across slow storage.
    const current = (writing && !adapter?.serializesWrites ? writing.then(send) : send()).then(() => refused(false), () => refused(true));
    writing = current;
    void current.then(() => { if (writing === current) writing = undefined; });
    return current;
  };
  const flush = (): Promise<void> | undefined => {
    clearTimeout(timer);
    if (pending === undefined) return writing;
    const text = pending; pending = undefined;
    if (local) { refused(!local.write(text)); return; }
    return adapter ? persist(async () => adapter.write(text)) : undefined;
  };
  window.addEventListener("pagehide", () => { void flush(); }, { signal });
  field.ownerDocument.addEventListener("molis-work:draft-flush", (event) => {
    const write = flush();
    const detail = (event as CustomEvent<Partial<UiDraftFlushDetail> | null>).detail;
    if (write && typeof detail?.waitUntil === "function") detail.waitUntil(write);
  }, { signal });
  const clear = (sent = false) => {
    clearTimeout(timer); pending = undefined; edited = true; c.restored = ""; retained.edit();
    if (local) refused(!local.write(""));
    else if (adapter) void persist(async () => sent && adapter.sent ? adapter.sent() : adapter.write(""));
  };
  return {
    load() {
      if (local) { const draft = local.read(); if (draft === false) c.unsaved = true; else if (draft) restore(draft.text, draft.at); }
      else adapter?.read(signal).then((text) => restore(text), () => refused(true));
    },
    save() {
      retained.edit(); edited = true; pending = field.value;
      clearTimeout(timer);
      timer = window.setTimeout(flush, 500);
    },
    /** The text was sent or thrown away: the draft goes too. */
    clear: () => clear(),
    sent(revision) {
      if (retained.revision() !== revision) return false;
      clear(true); return true;
    },
    stop: flush,
  };
}
