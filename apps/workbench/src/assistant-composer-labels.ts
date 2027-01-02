import { t, type MwComposerAiLabels, type MwSubtaskConversationLabels } from "@molis-ai/molis-work-plugin-sdk/ui";

export function subtaskConversationLabels(): MwSubtaskConversationLabels {
  return {
    back: t.text("workbench.subtask-conversation.back"), close: t.text("workbench.subtask-conversation.close"), loading: t.text("common.conversation.loading"), readFailed: t.text("common.conversation.read-failed"), retry: t.text("common.conversation.read-again"),
    latest: t.text("common.conversation.latest"), messages: t.text("workbench.subtask-conversation.messages"), children: t.text("workbench.subtask-conversation.children"), unread: t.text("common.conversation.unread"), working: t.text("common.conversation.working"),
    actionFailed: t.text("common.conversation.action-failed"), unknown: t.text("common.conversation.unknown"), check: t.text("common.conversation.check"),
  };
}

/** Shared by the Dock's first paint and the mounted composer. The browser serializes this function. */
export function assistantComposerLabels(readText: (key: string, vars?: Record<string, string | number>) => string, mac: boolean, tools?: "conversations"): MwComposerAiLabels {
  const keys = (text: string) => mac ? text : text.replace("⌘⇧↵", "Ctrl+Shift+↵").replace("⌘↵", "Ctrl+↵");
  return {
    input: readText("workbench.assistant-dock.send-assistant"), send: readText("workbench.assistant-dock.send"), sendTitle: keys(readText("common.conversation.input.send-title")),
    add: tools ? readText("workbench.assistant-composer.add-and-manage") : readText("workbench.assistant-dock.add-file-reference-capability"), more: readText("workbench.context-toolbar.more"),
    files: readText("workbench.assistant-composer.add-file-picture"), filesHint: readText("workbench.assistant-composer.drop-paste"), dropRefused: readText("common.conversation.input.drop-refused"), commands: readText("workbench.assistant-composer.use-method-capability-start-like"),
    searching: readText("common.conversation.input.searching"), nothing: readText("workbench.agent-question-card.no-matches"), unavailable: readText("common.conversation.input.not-now", { name: "{name}" }), reading: readText("workbench.assistant-context-strip.reading"), remove: readText("common.conversation.input.remove", { name: "{name}" }), retryFile: readText("common.conversation.input.retry-file", { name: "{name}" }),
    previewClose: readText("workbench.assistant-source.close"), previewOpen: readText("workbench.assistant-source.open"), previewPosition: readText("workbench.assistant-source.attachment", { n: "{n}" }),
    blocked: readText("common.conversation.input.blocked"), restored: readText("common.conversation.input.restored", { time: "{time}" }), clear: readText("common.conversation.input.clear"), unsaved: readText("workbench.assistant-composer-labels.the-draft-could-not-be-saved-your-words"),
    notice: readText("common.conversation.input.notice"), sending: readText("common.conversation.input.sending"), sendingText: readText("common.conversation.input.sending-text"),
    failed: readText("common.conversation.input.failed"), retry: readText("common.control.retry"), unknown: readText("common.conversation.input.unknown"), unknownText: readText("common.conversation.input.unknown-text"), check: readText("common.conversation.input.check"),
    notSent: readText("common.conversation.input.not-sent"),
    to: readText("common.conversation.input.to"), stop: readText("workbench.attention.stop"), stopTitle: readText("common.conversation.input.stop-title"), delivery: readText("common.conversation.input.delivery"), deliveryGroup: readText("common.conversation.input.delivery-group"),
    modes: {
      "next-boundary": { name: readText("common.conversation.input.next-boundary"), title: keys(readText("common.conversation.input.next-boundary-title")), description: readText("common.conversation.input.next-boundary-hint") },
      interrupt: { name: readText("common.conversation.input.interrupt"), title: readText("common.conversation.input.interrupt"), description: readText("common.conversation.input.interrupt-hint") },
      "after-run": { name: readText("common.conversation.input.after-run"), title: keys(readText("common.conversation.input.after-run-title")), description: readText("common.conversation.input.after-run-hint") },
    },
    unsupported: readText("workbench.assistant-composer-labels.this-work-does-not-take-that-way-of"),
    // Queued is both a send after the turn ended and one put off on purpose (⌘⇧↵): the words say what is true of both.
    queued: readText("common.conversation.input.queued"), replayed: readText("common.conversation.input.replayed"),
  };
}
