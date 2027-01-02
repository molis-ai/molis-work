import { escapeHtml, icon, renderButton, renderComposer, renderProgress, type MwComposerAiLabels, type MwComposerStatus, renderStatusMark, type PluginIconName, renderCheckLine, renderCommandChip, renderCommandPrompt, renderComposerStrip, t, type ComposerStripItem } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderVoiceCard, renderVoiceLine, renderVoiceRow, type VoiceCard, type VoiceView, renderComposerFolderChip, renderMenu, renderMenuGroup, renderMenuItem, renderComposerCommands, renderComposerDeliveryMenu, renderComposerNotice, composerRestRules, composerRestTouch, CODING_BASICS_STYLES } from "@molis-ai/molis-work-design-system";
import { section, specimen, type CatalogSay, mark } from "./catalog-parts.js";

// The board's parts for the unified input (specs/unified-input-voice/implementation-plan.md §3.6, UIC-04): the multi-row
// composer shell `mw-composer`, the menu item's description line `mw-menu__desc` and the microphone `mic` with
// what a dictation shows (120-2). Like the patterns in
// catalog-patterns.ts they were on the board first; since K2 the shell's rules are served in the workbench sheet (`COMPOSER_STYLES`
// in composer-styles.ts, with the `mw-upload`, `mw-tag` and `mw-btn-group` rules it is built from) and the board reads the same
// constant. The shell holds only existing controls; it adds the box, its rows and its states. Its markup is the SDK's
// `renderComposer()` (K0c), the same first screen a plugin draws, and its menus are K2's own builders (composer-parts.ts), so the
// board, the SDK and the client cannot drift (UIC-13).

export type Say = CatalogSay;

/** The board's own layout for the three sections; the shell's look is `COMPOSER_STYLES` (composer-styles.ts), served to pages. */
export const COMPOSER_BOARD_STYLES = `
  .mw-catalog :is([data-primitive="composer"], [data-primitive="mic"]) .mw-catalog__specimens { grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr)); align-items: start; }
  /* The specimen whose ▾ menu is open keeps room above itself for it (the menu hangs from the whole composer), so it stays in its cell. */
  .mw-catalog [data-catalog-menu-room] { margin-top: var(--catalog-menu-room, 240px); }
  .mw-catalog [data-catalog-focus] .mw-composer__box { box-shadow: 0 0 0 1px var(--line-strong), var(--lift-1); }
  .mw-catalog [data-catalog-narrow] { width: 100%; max-width: 360px; }
  .mw-catalog [data-primitive="menu-desc"] .mw-menu { position: static; display: grid; width: min(340px, 100%); }
  .mw-catalog [data-primitive="menu-desc"] .mw-catalog__specimens { grid-template-columns: repeat(auto-fill, minmax(min(100%, 340px), 1fr)); align-items: start; }
  .mw-catalog-mic { display: grid; justify-items: center; align-content: center; gap: 8px; min-width: 72px; min-height: 80px; padding: 12px; border-radius: var(--r-card, 12px); background: var(--surface-soft); color: var(--ink); }
  .mw-catalog-mic > svg { width: var(--mic-size); height: var(--mic-size); }
  .mw-catalog-mic > span { color: var(--muted); font-size: 12px; font-weight: 400; font-variant-numeric: tabular-nums; }
  /* At rest where height is scarce (user 11-08): the page sheet's one row, shown here under the board's own mark at a phone's
     width, with a finger's targets and with a mouse's (a short window). */
  .mw-catalog [data-catalog-compact] { display: grid; gap: 8px; width: 100%; max-width: 390px; }
  .mw-catalog [data-catalog-compact] > .mw-catalog__note { margin: 0; color: var(--muted); font-size: 12px; }${composerRestRules(".mw-catalog [data-catalog-compact] .mw-composer[data-rest]")}${composerRestTouch('.mw-catalog [data-catalog-compact="touch"] .mw-composer[data-rest]')}
  .mw-catalog [data-catalog-compact="touch"] .mw-composer__foot :is(.mw-btn--icon, .mw-btn--icon-only) { width: 44px; min-width: 44px; min-height: 44px; }
`;

const ghostIcon = (label: string, name: Parameters<typeof icon>[0], attrs: Record<string, string | boolean> = {}) =>
  renderButton({ label, variant: "ghost", size: "icon", icon: name, iconOnly: true, attrs: { title: label, ...attrs } });

/**
 * The ▾ menu as K2's client draws it (`renderComposerDeliveryMenu`): the three ways a message reaches a running AI (GLOSSARY: 补充,
 * 打断并改向, 下一轮再做), each with what choosing it does. `interruptRefused` is why the receiver cannot take an interruption: the item
 * stays, cannot be chosen and says why. The board draws it three times, so each copy names its items (`<scope>-delivery-<mode>`).
 */
function deliveryMenu(say: Say, add: string, scope: string, interruptRefused?: string): string {
  const yes = { available: true } as const;
  return renderComposerDeliveryMenu(scope, composerLabelsIn(say, say("workbench.common.assistant"), add), { "next-boundary": yes, interrupt: interruptRefused ? { available: false, reason: interruptRefused } : yes, "after-run": yes }, true);
}

/** Every text is already in the page's language. */
interface ShellOptions {
  readonly state?: "sending" | "running" | "failed" | "unknown" | "disabled";
  readonly text?: string;
  readonly placeholder?: string;
  readonly to?: string;
  readonly restored?: boolean;
  readonly files?: string;
  readonly status?: MwComposerStatus;
  readonly focus?: boolean;
  /** The page's line above the box (`notice`), as the client draws it. */
  readonly notice?: { text: string; tone: "readonly" | "info"; icon?: string; action?: { label: string } | null; also?: { label: string } | null };
  /** The board opens this one's ▾ menu; keep room above it so the menu stays inside the specimen. */
  readonly menuRoom?: boolean;
}

/**
 * The words of the shell, in the board's language. `add` is the running send's name (补充, English Add), read by its stable key
 * (`common.conversation.input.next-boundary`) where the board has the platform's words: by its Chinese alone it would meet the receipts'
 * 补充 (an input's kind, English Supplement).
 */
export const composerLabelsIn = (say: Say, to: string, add: string): MwComposerAiLabels => ({
  input: say("workbench.catalog-composer.message-to-who", { who: to }), send: say("workbench.assistant-dock.send"), sendTitle: say("common.conversation.input.send-title"), add: say("workbench.catalog-composer.add-files-and-materials"), more: say("workbench.context-toolbar.more"),
  files: say("workbench.catalog-composer.files-and-images"), filesHint: say("workbench.catalog-composer.pick-from-this-computer-or-drag-them"), dropRefused: say("common.conversation.input.drop-refused"), commands: say("workbench.pane.command"),
  searching: say("common.conversation.input.searching"), nothing: say("workbench.agent-question-card.no-matches"), unavailable: say("common.conversation.input.not-now", { name: "{name}" }), reading: say("workbench.assistant-context-strip.reading"), remove: say("common.conversation.input.remove", { name: "{name}" }), retryFile: say("common.conversation.input.retry-file", { name: "{name}" }),
  blocked: say("common.conversation.input.blocked"), restored: say("common.conversation.input.restored", { time: "{time}" }), clear: say("common.conversation.input.clear"), unsaved: say("workbench.catalog-composer.the-draft-could-not-be-saved-on-this"),
  notice: say("common.conversation.input.notice"), sending: say("common.conversation.input.sending"), sendingText: say("common.conversation.input.sending-text"),
  failed: say("common.conversation.input.failed"), retry: say("common.control.retry"), unknown: say("workbench.catalog-composer.pending-confirmation"), unknownText: say("common.conversation.input.unknown-text"), check: say("common.conversation.input.check"),
  notSent: say("common.conversation.input.not-sent"),
  to: say("common.conversation.input.to"), stop: say("workbench.attention.stop"), stopTitle: say("common.conversation.input.stop-title"), delivery: say("common.conversation.input.delivery"), deliveryGroup: say("common.conversation.input.delivery-group"),
  modes: {
    "next-boundary": { name: add, title: say("common.conversation.input.next-boundary-title"), description: say("common.conversation.input.next-boundary-hint") },
    interrupt: { name: say("common.conversation.input.interrupt"), title: say("common.conversation.input.interrupt"), description: say("common.conversation.input.interrupt-hint") },
    "after-run": { name: say("common.conversation.input.after-run"), title: say("common.conversation.input.after-run-title"), description: say("common.conversation.input.after-run-hint") },
  },
  unsupported: say("workbench.catalog-composer.this-receiver-does-not-take-this-kind-of"),
  queued: say("workbench.catalog-composer.this-turn-had-just-ended-it-waits-for"), replayed: say("common.conversation.input.replayed"),
});

/**
 * One composer as a page draws it: the SDK's first screen (`renderComposer`, the same function plugins call), with what K2's
 * client puts in as it happens (the attachment strip and the restored-draft line at the top of the box, the ▾ menu's items).
 */
function shell(say: Say, add: string, options: ShellOptions): string {
  const { state } = options;
  const to = options.to ?? say("workbench.common.assistant");
  const drawn = renderComposer({
    kind: "ai", labels: composerLabelsIn(say, to, add),
    receiver: { label: to, ...(options.to ? { resetLabel: say("workbench.catalog-composer.send-to-the-assistant-instead") } : {}) },
    placeholder: options.placeholder ?? say("workbench.catalog-composer.ask-the-assistant"),
    ...(options.text ? { text: options.text } : {}),
    ...(state === "disabled" && options.status ? { disabled: { caption: options.status.caption, reason: options.status.text } } : {}),
    ...(state && state !== "disabled" ? { state } : {}),
    ...(state !== "disabled" && options.status ? { status: options.status } : {}),
    attrs: { "data-catalog-focus": options.focus, "data-catalog-menu-room": options.menuRoom },
  });
  const restored = options.restored
    ? `<p class="mw-field__hint mw-composer__restore">${escapeHtml(say("workbench.catalog-composer.restored-your-unsent-draft-11-02-am"))} · ${renderButton({ label: say("common.conversation.input.clear"), variant: "link" })}</p>` : "";
  const menu = deliveryMenu(say, add, "catalog-composer-running");
  const notice = options.notice;
  return drawn
    .replace('data-slot="composer"', (slot) => notice ? `${slot} data-notice="${notice.tone}"` : slot)
    .replace('<div class="mw-composer__box">', (box) => `${notice ? renderComposerNotice("catalog-notice-" + notice.tone + (notice.action ? "-action" : ""), notice) : ""}${box}${options.files ?? ""}${restored}`)
    // The ▾'s menu, not ＋'s (both are empty in the first screen).
    .replace(/(data-compose-menu-toggle[^>]*>(?:(?!<\/button>)[\s\S])*<\/button>)<div class="mw-compose__menu" data-compose-menu hidden><\/div>/, (_, toggle: string) => `${toggle}<div class="mw-compose__menu" data-compose-menu hidden>${menu}</div>`);
}

/** The line above the box (batch12-design §2.3): read-only with its way out, a plain line, read-only with none, a narrow box, at rest. */
function notices(say: Say, add: string): string {
  const readonly = { text: say("workbench.catalog-composer.notice-readonly-text"), tone: "readonly" as const, action: { label: say("workbench.catalog-composer.notice-switch") } };
  const info = { text: say("workbench.catalog-composer.notice-info-text"), tone: "info" as const, icon: "info" };
  return [
    specimen(escapeHtml(say("workbench.catalog-composer.notice-readonly")), shell(say, add, { notice: readonly, text: say("workbench.catalog-composer.notice-readonly-words") })),
    specimen(escapeHtml(say("workbench.catalog-composer.notice-info")), shell(say, add, { notice: info })),
    specimen(escapeHtml(say("workbench.catalog-composer.notice-two")), `<div data-catalog-narrow>${shell(say, add, { notice: { text: say("workbench.catalog-composer.notice-two-text"), tone: "info", icon: "eye-off", action: { label: say("workbench.catalog-composer.notice-two-action") }, also: { label: say("workbench.catalog-composer.notice-two-also") } } })}</div>`),
    specimen(escapeHtml(say("workbench.catalog-composer.notice-readonly-alone")), shell(say, add, { notice: { ...readonly, action: null }, focus: true })),
    specimen(escapeHtml(say("workbench.catalog-composer.notice-narrow")), `<div data-catalog-narrow>${shell(say, add, { notice: readonly })}</div>`),
    specimen(escapeHtml(say("workbench.catalog-composer.notice-rest")), `<div data-catalog-compact="touch">${shell(say, add, { notice: readonly })}</div>`),
  ].join("\n    ");
}

/** The attachment strip is the board's upload rows: one being read, one read, one refused with its reason. */
function files(say: Say): string {
  const row = (mark: Parameters<typeof icon>[0], name: string, body: string) =>
    `<li class="mw-upload"><span class="mw-mark">${icon(mark)}</span><span>${escapeHtml(name)}${body}</span>${ghostIcon(say("common.conversation.input.remove", { name }), "x")}</li>`;
  const interview = say("workbench.catalog-board.ds.composer-file-interview");
  const sketch = say("workbench.catalog-board.ds.composer-file-sketch");
  const report = say("workbench.catalog-board.ds.composer-file-report");
  return `<ul class="mw-uploads mw-composer__files">${
    row("note", interview, renderProgress({ value: 60, label: say("workbench.catalog-composer.reading-name", { name: interview }) }))
    + row("image", sketch, "<small>820 KB</small>")
    + row("file", report, `<small class="is-failed">${escapeHtml(say("workbench.catalog-composer.too-large-2-1-gb-cannot-attach"))}</small>`)
  }</ul>`;
}

export function composerSection(say: Say, add = say("common.conversation.input.next-boundary")): string {
  const folder = say("workbench.catalog-composer.folder");
  const scope = say("workbench.composer.folder-turn", { access: say("workbench.project-directories-section.read-only") });
  const task = say("workbench.catalog-composer.add-the-tests-for-step-3");
  // A request well past the field's cap (about twice its 240px in either language), so the box plainly scrolls inside.
  const long = [
    say("workbench.catalog-composer.add-the-tests-for-step-3-the-sign"),
    say("workbench.catalog-composer.also-check-whether-coding-s-session-draft-comes"),
    say("workbench.catalog-composer.check-again-that-the-button-really-locks-while"),
    say("workbench.catalog-composer.for-attachments-a-file-over-the-limit-says"),
    say("workbench.catalog-composer.check-narrow-screens-too-at-390-wide-the"),
    say("workbench.catalog-composer.while-a-chinese-input-method-is-choosing-a"),
    say("workbench.catalog-composer.switch-to-another-session-and-back-and-the"),
    say("workbench.catalog-composer.finally-list-the-files-this-turn-changed-largest"),
    say("workbench.catalog-composer.if-anything-along-the-way-needs-my-decision"),
  ].join("\n\n");
  return section("composer", say, `<p class="mw-catalog__hint">${escapeHtml(say("workbench.catalog-composer.the-home-bar-s-one-line-capsule-grown"))}</p><div class="mw-catalog__specimens">
    ${specimen(escapeHtml(say("workbench.catalog-composer.empty")), shell(say, add, {}))}
    ${specimen(escapeHtml(say("workbench.catalog-composer.at-rest-one-row-on-a-phone")), `<div data-catalog-compact="touch">${shell(say, add, {})}<p class="mw-catalog__note">${escapeHtml(say("workbench.catalog-composer.with-nothing-written-attached-or-reported-a-phone"))}</p></div>`)}
    ${specimen(escapeHtml(say("workbench.catalog-composer.at-rest-one-row-in-a-short-window")), `<div data-catalog-compact>${shell(say, add, {})}<p class="mw-catalog__note">${escapeHtml(say("workbench.catalog-composer.a-short-window-560px-tall-or-less-with"))}</p></div>`)}
    ${specimen(escapeHtml(say("workbench.catalog-composer.plain-editor-layer-only")), renderComposer({ kind: "plain", labels: { ...composerLabelsIn(say, say("workbench.common.assistant"), add), input: say("workbench.catalog-composer.comment") }, placeholder: say("workbench.catalog-composer.write-a-comment"), add: false }))}
    ${specimen(escapeHtml(say("workbench.catalog-composer.focus")), shell(say, add, { focus: true, text: task }))}
    ${specimen(escapeHtml(say("workbench.catalog-composer.draft-restored-line")), shell(say, add, { restored: true, text: say("workbench.catalog-composer.add-the-tests-for-step-3-then-look") }))}
    ${specimen(escapeHtml(scope), shell(say, add, { files: renderComposerFolderChip(folder, scope, say("common.conversation.input.remove", { name: folder })), text: say("workbench.catalog-composer.folder-task") }))}
    ${specimen(escapeHtml(say("workbench.catalog-composer.attachments-grown-to-the-cap-scrolls-inside")), shell(say, add, { to: say("workbench.catalog-composer.coding-sign-up-endpoint"), files: files(say), text: long }))}
    ${specimen(escapeHtml(say("workbench.catalog-composer.working-sending")), shell(say, add, { state: "sending", text: task, status: { caption: say("common.conversation.input.sending"), text: say("common.conversation.input.sending-text") } }))}
    ${specimen(escapeHtml(say("workbench.catalog-composer.working-running-delivery-menu")), shell(say, add, { state: "running", menuRoom: true, text: say("workbench.catalog-composer.attach-the-failure-screenshots-too") }))}
    ${specimen(escapeHtml(say("common.generated.failed")), shell(say, add, { state: "failed", text: task, status: { caption: say("common.generated.failed"), text: say("workbench.catalog-composer.not-sent-the-connection-was-reset-your"), action: say("common.control.retry") } }))}
    ${specimen(escapeHtml(say("workbench.catalog-composer.pending-confirmation")), shell(say, add, { state: "unknown", text: task, status: { caption: say("workbench.catalog-composer.pending-confirmation"), text: say("workbench.catalog-composer.could-not-confirm-it-arrived-checking-now-don"), action: say("workbench.settings-sync-history.details") } }))}
    ${notices(say, add)}
    ${specimen(escapeHtml(say("workbench.context-bar.unavailable")), shell(say, add, { state: "disabled", placeholder: say("workbench.catalog-composer.this-session-has-ended"), status: { caption: say("workbench.context-bar.unavailable"), text: say("workbench.catalog-composer.the-session-has-ended-and-takes-no") } }))}
  </div>`);
}

/**
 * Prompt commands in the `/` menu (Coding A2, docs/design/coding-daily-basics scheme A): grouped by where they are from, one that
 * cannot be read still listed and marked, and a group with none teaching how to add one. The chip a chosen command leaves in the box
 * is the board's command chip (`#coding-basics`).
 */
export function commandsSection(say: Say, add = say("common.conversation.input.next-boundary")): string {
  const labels = composerLabelsIn(say, "Coding", add);
  const groups = [{ label: say("workbench.catalog-composer.cmd-builtin") }, { label: say("workbench.catalog-composer.cmd-project"), empty: say("workbench.catalog-composer.cmd-project-empty") }, { label: say("workbench.catalog-composer.cmd-mine") }];
  const note = say("workbench.catalog-composer.cmd-note");
  const builtin = { slash: "init", label: say("workbench.catalog-composer.cmd-init"), group: groups[0]!.label };
  const project = [{ slash: say("workbench.catalog-composer.cmd-tests-slash"), label: say("workbench.catalog-composer.cmd-tests"), hint: say("workbench.catalog-composer.cmd-tests-hint"), group: groups[1]!.label },
    { slash: say("workbench.catalog-composer.cmd-release-slash"), label: say("workbench.catalog-composer.cmd-release"), hint: say("workbench.catalog-composer.cmd-unreadable-hint"), warning: say("workbench.catalog-composer.cmd-unreadable"), group: groups[1]!.label }];
  const mine = { slash: "review-ui", label: say("workbench.catalog-composer.cmd-review"), hint: say("workbench.catalog-composer.cmd-review-hint"), group: groups[2]!.label };
  // Each specimen numbers its rows from its own start, so the two menus on the board never share a described row's id.
  const menu = (list: readonly { slash: string; label: string; hint?: string; warning?: string; group: string }[], from = 0) => `<div class="mw-catalog__menu-room">${renderComposerCommands(labels, list.map((one, at) => ({ ...one, at: from + at })), { groups, note }, true)}</div>`;
  return section("commands", say, `<p class="mw-catalog__hint">${escapeHtml(say("workbench.catalog-composer.cmd-section-hint"))}</p><div class="mw-catalog__specimens">
    ${specimen(escapeHtml(say("workbench.catalog-composer.cmd-grouped")), menu([builtin, ...project, mine]))}
    ${specimen(escapeHtml(say("workbench.catalog-composer.cmd-none")), menu([builtin, mine], 10))}
  </div>`);
}

export function menuDescSection(say: Say, delivery = say("common.conversation.input.next-boundary")): string {
  const add = renderMenu({ items: renderMenuGroup({ items: renderMenuItem({ label: say("workbench.catalog-composer.project-materials"), iconName: "book", description: say("workbench.catalog-composer.pick-from-the-materials-this-project-already") })
    + renderMenuItem({ label: say("workbench.catalog-composer.files-and-images"), iconName: "paperclip", description: say("workbench.catalog-composer.pick-from-this-computer-or-drag-them") })
    + renderMenuItem({ label: say("workbench.catalog-composer.todo-to-dos"), iconName: "package", description: say("workbench.catalog-composer.no-to-dos-to-pick-none-created"), disabled: true }) }) });
  return section("menu-desc", say, `<p class="mw-catalog__hint">${escapeHtml(say("workbench.catalog-composer.a-quiet-line-under-a-menu-item"))}</p><div class="mw-catalog__specimens">
    ${specimen(escapeHtml(say("workbench.catalog-composer.with-shortcuts-delivery")), deliveryMenu(say, delivery, "catalog-menu-desc"))}
    ${specimen(escapeHtml(say("workbench.catalog-composer.cannot-be-chosen-with-the-reason")), deliveryMenu(say, delivery, "catalog-menu-desc-refused", say("workbench.catalog-composer.this-receiver-cannot-be-interrupted-it-always")))}
    ${specimen(escapeHtml(say("workbench.catalog-composer.without-shortcuts-add")), add)}
    ${specimen(escapeHtml(say("workbench.catalog-composer.long-description-without-punctuation-wraps-inside")), renderMenu({ items: renderMenuGroup({ items: renderMenuItem({ label: say("workbench.catalog-composer.join-the-previous-message"), iconName: "message", description: say("workbench.catalog-composer.appends-this-to-your-previous-unread-message") }) }) }))}
  </div>`);
}

/** The input while the person dictates, as composer-voice.ts places it: the row or the line above the words, the card over the microphone. */
function dictating(say: Say, view: VoiceView, text = ""): string {
  const card = view.kind === "card", row = view.kind === "recording" || view.kind === "preparing";
  const part = `<div class="mw-voice mw-voice--${card ? "card" : row ? "row" : "line"}">${card ? renderVoiceCard(view.card) : row ? renderVoiceRow(view) : renderVoiceLine(view)}</div>`;
  const input = shell(say, "", { ...(text ? { text } : {}), ...(card ? { menuRoom: true } : {}) });
  if (card) return input.replace(/<\/div>$/, `${part}</div>`);
  return input.replace('<div class="mw-composer__box">', row ? '<div class="mw-composer__box" data-dictating>' : '<div class="mw-composer__box">').replace('<div class="mw-composer__text">', `${part}<div class="mw-composer__text">`);
}

export function micSection(say: Say): string {
  const glyph = (size: 16 | 20) => `<span class="mw-catalog-mic" style="--mic-size: ${size}px">${icon("mic")}<span>${size}px</span></span>`;
  const device = { kind: "device" } as const, service = { provider_id: "studio", model_id: "whisper", title: "Studio · whisper", origin: "https://voice.example.org" };
  const remote = { kind: "service", title: service.title, host: "voice.example.org" } as const;
  const levels = [0.1, 0.35, 0.7, 0.95, 0.6, 0.4, 0.8, 1, 0.7, 0.3, 0.15, 0.4, 0.75, 0.9, 0.55, 0.3, 0.5, 0.2];
  const words = say("workbench.catalog-composer.voice-words"), draft = say("workbench.catalog-composer.voice-draft");
  const state = (key: string, view: VoiceView, text?: string) => specimen(escapeHtml(key), dictating(say, view, text));
  const card = (key: string, one: VoiceCard) => state(key, { kind: "card", card: one });
  return section("mic", say, `<p class="mw-catalog__hint">${escapeHtml(say("workbench.catalog-composer.voice-hint"))}</p><div class="mw-catalog__specimens">
    ${specimen(escapeHtml(say("workbench.catalog-composer.two-sizes")), glyph(16) + glyph(20))}
    ${specimen(escapeHtml(say("workbench.catalog-composer.in-a-button-normal-and-unavailable")), ghostIcon(say("workbench.catalog-composer.voice-input"), "mic") + ghostIcon(say("workbench.catalog-composer.voice-input"), "mic", { disabled: true }) + renderButton({ label: say("workbench.catalog-composer.voice-input"), variant: "secondary", icon: "mic" }))}
    ${state(say("workbench.catalog-composer.voice-recording"), { kind: "recording", route: device, seconds: 12, levels })}
    ${state(say("workbench.catalog-composer.voice-ending"), { kind: "recording", route: remote, seconds: 6480, levels, seconds_left: 42 })}
    ${state(say("workbench.catalog-composer.voice-transcribing"), { kind: "transcribing" }, draft)}
    ${state(say("workbench.catalog-composer.voice-failed"), { kind: "failed", message: say("workbench.catalog-composer.voice-failed-words"), retry: true }, draft)}
    ${state(say("workbench.catalog-composer.voice-ready"), { kind: "ready", text: words }, draft)}
    ${card(say("workbench.catalog-composer.voice-first"), { kind: "first", route: device, services: 1 })}
    ${card(say("workbench.catalog-composer.voice-service"), { kind: "service", service, device: true })}
    ${card(say("workbench.catalog-composer.voice-denied"), { kind: "denied" })}
    ${card(say("workbench.catalog-composer.voice-older"), { kind: "unavailable", problem: "service_required", services: 0, device: false })}
  </div>`);
}

// The board's opening chapter: the design language the rest of the board is built from. What every screen answers, which colours
// may meet and what each one means, where each zone of the workbench stands, and (in the motion section) which change gets
// which motion. The specimens are made of the same tokens and controls as the product, so a change to a token shows here first.

/** 设计语言：每一屏回答什么，五条搭配规则。 */
export function languageSection(say: Say): string {
  const cards = [
    ["01", say("workbench.catalog.language.where-am-i"), say("workbench.catalog.language.where-am-i-body")],
    ["02", say("workbench.catalog.language.how-things-stand"), say("workbench.catalog.language.how-things-stand-body")],
    ["03", say("workbench.catalog.language.what-next"), say("workbench.catalog.language.what-next-body")],
  ].map(([no, title, body]) => `<article class="mw-lang-card"><small>${no}</small><strong>${title}</strong><p>${body}</p></article>`).join("");
  const list = [
    [say("workbench.catalog.language.rule-cool-is-the-system-warm-is-you"), say("workbench.catalog.language.rule-cool-is-the-system-warm-is-you-body")],
    [say("workbench.catalog.language.rule-one-ink-blue-per-screen"), say("workbench.catalog.language.rule-one-ink-blue-per-screen-body")],
    [say("workbench.catalog.language.rule-depth-by-lightness-not-lines"), say("workbench.catalog.language.rule-depth-by-lightness-not-lines-body")],
    [say("workbench.catalog.language.rule-motion-only-explains-change"), say("workbench.catalog.language.rule-motion-only-explains-change-body")],
    [say("workbench.catalog.language.rule-normal-things-get-one-line"), say("workbench.catalog.language.rule-normal-things-get-one-line-body")],
  ].map(([title, body]) => `<li><strong>${title}</strong><span>${body}</span></li>`).join("");
  return section("language", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog.language.every-screen-answers-three-questions"), `<div class="mw-lang-three">${cards}</div>`)}
    ${specimen(say("workbench.catalog.language.five-pairing-rules"), `<ol class="mw-lang-rules">${list}</ol>`)}
  </div>`);
}

type Tone = "idle" | "progress" | "attention" | "hold" | "blocked" | "done";
const row = (tone: Tone, glyph: PluginIconName, state: string, title: string, note: string, action = "", attrs = "") =>
  `<div class="mw-lang-row"${attrs}>${renderStatusMark({ label: state, tone, icon: glyph })}<strong>${title}</strong><span>${note}</span>${action}</div>`;

const ownerHues = [["blue", "target"], ["indigo", "inbox"], ["purple", "rss"], ["slate", "library"], ["steel", "file"]] as const;

/** 色彩搭配：角色放在一起看、颜色的温度、字在面上的实测对比度、插件身份色。 */
export function pairingSection(say: Say): string {
  const stage = `<div class="mw-lang-stage">
    <div class="mw-lang-sheet">
      <header><small>${say("workbench.catalog.language.project-home")}</small><h3>FlyLeaf-V0.1</h3></header>
      <div class="mw-lang-list">
        ${row("attention", "status-needs-you", say("workbench.catalog.language.state-needs-your-review"), say("workbench.catalog.language.first-release-scope"), say("workbench.catalog.language.yesterday-2214-pages"), renderButton({ label: say("workbench.catalog.language.review"), variant: "primary", size: "sm" }))}
        ${row("progress", "status-progress", say("workbench.catalog.language.state-in-progress"), say("workbench.catalog.language.polish-the-first-run"), say("workbench.catalog.language.assistant-step-2-of-4"), renderButton({ label: say("workbench.catalog.language.view-progress"), variant: "secondary", size: "sm" }))}
        ${row("hold", "status-waiting", say("workbench.catalog.language.state-waiting-on-someone"), say("workbench.catalog.language.confirm-the-first-beta-list"), say("workbench.catalog.language.sent-to-lin"))}
        ${row("blocked", "status-blocked", say("workbench.catalog.language.state-could-not-read"), say("workbench.catalog.language.import-user-interviews"), say("workbench.catalog.language.local-service-not-responding"), renderButton({ label: say("workbench.catalog.language.try-again"), variant: "secondary", size: "sm" }))}
        ${row("done", "status-done", say("workbench.catalog.language.state-done"), say("workbench.catalog.language.finish-reading-page-prototype"), say("workbench.catalog.language.september-29"))}
      </div>
      <p class="mw-lang-note">${say("workbench.catalog.language.notes-are-grey")}<a href="#pairing">${say("workbench.catalog.language.links-are-mist-blue")}</a>${say("workbench.catalog.language.keyboard-focus-is-a-2px-mist-blue-ring")}<input class="mw-input" value="${say("workbench.catalog.language.tab-to-see-focus")}" aria-label="${say("workbench.catalog.language.focus-example")}"></p>
    </div>
    <aside class="mw-lang-soft"><small>${say("workbench.catalog.language.inner-block")}</small><span class="mw-lang-wash">${say("workbench.catalog.language.wash")}</span><span class="mw-lang-wash">${say("workbench.catalog.language.wash")}</span></aside>
  </div>`;
  const table = [
    ["--action", say("workbench.catalog.language.ink-blue"), say("workbench.catalog.language.what-you-do"), say("workbench.catalog.language.use-primary-action-selected-option-tooltip"), say("workbench.catalog.language.never-a-status-a-link-decoration")],
    ["--accent", say("workbench.catalog.language.mist-blue"), say("workbench.catalog.language.where-you-are-what-is-happening"), say("workbench.catalog.language.use-focus-links-progress-unread"), say("workbench.catalog.language.never-filling-a-button")],
    ["--tone-progress", say("workbench.category-color.blue"), say("workbench.catalog.language.state-in-progress"), say("workbench.catalog.language.use-active-work"), say("workbench.catalog.language.use-waiting-for-your-decision-review-answer")],
    ["--tone-attention", say("workbench.catalog.language.amber"), say("workbench.catalog.language.your-turn"), say("workbench.catalog.language.use-waiting-for-your-decision-review-answer"), say("workbench.catalog.language.never-plugin-identity-decoration-notice")],
    ["--tone-hold", say("workbench.catalog.language.cyan"), say("workbench.catalog.language.someone-elses-turn"), say("workbench.catalog.language.use-handed-over-waiting-for-a-reply"), say("workbench.catalog.language.never-work-in-progress")],
    ["--tone-blocked", say("workbench.catalog.language.red"), say("workbench.catalog.language.it-cannot-go-on"), say("workbench.catalog.language.use-blocked-failed-destructive"), say("workbench.catalog.language.never-unread-emphasis")],
    ["--tone-done", say("workbench.catalog.language.green"), say("workbench.catalog.language.settled"), say("workbench.catalog.language.use-completed-connected-saved"), say("workbench.catalog.language.never-a-primary-action")],
    ["--tone-idle", say("workbench.catalog.language.grey"), say("workbench.catalog.language.at-rest"), say("workbench.catalog.language.use-ready-archived-normal"), say("workbench.catalog.language.never-anything-to-notice")],
  ].map(([token, name, meaning, use, never]) =>
    `<tr><td><i class="mw-lang-dot" style="background:var(${token})"></i>${name}<code>${token}</code></td><td>${meaning}</td><td>${use}</td><td>${never}</td></tr>`).join("");
  const surfaces = [["--page", say("workbench.catalog.language.surface-desk")], ["--paper", say("workbench.catalog.language.surface-surface")], ["--surface-soft", say("workbench.catalog.language.surface-soft")], ["--rail", say("workbench.catalog.language.surface-wash")]] as const;
  const inks = [
    ["--ink", say("workbench.catalog.language.ink-body")], ["--ink-soft", say("workbench.catalog.language.ink-secondary")], ["--muted", say("workbench.catalog.language.ink-caption")], ["--faint", say("workbench.catalog.language.ink-hint")],
    ["--accent-strong", say("workbench.catalog.language.ink-link")], ["--tone-progress", say("workbench.catalog.language.state-in-progress")],
    ["--tone-hold", say("workbench.catalog.language.state-waiting-on-someone")], ["--tone-attention", say("workbench.catalog.language.ink-your-turn")], ["--tone-blocked", say("workbench.catalog.language.ink-blocked")], ["--tone-done", say("workbench.catalog.language.ink-done")],
  ] as const;
  const sample = say("workbench.catalog.language.text-sample-aa");
  const matrix = inks.map(([ink, label]) => `<tr><th scope="row">${label}</th>${surfaces.map(([surface]) =>
    `<td style="background:var(${surface});color:var(${ink})" data-lang-contrast><span>${sample}</span><small data-lang-low-label="${say("workbench.catalog.language.contrast-low")}"></small></td>`).join("")}</tr>`).join("");
  const tiles = ownerHues.map(([hue, glyph]) =>
    `<span class="mw-lang-tile" style="--h:var(--hue-${hue});--s:var(--hue-${hue}-soft)"><i>${icon(glyph)}</i><span>${hue}</span></span>`).join("");
  return section("pairing", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog.language.roles-together-one-ink-blue-per-screen"), stage)}
    ${specimen(say("workbench.catalog.language.colour-temperature"), `<div class="mw-lang-scroll"><table class="mw-table mw-lang-table"><thead><tr><th>${say("workbench.catalog.language.colour")}</th><th>${say("workbench.catalog.language.meaning")}</th><th>${say("workbench.catalog.language.use-for")}</th><th>${say("workbench.catalog.language.never-for")}</th></tr></thead><tbody>${table}</tbody></table></div>`)}
    ${specimen(say("workbench.catalog.language.text-on-surfaces"), `<div class="mw-lang-scroll"><table class="mw-lang-matrix"><thead><tr><th></th>${surfaces.map(([, name]) => `<th scope="col">${name}</th>`).join("")}</tr></thead><tbody>${matrix}</tbody></table></div>`)}
    ${specimen(say("workbench.catalog.language.plugin-identity-colours"), `<div class="mw-lang-tiles">${tiles}</div>`)}
  </div>`);
}

/** 布局分区：桌面上每个区回答哪个问题，用哪一层面、哪一种动效。 */
export function zonesSection(say: Say): string {
  const diagram = `<div class="mw-lang-zones" aria-hidden="true">
    <div class="mw-lang-zones__title"><i></i><i></i><b>${say("workbench.catalog.language.zones-diagram-title")}</b><span>Notebook</span><span>${say("workbench.catalog.language.todo")}</span><em>${say("workbench.catalog.language.zones-diagram-titlebar")}</em></div>
    <div class="mw-lang-zones__sheet"><em>${say("workbench.catalog.language.zones-diagram-work-surface")}</em><u></u><u></u><u></u><u></u></div>
    <div class="mw-lang-zones__side"><em>${say("workbench.catalog.language.zones-diagram-right-side")}</em><u></u><u></u></div>
    <div class="mw-lang-zones__line"><span class="is-done"></span><span class="is-done"></span><span class="is-you"></span><b>${say("workbench.catalog.language.zones-diagram-composer")}</b><span></span><span></span><em>${say("workbench.catalog.language.zones-diagram-bottom-bar")}</em></div>
  </div>`;
  const table = [
    [say("workbench.catalog.language.zone-titlebar"), say("workbench.catalog.language.where-am-i"), say("workbench.catalog.language.surface-desk-no-lift"), say("workbench.catalog.language.motion-tab-moves-250ms")],
    [say("workbench.catalog.language.zone-work-surface"), say("workbench.catalog.language.how-things-stand"), say("workbench.catalog.language.surface-paper-sheet-shadow"), say("workbench.catalog.language.motion-content-arrives-420ms")],
    [say("workbench.catalog.language.zone-right-side"), say("workbench.catalog.language.reference-at-hand"), say("workbench.catalog.language.surface-paper-level-with-sheet"), say("workbench.catalog.language.motion-edge-sheet-slides-420ms")],
    [say("workbench.catalog.language.zone-bottom-bar"), say("workbench.catalog.language.what-next"), say("workbench.catalog.language.surface-lifted-from-desk"), say("workbench.catalog.language.motion-menus-rise-amber-ring")],
    [say("workbench.catalog.language.zone-floating-layer"), say("workbench.catalog.language.one-temporary-thing"), say("workbench.catalog.language.surface-popover-lift-3"), say("workbench.catalog.language.motion-grows-from-control")],
  ].map(([zone, answers, surface, motion]) => `<tr><td><strong>${zone}</strong></td><td>${answers}</td><td>${surface}</td><td>${motion}</td></tr>`).join("");
  return section("zones", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog.language.four-zones-on-the-desk"), diagram)}
    ${specimen(say("workbench.catalog.language.which-surface-and-motion-per-zone"), `<div class="mw-lang-scroll"><table class="mw-table mw-lang-table"><thead><tr><th>${say("workbench.catalog.language.zone")}</th><th>${say("workbench.catalog.language.answers")}</th><th>${say("workbench.catalog.language.surface-and-lift")}</th><th>${say("workbench.catalog.language.motion")}</th></tr></thead><tbody>${table}</tbody></table></div>
      <p class="mw-catalog__hint">${say("workbench.catalog.language.bottom-bar-work-line-note")}</p>`)}
  </div>`);
}

/** 动效语法：哪一种变化用哪一种动效，以及三种新动效的可点标本。接在「动效标本」一节的开头。 */
export function motionGrammarSpecimens(say: Say): string {
  const table = [
    [say("workbench.catalog.language.something-appears"), say("workbench.catalog.language.rises-7px-while-fading-in"), say("workbench.catalog.language.clock-420ms-quint"), "craft-rise"],
    [say("workbench.catalog.language.shown-again"), say("workbench.catalog.language.fades-in"), say("workbench.catalog.language.clock-130ms-quint"), "craft-fade-in"],
    [say("workbench.catalog.language.same-object-somewhere-else"), say("workbench.catalog.language.object-travels-rest-cross-fades"), say("workbench.catalog.language.clock-420ms-quint"), "molisCraft.carry"],
    [say("workbench.catalog.language.went-elsewhere"), say("workbench.catalog.language.lifts-arcs-gathers-caught"), say("workbench.catalog.language.clock-420ms-quint"), "molisCraft.transfer"],
    [say("workbench.catalog.language.forward-back"), say("workbench.catalog.language.slides-16px-from-origin"), say("workbench.catalog.language.clock-420ms-quint"), "molisCraft.turn"],
    [say("workbench.catalog.language.a-new-row"), say("workbench.catalog.language.one-mist-blue-wash"), say("workbench.catalog.language.clock-640ms-quint"), "molisCraft.land"],
    [say("workbench.catalog.language.it-becomes-your-turn"), say("workbench.catalog.language.one-amber-ring-once"), say("workbench.catalog.language.clock-640ms-quint"), "molisCraft.ask"],
    [say("workbench.catalog.language.completed"), say("workbench.catalog.language.mark-lands-one-celebration"), say("workbench.catalog.language.clock-640ms-spring"), "molisCraft.celebrate"],
    [say("workbench.catalog.language.pressed"), say("workbench.catalog.language.gives-to-97-and-comes-back"), say("workbench.catalog.language.clock-130ms-quint"), "mw-btn"],
    [say("workbench.catalog.language.menu-or-floating-layer"), say("workbench.catalog.language.grows-from-control-closes-back"), say("workbench.catalog.language.clock-in-250ms-out-130ms"), "craft-drop"],
  ].map(([change, motion, clock, name]) => `<tr><td><strong>${change}</strong></td><td>${motion}</td><td>${clock}</td><td><code>${name}</code></td></tr>`).join("");
  const demo = (id: string, label: string) => renderButton({ label, variant: "secondary", size: "sm", attrs: { "data-lang-demo": id } });
  const titles = [say("workbench.catalog.language.first-run-goal-collaboration"), say("workbench.catalog.language.one-coherent-experience"), say("workbench.catalog.language.focus-friendly-feed")];
  return `
      ${specimen(say("workbench.catalog.language.motion-grammar"), `<div class="mw-lang-scroll"><table class="mw-table mw-lang-table"><thead><tr><th>${say("workbench.catalog.language.change")}</th><th>${say("workbench.catalog.language.motion")}</th><th>${say("workbench.catalog.language.duration-and-curve")}</th><th>${say("workbench.catalog.language.name")}</th></tr></thead><tbody>${table}</tbody></table></div>`)}
      ${specimen(say("workbench.catalog.language.same-object-somewhere-else-420ms"), `<div class="mw-lang-carry" data-lang-carry>
        <ul>${titles.map(title => `<li><button type="button" data-lang-carry-open>${title}</button></li>`).join("")}</ul>
        <article hidden>${renderButton({ label: say("workbench.catalog.language.back-to-list"), variant: "ghost", size: "sm", icon: "back", attrs: { "data-lang-carry-back": "" } })}<h3 data-lang-carry-title></h3><p>${say("workbench.catalog.language.carry-explanation")}</p></article>
      </div>`)}
      ${specimen(say("workbench.catalog.language.forward-back-420ms"), `<div class="mw-motion-stack"><div class="mw-craft-row">${demo("back", say("workbench.catalog.language.back"))}${demo("forward", say("workbench.catalog.language.forward"))}</div><div class="mw-lang-page" data-lang-page><span data-page-prefix>${say("workbench.catalog.language.page-prefix")}</span><span data-page-number>1</span><span data-page-suffix>${say("workbench.catalog.language.page-suffix")}</span></div></div>`)}
      ${specimen(say("workbench.catalog.language.your-turn-640ms-once"), `<div class="mw-motion-stack"><div class="mw-craft-row">${demo("ask", say("workbench.catalog.language.assistant-finished-a-step"))}</div>
        <div class="mw-lang-list mw-lang-list--edge"><div class="mw-lang-row" data-lang-ask>
          <span data-lang-ask-state="progress">${renderStatusMark({ label: say("workbench.catalog.language.state-in-progress"), tone: "progress", icon: "status-progress" })}</span>
          <span data-lang-ask-state="attention" hidden>${renderStatusMark({ label: say("workbench.catalog.language.state-needs-your-review"), tone: "attention", icon: "status-needs-you" })}</span>
          <strong>${say("workbench.catalog.language.first-release-scope")}</strong><span>${say("workbench.catalog.language.ask-note")}</span></div></div></div>`)}`;
}

export const LANGUAGE_BOARD_STYLES = `
  .mw-lang-three { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr)); gap: 12px; inline-size: 100%; }
  .mw-lang-card { display: grid; gap: 4px; align-content: start; padding: 16px; border-radius: var(--r-card); background: var(--surface-soft); }
  .mw-lang-card small { color: var(--accent-strong); font-size: 11px; font-variant-numeric: tabular-nums; }
  .mw-lang-card strong { font-size: 17px; font-weight: var(--weight-title, 600); }
  .mw-lang-card p { margin: 4px 0 0; color: var(--ink-soft); line-height: 1.6; }
  .mw-lang-rules { display: grid; gap: 0; inline-size: 100%; margin: 0; padding: 0; list-style: none; counter-reset: rule; border-radius: var(--r-card); box-shadow: 0 0 0 1px var(--line); }
  .mw-lang-rules li { display: grid; grid-template-columns: 2rem minmax(9rem, 14rem) minmax(0, 1fr); gap: 12px; align-items: baseline; padding: 12px 16px; counter-increment: rule; }
  .mw-lang-rules li + li { border-block-start: 1px solid var(--line); }
  .mw-lang-rules li::before { content: counter(rule); color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
  .mw-lang-rules span { color: var(--ink-soft); line-height: 1.6; }
  .mw-lang-stage { display: grid; grid-template-columns: minmax(0, 1fr) 9rem; gap: 12px; inline-size: 100%; padding: 16px; border-radius: var(--r-dialog); background: var(--page); }
  .mw-lang-sheet { display: grid; gap: 12px; min-inline-size: 0; padding: 20px; border-radius: var(--r-sheet); background: var(--paper); box-shadow: var(--sheet-shadow, var(--surface-shadow)); }
  .mw-lang-sheet header { display: grid; gap: 2px; }
  .mw-lang-sheet header small, .mw-lang-soft small { color: var(--muted); font-size: 12px; }
  .mw-lang-sheet h3 { margin: 0; font-size: 20px; line-height: 1.3; }
  .mw-lang-list { border-radius: var(--r-card); box-shadow: 0 0 0 1px var(--line); }
  .mw-lang-list--edge { inline-size: 100%; }
  .mw-lang-row { display: grid; grid-template-columns: 7.5rem minmax(0, 1fr) auto; grid-template-areas: "state title action" "state note action"; align-items: center; gap: 0 12px; min-block-size: 52px; padding: 8px 12px; border-radius: inherit; }
  .mw-lang-row + .mw-lang-row { border-block-start: 1px solid var(--line); border-radius: 0; }
  .mw-lang-row > :is(.mw-status, [data-lang-ask-state]) { grid-area: state; justify-self: start; }
  .mw-lang-row > strong { grid-area: title; min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-lang-row > span:not(.mw-status, [data-lang-ask-state]) { grid-area: note; color: var(--muted); font-size: 12px; }
  .mw-lang-row > .mw-btn { grid-area: action; }
  .mw-lang-note { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0; color: var(--muted); }
  .mw-lang-note a { color: var(--accent-strong); }
  .mw-lang-note .mw-input { inline-size: 11rem; }
  .mw-lang-soft { display: grid; align-content: start; gap: 8px; padding: 12px; border-radius: var(--r-sheet); background: var(--surface-soft); }
  .mw-lang-wash { padding: 6px 8px; border-radius: var(--r-control); background: var(--rail); color: var(--ink-soft); font-size: 12px; }
  .mw-catalog :is(#language, #pairing, #zones) .mw-catalog__specimen { margin: 0; }
  .mw-lang-scroll { inline-size: 100%; min-inline-size: 0; overflow-x: auto; }
  .mw-lang-scroll > table { min-inline-size: 34rem; }
  .mw-lang-table { inline-size: 100%; }
  .mw-lang-table td { vertical-align: top; }
  .mw-lang-table td:first-child { white-space: nowrap; }
  .mw-lang-table code { margin-inline-start: 8px; color: var(--muted); font-size: 11px; }
  .mw-lang-dot { display: inline-block; inline-size: 10px; block-size: 10px; margin-inline-end: 8px; border-radius: 50%; vertical-align: -1px; }
  .mw-lang-matrix { inline-size: 100%; border-collapse: separate; border-spacing: 4px; }
  .mw-lang-matrix th { color: var(--muted); font-size: 11px; font-weight: var(--weight-control, 500); text-align: start; white-space: nowrap; }
  .mw-lang-matrix td { padding: 8px 10px; border-radius: var(--r-control); box-shadow: inset 0 0 0 1px var(--line); }
  .mw-lang-matrix td span { display: block; font-size: 13px; }
  .mw-lang-matrix td small { font-size: 11px; font-variant-numeric: tabular-nums; }
  .mw-lang-matrix td[data-lang-low] small::after { content: " · " attr(data-lang-low-label); }
  .mw-lang-tiles { display: flex; flex-wrap: wrap; gap: 12px; }
  .mw-lang-tile { display: grid; grid-template-columns: auto auto; align-items: center; gap: 8px; padding: 6px 12px 6px 6px; border-radius: var(--r-row); background: var(--s); color: var(--ink-soft); font-size: 12px; }
  .mw-lang-tile i { display: grid; place-items: center; inline-size: 28px; block-size: 28px; border-radius: var(--r-control); background: var(--paper); color: var(--h); }
  .mw-lang-tile svg { inline-size: 16px; block-size: 16px; }
  .mw-lang-zones { display: grid; grid-template-columns: minmax(0, 1fr) 30%; grid-template-rows: 28px minmax(150px, auto) 44px; gap: 8px; inline-size: 100%; padding: 12px; border-radius: var(--r-dialog); background: var(--page); font-size: 11px; color: var(--muted); }
  .mw-lang-zones em { margin-inline-start: auto; font-style: normal; color: var(--accent-strong); white-space: nowrap; }
  .mw-lang-zones__title { grid-column: 1 / -1; display: flex; align-items: center; gap: 8px; padding-inline: 4px; }
  .mw-lang-zones__title i { inline-size: 12px; block-size: 12px; border-radius: 50%; background: var(--nav-active); }
  .mw-lang-zones__title b { padding: 4px 10px; border-radius: var(--r-control); background: var(--nav-raised); color: var(--ink); font-weight: var(--weight-control, 500); box-shadow: var(--lift-1); }
  .mw-lang-zones__title span { padding: 4px 10px; }
  .mw-lang-zones__sheet, .mw-lang-zones__side { display: grid; align-content: start; gap: 10px; padding: 14px; border-radius: var(--r-sheet); background: var(--paper); box-shadow: var(--sheet-shadow, var(--surface-shadow)); }
  .mw-lang-zones__sheet em, .mw-lang-zones__side em { margin: 0; }
  .mw-lang-zones u { display: block; block-size: 8px; border-radius: 4px; background: var(--rail); text-decoration: none; }
  .mw-lang-zones u:nth-of-type(1) { inline-size: 46%; block-size: 12px; background: var(--nav-active); }
  .mw-lang-zones u:nth-of-type(3) { inline-size: 82%; }
  .mw-lang-zones u:nth-of-type(4) { inline-size: 64%; }
  .mw-lang-zones__line { grid-column: 1 / -1; display: flex; align-items: center; gap: 10px; padding-inline: 12px; }
  .mw-lang-zones__line span { inline-size: 10px; block-size: 10px; border-radius: 50%; box-shadow: inset 0 0 0 1.5px var(--line-strong); }
  .mw-lang-zones__line span.is-done { background: var(--tone-done); box-shadow: none; }
  .mw-lang-zones__line span.is-you { background: var(--tone-attention); box-shadow: 0 0 0 3px color-mix(in srgb, var(--tone-attention) 22%, transparent); }
  .mw-lang-zones__line b { flex: 0 1 46%; padding: 8px 14px; border-radius: var(--r-composer); background: var(--nav-raised); color: var(--ink-soft); font-weight: 400; box-shadow: var(--lift-2); }
  .mw-catalog .mw-motion-grid > .mw-catalog__specimen:has(.mw-lang-table) { grid-column: 1 / -1; }
  @media (min-width: 900px) { .mw-catalog .mw-motion-grid > .mw-catalog__specimen:has(.mw-lang-carry) { grid-column: span 2; } }
  .mw-lang-carry { inline-size: min(100%, 34rem); min-block-size: 9.5rem; }
  .mw-lang-carry ul { display: grid; margin: 0; padding: 0; list-style: none; border-radius: var(--r-card); box-shadow: 0 0 0 1px var(--line); }
  .mw-lang-carry li + li { border-block-start: 1px solid var(--line); }
  .mw-lang-carry li button { inline-size: 100%; min-block-size: 40px; padding: 0 12px; border: 0; border-radius: var(--r-card); background: none; color: var(--ink); font: inherit; font-weight: var(--weight-control, 500); text-align: start; cursor: pointer; }
  .mw-lang-carry li button:hover { background: var(--nav-hover); }
  .mw-lang-carry li button:focus-visible { outline: var(--focus-stroke); outline-offset: -2px; }
  .mw-lang-carry article { display: grid; justify-items: start; gap: 8px; }
  .mw-lang-carry article h3 { margin: 0; font-size: 20px; line-height: 1.3; }
  .mw-lang-carry article p { margin: 0; color: var(--muted); }
  .mw-lang-page { display: grid; place-items: center; inline-size: min(100%, 22rem); block-size: 72px; border-radius: var(--r-card); background: var(--surface-soft); color: var(--ink-soft); }
  .mw-catalog__index-find { position: sticky; top: 0; z-index: 1; padding-block-end: 8px; background: var(--paper); }
  .mw-catalog__index-find .mw-input { inline-size: 100%; }
  .mw-catalog__index-group { margin: 14px 0 4px; padding-inline: 12px; color: var(--faint); font-size: 11px; font-weight: var(--weight-control, 500); letter-spacing: .02em; }
  .mw-catalog__index-find + .mw-catalog__index-group { margin-block-start: 2px; }
  .mw-catalog__index-none { margin: 8px 12px; color: var(--muted); font-size: 12px; }
  @media (max-width: 720px) {
    .mw-lang-stage { grid-template-columns: minmax(0, 1fr); }
    .mw-lang-rules li { grid-template-columns: 2rem minmax(0, 1fr); }
    .mw-lang-rules li span { grid-column: 2; }
    .mw-lang-row { grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "state action" "title action" "note action"; }
    .mw-lang-zones { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto; }
    .mw-lang-zones__title span, .mw-lang-zones em { display: none; }
  }
`;

// The board's samples for batch 35's Coding A phase (docs/design/coding-daily-basics/README.md): the command chip, the composer's
// pictures and the check line, in the board's own words; nothing is read from a Home.

export const CODING_BASICS_BOARD_STYLES = CODING_BASICS_STYLES + `
  #coding-basics .mw-catalog__specimens { grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr)); align-items: start; }
  #coding-basics .mw-catalog__row { display: grid; gap: 10px; justify-items: start; min-width: 0; }
  #coding-basics .mw-catalog__row > .mw-checks, #coding-basics .mw-catalog__row > .mw-uploads { justify-self: stretch; }
`;

/** A grey picture standing in for a screenshot: the board has no file of its own to show. */
const SAMPLE_PICTURE = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#e7e5e0"/><rect x="6" y="8" width="22" height="4" rx="2" fill="#a8a29e"/><rect x="6" y="16" width="14" height="3" rx="1.5" fill="#c8c4bd"/><rect x="6" y="26" width="12" height="6" rx="2" fill="#78716c"/></svg>');
const fill = (text: string, values: Readonly<Record<string, string>>) => text.replace(/\{(\w+)\}/gu, (whole, name: string) => values[name] ?? whole);

export function codingBasicsSection(say: Say = t): string {
  const remove = (name: string) => say("common.conversation.input.remove", { name });
  const chip = renderCommandChip({ name: "review-pr", source: say("workbench.catalog-coding-basics.command-source"), removeLabel: remove("/review-pr") });
  const prompt = renderCommandPrompt({ label: say("workbench.catalog-coding-basics.command-prompt-label"), text: say("workbench.catalog-coding-basics.command-prompt-text"), open: true });
  const builtin = renderCommandChip({ name: "init", source: say("workbench.catalog-coding-basics.command-builtin"), removeLabel: remove("/init") });
  const labels = composerLabelsIn(say, say("workbench.common.assistant"), say("common.conversation.input.next-boundary-title"));
  const picture = (key: string, title: string, extra: Pick<ComposerStripItem, "state"> & Partial<ComposerStripItem>): ComposerStripItem => ({ key, title, thumb: SAMPLE_PICTURE, open: say("workbench.catalog-coding-basics.thumb-open", { name: title }), ...extra });
  const pictures = renderComposerStrip(labels, [
    picture("thumb-1", say("workbench.catalog-coding-basics.thumb-1-name"), { state: "attached", meta: say("workbench.catalog-coding-basics.thumb-1-meta") }),
    picture("thumb-2", say("workbench.catalog-coding-basics.thumb-2-name"), { state: "failed", reason: say("workbench.catalog-coding-basics.thumb-2-reason") }),
    picture("thumb-3", say("workbench.catalog-coding-basics.thumb-3-name"), { state: "reading" }),
  ], fill, { pictures: true, label: say("workbench.catalog-coding-basics.thumbs-label") });
  const clean = renderCheckLine({ label: say("workbench.catalog-coding-basics.checks-label"), facts: [
    { state: "done", text: say("workbench.catalog-coding-basics.checks-no-new-errors"), source: "tsc" },
    { state: "done", text: say("workbench.catalog-coding-basics.checks-formatted", { n: 3 }), source: "gopls" },
  ] });
  const failing = renderCheckLine({ label: say("workbench.catalog-coding-basics.checks-label"), facts: [
    { state: "failed", text: say("workbench.catalog-coding-basics.checks-new-errors", { n: 2 }), source: "tsc" },
    { state: "done", text: say("workbench.catalog-coding-basics.checks-formatted", { n: 1 }), source: "gopls" },
  ], errors: [
    { code: "TS2322", where: say("workbench.catalog-coding-basics.checks-line", { line: 18 }), text: say("workbench.catalog-coding-basics.checks-error-1") },
    { code: "TS2304", where: say("workbench.catalog-coding-basics.checks-line", { line: 31 }), text: say("workbench.catalog-coding-basics.checks-error-2") },
  ] });
  const unchecked = renderCheckLine({ label: say("workbench.catalog-coding-basics.checks-label"), facts: [
    { state: "idle", text: say("workbench.catalog-coding-basics.checks-not-checked") },
    { state: "failed", text: say("workbench.catalog-coding-basics.checks-format-failed"), source: "rustfmt.toml" },
  ] });
  return section("coding-basics", say, `<div class="mw-catalog__specimens">
    ${mark("command-chip", specimen(say("workbench.catalog-coding-basics.specimen-command"), chip + prompt + builtin))}
    ${mark("composer-pictures", specimen(say("workbench.catalog-coding-basics.specimen-thumbs"), pictures))}
    ${mark("check-line", specimen(say("workbench.catalog-coding-basics.specimen-checks"), clean + failing + unchecked))}
  </div>`);
}
