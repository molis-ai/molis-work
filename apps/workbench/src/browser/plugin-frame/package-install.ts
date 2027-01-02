import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/browser";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { offerPackage } from "../install-target.js";
import type { UiPackageInstallOutcome, UiPackageInstallTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import { needsInstallHandoff, PACKAGE_INSTALL_HEIGHTS, packageInstallHeight, packageInstallHtml, type PackageInstallSheet, type PackageInstallView } from "../../package-install-card.js";
import { childFramedAreaRequest, gateFramedAreaPress, type FramedArea, type PageFramedAreas } from "./framed-area.js";
import { isSafePositiveId } from "./port-rpc.js";
import type { FrameScope, PackageInstallDown, PackageInstallUp, Translate } from "./types.js";

export const PACKAGE_INSTALL_UNAVAILABLE = "Unavailable";

type Confirmed = { plugin_id: string; open_surface?: string };
const NOTE = { moved: "common.package-install.just-moved-press-again", partial: "common.package-install.show-whole-area-first", transfer: "workbench.kit.package-not-retained" } as const;
const LINE = { later: "common.package-install.kept-for-later", dismiss: "common.package-install.not-installed", trying: "workbench.package-install-card.still-trying", kept: "workbench.package-install-card.kept" } as const;
interface Entry extends PackageInstallView {
  note: keyof typeof NOTE | "";
  line?: keyof typeof LINE;
  id: number;
  readonly bundle?: object;
  readonly trial?: { readonly ref: string };
  readonly keep?: string;
  kept?: { readonly name: string; readonly target: unknown; readonly shut_out?: readonly string[] };
  readonly area: FramedArea;
  width: number;
  code: string;
  error?: unknown;
  surface?: string;
}

type Offered = { readonly bundle: object; readonly trial?: { readonly ref: string } } | { readonly keep: string };
const offeredOf = (value: unknown): Offered | null => {
  const target = (isRecord(value) ? value : {}) as Record<string, unknown>, { bundle, trial, keep } = target;
  if (keep !== undefined) return isPluginUuid(keep) && Object.keys(target).length === 1 ? { keep } : null;
  if (!isRecord(bundle) || !Object.keys(target).every(key => key === "bundle" || key === "trial")) return null;
  if (trial === undefined) return { bundle };
  return isRecord(trial) && Object.keys(trial).join() === "ref" && typeof trial.ref === "string" && trial.ref ? { bundle, trial: { ref: trial.ref } } : null;
};

export function offeredPackage(message: Extract<PackageInstallUp, { type: "package-install-open" }>) {
  return Object.keys(message).length === 3 ? offeredOf(message.target) : null;
}

const FAILURE_WORD = {
  "plugin.package_invalid": "common.package-install.package-invalid",
  "plugin.definition_conflict": "common.package-install.id-conflict",
  "plugin.id_namespace_conflict": "common.package-install.id-conflict",
  "plugin.upgrade_required": "workbench.installed.error.confirm-upgrade",
  "plugin.capability_missing": "workbench.plugin-runtime.error.dependency-unavailable",
  "plugin.grant_denied": "common.package-install.permissions-refused",
  "host.package_install.preview_unknown": "common.package-install.preview-expired",
} as const;

function drawInstallSheet(translate: Translate, owner: string, entry: Entry, isLive: boolean, focus = false): void {
  const surface = entry.area.surface;
  if (!surface || !isLive) return;
  const held = focus && surface.contains(document.activeElement);
  surface.dataset.stage = entry.stage;
  const bodyTextKey = entry.error && typeof entry.error === "object" ? (entry.error as { body?: { text_key?: unknown } }).body?.text_key : undefined;
  const failureKey = entry.step === 2 ? "common.package-install.start-failed"
    : entry.code === "plugin.upgrade_required" && bodyTextKey === "workbench.installed.error.same-package" ? "workbench.installed.error.same-package"
    : Object.hasOwn(FAILURE_WORD, entry.code) ? FAILURE_WORD[entry.code as keyof typeof FAILURE_WORD]
    // Nothing was being installed. What they try is as it was, if that was known at all.
    : entry.keep !== undefined ? entry.kept ? "workbench.package-install-card.still-on-trial" : "common.error.unavailable"
    : "common.package-install.could-not-install-try-again";
  const failureText = entry.stage === "failed" ? translate(failureKey) : undefined;
  entry.area.redraw(packageInstallHtml(translate, owner, {
    ...entry,
    note: entry.note ? translate(NOTE[entry.note]) : "",
    line: entry.line ? translate(LINE[entry.line]) : undefined,
    failure: failureText,
  }));
  if (entry.stage === "failed") {
    const failureNode = surface.querySelector<HTMLElement>('.install-sheet__result[data-tone="bad"] > p');
    if (failureNode) {
      const source = entry.error && typeof entry.error === "object" ? (entry.error as { callId?: unknown; recovery?: unknown }) : null;
      const shown = Object.assign(new Error(failureText!), typeof source?.callId === "string" ? { callId: source.callId } : {}, typeof source?.recovery === "string" ? { recovery: source.recovery } : {});
      molisWorkRequest.show(failureNode, shown, failureText);
    }
  }
  if (held) surface.querySelector<HTMLElement>("[data-install-focus],[role=status]")?.focus({ preventScroll: true });
}

function recordInstallFailure(entry: Entry, error: unknown): void {
  const failure = (error && typeof error === "object" ? error : {}) as { code?: unknown; body?: { text_key?: unknown; details?: { install_phase?: unknown } } };
  entry.error = error;
  entry.code = typeof failure.code === "string" ? failure.code : "unknown";
  entry.canChangeSpace = !entry.sheet && failure.body?.text_key === "workbench.plugin-install.error.scene-unavailable";
  const phase = failure.body?.details?.install_phase;
  entry.step = phase === "start" ? 2 : phase === "install" || (phase !== "check" && entry.sheet) ? 1 : 0;
  entry.stage = "failed";
}

function createInstallFlow(
  scope: FrameScope, pageId: string, route: (path: string) => string, translate: Translate,
  owner: () => string, open: (surface: string) => void, settings: () => void,
  send: (kind: string, id: number, more?: object) => void, isLive: (entry: Entry) => boolean,
) {
  const ask = <T>(body: Record<string, unknown>) => molisWorkRequest<T>(route("/api/host/plugin-page-install"), { body, headers: { "x-molis-context-page": pageId }, scope });
  const draw = (entry: Entry, focus = false) => drawInstallSheet(translate, owner(), entry, isLive(entry), focus);
  const answer = (entry: Entry, outcome: UiPackageInstallOutcome) => {
    if (!entry.answered) { entry.answered = true; send("done", entry.id, { outcome }); }
  };
  const fold = (entry: Entry, line: keyof typeof LINE, outcome: UiPackageInstallOutcome) => {
    answer(entry, outcome); entry.stage = "line"; entry.line = line; entry.busy = false; entry.note = ""; draw(entry, true);
  };
  const read = async (entry: Entry) => {
    Object.assign(entry, { stage: "loading", sheet: null, note: "", code: "unknown", error: undefined, busy: true });
    draw(entry, true);
    try {
      if (entry.keep !== undefined) {
        const kept = await ask<NonNullable<Entry["kept"]>>({ operation: "trial", plugin_id: entry.keep });
        if (isLive(entry)) { entry.kept = kept; entry.stage = "keep"; entry.busy = false; draw(entry, true); }
        return;
      }
      const sheet = await ask<PackageInstallSheet>({ operation: "preview", bundle: entry.bundle, ...(entry.trial ? { trial: entry.trial } : {}) });
      if (!isLive(entry)) return;
      entry.sheet = sheet;
      if (sheet.already_installed) { entry.stage = "done"; answer(entry, { status: "installed", plugin_id: sheet.plugin_id }); }
      else entry.stage = "review";
    } catch (error) {
      if (!isLive(entry) || isAbortError(error)) return;
      recordInstallFailure(entry, error);
    }
    entry.busy = false; draw(entry, true);
  };
  const install = async (entry: Entry) => {
    const inheritPredecessorGrants = Boolean(entry.area.surface?.querySelector<HTMLInputElement>("[data-inherit-predecessor-grants]")?.checked);
    Object.assign(entry, { stage: "working", step: 1, code: "unknown", error: undefined, busy: true, note: "" });
    draw(entry, true);
    try {
      const done = await ask<Confirmed>({ operation: "confirm", preview_id: entry.sheet!.preview_id, ...(inheritPredecessorGrants ? { inherit_predecessor_grants: true } : {}) });
      if (!isLive(entry)) return;
      entry.stage = "done"; entry.surface = done.open_surface; entry.openable = typeof done.open_surface === "string";
      answer(entry, { status: "installed", plugin_id: String(done.plugin_id) });
    } catch (error) {
      if (!isLive(entry) || isAbortError(error)) return;
      recordInstallFailure(entry, error);
    }
    entry.busy = false; draw(entry);
    const surface = entry.area.surface;
    if (surface && (document.activeElement === document.body || surface.contains(document.activeElement)))
      surface.querySelector<HTMLElement>("[data-install-focus]")?.focus({ preventScroll: true });
  };
  const keep = async (entry: Entry) => {
    entry.busy = true;
    try {
      await ask({ operation: "keep", plugin_id: entry.keep, target: entry.kept!.target });
      if (isLive(entry)) fold(entry, "kept", { status: "installed", plugin_id: entry.keep! });
    } catch (error) {
      if (!isLive(entry) || isAbortError(error)) return;
      recordInstallFailure(entry, error);
      entry.busy = false; draw(entry, true);
    }
  };
  const steps: Record<string, (entry: Entry) => void> = {
    later: entry => fold(entry, entry.keep === undefined ? "later" : "trying", { status: "cancelled" }),
    keep: entry => { if (entry.stage === "keep") void keep(entry); },
    dismiss: entry => fold(entry, "dismiss", { status: "failed", code: entry.code }),
    confirm: entry => { if (entry.stage === "review" && entry.sheet && !needsInstallHandoff(entry.sheet)) void install(entry); },
    // Never let the frame choose another project or use this page's preview outside its grant.
    change: entry => {
      const { stage, sheet } = entry;
      if (!(stage === "review" && sheet && (sheet.runtime_scope === "project" || needsInstallHandoff(sheet)))
        && !(stage === "done" && sheet?.already_installed && sheet.runtime_scope === "project")
        && !(stage === "failed" && entry.canChangeSpace)) return;
      if (offerPackage(JSON.stringify(entry.bundle))) location.href = route("/settings/plugins");
      else { entry.note = "transfer"; draw(entry); }
    },
    retry: entry => { if (entry.stage === "failed") void read(entry); },
    manage: () => settings(),
    open: entry => { if (entry.stage === "done" && entry.surface) open(entry.surface); },
  };
  const press = (entry: Entry, event: MouseEvent) => {
    const name = gateFramedAreaPress(event, entry.area, () => !entry.busy && isLive(entry), () => send("reveal", entry.id), reason => {
      entry.note = reason === "moved" ? "moved" : "partial"; draw(entry);
    });
    if (name && Object.hasOwn(steps, name)) steps[name]!(entry);
  };
  return { draw, read, press };
}

export function pagePackageInstall(
  port: MessagePort, scope: FrameScope, areas: PageFramedAreas, pageId: string,
  route: (path: string) => string, translate: Translate, owner: () => string,
  open: (surface: string) => void, settings: () => void,
) {
  let current: Entry | null = null;
  const send = (kind: string, id: number, more: object = {}) => {
    if (scope.alive) port.postMessage({ type: "package-install-" + kind, id, ...more } as PackageInstallDown);
  };
  const close = () => { const entry = current; if (!entry) return; current = null; entry.area.close(); };
  scope.own(close);
  const flow = createInstallFlow(scope, pageId, route, translate, owner, open, settings, send, entry => scope.alive && current === entry);
  const start = (message: Extract<PackageInstallUp, { type: "package-install-open" }>) => {
    const offered = offeredPackage(message);
    if (!offered || current?.id === message.id || !scope.visible) { send("done", message.id, { error: PACKAGE_INSTALL_UNAVAILABLE }); return; }
    if (current) { if (!current.answered) send("done", current.id, { error: "AbortError" }); close(); }
    const held: { entry: Entry | null } = { entry: null };
    const heights = {
      get narrow() { return held.entry ? packageInstallHeight(held.entry, 320) : PACKAGE_INSTALL_HEIGHTS.loading; },
      get wide() { return held.entry ? packageInstallHeight(held.entry, Math.max(480, held.entry.width)) : PACKAGE_INSTALL_HEIGHTS.loading; },
    };
    const area = areas.open({
      heights, whole: true, onHeight: height => send("size", message.id, { height }),
      mount(surface) {
        surface.className = "mw-platform-area install-sheet"; surface.dataset.installSheet = "";
        surface.setAttribute("aria-label", translate("common.package-install.install-confirmation-owner", { owner: owner() }));
        surface.addEventListener("click", event => flow.press(entry, event));
        flow.draw(entry);
      },
    });
    const entry: Entry = (held.entry = current = { id: message.id, ...offered, area, stage: "loading", sheet: null, step: 0, note: "", busy: true, answered: false, code: "unknown", width: 0 });
    send("shown", entry.id); void flow.read(entry);
  };
  return (message: PackageInstallUp) => {
    if (!message || !isSafePositiveId(message.id)) return;
    if (message.type === "package-install-open") { start(message); return; }
    const entry = current;
    if (!entry || entry.id !== message.id) return;
    if (message.type === "package-install-close") close();
    else if (message.type === "package-install-layout") {
      if (message.box && Number.isFinite(message.box.width)) entry.width = message.box.width;
      entry.area.layout(message.box);
    }
  };
}

type ChildPackageInstall = (place: Element, target: UiPackageInstallTarget, options?: { signal?: AbortSignal }) => Promise<UiPackageInstallOutcome>;
const childInstalls = new WeakMap<MessagePort, ChildPackageInstall>();

export function childPackageInstall(port: MessagePort, scope: FrameScope): ChildPackageInstall {
  const made = childInstalls.get(port);
  if (made) return made;
  const ask = childFramedAreaRequest<UiPackageInstallTarget, UiPackageInstallOutcome, PackageInstallUp, PackageInstallDown>(port, scope, {
    prefix: "package-install-", unavailable: PACKAGE_INSTALL_UNAVAILABLE, closedMessage: "Sheet closed", replaceAll: true,
    makeOpen: (id, target) => ({ type: "package-install-open", id, target: target && "keep" in target ? { keep: target.keep } : { bundle: target?.bundle, ...(target?.trial ? { trial: { ref: target.trial.ref } } : {}) } }),
    makeLayout: (id, box) => ({ type: "package-install-layout", id, box }),
    makeClose: id => ({ type: "package-install-close", id }),
    onShown: element => {
      element.setAttribute("role", "note");
      element.setAttribute("aria-label", uiText.text("common.package-install.install-confirmation-is-on-the-page"));
    },
    normalizeOutcome: outcome => outcome.status === "installed" ? { status: "installed", plugin_id: String(outcome.plugin_id) }
      : outcome.status === "failed" ? { status: "failed", code: String(outcome.code) } : { status: "cancelled" },
  });
  childInstalls.set(port, ask);
  return ask;
}
