import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ActionError, bindActionHandler, type ActionExecutionContext, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { APPEARANCE_PROVIDER_ID, appearanceSelectionActions, type UiAppearanceApplied, type UiAppearanceApplyInput, type UiAppearanceSelection, type UiAppearanceView, type UiEnvironmentProblem } from "@molis-ai/molis-work-contracts/platform/ui";
import { BASELINE_SPEC } from "@molis-ai/molis-work-design-system";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk";
import { resolveUiEnvironment, type UiEnvironmentInput } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readStorageSpace, type VersionedFile } from "@molis-ai/molis-work-storage";
import { appearanceErrors, builtinAppearance, type ResolvedAppearance } from "./builtins.js";
import { appearanceDocument, readAppearanceRow, writeAppearanceRow } from "./state.js";

export { APPEARANCE_HOME_TABLES, appearanceSyncRevision } from "./state.js";

export const UI_LOCALE_RELATIVE_PATH = join("config", "ui-locale.json");
const SCHEMA_VERSION = 1;

/** Postel-tolerant locale file reader: accepts any `schema_version` (including future versions) and ignores unknown keys. */
export const UI_LOCALE_FILE: VersionedFile<{ readonly locale: string }> = {
  version: SCHEMA_VERSION, field: "schema_version",
  parse: (value) => {
    const stored = value as { readonly locale?: unknown } | null;
    if (!stored || typeof stored !== "object" || typeof stored.locale !== "string") throw new Error("ui-locale.json is not a valid locale record");
    return { locale: stored.locale };
  },
};

export interface AppearanceLocaleOptions<Locale extends string> {
  readonly defaultLocale: Locale;
  readonly isSupported: (value: unknown) => value is Locale;
  readonly readFailed: (file: string, error: unknown) => void;
  readonly writeFailed: (file: string, error: unknown) => void;
  readonly writeSucceeded: (file: string) => void;
}

interface Remembered<Locale extends string> {
  readonly locale: Locale | null;
}

/** Remembers what was last used for work that has no page. Page and native-window choices stay in their own entry points. */
export function createLocaleMemory<Locale extends string>(home: string, options: AppearanceLocaleOptions<Locale>) {
  const file = join(home, UI_LOCALE_RELATIVE_PATH);
  let remembered: Remembered<Locale> | undefined;

  function parse(text: string): Remembered<Locale> {
    const { locale } = UI_LOCALE_FILE.parse(JSON.parse(text));
    if (!options.isSupported(locale)) throw new Error("ui-locale.json does not contain a supported locale");
    return { locale };
  }

  function load(): Remembered<Locale> | null {
    if (remembered) return remembered;
    let text: string | undefined;
    try { text = readFileSync(file, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") { options.readFailed(file, error); return null; }
    }
    let found: Remembered<Locale> = { locale: null };
    // A damaged file is an empty record, which the next explicit language change replaces.
    if (text !== undefined) try { found = parse(text); } catch (error) { options.readFailed(file, error); }
    return remembered = found;
  }

  return {
    read: (): Locale | null => load()?.locale ?? null,
    lastUsed: (): Locale => load()?.locale ?? options.defaultLocale,
    remember(locale: unknown): void {
      if (!options.isSupported(locale)) return;
      const current = load();
      if (!current || current.locale === locale) return;
      try {
        mkdirSync(dirname(file), { recursive: true });
        const staging = `${file}.${process.pid}.tmp`;
        writeFileSync(staging, `${JSON.stringify({ schema_version: SCHEMA_VERSION, locale }, null, 2)}\n`, { mode: 0o600 });
        renameSync(staging, file);
        options.writeSucceeded(file);
        remembered = { locale };
      } catch (error) { options.writeFailed(file, error); }
    },
  };
}

type Catalog = ReturnType<typeof builtinAppearance>;
type Projection = { readonly selection: UiAppearanceSelection; readonly appearance: ResolvedAppearance; readonly problems: readonly UiEnvironmentProblem[] };
/** The stored choice (null when none, or when it cannot be read) and what the Home shows for it. */
type Current = { readonly chosen: UiAppearanceSelection | null; readonly projection: Projection };

/** A choice that no longer resolves falls back to the baseline and says why; the stored choice is left as it was. */
function effective(chosen: UiAppearanceSelection | null, catalog: Catalog): Projection {
  const baseline = { selection: catalog.baselineSelection, appearance: catalog.baseline };
  if (!chosen) return { ...baseline, problems: catalog.problems };
  const resolved = catalog.resolve(chosen);
  return resolved.appearance
    ? { selection: chosen, appearance: resolved.appearance, problems: catalog.problems }
    : { ...baseline, problems: [...catalog.problems, ...resolved.problems] };
}

function display({ selection, appearance: { definition, skin, font, mono }, problems }: Projection, locale: UiEnvironmentInput["locale"]) {
  const snapshot = resolveUiEnvironment({ spec: BASELINE_SPEC, skin: definition, locale, problems,
    ...(selection.font.policy === "pinned" ? { font: font.ref } : {}),
    ...(selection.mono ? { mono: mono.ref } : {}) });
  return { snapshot, skin, font, mono } as const;
}

const aborted = (error: unknown, caller: ActionExecutionContext) =>
  isAbortError(error) || (caller.signal?.aborted === true && error === caller.signal.reason);

/**
 * The Home's appearance choice (113 ⑩): read it, set it. Setting is idempotent and the last value written wins, so there is no revision,
 * receipt or undo ledger; going back is setting the earlier value again.
 */
function createSelection(home: string, assertOpen: () => void, changed: () => void) {
  let cached: Current | undefined;
  const changedBySync = () => {
    cached = undefined;
    changed();
  };

  function read(): Current {
    assertOpen();
    const catalog = builtinAppearance();
    try {
      const { selection } = readAppearanceRow(home);
      return cached = { chosen: selection, projection: effective(selection, catalog) };
    } catch (error) {
      // Nothing to cache: the next read tries the block again.
      const detail = error instanceof ActionError ? error.code : undefined;
      return { chosen: null, projection: { selection: catalog.baselineSelection, appearance: catalog.baseline,
        problems: [...catalog.problems, { code: "appearance.state_unreadable", subject: "home.db#appearance_selection", ...(detail ? { detail } : {}) }] } };
    }
  }

  function current(locale: UiEnvironmentInput["locale"]) {
    assertOpen();
    const { projection } = cached ?? read();
    return { selection: projection.selection, ...display(projection, locale) } as const;
  }

  async function commit(caller: ActionExecutionContext, selection: UiAppearanceSelection): Promise<UiAppearanceApplied> {
    assertOpen();
    const catalog = builtinAppearance();
    const { problems } = catalog.resolve(selection);
    if (problems.length) throw appearanceErrors.selection_unavailable("Appearance selection no longer resolves", { key: "workbench.appearance.error.selection-unavailable" }, { problems });
    await caller.beforeEffect();
    // Runs again inside the write's transaction, so a call cancelled or revoked by then writes nothing (C-09).
    const check = () => {
      caller.assert_authority_current?.();
      caller.signal?.throwIfAborted();
      assertOpen();
    };
    check();
    const space = readStorageSpace(home);
    cached = undefined;
    try {
      if (space?.kind === "personal" && space.ownerUserId) {
        appearanceDocument(home, space.spaceId, space.ownerUserId, check, () => {}).update(selection);
      } else {
        writeAppearanceRow(home, check, current => ({ selection, sync: current.sync }));
      }
    } catch (error) {
      if (error instanceof ActionError || aborted(error, caller)) throw error;
      throw appearanceErrors.write_failed("Failed to save appearance selection", { key: "workbench.appearance-entry.save-failed" }, {});
    }
    cached = { chosen: selection, projection: effective(selection, catalog) };
    changed();
    return { selection: structuredClone(selection) };
  }

  return {
    replica: (spaceId: string, actor: string, authorize: () => void) =>
      appearanceDocument(home, spaceId, actor, () => {
        assertOpen();
        authorize();
      }, changedBySync).replica,
    get(): UiAppearanceView {
      const { chosen, projection } = read();
      return structuredClone({ selection: chosen, effective_selection: projection.selection, builtins: builtinAppearance().builtins, problems: projection.problems });
    },
    current,
    snapshot: (locale: UiEnvironmentInput["locale"]) => current(locale).snapshot,
    preview(selection: UiAppearanceSelection, locale: UiEnvironmentInput["locale"]) {
      assertOpen();
      const catalog = builtinAppearance(), { appearance, problems } = catalog.resolve(selection);
      if (!appearance) throw appearanceErrors.selection_unavailable("Appearance selection no longer resolves", { key: "workbench.appearance.error.selection-unavailable" }, { problems });
      return display({ selection, appearance, problems: catalog.problems }, locale);
    },
    apply({ choice }: UiAppearanceApplyInput, caller: ActionExecutionContext): Promise<UiAppearanceApplied> {
      return commit(caller, choice.kind === "restore" ? builtinAppearance().baselineSelection : structuredClone(choice.selection));
    },
  };
}

/** The checked installation supplies the same definitions to the resource endpoint and to each Home. */
export const installedAppearance = (selection: UiAppearanceSelection) => builtinAppearance().resolve(selection).appearance;
export const installedAppearanceChoices = () => builtinAppearance().builtins;

export interface AppearanceOptions<Locale extends string> {
  readonly locale: AppearanceLocaleOptions<Locale>;
  readonly listenerFailed: (error: unknown) => void;
}

export function createAppearanceOwner<Locale extends string>(home: string, options: AppearanceOptions<Locale>) {
  let open = true;
  const listeners = new Set<() => void>();
  const assertOpen = () => {
    if (!open) throw new ActionError("actions.host_closed", "Appearance service closed", { text_key: "common.error.unavailable" });
  };
  const selection = createSelection(home, assertOpen, () => {
    for (const listener of listeners) {
      try { listener(); } catch (error) { options.listenerFailed(error); }
    }
  });
  const locale = createLocaleMemory(home, options.locale);

  return {
    locale: {
      read: () => locale.read(),
      lastUsed: () => locale.lastUsed(),
      remember: (value: unknown) => { if (open) locale.remember(value); },
    },
    current: selection.current,
    snapshot: selection.snapshot,
    preview: selection.preview,
    replica: selection.replica,
    subscribe(listener: () => void): () => void {
      assertOpen();
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    provider(): ActionProviderRegistration {
      const { get, apply } = appearanceSelectionActions;
      return {
        provider: { provider_id: APPEARANCE_PROVIDER_ID, kind: "system", title: "外观", title_text: { owner: "workbench", key: "workbench.provider.appearance" } },
        definitions: [get, apply],
        handlers: [
          bindActionHandler(get, () => selection.get()),
          bindActionHandler(apply, (input, caller) => selection.apply(input, caller)),
        ],
      };
    },
    close(): void { open = false; listeners.clear(); },
  };
}

export type AppearanceOwner<Locale extends string> = ReturnType<typeof createAppearanceOwner<Locale>>;
