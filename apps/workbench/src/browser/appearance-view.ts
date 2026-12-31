import type { UiDefinitionRef, UiDevicePreferences, UiEnvironmentSnapshot, UiLocalePack, UiProjectedLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import type { WorkbenchAppearance } from "../settings-appearance.js";
import { format, installUiText, listArg, numberArg, say, sentTextOwner, t as uiText, textOwnerIndex, withDevicePreferences, WORKBENCH_TEXT_OWNER, type TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";

export type AppearanceProjection = Pick<WorkbenchAppearance, "snapshot" | "stylesheet">;
export type AppearanceDimension = "skin" | "font" | "mono";
export const appearanceRef = ({ id, revision }: UiDefinitionRef): string => `${id}@${revision}`;

export function readDocumentAppearance(): WorkbenchAppearance | null {
  const node = document.getElementById("ui-environment");
  if (!node?.dataset.selection) return null;
  return { snapshot: JSON.parse(node.textContent ?? ""), stylesheet: node.dataset.stylesheet || null,
    selection: JSON.parse(node.dataset.selection) };
}

export function setAppearanceScope(root: HTMLElement, snapshot: UiEnvironmentSnapshot): void {
  Object.assign(root.dataset, { uiSkin: appearanceRef(snapshot.skin), uiFont: appearanceRef(snapshot.font.scheme), uiMono: appearanceRef(snapshot.font.mono) });
}

export function documentDevice(): UiDevicePreferences {
  const { theme, resolvedTheme, density, terminalTheme, resolvedTerminalTheme } = document.documentElement.dataset;
  return {
    theme: theme === "light" || theme === "dark" ? theme : "system",
    resolved_theme: resolvedTheme === "dark" ? "dark" : "light",
    density: density === "compact" ? density : "standard",
    terminal_theme: terminalTheme === "light" || terminalTheme === "dark" ? terminalTheme : "auto",
    resolved_terminal_theme: resolvedTerminalTheme === "dark" ? "dark" : "light",
    reduced_motion: matchMedia("(prefers-reduced-motion: reduce)").matches,
  };
}

export const withDocumentDevice = (snapshot: UiEnvironmentSnapshot): UiEnvironmentSnapshot =>
  withDevicePreferences(snapshot, documentDevice());

type DocumentAppearanceProblem = "partial" | "loading-failed";

/** Keep the visible projection and its device preferences in the document's existing snapshot element. */
export function mountDocumentAppearance(initial: WorkbenchAppearance, report: (problem: DocumentAppearanceProblem | null) => void) {
  const data = document.getElementById("ui-environment")!;
  let rendered = withDocumentDevice(initial.snapshot), generation = 0;
  let problem: DocumentAppearanceProblem | null = null;
  const status = (next: DocumentAppearanceProblem | null) => {
    problem = next;
    report(next);
  };
  const deviceChanged = () => {
    rendered = withDocumentDevice(rendered);
    data.textContent = JSON.stringify(rendered);
  };
  data.textContent = JSON.stringify(rendered);
  new MutationObserver(deviceChanged).observe(document.documentElement, { attributes: true,
    attributeFilter: ["data-theme", "data-resolved-theme", "data-density", "data-terminal-theme", "data-resolved-terminal-theme"] });
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", deviceChanged);

  const failed = (turn: number) => {
    if (turn === generation) status("loading-failed");
  };
  if (initial.stylesheet) {
    const turn = generation;
    void prepareAppearance(initial).catch(() => failed(turn));
  }
  if (initial.snapshot.problems.length) status("partial");

  return {
    present(next: WorkbenchAppearance) {
      const turn = ++generation;
      const commit = () => {
        if (turn !== generation) return;
        const snapshot = withDocumentDevice(next.snapshot);
        setAppearanceScope(document.documentElement, snapshot);
        data.textContent = JSON.stringify(snapshot);
        data.dataset.stylesheet = next.stylesheet ?? "";
        data.dataset.selection = JSON.stringify(next.selection);
        const previous = rendered;
        rendered = snapshot;
        announceAppearance(snapshot, previous);
        status(next.snapshot.problems.length ? "partial" : null);
      };
      if (rendered.revision === next.snapshot.revision && !problem) { commit(); return; }
      void prepareAppearance(next).then(() => {
        if (turn === generation) globalThis.molisWorkLookFade(commit);
      }, () => failed(turn));
    },
    dismissProblem() { status(null); },
  };
}

export function announceAppearance(snapshot: UiEnvironmentSnapshot, previous: UiEnvironmentSnapshot): void {
  const changed: AppearanceDimension[] = [];
  if (appearanceRef(snapshot.skin) !== appearanceRef(previous.skin)) changed.push("skin");
  if (appearanceRef(snapshot.font.scheme) !== appearanceRef(previous.font.scheme) || snapshot.font.policy !== previous.font.policy) changed.push("font");
  if (appearanceRef(snapshot.font.mono) !== appearanceRef(previous.font.mono)) changed.push("mono");
  if (changed.length) window.dispatchEvent(new CustomEvent("molis-work:ui-environment-changed", { detail: { revision: snapshot.revision, changed } }));
}

interface AppearanceSheetState {
  pending?: { href: string; ready: Promise<void> };
  refreshFaces: boolean;
}

const appearanceSheets = /* @__PURE__ */ new WeakMap<Document, AppearanceSheetState>();
function sheetState(page: Document): AppearanceSheetState {
  let state = appearanceSheets.get(page);
  if (!state) { state = { refreshFaces: false }; appearanceSheets.set(page, state); }
  return state;
}

/** Only a preparation that checks fonts replaces an already loaded sheet after a face failure. */
export function ensureAppearanceSheet(href: string | null, page = document, prepareFonts = false): Promise<void> {
  if (!href) return Promise.resolve();
  const state = sheetState(page);
  if (state.pending?.href === href) return state.pending.ready;
  const prior = page.querySelector<HTMLLinkElement>("link[data-ui-appearance-sheet]");
  if (prior?.getAttribute("href") === href && prior.sheet && !(prepareFonts && state.refreshFaces)) return Promise.resolve();
  const link = page.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  const ready = new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (loaded: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (state.pending?.ready !== ready) { link.remove(); resolve(); return; }
      state.pending = undefined;
      if (!loaded) { link.remove(); reject(new Error("appearance stylesheet")); return; }
      prior?.remove();
      link.dataset.uiAppearanceSheet = "";
      state.refreshFaces = false;
      resolve();
    };
    const timeout = setTimeout(() => finish(false), 12_000);
    link.addEventListener("load", () => finish(true), { once: true });
    link.addEventListener("error", () => finish(false), { once: true });
    page.head.append(link);
  });
  state.pending = { href, ready };
  return ready;
}

function checkFonts(scope: HTMLElement, sample: string): Promise<void> {
  const page = scope.ownerDocument;
  const style = page.defaultView?.getComputedStyle(scope), families = style?.getPropertyValue("--mw-shipped-families").trim();
  if (!families || families === "none") return Promise.resolve();
  const weights = new Set(["body", "control", "title"].map(role => style?.getPropertyValue(`--weight-${role}`).trim() || "400"));
  return new Promise((resolve, reject) => {
    const failed = () => { sheetState(page).refreshFaces = true; reject(new Error("appearance font")); };
    const timer = setTimeout(failed, 12_000);
    void Promise.all([...weights].map(weight => page.fonts.load(`${weight} 1em ${families}`, sample))).then(
      () => { clearTimeout(timer); resolve(); }, () => { clearTimeout(timer); failed(); },
    );
  });
}

/** A document prepares new faces in a probe before touching its live root. The specimen can prepare in its own scope. */
export async function prepareAppearance({ snapshot, stylesheet }: AppearanceProjection, canvas?: HTMLElement, page = canvas?.ownerDocument ?? document): Promise<void> {
  if (canvas) setAppearanceScope(canvas, snapshot);
  await ensureAppearanceSheet(stylesheet, page, true);
  if (!stylesheet) return;
  const scope = canvas ?? page.createElement("span");
  if (!canvas) {
    setAppearanceScope(scope, snapshot);
    scope.hidden = true;
    page.body.append(scope);
  }
  const sample = (() => {
    try { return uiText.text("common.appearance.font-sample"); }
    catch { return "Aa 123"; }
  })();
  try { await checkFonts(scope, sample); }
  finally { if (!canvas) scope.remove(); }
}

/**
 * Whose keys `t` finds in a pack of this realm: the workbench's own words by the platform's owner, any other owner's by the `prefix` the Host
 * projected with it (`UiProjectedLocalePack`). A pack with no prefix the Host vouched for stays out of `t`'s index: its keys read as unavailable,
 * never as another owner's words, and bound references (`say`) still find them.
 */
const packOwner = (pack: UiLocalePack): TextOwner | null => pack.owner === WORKBENCH_TEXT_OWNER.owner ? WORKBENCH_TEXT_OWNER
  : sentTextOwner(pack.owner, (pack as Partial<UiProjectedLocalePack>).prefix);

/**
 * A document answers only from the packs the Host projected into this realm, in the one language it was opened in. `select` adds packs that
 * arrive later (a settings panel or a home's word grants); switching language reloads the document instead.
 */
export function installLanguageText(locale: string, initialPacks: readonly UiLocalePack[], intlLocale?: (tag: string) => string | undefined, assistant?: () => string | undefined) {
  let packs = initialPacks;
  let prefixes: ReadonlyMap<string, string> = new Map<string, string>();
  const select = (projection: readonly UiLocalePack[]) => {
    prefixes = textOwnerIndex(projection.flatMap(pack => packOwner(pack) ?? [])).prefixes;
    packs = projection;
  };
  select(initialPacks);
  installUiText({
    locale: () => locale,
    intlLocale: tag => intlLocale?.(tag),
    noContext: () => "default",
    ownerOfPrefix: prefix => prefixes.get(prefix) ?? null,
    message(owner, key, tag) {
      const words = packs.find(pack => pack.owner === owner && pack.locale === tag)?.messages;
      return words && Object.hasOwn(words, key) ? words[key]! : null;
    },
    defaultLocale: owner => packs.find(pack => pack.owner === owner)?.locale ?? null,
    assistantName(tag) {
      const word = assistant?.() || packs.find(pack => pack.owner === WORKBENCH_TEXT_OWNER.owner && pack.locale === tag)?.messages["common.assistant.name"];
      return typeof word === "string" ? word : "Assistant";
    },
  });
  Object.assign(globalThis, { t: uiText, say, format, listArg, numberArg });
  return { select };
}
