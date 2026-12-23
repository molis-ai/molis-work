import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { ShelfItemRecord, ShelfMaterialUse } from "../../contract.js";
import { escText } from "./dom.js";

const uiText = globalThis.t;

/** Why it was left out, or why only part of it was read; nothing for a material used whole. */
export const useNote = (line: ShelfMaterialUse): string => line.used ? line.reason ?? "" : uiText.text("shelf.use.left-out", { reason: line.reason ?? "" });

/** How many of the picked materials went into a result, then every one that did not, or not whole. */
export function usePane({ material_use: lines = [], output_truncated }: Pick<ShelfItemRecord, "material_use" | "output_truncated">): string {
  const picks = lines.filter((line) => !line.inside), used = picks.filter((line) => line.used).length;
  const noted = lines.filter((line) => line.reason || !line.used), left = picks.length - used;
  if (!picks.length && !output_truncated) return "";
  const summary = !picks.length ? "" : '<p class="shelf-use-sum">' + escText(left ? uiText.text("shelf.use.summary", { used, left }) : uiText.text("shelf.use.summary-all", { used })) + "</p>";
  const rows = noted.map((line) => "<li><b>" + escText(line.source) + "</b> " + escText(useNote(line)) + "</li>").join("")
    + (output_truncated ? "<li>" + escText(uiText.text("shelf.ai.output-truncated")) + "</li>" : "");
  return '<div class="shelf-use" data-shelf-use>' + summary + (rows ? "<ul>" + rows + "</ul>" : "") + "</div>";
}
