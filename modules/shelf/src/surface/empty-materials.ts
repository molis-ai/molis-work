import { SHELF_GLYPH } from "./glyphs.js";

export function emptyMaterials(label: string): string {
  return `<li data-shelf-empty><button class="shelf-empty-line shelf-drop-line" type="button" data-shelf-pick>${SHELF_GLYPH.tray}<span>${label}</span></button></li>`;
}
