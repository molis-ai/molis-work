import type { MwSubtaskConversationLabels } from "../ui/boards.js";
import type { MwComposerAiLabels } from "../ui/composer.js";
import { t } from "../ui/text.js";

/** What `createAgentConversationSource` says of a conversation, each by its whole key. */
const TEXT: Readonly<Record<string, string>> = {
  "action-failed": "common.conversation.action-failed",
  "unknown": "common.conversation.unknown",
  "check": "common.conversation.check",
  "stop": "common.conversation.stop",
  "continue": "common.conversation.continue",
  "continue-note": "common.conversation.continue-note",
  "process": "common.conversation.process",
  "reconcile": "common.conversation.reconcile",
  "unavailable": "common.conversation.unavailable",
  "budget-exhausted": "common.conversation.budget-exhausted",
  "extend-budget": "common.conversation.extend-budget",
  "answer-needed": "common.conversation.answer-needed",
  "answer-accepted": "common.conversation.answer-accepted",
  "draft-unsaved": "common.conversation.draft-unsaved",
  "phase.awaiting-input": "common.conversation.phase.awaiting-input",
  "phase.awaiting-review": "common.conversation.phase.awaiting-review",
  "phase.cancelled": "common.conversation.phase.cancelled",
  "phase.compacting": "common.conversation.phase.compacting",
  "phase.completed": "common.conversation.phase.completed",
  "phase.failed": "common.conversation.phase.failed",
  "phase.idle": "common.conversation.phase.idle",
  "phase.waiting": "common.conversation.phase.waiting",
  "phase.held": "common.conversation.phase.held",
  "phase.paused": "common.conversation.phase.paused",
  "phase.pausing": "common.conversation.phase.pausing",
  "phase.reconcile-required": "common.conversation.phase.reconcile-required",
  "phase.running": "common.conversation.phase.running",
  "phase.starting": "common.conversation.phase.starting",
  "phase.stopped": "common.conversation.phase.stopped",
  "receipt.applied": "common.conversation.receipt.applied",
  "receipt.read": "common.conversation.receipt.read",
  "receipt.received": "common.conversation.receipt.received",
  "receipt.unread": "common.conversation.receipt.unread",
  "receipt.withdrawn": "common.conversation.receipt.withdrawn",
  "notice.peer-update": "common.conversation.notice.peer-update",
  "notice.task-unavailable": "common.conversation.notice.task-unavailable",
  "notice.subagent-input": "common.conversation.notice.subagent-input",
};

const input = (mac: boolean): MwComposerAiLabels => {
  const key = (text: string) => mac ? text : text.replace("⌘⇧↵", "Ctrl+Shift+↵");
  return {
    input: t.text("common.conversation.input.input"), send: t.text("common.conversation.input.send"), sendTitle: t.text("common.conversation.input.send-title"), add: t.text("common.conversation.input.add"), more: t.text("common.conversation.input.more"),
    files: t.text("common.conversation.input.files"), filesHint: t.text("common.conversation.input.files-hint"), dropRefused: t.text("common.conversation.input.drop-refused"), commands: t.text("common.conversation.input.commands"),
    searching: t.text("common.conversation.input.searching"), nothing: t.text("common.conversation.input.nothing"), unavailable: t.text("common.conversation.input.not-now"),
    reading: t.text("common.conversation.input.reading"), remove: t.text("common.conversation.input.remove"), retryFile: t.text("common.conversation.input.retry-file"), blocked: t.text("common.conversation.input.blocked"),
    restored: t.text("common.conversation.input.restored"), clear: t.text("common.conversation.input.clear"), unsaved: t.text("common.conversation.input.unsaved"), notice: t.text("common.conversation.input.notice"),
    sending: t.text("common.conversation.input.sending"), sendingText: t.text("common.conversation.input.sending-text"), failed: t.text("common.conversation.input.failed"), retry: t.text("common.control.retry"),
    unknown: t.text("common.conversation.input.unknown"), unknownText: t.text("common.conversation.input.unknown-text"), check: t.text("common.conversation.input.check"), notSent: t.text("common.conversation.input.not-sent"),
    to: t.text("common.conversation.input.to"), stop: t.text("common.conversation.stop"), stopTitle: t.text("common.conversation.input.stop-title"), delivery: t.text("common.conversation.input.delivery"), deliveryGroup: t.text("common.conversation.input.delivery-group"),
    modes: {
      "next-boundary": { name: t.text("common.conversation.input.next-boundary"), title: t.text("common.conversation.input.next-boundary-title"), description: t.text("common.conversation.input.next-boundary-hint") },
      interrupt: { name: t.text("common.conversation.input.interrupt"), title: t.text("common.conversation.input.interrupt"), description: t.text("common.conversation.input.interrupt-hint") },
      "after-run": { name: t.text("common.conversation.input.after-run"), title: key(t.text("common.conversation.input.after-run-title")), description: t.text("common.conversation.input.after-run-hint") },
    },
    unsupported: t.text("common.conversation.input.unsupported"), queued: t.text("common.conversation.input.queued"), replayed: t.text("common.conversation.input.replayed"),
  };
};

const frame = (): MwSubtaskConversationLabels => ({
  back: t.text("common.conversation.back"), close: t.text("common.conversation.close"), loading: t.text("common.conversation.loading"), readFailed: t.text("common.conversation.read-failed"), retry: t.text("common.conversation.read-again"),
  latest: t.text("common.conversation.latest"), messages: t.text("common.conversation.messages"), children: t.text("common.conversation.parts"), unread: t.text("common.conversation.unread"), working: t.text("common.conversation.working"),
  actionFailed: t.text("common.conversation.action-failed"), unknown: t.text("common.conversation.unknown"), check: t.text("common.conversation.check"),
});

/**
 * The platform's own words for a conversation on a plugin's page, in the page's language, so a plugin writes none of them: `labels` and `text` for
 * `createAgentConversationSource`, `frame` for `createSubtaskConversation`. A page with words of its own passes those instead. `mac`: how keys are written.
 */
export function agentConversationWords(mac = /Mac/iu.test(navigator.platform)): { readonly labels: MwComposerAiLabels; readonly frame: MwSubtaskConversationLabels; readonly text: typeof t.text } {
  return { labels: input(mac), frame: frame(), text: (key, values) => t.text(TEXT[key]!, values) };
}
