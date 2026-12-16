import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiAppearanceApplied, UiAppearanceApplyInput, UiAppearanceSelection, UiAppearanceView, UiEnvironmentProblem } from "@molis-ai/molis-work-contracts/platform/ui";
import { BASELINE_SPEC } from "@molis-ai/molis-work-design-system";
import { resolveUiEnvironment, type UiEnvironmentInput } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readStorageSpace } from "@molis-ai/molis-work-storage";
import { builtinAppearance, type ResolvedAppearance } from "./builtins.js";
import { appearanceErrors } from "./errors.js";
import { appearanceDocument } from "./replication.js";
import { readAppearanceRow, writeAppearanceRow } from "./state.js";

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
  (error instanceof Error && error.name === "AbortError") || (caller.signal?.aborted === true && error === caller.signal.reason);

/**
 * The Home's appearance choice (113 ⑩): read it, set it. Setting is idempotent and the last value written wins, so there is no revision,
 * receipt or undo ledger; going back is setting the earlier value again.
 */
export function createSelection(home: string, assertOpen: () => void, changed: () => void) {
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
