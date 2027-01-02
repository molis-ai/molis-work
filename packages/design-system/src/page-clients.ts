import { readFileSync } from "node:fs";
import type { ActionReference, ActionSubject, WorkEventView, WorkEventWindow } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FormKind, OwnedPresentationObject, PresentationValueItem } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { HomeBlockWidth, HomeLayoutState, HomePiece, HomeViewOffer, SurfaceBlockOffer, SurfaceBlockResult, SurfaceCorrectionInput, SurfaceDescription, SurfaceInstallationRef, SurfaceSlot } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { PresentationFormValues } from "@molis-ai/molis-work-plugin-sdk/ui";
import { DEVICE_PREFERENCES_CLIENT_SCRIPT } from "./preferences.js";
import { SELECT_MENU_CLIENT_SCRIPT } from "./select-menu-client.js";
import { STATE_RING_CLIENT_SCRIPT } from "./state-ring-client.js";
import { DESKTOP_TITLEBAR_STYLES, DIRECTORY_LEDGER_STYLES, NAVIGATION_OWNERSHIP_STYLES, WORKSPACE_PANES_STYLES } from "./styles/chrome-layout.js";
import { COSS_CONTROL_STYLES } from "./styles/controls.js";
import { FOUNDATION_STYLES } from "./styles/foundation.js";
import { MICRO_INTERACTION_CLIENT_SCRIPT } from "./styles/micro-interactions.js";
import { ARRIVAL_COMPONENT_STYLES } from "./styles/motion-finish.js";
import { PRIMITIVE_STYLES } from "./styles/primitives.js";

/**
 * The design system's page programs written as TypeScript (`src/browser/`, tsconfig.browser.json), bundled by esbuild into
 * `dist/` when the package builds. This reads them from `dist/` whether it runs built or from source (a preview script
 * importing `src/index.ts`). The stylesheets that go with them read only the baseline files in `resources/` (`baseline.ts`), which
 * need no build, so a style alone never needs one either.
 */
/** `window.molisFollow`, one owner for a growing conversation's scroll (`browser/scroll-follow.ts`, VUX-26). */
export const SCROLL_FOLLOW_CLIENT_SCRIPT = readFileSync(new URL("../dist/scroll-follow-client.js", import.meta.url), "utf8").trim();
/** `window.molisShowMore`, the one show-more for long lists (`browser/show-more.ts`, VUX-08). */
export const SHOW_MORE_CLIENT_SCRIPT = readFileSync(new URL("../dist/show-more-client.js", import.meta.url), "utf8").trim();
/** `window.molisMediaZoom`, the one media preview zoom (`browser/media-zoom.ts`, VUX-32). */
export const MEDIA_ZOOM_CLIENT_SCRIPT = readFileSync(new URL("../dist/media-zoom-client.js", import.meta.url), "utf8").trim();
/** `window.molisStreamText`, streamed replies keep unchanged nodes (`browser/stream-text.ts`, VUX-14/15). */
export const STREAM_TEXT_CLIENT_SCRIPT = readFileSync(new URL("../dist/stream-text-client.js", import.meta.url), "utf8").trim();
/** `window.molisFit`, intrinsic sizing for fields that grow with what is written (`browser/field-fit.ts`, VUX-16). */
export const FIELD_FIT_CLIENT_SCRIPT = readFileSync(new URL("../dist/field-fit-client.js", import.meta.url), "utf8").trim();
/** `window.molisRovingFocus`, one roving tab stop for groups (`browser/roving-focus.ts`, VUX-28). */
export const ROVING_FOCUS_CLIENT_SCRIPT = readFileSync(new URL("../dist/roving-focus-client.js", import.meta.url), "utf8").trim();
/** `window.molisFloatingDetails`, close a floating details layer (`browser/floating-details.ts`, VUX-29). */
export const FLOATING_DETAILS_CLIENT_SCRIPT = readFileSync(new URL("../dist/floating-details-client.js", import.meta.url), "utf8").trim();
/** `window.molisTip`, the one tooltip (`browser/tip.ts`, VUX-05). */
export const TIP_CLIENT_SCRIPT = readFileSync(new URL("../dist/tip-client.js", import.meta.url), "utf8").trim();
/** `window.molisOnDemandHelp`, shared Scheme A on-demand help controller (`browser/on-demand-help.ts`, VUX-55). */
export const ON_DEMAND_HELP_CLIENT_SCRIPT = readFileSync(new URL("../dist/on-demand-help-client.js", import.meta.url), "utf8").trim();
/** `window.molisDropZone`, one drop-zone child/drag-leave owner (`browser/drop-zone.ts`, VUX-18). */
export const DROP_ZONE_CLIENT_SCRIPT = readFileSync(new URL("../dist/drop-zone-client.js", import.meta.url), "utf8").trim();
/** `window.molisReflow`, one measured reflow for chips and rows (`browser/reflow.ts`, VUX-16/18). */
export const REFLOW_CLIENT_SCRIPT = readFileSync(new URL("../dist/reflow-client.js", import.meta.url), "utf8").trim();
/** Shared feedback helpers (`window.molisBusy`, `molisToast`, `molisAutosave`, `molisOptimisticToggle`, `molisEnhanceDateInputs`). */
export const FEEDBACK_CLIENT_SCRIPT = readFileSync(new URL("../dist/feedback-client.js", import.meta.url), "utf8").trim();
/** The overflow fade's sensor (`browser/overflow-fade.ts`, VUX-27). */
export const OVERFLOW_FADE_CLIENT_SCRIPT = readFileSync(new URL("../dist/overflow-fade-client.js", import.meta.url), "utf8").trim();
/** `window.molisCopy`, the one copy feedback (`browser/copy-feedback.ts`, VUX-19). */
export const COPY_FEEDBACK_CLIENT_SCRIPT = readFileSync(new URL("../dist/copy-feedback-client.js", import.meta.url), "utf8").trim();
/** A menu anchored under its button, in the top layer (`browser/anchored-menu.ts`): the AI kit state block's menu. */
export const ANCHORED_MENU_CLIENT_SCRIPT = readFileSync(new URL("../dist/anchored-menu-client.js", import.meta.url), "utf8").trim();
/** The craft layer's presentation (`browser/craft-finish.ts`): arrival, landing washes, the completion moment and `window.molisCraft`. */
export const CRAFT_FINISH_CLIENT_SCRIPT = readFileSync(new URL("../dist/craft-finish-client.js", import.meta.url), "utf8").trim();
/** The flight behind `molisCraft.transfer` (`browser/transfer-client.ts`), for the workbench and complete pages; frames go without. */
export const TRANSFER_CLIENT_SCRIPT = readFileSync(new URL("../dist/transfer-client.js", import.meta.url), "utf8").trim();
/** `window.molisWorkLookFade`, the fade when a look is put to use. */
export const LOOK_FADE_CLIENT_SCRIPT = readFileSync(new URL("../dist/look-fade-client.js", import.meta.url), "utf8").trim();
/** The unified input's program (`browser/composer.ts`, specs/unified-input-voice §3.1, K2): one shared file, `/assets/molis-work-composer.js`. */
export const COMPOSER_CLIENT_SCRIPT = readFileSync(new URL("../dist/composer-client.js", import.meta.url), "utf8").trim();
/** `window.molisComposer` in a page's own script (`browser/composer-loader.ts`): fetches the program on the first mount. */
export const COMPOSER_LOADER_CLIENT_SCRIPT = readFileSync(new URL("../dist/composer-loader-client.js", import.meta.url), "utf8").trim();
/** The Workbench document's draft sweep (`browser/composer-sweep.ts`, UIC-10). */
export const COMPOSER_SWEEP_CLIENT_SCRIPT = readFileSync(new URL("../dist/composer-sweep-client.js", import.meta.url), "utf8").trim();

export {
  MOLIS_WORK_DENSITY_STORAGE_KEY,
  MOLIS_WORK_TERMINAL_THEME_STORAGE_KEY,
  MOLIS_WORK_THEME_STORAGE_KEY,
  THEME_BOOTSTRAP_SCRIPT,
} from "./preferences.js";

export { DEVICE_PREFERENCES_CLIENT_SCRIPT } from "./preferences.js";

/** Shared foundation, before the control overlay. */
const FOUNDATION_LAYERS = [
  "\n",
  FOUNDATION_STYLES,
  WORKSPACE_PANES_STYLES,
  DIRECTORY_LEDGER_STYLES,
  NAVIGATION_OWNERSHIP_STYLES,
  DESKTOP_TITLEBAR_STYLES,
].join("");

/** Complete pages place their control overlay after product CSS, exactly once. */
export const VISUAL_FOUNDATION_PAGE_STYLES = FOUNDATION_LAYERS + ARRIVAL_COMPONENT_STYLES;
/** Standalone consumers, including the catalog, retain the complete original cascade. */
export const VISUAL_FOUNDATION_STYLES = FOUNDATION_LAYERS + COSS_CONTROL_STYLES + PRIMITIVE_STYLES + ARRIVAL_COMPONENT_STYLES;

/** Theme preferences plus the measured micro-interactions; every page renderer inlines this. */
export const VISUAL_FOUNDATION_CLIENT_SCRIPT = `${DEVICE_PREFERENCES_CLIENT_SCRIPT}${MICRO_INTERACTION_CLIENT_SCRIPT}${OVERFLOW_FADE_CLIENT_SCRIPT}
${COPY_FEEDBACK_CLIENT_SCRIPT}${FEEDBACK_CLIENT_SCRIPT}${SCROLL_FOLLOW_CLIENT_SCRIPT}${SHOW_MORE_CLIENT_SCRIPT}${MEDIA_ZOOM_CLIENT_SCRIPT}${STREAM_TEXT_CLIENT_SCRIPT}${FIELD_FIT_CLIENT_SCRIPT}${ROVING_FOCUS_CLIENT_SCRIPT}${FLOATING_DETAILS_CLIENT_SCRIPT}${TIP_CLIENT_SCRIPT}${REFLOW_CLIENT_SCRIPT}${SELECT_MENU_CLIENT_SCRIPT}${CRAFT_FINISH_CLIENT_SCRIPT}${TRANSFER_CLIENT_SCRIPT}${STATE_RING_CLIENT_SCRIPT}${ON_DEMAND_HELP_CLIENT_SCRIPT}`;

export { COSS_CONTROL_STYLES, PLUGIN_COSS_CONTROL_STYLES } from "./styles/controls.js";
export { PLUGIN_FOUNDATION_STYLES } from "./styles/foundation.js";
export { PRIMITIVE_STYLES, PRIMITIVE_PLUGIN_STYLES } from "./styles/primitives.js";
export { MOTION_STYLES, PLUGIN_MOTION_STYLES } from "./styles/motion-finish.js";
export { ARRIVAL_COMPONENT_STYLES, FILE_LIST_STYLES } from "./styles/motion-finish.js";
export { INTERACTION_TEXTURE_STYLES } from "./styles/interaction.js";
export { MICRO_INTERACTION_STYLES, MICRO_INTERACTION_CLIENT_SCRIPT } from "./styles/micro-interactions.js";
export { CRAFT_FINISH_STYLES } from "./styles/craft-finish.js";

/** Display data attached to the workbench HTTP response. The composition contract itself still carries references. */
export interface SurfaceHomeRowDisplay {
  owner: string;
  subject: ActionSubject;
  installation: SurfaceInstallationRef;
  declaration: OwnedPresentationObject;
  /** A title projected from the original reader for an object without a presentation declaration. */
  fallback?: true;
  read: Pick<PresentationValueItem, "revision" | "state" | "values" | "read_at"> | { state: "unreadable" };
}
/**
 * Which shown positions take their words from one exact source, by an opaque grant the shell reads only through the locale entry
 * (surface-composition §14.6). It is not a page, an action or a form credential.
 */
export interface SurfaceHomeText { ref: string; owner: string; positions: readonly string[]; partition_id?: string | null }
export interface HomeRecentOwner { owner: string; partition: string | null }
export interface SurfaceHomeDisplay extends SurfaceDescription {
  /** Source-declared events read by Home, with the same window used to recheck a click. Absent on other surfaces. */
  recent?: { window: WorkEventWindow; events: Array<HomeRecentOwner & Pick<WorkEventView, "id" | "event_id" | "source" | "origin" | "title" | "summary" | "occurred_at" | "open">>; issues: Array<HomeRecentOwner & { message: string }> };
  /** The actual installation partitions represented by the visible plugin cards. */
  slice_partitions?: Readonly<Record<string, readonly (string | null)[]>>;
  /** The unique overview reader, including one still finishing after the first screen. */
  overview_partitions?: Readonly<Record<string, string | null>>;
  surface_text?: readonly SurfaceHomeText[];
  position?: { kind: SurfaceSlot["kind"]; forms: readonly FormKind[]; pin: boolean; reasons?: readonly (OwnedTextRef | null | undefined)[] };
  object_restore_available?: true;
  /** The home only, on a whole read: the person's layout (`surfaces.home-layout.read@1`). A slice keeps the one the page has. */
  layout?: HomeLayoutState;
  /** The home only, on a whole read: the person's own contents that blocks of their layout show, by piece id. */
  pieces?: Readonly<Record<string, HomePiece>>;
  /** The pieces that go to none of the person's other devices: something in them looks like a credential or a place on this computer (C-02). */
  stays_here?: readonly string[];
  /** The home only, on a whole read: what the plugins running here draw themselves and offer for it. */
  views?: readonly HomeViewOffer[];
  display: {
    owners: Record<string, PresentationFormValues["ownerDisplay"]>;
    /** Where each owner's own page is in the shell (the key of its row on the start page), for the owners that have one. */
    shell_keys?: Record<string, string>;
    rows: SurfaceHomeRowDisplay[];
  };
}

/** The arrangement after a change, with what its shown blocks point at. */
export type HomeLayoutAnswer = HomeLayoutState & Pick<SurfaceHomeDisplay, "pieces" | "stays_here">;
/** One thing the page can show, as a model is told of it; `ref` is this one question's own. */
/** `about`: the object whose name is in this place's own, so one the person keeps from AI is not named to a model. */
export interface HomePlace { ref: string; name: string; kind: string; stands: boolean; width: number; looks?: string[]; look?: string; count?: number; holds?: string; about?: { kind: string; id: string } }
/** Earlier instructions interrupted before they could take effect, for this target alone. */
interface HomeRequest { request: string; previous_requests?: string[] }
export interface HomeArrangeAsk extends HomeRequest { places: HomePlace[] }
/** An arrangement as a proposal, in the refs of the question: what is named in neither list stays as it is. */
export interface HomeArrangement { blocks: { ref: string; width?: HomeBlockWidth; look?: string; count?: number }[]; in_order: boolean; away: string[]; why: string }
export interface HomePageSource { html: string; css: string; js: string }
/** What a drawn block reads of the page: every object on it, by the names its plugin gives the values. */
export interface HomePageData { items: { plugin: string; plugin_id: string; kind: string; id: string; title: string; values: Record<string, unknown> }[] }
export interface HomeDrawAsk extends HomeRequest { current?: HomePageSource; problem?: string; page_data?: HomePageData }
export interface HomeDrawing extends HomePageSource { name: string }
/** What the Host showed. A drawn block runs `input` directly. A kept card sends `preview` for comparison with its current action. */
export interface HomeActionCard { html: string; reference: Required<ActionReference>; input: unknown; preview?: string }
/** The figures of the home, read after the page itself and again when their plugin says something changed. By block id. */
export interface HomeFiguresAnswer { figures: Record<string, SurfaceBlockResult>; surface_text?: readonly SurfaceHomeText[] }
/** What the plugins here offer to put on the page. */
export interface HomeOffersAnswer { blocks: SurfaceBlockOffer[]; surface_text?: readonly SurfaceHomeText[] }

export type SurfaceDisplayCorrection = Omit<SurfaceCorrectionInput, "slot" | "position">;
