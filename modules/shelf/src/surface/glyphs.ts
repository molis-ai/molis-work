import { format, icon } from "@molis-ai/molis-work-plugin-sdk/ui";

export function clockLabel(stamp: string | undefined): string {
  const when = new Date(stamp || "");
  return Number.isNaN(when.getTime()) ? "" : format.date(when.toISOString(), "time");
}

export const SHELF_GLYPH = {
  pdf: icon("file"),
  presentation: icon("presentation"),
  grid: icon("grid"),
  markdown: icon("note"),
  image: icon("image"),
  text: icon("text"),
  url: icon("link"),
  website: icon("globe"),
  file: icon("file"),
  folder: icon("folder"),
  copy: icon("copy"),
  hide: icon("x"),
  trash: icon("trash"),
  search: icon("search"),
  chevron: icon("chevron-down", "shelf-chev"),
  compare: icon("columns"),
  download: icon("download"),
  tray: icon("download"),
  talk: icon("message"),
  lines: icon("list"),
  alert: icon("alert"),
  plus: icon("plus"),
  more: icon("more"),
  clipboard: icon("clipboard"),
} as const;

export function toneForKind(kind: string, group = "material"): "slate" | "blue" | "ochre" | "plum" | "clay" {
  if (group === "clipboard") return kind === "url" ? "blue" : "slate";
  if (kind === "pdf") return "clay";
  if (kind === "image") return "plum";
  if (kind === "url" || kind === "website") return "blue";
  if (kind === "markdown" || kind === "text") return "slate";
  return "ochre";
}

export function glyphForKind(kind: string, name = ""): string {
  if (kind === "file") {
    const ext = name.split(".").pop()?.toLowerCase();
    if (ext === "ppt" || ext === "pptx" || ext === "odp") return SHELF_GLYPH.presentation;
    if (ext === "xlsx" || ext === "xls" || ext === "ods") return SHELF_GLYPH.grid;
  }
  if (kind === "pdf") return SHELF_GLYPH.pdf;
  if (kind === "image") return SHELF_GLYPH.image;
  if (kind === "markdown") return SHELF_GLYPH.markdown;
  if (kind === "text") return SHELF_GLYPH.text;
  if (kind === "url") return SHELF_GLYPH.url;
  if (kind === "website") return SHELF_GLYPH.website;
  if (kind === "folder") return SHELF_GLYPH.folder;
  return SHELF_GLYPH.file;
}

export function emptyMaterials(label: string): string {
  return `<li data-shelf-empty><button class="shelf-empty-line shelf-drop-line" type="button" data-shelf-pick>${SHELF_GLYPH.tray}<span>${label}</span></button></li>`;
}
