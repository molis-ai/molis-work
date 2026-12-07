import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SHELF_PROJECT_PLUGIN_ID, shelfManifest } from "@molis-ai/molis-work-module-shelf/surface";
import { shelfBoardSpecimens } from "@molis-ai/molis-work-module-shelf/board-specimens";
import { CODING_PROJECT_PLUGIN_ID, codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { codingBoardSpecimens } from "@molis-ai/molis-work-plugin-coding/board-specimens";
import { DIFF_PROJECT_PLUGIN_ID, diffManifest } from "@molis-ai/molis-work-plugin-diff";
import { diffBoardSpecimens } from "@molis-ai/molis-work-plugin-diff/board-specimens";

/** One fixed state of a plugin's own view, drawn by its own renderer from sample data for the dev component board. */
export interface PluginBoardSpecimen {
  readonly id: string;
  /** What the state is, in the page's language (through `text`). */
  readonly title: string;
  /** Where the page draws it: a directory column beside the main area, or the main area itself. */
  readonly place: "column" | "page";
  readonly html: string;
}

/** What the component board hands a specimen renderer: the page's own primitives and the sample language. */
export interface PluginBoardSpecimenPorts {
  escape(value: unknown): string;
  text(value: string, values?: Record<string, string | number>): string;
  icon(name: string): string;
  formatDate(value: string): string;
  /** The sample's own words (names, titles), apart from the interface's language. */
  readonly sample: "zh" | "en" | "mixed";
}

export interface BoardPluginSpecimenProvider {
  readonly project_plugin_id: string;
  readonly manifest: PluginManifest;
  readonly specimens: (ports: PluginBoardSpecimenPorts) => readonly PluginBoardSpecimen[];
}

/**
 * Dev-only registry of plugin/surface row specimens shown in `/__ui/catalog` (VUX-39, 113-B1).
 * Kept strictly in `@molis-ai/molis-work-design-board` (devDependencies only) so production
 * `PluginWorkbenchRegistration` carries no dev-board specimen hooks.
 */
export const DEV_BOARD_PLUGIN_SPECIMENS: readonly BoardPluginSpecimenProvider[] = [
  { project_plugin_id: SHELF_PROJECT_PLUGIN_ID, manifest: shelfManifest, specimens: shelfBoardSpecimens },
  { project_plugin_id: CODING_PROJECT_PLUGIN_ID, manifest: codingManifest, specimens: codingBoardSpecimens },
  { project_plugin_id: DIFF_PROJECT_PLUGIN_ID, manifest: diffManifest, specimens: diffBoardSpecimens },
];
