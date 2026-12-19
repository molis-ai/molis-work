import { shelfManifest } from "@molis-ai/molis-work-module-shelf/surface";
import { codingManifest, CODING_STYLES } from "@molis-ai/molis-work-plugin-coding";
import { diffManifest } from "@molis-ai/molis-work-plugin-diff";

/** VUX-39, 113-B1. Only the developer board knows its fixtures. The Host needs their names, styles and locale packs. */
// The row frame only needs these parts of the immutable dictionaries. It never opens the editor or loads project text.
export const DEV_BOARD_PLUGINS = {
  shelf: { manifest: shelfManifest, words: ["shelf.board-specimens.", "shelf.rows."] },
  coding: { manifest: codingManifest, stylesheet: CODING_STYLES, words: ["coding.board.", "coding.directory.", "coding.state.", "coding.phase.", "coding.session.short.", "coding.session.reconcile"] },
  diff: { manifest: diffManifest, words: ["diff."] },
};
