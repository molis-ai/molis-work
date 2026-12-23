import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { ShelfItemRecord, ShelfMaterialUse } from "../../contract.js";
import { escText } from "./dom.js";

const uiText = globalThis.t;

/** Why it was left out, or why only part of it was read; nothing for a material used whole. */
export const useNote = (line: ShelfMaterialUse): string => line.used ? line.reason ?? "" : uiText.text("shelf.use.left-out", { reason: line.reason ?? "" });

const USE_LINES = 5;

/** How many of the picked materials went into a result, then every one that did not, or not whole. A run that broke made nothing of the rest. */
export function usePane({ material_use: lines = [], output_truncated, status }: Pick<ShelfItemRecord, "material_use" | "output_truncated"> & Partial<Pick<ShelfItemRecord, "status">>): string {
  const picks = lines.filter((line) => !line.inside), used = picks.filter((line) => line.used).length, left = picks.length - used;
  const summary = !picks.length || status === "failed" ? "" : '<p class="shelf-use-sum">' + escText(left ? uiText.text("shelf.use.summary", { used, left }) : uiText.text("shelf.use.summary-all", { used })) + "</p>";
  const rows = lines.filter((line) => line.reason || !line.used).map((line) => "<li><b>" + escText(line.source) + "</b> " + escText(useNote(line)) + "</li>");
  const list = (part: readonly string[]) => part.length ? "<ul>" + part.join("") + "</ul>" : "", more = rows.slice(USE_LINES);
  const body = summary + (output_truncated ? "<p>" + escText(uiText.text("shelf.ai.output-truncated")) + "</p>" : "") + list(rows.slice(0, USE_LINES))
    + (more.length ? "<details><summary>" + escText(uiText.text("shelf.use.more", { count: more.length })) + "</summary>" + list(more) + "</details>" : "");
  return body && '<div class="shelf-use" data-shelf-use>' + body + "</div>";
}
