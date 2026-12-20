import type { ComposerOutcome } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { isActionRecovery } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentSteerMode } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { composerDeliveries, pickComposerDelivery } from "../composer-rules.js";
import type { ComposerDrafts } from "./composer-drafts.js";
import type { ComposerRetained } from "./composer-retained.js";
import { attached, blocked, busy, itemKey, letGo, sendable, type Composer, type EditorSnapshot, type Item } from "./composer-state.js";

/**
 * Sending (§3.2, §3.5): one send per request. It locks the button until it settles and carries one `request_id`, kept for a retry
 * of the same text and dropped once the text changes. Only `sent` clears the box, of what that Send carried (words typed and files
 * added while it was on its way stay); `failed` keeps everything and marks the
 * materials the target could not read; `unknown` offers 查一下 instead of another send. An outcome settles only its original draft and selections.
 * Attachments go to the page's own upload; each row says how it went.
 */

export interface ComposerSender {
  restore(): void;
  send(mode?: AgentSteerMode): Promise<void>; confirm(): Promise<void>; upload(files: Iterable<File>): Promise<void>;
  /** Reads a row that failed in a way trying again may mend, in the same row. */
  retry(key: string): Promise<void>;
}

export function composerSender(c: Composer, drafts: ComposerDrafts, retained: ComposerRetained): ComposerSender {
  const { options, labels, signal, field } = c;
  const values = () => Object.fromEntries((options.controls ?? []).flatMap((control) => {
    const node = c.shell.querySelector<HTMLElement>(`[data-composer-control="${CSS.escape(control.id)}"]`);
    if (control.kind === "select") return [[control.id, (node as HTMLSelectElement | null)?.value ?? control.value]];
    if (control.kind === "toggle") return [[control.id, (node?.getAttribute("aria-pressed") ?? String(control.on)) === "true" ? "on" : "off"]];
    return [];
  }));
  // What the last Send carried: words and files added while it was on its way are not its, and stay.
  const snapshot = (): EditorSnapshot => ({
    text: field.value, items: c.items.slice(), selection: [field.selectionStart, field.selectionEnd, field.selectionDirection],
    delivery: c.delivery, requestId: c.requestId, restoreTarget: options.captureTarget?.(),
  });
  function settle(outcome: ComposerOutcome, submitted: NonNullable<ReturnType<typeof retained.submitted>>) {
    if (retained.submitted() !== submitted) return;
    if (outcome.state !== "unknown") retained.remember();
    const current = retained.current();
    c.phase = ""; c.check = null;
    if (!options.newDraftOnSend && outcome.state !== "sent" && current && !current.field.value && retained.revision() === submitted.revision) {
      current.field.value = submitted.text; window.molisFit?.(current.field);
    }
    if (outcome.state === "sent") {
      letGo(options.newDraftOnSend ? submitted.items : c.items.filter((item) => submitted.items.includes(item)));
      c.items = c.items.filter((item) => !submitted.items.includes(item));
      if (retained.revision() === submitted.revision) { c.requestId = ""; c.delivery = "next-boundary"; }
      const cleared = drafts.sent(submitted.revision);
      if (cleared && current?.field.value === submitted.text) { current.field.value = ""; window.molisFit?.(current.field); }
      const receipt = outcome.receipt, ai = c.ai;
      if (current) current.note = receipt && ai ? receipt.replayed ? { caption: labels.notice, text: ai.labels.replayed }
        : receipt.delivered === "queued" ? { caption: labels.notice, text: ai.labels.queued } : undefined : undefined;
    } else if (outcome.state === "failed") {
      c.phase = "failed"; c.failure = outcome.message; c.recovery = outcome.recovery;
      for (const { index, reason } of outcome.unreadable ?? []) {
        const item = submitted.items[index];
        if (item && (options.newDraftOnSend || c.items.includes(item))) Object.assign(item, { state: "failed", reason });
      }
      if (options.newDraftOnSend) {
        if (retained.revision() === submitted.revision && !c.items.length) { retained.recover(submitted); retained.save(); }
        else { c.heldDrafts.push({ ...submitted, failure: outcome.feedback === "page" ? labels.notSent : outcome.message || labels.notSent }); c.phase = ""; }
      }
      if (outcome.feedback === "page" || outcome.unreadable?.length) c.phase = "";
    } else { c.phase = "unknown"; c.check = outcome.check; }
    current?.paint();
  }
  return {
    restore() {
      if (busy(c) || !c.heldDrafts.length || signal.aborted) return;
      const previous = c.heldDrafts.pop()!;
      if (field.value || c.items.length) c.heldDrafts.unshift(snapshot());
      retained.recover(previous);
      c.phase = ""; c.note = undefined;
      drafts.save(); c.paint(); field.focus({ preventScroll: true });
    },
    async send(mode) {
      if (signal.aborted || busy(c) || mode && !c.ai) return;
      c.note = undefined;
      if (blocked(c)) return c.paint();
      if (!sendable(c)) return;
      const missing = options.required?.();
      if (missing) {
        if (typeof missing === "string") c.note = { caption: labels.notice, text: missing, tone: "attention" };
        c.paint();
        if (typeof missing !== "string") c.requirement?.querySelector("button")?.focus({ preventScroll: true });
        return;
      }
      let delivery: AgentSteerMode | undefined;
      if (c.ai && (c.running || mode || c.delivery !== "next-boundary")) {
        const chosen = pickComposerDelivery(mode ?? c.delivery, composerDeliveries(c.running, c.ai.delivery?.(), c.ai.labels.unsupported));
        if ("refused" in chosen) { c.note = { caption: labels.notice, text: chosen.refused, tone: "attention" }; return c.paint(); }
        delivery = chosen.mode;
      }
      c.requestId ||= crypto.randomUUID();
      const submitted = { ...snapshot(), delivery: delivery ?? c.delivery, revision: retained.revision() };
      retained.remember(submitted);
      const payload = { text: submitted.text, materials: attached(c), ...(delivery ? { delivery } : {}), controls: values(), request_id: submitted.requestId };
      let acknowledged = false;
      const acknowledge = () => { if (!acknowledged) { acknowledged = true; settle({ state: "sent" }, submitted); } };
      drafts.stop(); // Flush the submitted edit before subsequent edits acquire their own draft generation.
      c.phase = "sending"; c.close();
      // Disabling a focused Send drops keyboard focus to the page body.
      if (c.shell.contains(document.activeElement)) field.focus({ preventScroll: true });
      if (options.newDraftOnSend) {
        field.value = ""; c.items = []; c.delivery = "next-boundary"; c.requestId = ""; c.restored = "";
      } else c.paint();
      let outcome: ComposerOutcome;
      try {
        const sending = options.submit(payload, signal, acknowledge);
        if (options.newDraftOnSend && !acknowledged && !signal.aborted) { window.molisFit?.(field); c.paint(); }
        outcome = await sending;
      }
      catch (error) {
        const recovery = (error as { recovery?: unknown } | null)?.recovery;
        outcome = { state: "failed", message: error instanceof Error ? error.message : String(error), ...(isActionRecovery(recovery) ? { recovery } : {}) };
      }
      if (!acknowledged) { if (outcome.state === "sent") acknowledged = true; settle(outcome, submitted); }
    },
    async confirm() {
      const submitted = retained.submitted();
      if (!c.check || !submitted || c.phase === "sending") return;
      const asked = c.check; c.phase = "sending"; c.paint();
      let answer: "sent" | "not-sent" | "unknown";
      try { answer = await asked(); } catch { answer = "unknown"; }
      if (retained.submitted() !== submitted || c.check !== asked) return;
      if (answer === "sent") settle({ state: "sent" }, submitted);
      else if (answer === "not-sent") {
        if (options.newDraftOnSend) settle({ state: "failed", message: labels.notSent }, submitted);
        else {
          retained.remember(); c.phase = ""; c.check = null; c.requestId = "";
          const current = retained.current();
          if (current) { current.note = { caption: labels.notice, text: labels.notSent }; current.paint(); }
        }
      }
      else { c.phase = "unknown"; c.check = asked; retained.current()?.paint(); }
    },
    async upload(files) {
      if (!options.attachments) return;
      // Every file has its row at once (VUX-18) and is read on its own: one waiting on the Host holds up none of the others, and
      // one let go while it is read is simply not brought back.
      const added: Item[] = Array.from(files, (file) => ({ key: itemKey(), title: file.name, state: "reading", file }));
      c.items = [...c.items, ...added]; c.requestId = ""; c.paint();
      await Promise.all(added.map(read));
    },
    async retry(key) {
      const item = c.items.find((one) => one.key === key);
      if (!item?.file || item.state !== "failed" || !item.retry) return;
      Object.assign(item, { state: "reading", title: item.file.name, reason: undefined, retry: undefined }); c.requestId = ""; c.paint();
      await read(item);
    },
  };

  /**
   * One row's read, kept in the same row: read (a picture with its own preview), or why not. A failure the page rejected with may
   * pass on a second try, so its row offers 重试; one it answered with will not, so only ×.
   */
  async function read(item: Item) {
    const take = options.attachments!, file = item.file!;
    let done: Awaited<ReturnType<typeof take.upload>>, retry = false;
    const reading = item.reading = new AbortController();
    try { done = await take.upload(file, AbortSignal.any([signal, reading.signal])); }
    catch (error) { done = { state: "failed", reason: error instanceof Error ? error.message : String(error) }; retry = true; }
    finally { if (item.reading === reading) delete item.reading; }
    // Reading continues while the person checks a previous unsent message.
    // A temporarily parked draft still owns its upload.
    const visible = c.items.includes(item);
    if (signal.aborted || reading.signal.aborted || item.state !== "reading" ||
        (!visible && !c.heldDrafts.some(saved => saved.items.includes(item)))) {
      if (done.state === "attached") take.release?.(done.ref);
      return;
    }
    if (done.state === "attached") {
      const { ref } = done;
      if (take.release) item.release = () => take.release!(ref);
      Object.assign(item, { state: "attached", title: done.title, excerpt: done.excerpt, material: { kind: "attachment", ref: done.ref, title: done.title }, ...(done.meta ? { meta: done.meta } : {}) });
      if (file.type.startsWith("image/")) item.thumb ??= URL.createObjectURL(file);
    } else {
      Object.assign(item, { state: "failed", reason: done.reason, retry });
      // A row of pictures shows a refused one too, so the person sees which picture it is (scheme A's 「超过 5 MB」 row).
      if (take.pictures && file.type.startsWith("image/")) item.thumb ??= URL.createObjectURL(file);
    }
    if (visible) c.paint();
  }
}
