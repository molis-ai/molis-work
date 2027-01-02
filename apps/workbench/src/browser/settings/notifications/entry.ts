import { NOTIFICATION_LEVELS, type NotificationLevel } from "@molis-ai/molis-work-contracts/platform/notifications";
import type { NotificationChoice, NotificationKindRef, NotificationQuietInput, NotificationQuietRule, NotificationSettings } from "@molis-ai/molis-work-contracts/services/notifications";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { LEVEL_WORD } from "../../../notification-parts.js";
import { currentQuiet, kindName, levelOf, quietWords, renderNotificationKinds, renderQuietExceptions, renderQuietNow, renderQuietTimes, sameKind } from "../../../settings-notifications.js";
import { createBannerPlace } from "../../notifications/banner.js";
import { addNotificationStyles } from "../../notifications/entry.js";
import { nextMorning, openChoices } from "../../notifications/later.js";
import { systemDelivery } from "../../notifications/system.js";

type Change = NotificationKindRef & { readonly level: NotificationLevel | null };
const HOUR_MS = 3_600_000;
const send = <T>(body: object) => molisWorkRequest<T>("/api/notifications", { body });
const resumeDelivery = new WeakMap<HTMLElement, () => void>();

/** 设置 › 通知: a kind goes to another group as it is picked, one change after another, and goes back with the reason when it could not be kept. */
export function mount(root: HTMLElement): void {
  if (root.hasAttribute("data-bound")) {
    resumeDelivery.get(root)?.();
    return;
  }
  root.dataset.bound = "";
  const settings = JSON.parse(root.querySelector("[data-notification-data]")!.textContent!) as { -readonly [Field in keyof NotificationSettings]: NotificationSettings[Field] };
  const kinds = root.querySelector<HTMLElement>("[data-notice-kinds]")!, quiet = root.querySelector<HTMLElement>("[data-quiet-rules]")!, quietError = root.querySelector<HTMLElement>("[data-quiet-error]")!;
  const inKind = ({ owner_id, channel_id }: NotificationKindRef) => kinds.querySelector<HTMLElement>(`[data-kind][data-owner="${CSS.escape(owner_id)}"][data-channel="${CSS.escape(channel_id)}"]`);
  const find = (ref: NotificationKindRef) => { const group = settings.groups.find(one => one.owner_id === ref.owner_id)!; return { group, kind: group.kinds.find(one => one.channel_id === ref.channel_id)! }; };
  const refOf = (row: HTMLElement): NotificationKindRef => ({ owner_id: row.dataset.owner!, channel_id: row.dataset.channel! });

  const drawKinds = () => {
    const held = document.activeElement?.closest<HTMLElement>("[data-kind]"), ref = held && kinds.contains(held) ? refOf(held) : undefined;
    kinds.innerHTML = renderNotificationKinds(settings);
    if (ref) inKind(ref)?.focus({ preventScroll: true });
    for (const box of root.querySelectorAll<HTMLElement>("[data-quiet-exceptions]")) {
      const chosen = new Set([...box.querySelectorAll<HTMLElement>("[aria-pressed=true]")].map(one => one.dataset.quietExcept));
      box.innerHTML = renderQuietExceptions(settings);
      for (const one of box.querySelectorAll<HTMLElement>("[data-quiet-except]")) if (chosen.has(one.dataset.quietExcept)) one.setAttribute("aria-pressed", "true");
    }
  };
  const put = (changes: readonly Change[]) => {
    settings.choices = [...settings.choices.filter(one => !changes.some(change => sameKind(one, change))), ...changes.flatMap(({ level, ...kind }) => level ? [{ ...kind, level }] : [])];
  };
  let last = Promise.resolve(), waiting = 0;
  /** Picks the levels at once and keeps them after the ones picked before. `said` tells what changed, with the way back. */
  const choose = (changes: readonly Change[], said?: string) => {
    const chosen = ({ owner_id, channel_id }: NotificationKindRef) => settings.choices.find(one => sameKind(one, { owner_id, channel_id }))?.level ?? null;
    const before = changes.map(change => ({ owner_id: change.owner_id, channel_id: change.channel_id, level: chosen(change) }));
    put(changes); drawKinds(); waiting++;
    last = last.then(async () => {
      try {
        const { choices } = await send<{ choices: readonly NotificationChoice[] }>({ levels: changes });
        if (waiting === 1) { settings.choices = choices; drawKinds(); }
        if (said) window.molisToast?.(said, { undo: () => choose(before) });
      } catch (failure) {
        // One picked again since is on its way to be kept: only what still stands goes back.
        put(before.filter((_, at) => chosen(changes[at]!) === changes[at]!.level)); drawKinds();
        const error = document.createElement("p"); error.className = "settings-form-error"; error.setAttribute("role", "alert");
        inKind(changes[0]!)?.after(error); molisWorkRequest.show(error, failure);
      } finally { waiting--; }
    });
  };
  const pick = (ref: NotificationKindRef, level: NotificationLevel) => {
    const { group, kind } = find(ref);
    if (levelOf(settings, ref.owner_id, kind) === level) return;
    choose([{ ...ref, level: level === kind.recommended ? null : level }], t.text("workbench.notification.level-changed", { kind: kindName(group, kind), level: t.text(LEVEL_WORD[level]) }));
    const row = inKind(ref);
    row?.focus(); if (row) window.molisCraft?.land(row);
  };
  let banner: ReturnType<typeof createBannerPlace> | undefined;
  /** Shows what this level does: nothing is sent and nothing is kept. A banner comes from the system where the system shows them. */
  const attempt = async (ref: NotificationKindRef) => {
    const { group, kind } = find(ref), level = levelOf(settings, ref.owner_id, kind);
    if (level === "strong") { if (await systemDelivery("sample") === "on") return; addNotificationStyles(); (banner ??= createBannerPlace()).show({ from: kindName(group, kind), text: { literal: t.text("workbench.notification.sample-text") }, sample: true }); return; }
    window.molisToast?.(level === "gentle" ? t.text("workbench.notification.tried-gentle") : level === "silent" ? t.text("workbench.notification.tried-silent", { name: group.name }) : t.text("workbench.notification.tried-off"));
  };
  /** Where this kind can go, and what the group it is in looks like. */
  const offer = (row: HTMLElement) => {
    const ref = refOf(row), { group, kind } = find(ref), now = levelOf(settings, ref.owner_id, kind);
    addNotificationStyles();
    openChoices({ from: row, within: root, title: kindName(group, kind), numbered: true, groups: [
      NOTIFICATION_LEVELS.map(level => ({ label: t.text(LEVEL_WORD[level]), checked: level === now, pick: () => pick(ref, level),
        ...(level === kind.recommended ? { note: t.text("workbench.notification.recommended") } : {}) })),
      [{ label: t.text("workbench.notification.try"), pick: () => void attempt(ref) }],
    ] });
  };
  kinds.addEventListener("click", event => {
    const target = event.target as Element, row = target.closest<HTMLElement>("button[data-kind]");
    if (row) offer(row);
    else if (target.closest("[data-notice-recommended]")) {
      choose(settings.groups.flatMap(({ owner_id, plugin, kinds: own }) => plugin === "off" ? [] : own.filter(kind => levelOf(settings, owner_id, kind) !== kind.recommended).map(({ channel_id }) => ({ owner_id, channel_id, level: null }))),
        t.text("workbench.notification.back-to-recommended"));
      kinds.querySelector<HTMLElement>("button[data-kind]")?.focus({ preventScroll: true });
    }
  });
  kinds.addEventListener("keydown", event => {
    const row = (event.target as Element).closest<HTMLElement>("button[data-kind]"), step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!row || !step || event.metaKey || event.ctrlKey || event.altKey) return;
    const rows = [...kinds.querySelectorAll<HTMLElement>("button[data-kind]")];
    event.preventDefault(); rows[rows.indexOf(row) + step]?.focus();
  });

  const system = globalThis.molisWorkSystemNotices, off = root.querySelector<HTMLElement>("[data-system-off]")!;
  if (system) {
    let left = false, reading = 0;
    /** The person may change it in System Settings and come back. */
    const show = async () => {
      const request = ++reading;
      const state = await systemDelivery();
      if (request !== reading || !root.isConnected) return;
      off.hidden = state !== "off" || left;
      root.querySelector<HTMLElement>("[data-system-quiet]")!.hidden = state !== "on";
    };
    off.addEventListener("click", event => {
      const target = event.target as Element;
      if (target.closest("[data-system-settings]")) system.openSettings().catch(() => window.molisToast?.(t.text("workbench.native-notice.settings-failed")));
      else if (target.closest("[data-system-leave]")) { left = true; off.hidden = true; kinds.querySelector<HTMLElement>("button[data-kind]")?.focus({ preventScroll: true }); }
    });
    const back = new MutationObserver(() => { if (!root.isConnected) back.disconnect(); else if (document.documentElement.dataset.windowActive === "true") void show(); });
    // The directory detaches cached sections. An activation while away disconnects this observer.
    const resume = () => {
      back.observe(document.documentElement, { attributes: true, attributeFilter: ["data-window-active"] });
      void show();
    };
    resumeDelivery.set(root, resume);
    resume();
  }

  const quietNow = root.querySelector<HTMLElement>("[data-quiet-now]")!;
  const drawQuiet = () => { quiet.innerHTML = renderQuietTimes(settings); quietNow.innerHTML = renderQuietNow(settings); };
  root.closest("[data-settings-panel]")?.addEventListener("notice-settings-kept", event => {
    const kept = (event as CustomEvent<Partial<Pick<NotificationSettings, "choices" | "quiet">>>).detail;
    if (kept.choices) { settings.choices = kept.choices; drawKinds(); }
    if (kept.quiet) { settings.quiet = kept.quiet; drawQuiet(); }
  });
  /** One change of the quiet times; the page shows what the Host kept. True when it was kept. */
  const changeQuiet = async (body: object): Promise<boolean> => {
    quietError.hidden = true;
    try { settings.quiet = (await send<{ quiet: readonly NotificationQuietRule[] }>(body)).quiet; drawQuiet(); return true; }
    catch (failure) { drawQuiet(); molisWorkRequest.show(quietError, failure); quietError.hidden = false; return false; }
  };
  const inputOf = ({ rule_id: _id, created_at: _at, ...rule }: NotificationQuietRule): NotificationQuietInput => rule;
  const ruleAt = (target: Element) => { const id = target.closest<HTMLElement>("[data-quiet-rule]")?.dataset.quietRule; return settings.quiet.find(one => one.rule_id === id); };
  quiet.addEventListener("change", event => {
    const target = event.target as HTMLInputElement, rule = ruleAt(target);
    if (rule && target.matches("[data-quiet-enabled]")) void changeQuiet({ quiet: { ...inputOf(rule), enabled: target.checked }, rule_id: rule.rule_id })
      .then(() => quiet.querySelector<HTMLElement>(`[data-quiet-rule="${CSS.escape(rule.rule_id)}"] input`)?.focus({ preventScroll: true }));
  });
  quiet.addEventListener("click", event => {
    const target = event.target as Element, rule = ruleAt(target);
    if (rule && target.closest("[data-quiet-remove]")) {
      const { name } = quietWords(rule, settings);
      void changeQuiet({ rule_id: rule.rule_id }).then(kept => { if (!kept) return; (quiet.querySelector<HTMLElement>("input") ?? root.querySelector<HTMLElement>("[data-quiet-form] summary"))?.focus({ preventScroll: true });
        window.molisToast?.(t.text("workbench.notification.quiet-removed", { name }), { undo: () => void changeQuiet({ quiet: inputOf(rule) }) }); });
    }
  });
  quietNow.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLElement>("[data-quiet-mute],[data-quiet-end]"), { quietMute, quietEnd } = button?.dataset ?? {};
    if (!button || quietNow.ariaBusy === "true") return;
    const until = quietMute === "morning" ? nextMorning() : new Date(Date.now() + HOUR_MS);
    quietNow.ariaBusy = "true";
    for (const other of quietNow.querySelectorAll("button")) if (other !== button) other.disabled = true;
    const save = () => changeQuiet(quietEnd ? { rule_id: quietEnd } : { quiet: { kind: "pause", until: until.toISOString() } });
    void (window.molisBusy ? window.molisBusy(button, save) : save()).then(kept => {
      if (kept && quietEnd && currentQuiet(settings.quiet).some(rule => rule.enabled))
        window.molisToast?.(t.text("workbench.notification.other-quiet"));
    }).finally(() => {
      quietNow.ariaBusy = null;
      quietNow.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    });
  });
  const paintChosen = () => {
    const count = root.querySelectorAll("[data-quiet-page][aria-pressed=true]").length;
    root.querySelector("[data-quiet-pages-label]")!.textContent = count ? t.text("workbench.notification.quiet-pages-count", { count }) : t.text("workbench.notification.quiet-choose-pages");
  };
  root.addEventListener("click", event => {
    const chip = (event.target as Element).closest<HTMLElement>("[data-quiet-page], [data-quiet-except]");
    chip?.setAttribute("aria-pressed", String(chip.getAttribute("aria-pressed") !== "true"));
    if (chip) { paintChosen(); quietError.hidden = true; }
  });
  for (const form of root.querySelectorAll<HTMLFormElement>("[data-quiet-form]")) form.addEventListener("submit", event => {
    event.preventDefault();
    const chosen = (attribute: string) => [...form.querySelectorAll<HTMLElement>(`[${attribute}][aria-pressed=true]`)], pages = chosen("data-quiet-page").map(one => one.dataset.quietPage!);
    const except = chosen("data-quiet-except").map(one => { const [owner_id, channel_id] = JSON.parse(one.dataset.quietExcept!) as [string, string]; return { owner_id, channel_id }; });
    const fields = new FormData(form), input: NotificationQuietInput = form.dataset.quietForm === "places" ? { kind: "places", surfaces: pages, except } : { kind: "hours", from: String(fields.get("from")), to: String(fields.get("to")), except };
    // No page picked would mean every page: that is said with a time of day or by muting.
    if (input.kind === "places" && !pages.length) { form.querySelector<HTMLElement>("[data-quiet-page]")?.focus(); quietError.textContent = t.text("workbench.notification.quiet-no-page"); quietError.hidden = false; return; }
    const had = new Set(settings.quiet.map(one => one.rule_id));
    void changeQuiet({ quiet: input }).then(kept => {
      if (!kept) return;
      form.querySelector("details")!.open = false;
      for (const one of form.querySelectorAll("[aria-pressed=true]")) one.setAttribute("aria-pressed", "false");
      paintChosen();
      const added = currentQuiet(settings.quiet).find(one => !had.has(one.rule_id));
      if (added) quiet.querySelector<HTMLElement>(`[data-quiet-rule="${CSS.escape(added.rule_id)}"] input`)?.focus({ preventScroll: true });
    });
  });
}
