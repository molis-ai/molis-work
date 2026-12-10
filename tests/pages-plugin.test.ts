import { pageText } from "./fixtures/page-text.js";
import { pluginDocuments } from "./fixtures/plugin-documents.js";
import { pagesTestPorts } from "./fixtures/pages-actions.js";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { pagesBodyContent } from "@molis-ai/molis-work-plugin-pages/contract";
import { openTestHome } from "./fixtures/test-home.js";

import { placeFloating, scrollShouldFollow } from "@molis-ai/molis-work-plugin-sdk/browser";
import {
  deferredSurfaceClients, pluginMarketCards, pluginWorkbenchClientAsset, railEntries,
} from "@molis-ai/molis-work-app-workbench";
import {
  PAGES_CLIENT_FACTORY_SCRIPT, pagesManifest,
  PAGES_STYLES,
  PAGES_TEMPLATES,
  convertedBlocks,
  deleteBlock,
  deleteRow,
  deleteSpan,
  dragRows,
  duplicateBlock,
  duplicateRow,
  activeList,
  headingLevelAt,
  listKindAt,
  addColumn,
  nudgeColumnShare,
  applyList,
  applyListSelection,
  applyHeading,
  applyTurn,
  applySlash,
  clearInlineMarks,
  collapseEmptyColumn,
  commentAt,
  setComment,
  columnEdgeTarget,
  commitGap,
  duplicateEnclosingRow,
  enterHeading,
  enterInToggle,
  duplicateSpan,
  exitWrappedBlock,
  extractFromPagesBody,
  findHits,
  replaceAllFindHits,
  replaceFindHit,
  indentListItem,
  indentUnderPrevious,
  outdentFromContainer,
  insertHardBreak,
  insertCodeIndent,
  insertImage,
  insertSlashBelow,
  leaveCodeDown,
  continuePastEnd,
  continueBeforeStart,
  selectNeighborAtom,
  leaveEmptyCodeLine,
  leaveCodeUp,
  linkAt,
  markdownBlock,
  markdownLink,
  markdownTask,
  markdownWrapMark,
  moveColumnEdge,
  moveRow,
  moveSpan,
  nudgeSpan,
  pagesActions,
  addTableColumn,
  moveTableColumn,
  moveTableEdge,
  moveTableRow,
  setColumnWidth,
  toggleHeaderRow,
  tableEdgeTarget,
  addTableRow,
  atLastTableCell,
  deleteTableColumn,
  deleteTableRow,
  pasteMarkdown,
  nodesForSpanPaste,
  pastePlain,
  blocksFromMarkdown,
  nodesToMarkdown,
  markdownLooksStructured,
  pasteHtml,
  blocksFromPaste,
  pasteUrl,
  columnDropAnchor,
  previewDrop,
  previewSpan,
  previewCopySpan,
  placeCopySpan,
  spanRoots,
  nodesInSpan,
  outdentListItem,
  removeCodeIndent,
  pagesSchema,
  parsePagesBody,
  scrollChildIntoView,
  replaceEnclosingRow,
  revealHeading,
  headingIndexAt,
  reorderTopLevel,
  runPagesAi,
  PAGES_CODE_LANGUAGES,
  PAGES_TONES,
  bookmarkLabel,
  safePagesBookmarkTitle,
  blockPlaceholder,
  calloutIconFor,
  safePagesCalloutIcon,
  safePagesCalloutTone,
  safePagesColumnShare,
  safePagesColumnWidth,
  safePagesHeadingLevel,
  setCalloutStyle,
  menuKey,
  hoverMenuIndex,
  blockMenuShortcut,
  blockMenuTarget,
  popEscape,
  blockMenuKey,
  handleAnchor,
  hoverPosAfter,
  blockSpanStep,
  blockSpanFromSelection,
  blockSpanFromRange,
  blockSpanToRow,
  spanIsGroup,
  slashSession,
  dismissedMenuRange,
  splitTaskItem,
  setToggleOpen,
  toggleTaskChecked,
  flipTaskAt,
  focusBelowContent,
  toggleTaskGroup,
  linkClickOpens,
  acceptedImageFile,
  safePagesHref,
  safePagesImageSrc,
  safePagesImageCaption,
  safePagesImageWidth,
  safePagesLanguage,
  safePagesTone,
  toneFromCssColor,
  selectBlockThenAll,
  selectEnclosingBlock,
  replaceSelectedBlock,
  replaceSpan,
  replaceSpanWithNodes,
  deleteSelectedBlock,
  docStart,
  tripleClickSelection,
  moveSelectedBlock,
  collapseSelectedBlock,
  insertAfterSelectedBlock,
  insertAfterSpan,
  hardBreakAtSpanEnd,
  setBlockTone,
  setImageWidth,
  setImageCaption,
  setBookmarkTitle,
  setRowsTone,
  setLink,
  setTone,
  toggleInlineMark,
  toggleSpanMark,
  markCovers,
  toneCovers,
  stepFindHit,
  toneAt,
  turnBlockInto,
  turnRowInto,
  turnSpanInto,
  turnGroup,
  clearSpanMarks,
  unwrapAtStart,
  unwrapColumns,
} from "@molis-ai/molis-work-plugin-pages";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { pagesFocusPlugin, readPagesFocus } from "../plugins/native/pages/dist/focus.js";
import { highlightRanges } from "@molis-ai/molis-work-plugin-pages/code-highlight";
import { Fragment, Slice, type Node as PmNode } from "prosemirror-model";
import { EditorState, NodeSelection, TextSelection, type Command } from "prosemirror-state";
import {
  renderMolisWorkWeb,
  renderMolisWorkWorkbenchClientScript,
  type MolisWorkWebView,
} from "./workbench-renderer-fixture.js";
import { BUILTIN_PLUGIN_IDS, builtinMarketDirectory, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { withHostPluginFacts } from "./fixtures/host-plugin-facts.js";

const PROJECT = "project-pages";
const OTHER = "project-other";

/** The Pages page's own TypeScript (it is bundled into the client pack, RAC-159): what its code does is read in the sources. */
function pagesBrowserSource(file: string): string {
  return readFileSync(new URL(`../plugins/native/pages/src/browser/${file}`, import.meta.url), "utf8");
}

/** All of the page's TypeScript, for what is read by name (selectors, icons, calls) and not by how the minifier writes it. */
function pagesBrowserSources(): string {
  const dir = new URL("../plugins/native/pages/src/browser/", import.meta.url);
  return readdirSync(dir).filter((file) => file.endsWith(".ts")).map((file) => readFileSync(new URL(file, dir), "utf8")).join("\n");
}

function saveFunctionSource(): string {
  const script = pagesBrowserSource("document.ts");
  const start = script.indexOf("export async function save(");
  const end = script.indexOf("export function queueSave", start);
  assert.ok(start >= 0 && end > start, "找不到 save()");
  return script.slice(start, end);
}

function fillEditorSource(): string {
  const script = pagesBrowserSource("editor.ts");
  const start = script.indexOf("export function fillEditor");
  const end = script.indexOf("export function closeEditor", start);
  assert.ok(start >= 0 && end > start, "找不到 fillEditor()");
  return script.slice(start, end);
}

function emptyView(): MolisWorkWebView {
  return {
    snapshot: {
      board: {
        project_id: "board-pages",
        title: "文档",
        active_goal_id: null,
        created_at: "2026-09-21T00:00:00.000Z",
        updated_at: "2026-09-21T00:00:00.000Z",
      },
      cursor: 0,
      goals: [],
      relations: [],
      goal_tree_proposals: [],
      
    },
    project: { project_id: PROJECT, display_name: "文档" },
    projects: [{ project_id: PROJECT, display_name: "文档" }],
    route_prefix: `/projects/${PROJECT}`,
    demo: false,
    active_goal_id: null,
    goals: [],
    archived_goals: [],
    trashed_goals: [],
    counts: {},
    input_bindings: [],
    policy_bindings: [],
    events: [],
    feed: {
      sources: [],
      feed_items: [],
      attention_entries: [],
      runs: [],
      out_rules: [],
    },
  } as MolisWorkWebView;
}

async function withHome<T>(run: (home: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "pages-plugin-"));
  try {
    return await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

// W5-10-PGC-01/02, W5-10-PGV-01/02: public imports and the built editor exercise the split commands and node views.
const pagesWords = pageText("zh", "pages");
function placeholderText(pos: Parameters<typeof blockPlaceholder>[0]): string {
  const key = blockPlaceholder(pos); return key ? pagesWords(key) : "";
}

test("标题里按回车落到正文开头", () => {
  const blank = pagesSchema.node("doc", null, [pagesSchema.node("paragraph")]);
  assert.equal(docStart(blank), 1);
  const written = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("甲")]),
  ]);
  assert.equal(docStart(written), 1);
  const image = pagesSchema.node("doc", null, [
    pagesSchema.node("image", { src: "https://molis.ai/a.png" }),
    pagesSchema.node("paragraph", null, [pagesSchema.text("乙")]),
  ]);
  assert.equal(docStart(image), image.child(0).nodeSize + 1);
  assert.match(pagesBrowserSource("events.ts"), /page\.Editor\.focusStart\(page\.editor\)/);
  assert.match(pagesBrowserSource("events.ts"), /event\.isComposing/);
});

test("三击选中整块文字，图片则选中那一块", () => {
  const broken = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [
      pagesSchema.text("甲"),
      pagesSchema.nodes.hard_break.create(),
      pagesSchema.text("乙"),
    ]),
  ]);
  assert.deepEqual(tripleClickSelection(broken, 1), { from: 1, to: 4, atom: false });
  assert.deepEqual(tripleClickSelection(broken, 3), { from: 1, to: 4, atom: false });

  const image = pagesSchema.node("doc", null, [
    pagesSchema.node("image", { src: "https://molis.ai/a.png" }),
    pagesSchema.node("paragraph", null, [pagesSchema.text("乙")]),
  ]);
  assert.deepEqual(tripleClickSelection(image, 0), { from: 0, to: image.child(0).nodeSize, atom: true });
  const textAt = image.child(0).nodeSize + 1;
  assert.deepEqual(tripleClickSelection(image, textAt), { from: textAt, to: textAt + 1, atom: false });

  const editor = readFileSync(new URL("../plugins/native/pages/src/editor-view-props.ts", import.meta.url), "utf8");
  assert.match(editor, /handlePagesTripleClick\(current: EditorView, pos: number\)/);
  assert.match(editor, /tripleClickSelection\(current\.state\.doc, pos\)/);
  const mounted = readFileSync(new URL("../plugins/native/pages/src/editor-browser.ts", import.meta.url), "utf8");
  assert.match(mounted, /handleTripleClick: handlePagesTripleClick/);
});

test("按住 Alt 拖开会复制一块，原来的还在", () => {
  const para = (text: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(text)]);
  const doc = pagesSchema.node("doc", null, [para("甲"), para("乙"), para("丙")]);
  const copied = placeCopySpan(doc, 0, 0, 2, 0);
  assert.ok(copied);
  assert.deepEqual(copied!.content.content.map((node) => node.textContent), ["甲", "乙", "甲", "丙"]);
  const moved = previewSpan(doc, 0, 0, 2, 0);
  const live = previewCopySpan(doc, 0, 0, 2, 0);
  assert.ok(moved && live);
  assert.equal(live!.level, moved!.level);
  assert.deepEqual(moved!.doc.content.content.map((node) => node.textContent), ["乙", "甲", "丙"]);
  assert.deepEqual(live!.doc.content.content.map((node) => node.textContent), ["甲", "乙", "甲", "丙"]);
  const pair = placeCopySpan(doc, 0, doc.child(0).nodeSize, 3, 0);
  assert.ok(pair);
  assert.deepEqual(pair!.content.content.map((node) => node.textContent), ["甲", "乙", "丙", "甲", "乙"]);
  assert.equal(placeCopySpan(doc, 0, 0, 99, 0), null);

  // F-pm3-19: Alt-copying into an adjacent slot (or inside a single-block document) is a move no-op,
  // so release validation must check previewCopySpan rather than previewSpan.
  const single = pagesSchema.node("doc", null, [para("独块")]);
  assert.equal(previewSpan(single, 0, 0, 0, 0), null);
  assert.equal(previewSpan(single, 0, 0, 1, 0), null);
  assert.deepEqual(previewCopySpan(single, 0, 0, 0, 0)?.doc.content.content.map((node) => node.textContent), ["独块", "独块"]);
  assert.deepEqual(previewCopySpan(single, 0, 0, 1, 0)?.doc.content.content.map((node) => node.textContent), ["独块", "独块"]);
  assert.equal(previewSpan(doc, 0, 0, 1, 0), null);
  assert.deepEqual(previewCopySpan(doc, 0, 0, 1, 0)?.doc.content.content.map((node) => node.textContent), ["甲", "甲", "乙", "丙"]);

  const drag = readFileSync(new URL("../plugins/native/pages/src/editor-block-drag.ts", import.meta.url), "utf8");
  const render = readFileSync(new URL("../plugins/native/pages/src/editor-block-drag-render.ts", import.meta.url), "utf8");
  assert.match(drag, /\(alt \? previewCopySpan : previewSpan\)\(view\.state\.doc, anchor, head, gap, level\)/);
  assert.match(drag, /commitDrag\(view, anchor, head, gap, level,\s*tr => tr\.setMeta\(hoverKey, \{ span: null, pos: -1, dragging: false \}\), alt\)/);
  assert.match(drag, /drag\.alt = event\.altKey/);
  assert.match(render, /previewCopySpan\(motion\.layoutSource/);
  assert.match(PAGES_STYLES, /pages-block-ghost\.is-copy::after/);
});

test("已经选中一块时，按住 Shift 再点另一块会扩到那一块", () => {
  const para = (text: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(text)]);
  const doc = pagesSchema.node("doc", null, [para("甲"), para("乙"), para("丙")]);
  const third = doc.child(0).nodeSize + doc.child(1).nodeSize;
  assert.deepEqual(blockSpanToRow(doc, 0, third + 1), { anchor: 0, head: third });
  assert.deepEqual(blockSpanToRow(doc, 0, 1), { anchor: 0, head: 0 });
  assert.equal(blockSpanToRow(doc, 0, doc.content.size), null);
  assert.equal(blockSpanToRow(doc, 1, third + 1), null);

  const callout = pagesSchema.node("doc", null, [
    para("甲"),
    pagesSchema.node("callout", { tone: "cyan" }, [para("乙"), para("丙")]),
    para("丁"),
  ]);
  let calloutPos = -1;
  let yi = -1;
  let inside = -1;
  let bing = -1;
  let outside = -1;
  callout.descendants((node, pos) => {
    if (node.type.name === "callout") calloutPos = pos;
    if (node.type.name === "paragraph" && node.textContent === "乙") {
      yi = pos;
      inside = pos + 1;
    }
    if (node.type.name === "paragraph" && node.textContent === "丙") bing = pos;
    if (node.type.name === "paragraph" && node.textContent === "丁") outside = pos + 1;
  });
  assert.deepEqual(blockSpanToRow(callout, 0, inside), { anchor: 0, head: calloutPos });
  assert.deepEqual(blockSpanToRow(callout, bing, inside), { anchor: bing, head: yi });
  assert.equal(blockSpanToRow(callout, yi, outside), null);

  const editor = readFileSync(new URL("../plugins/native/pages/src/editor-view-props.ts", import.meta.url), "utf8");
  assert.match(editor, /blockSpanToRow\(current\.state\.doc, anchor, point\.pos\)/);
});

test("文末按下方向键会多出一个空段落", () => {
  const text = (value: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(value)]);
  const doc = pagesSchema.node("doc", null, [text("甲乙")]);
  const end = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, 3) });
  const opened = end.apply(continuePastEnd(end)!);
  assert.equal(opened.doc.childCount, 2);
  assert.equal(opened.doc.child(0).textContent, "甲乙");
  assert.equal(opened.doc.child(1).textContent, "");
  assert.equal(opened.selection.from, opened.doc.child(0).nodeSize + 1);

  const mid = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, 2) });
  assert.equal(continuePastEnd(mid), null);
  const two = pagesSchema.node("doc", null, [text("甲"), text("乙")]);
  const firstEnd = EditorState.create({ schema: pagesSchema, doc: two, selection: TextSelection.create(two, 2) });
  assert.equal(continuePastEnd(firstEnd), null);

  const callout = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "cyan" }, [text("甲")]),
  ]);
  const inside = EditorState.create({ schema: pagesSchema, doc: callout, selection: TextSelection.create(callout, 3) });
  const after = inside.apply(continuePastEnd(inside)!);
  assert.equal(after.doc.child(0).type.name, "callout");
  assert.equal(after.doc.child(0).textContent, "甲");
  assert.equal(after.doc.child(1).textContent, "");

  const image = pagesSchema.node("doc", null, [pagesSchema.node("image", { src: "https://molis.ai/a.png" })]);
  const picked = EditorState.create({ schema: pagesSchema, doc: image, selection: NodeSelection.create(image, 0) });
  const below = picked.apply(continuePastEnd(picked)!);
  assert.equal(below.doc.child(0).type.name, "image");
  assert.equal(below.doc.child(1).textContent, "");
});

test("文首按上方向键会在上面多出一个空段落", () => {
  const text = (value: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(value)]);
  const doc = pagesSchema.node("doc", null, [text("甲乙")]);
  const start = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, 1) });
  const opened = start.apply(continueBeforeStart(start)!);
  assert.equal(opened.doc.child(0).textContent, "");
  assert.equal(opened.doc.child(1).textContent, "甲乙");
  assert.equal(opened.selection.from, 1);

  const mid = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, 2) });
  assert.equal(continueBeforeStart(mid), null);
  const two = pagesSchema.node("doc", null, [text("甲"), text("乙")]);
  const second = EditorState.create({ schema: pagesSchema, doc: two, selection: TextSelection.create(two, text("甲").nodeSize + 1) });
  assert.equal(continueBeforeStart(second), null);

  const callout = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "cyan" }, [text("甲")]),
  ]);
  const inside = EditorState.create({ schema: pagesSchema, doc: callout, selection: TextSelection.create(callout, 2) });
  const above = inside.apply(continueBeforeStart(inside)!);
  assert.equal(above.doc.child(0).textContent, "");
  assert.equal(above.doc.child(1).type.name, "callout");
  assert.equal(above.doc.child(1).textContent, "甲");

  const image = pagesSchema.node("doc", null, [pagesSchema.node("image", { src: "https://molis.ai/a.png" })]);
  const picked = EditorState.create({ schema: pagesSchema, doc: image, selection: NodeSelection.create(image, 0) });
  const over = picked.apply(continueBeforeStart(picked)!);
  assert.equal(over.doc.child(0).textContent, "");
  assert.equal(over.doc.child(1).type.name, "image");
});

test("方向键碰到图片或横线会先选中那一块", () => {
  const text = (value: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(value)]);
  const image = pagesSchema.node("image", { src: "https://molis.ai/a.png" });
  const after = pagesSchema.node("doc", null, [text("甲"), image]);
  const atEnd = EditorState.create({ schema: pagesSchema, doc: after, selection: TextSelection.create(after, 2) });
  const picked = atEnd.apply(selectNeighborAtom(atEnd, 1)!);
  assert.ok(picked.selection instanceof NodeSelection);
  assert.equal((picked.selection as NodeSelection).node.type.name, "image");
  assert.equal(selectNeighborAtom(atEnd, -1), null);
  const mid = EditorState.create({ schema: pagesSchema, doc: after, selection: TextSelection.create(after, 1) });
  assert.equal(selectNeighborAtom(mid, 1), null);

  const rule = pagesSchema.node("horizontal_rule");
  const before = pagesSchema.node("doc", null, [rule, text("乙")]);
  const atStart = EditorState.create({
    schema: pagesSchema,
    doc: before,
    selection: TextSelection.create(before, rule.nodeSize + 1),
  });
  const ruled = atStart.apply(selectNeighborAtom(atStart, -1)!);
  assert.equal((ruled.selection as NodeSelection).node.type.name, "horizontal_rule");
  const pair = pagesSchema.node("doc", null, [text("甲"), text("乙")]);
  const between = EditorState.create({ schema: pagesSchema, doc: pair, selection: TextSelection.create(pair, 2) });
  assert.equal(selectNeighborAtom(between, 1), null);
  const editor = readFileSync(new URL("../plugins/native/pages/src/editor-keyboard.ts", import.meta.url), "utf8");
  assert.match(editor, /ArrowDown: verticalArrow\(1\)/);
  assert.match(editor, /ArrowUp: verticalArrow\(-1\)/);
  const vertical = editor.slice(editor.indexOf("function verticalArrow("), editor.indexOf("function tabKey("));
  assert.match(vertical, /direction > 0 \? leaveCodeDown : leaveCodeUp/);
  const leave = vertical.indexOf("leaveCode(state, dispatch)");
  assert.ok(leave > 0 && vertical.indexOf("selectNeighborAtom(state, direction)") > leave);
});

test("点待办的勾选框会翻转这一条", () => {
  const task = (checked: boolean, value: string) => pagesSchema.nodes.task_item.create(
    { checked },
    pagesSchema.nodes.paragraph.create(null, [pagesSchema.text(value)]),
  );
  const doc = pagesSchema.node("doc", null, [
    pagesSchema.nodes.task_list.create(null, [task(true, "甲"), task(false, "乙")]),
  ]);
  let yi = -1;
  doc.descendants((node, pos) => {
    if (yi < 0 && node.type.name === "task_item" && node.textContent === "乙") yi = pos;
  });
  const state = EditorState.create({ schema: pagesSchema, doc });
  const flipped = state.apply(flipTaskAt(state, yi)!);
  assert.equal(flipped.doc.child(0).child(0).attrs.checked, true);
  assert.equal(flipped.doc.child(0).child(1).attrs.checked, true);
  assert.equal(flipped.doc.child(0).child(1).textContent, "乙");
  const again = flipped.apply(flipTaskAt(flipped, yi)!);
  assert.equal(again.doc.child(0).child(1).attrs.checked, false);
  assert.equal(again.doc.child(0).child(1).textContent, "乙");
  assert.ok(flipTaskAt(state, 0) === null);
  const prose = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("甲")])]),
  });
  assert.ok(flipTaskAt(prose, 0) === null);
  const editor = readFileSync(new URL("../plugins/native/pages/src/editor-node-layout.ts", import.meta.url), "utf8");
  const start = editor.indexOf("function taskNodeView");
  const end = editor.indexOf("\nexport function ", start + 1);
  assert.ok(start >= 0 && end > start);
  const body = editor.slice(start, end);
  assert.match(body, /flipTaskAt\(view\.state, pos\)/);
  assert.equal(body.includes("addEventListener(\"change\""), false);
});

test("点到正文下面的空白会落到一个空段落", () => {
  const text = (value: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(value)]);
  const doc = pagesSchema.node("doc", null, [text("甲乙")]);
  const state = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, 1) });
  const opened = state.apply(focusBelowContent(state)!);
  assert.equal(opened.doc.childCount, 2);
  assert.equal(opened.doc.child(0).textContent, "甲乙");
  assert.equal(opened.doc.child(1).textContent, "");
  assert.equal(opened.selection.from, opened.doc.child(0).nodeSize + 1);
  assert.ok(focusBelowContent(opened) === null);

  const image = pagesSchema.node("doc", null, [pagesSchema.node("image", { src: "https://molis.ai/a.png" })]);
  const picked = EditorState.create({ schema: pagesSchema, doc: image, selection: NodeSelection.create(image, 0) });
  const below = picked.apply(focusBelowContent(picked)!);
  assert.equal(below.doc.child(0).type.name, "image");
  assert.equal(below.doc.child(1).type.name, "paragraph");
  assert.equal(below.doc.child(1).textContent, "");

  const callout = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "cyan" }, [text("甲")]),
  ]);
  const inside = EditorState.create({ schema: pagesSchema, doc: callout });
  const after = inside.apply(focusBelowContent(inside)!);
  assert.equal(after.doc.childCount, 2);
  assert.equal(after.doc.child(0).type.name, "callout");
  assert.equal(after.doc.child(0).textContent, "甲");
  assert.equal(after.doc.child(1).textContent, "");

  const editor = readFileSync(new URL("../plugins/native/pages/src/editor-view-props.ts", import.meta.url), "utf8");
  const down = editor.indexOf("mousedown(current: EditorView, event: MouseEvent)");
  const placed = editor.indexOf("focusBelowContent(current.state)", down);
  assert.ok(editor.indexOf("coordsAtPos", down) > down);
  assert.ok(placed > editor.indexOf("coordsAtPos", down));
  const mounted = readFileSync(new URL("../plugins/native/pages/src/editor-browser.ts", import.meta.url), "utf8");
  assert.match(mounted, /handleDOMEvents: \{ \.\.\.pagesDomEvents/);
});

test("Pages 是分区插件（第 107 批起），按分区启用，不再是个人插件", () => {
  assert.equal(BUILTIN_PLUGIN_IDS.includes("pages"), true);
  const rail = railEntries(["goals", "pages", "artifacts"]);
  const entry = rail.find((item) => item.id === "pages");
  assert.equal(entry?.label, "Pages");
  assert.equal(entry?.glyph, "note");
  const market = runWithLocale("zh", () => pluginMarketCards(builtinMarketDirectory()).find((card) => card.id === "pages"));
  assert.equal(market?.runtime_id, pagesManifest.plugin_uuid);
  assert.equal(market?.copy, "写文档，可导出 Markdown / PDF。");
});

test("工作台 HTML 挂上 Pages 舞台和编辑器内核脚本", () => {
  // The project shows Pages because it turned it on (batch 107: a partition plugin, no longer personal).
  const owner = runWithLocale("zh", () => renderMolisWorkWeb(withHostPluginFacts({ ...emptyView(), enabled_plugins: ["goals", "pages"], plugin_directory: undefined })));
  const html = owner + pluginDocuments(owner).join("\n");
  assert.match(html, /data-plugin-id="pages"/);
  assert.match(html, /data-pages="workbench"/);
  assert.match(html, /data-pages-editor/);
  assert.match(html, /data-pages-confirm/);
  // The editor kernel loads with Pages' own client when its surface opens, not with every page (#150).
  assert.doesNotMatch(html, /molis-work-pages-editor\.js/);
  const client = deferredSurfaceClients().find(row => row.id === "pages");
  assert.equal(client?.plugin_id, "94020ba8-1177-4976-a21a-f2ee58b702e2");
  assert.equal(client.bundle, "pages");
  assert.deepEqual(client.assets, []);
  const served = pluginWorkbenchClientAsset("pages");
  assert.ok(served?.includes("MolisWorkPagesEditor"), "Pages' client bundles its editor kernel on its own");
  const contents = pluginDocuments(owner).join("\n");
  const pages = contents.slice(contents.indexOf('data-pages="workbench"'), contents.indexOf("data-pages-confirm"));
  assert.match(pages, /还没有文档/);
  assert.match(pages, /mw-empty__mark[\s\S]*#icon-note/);
  assert.match(html, /data-pages-title data-plain-field/);
  assert.match(html, /class="pages-search mw-input-group"/);
  assert.match(html, /class="mw-input"[^>]*data-pages-search/);
  assert.doesNotMatch(html, /tree-search pages-search/);
  assert.match(html, /data-pages-new-folder/);
  assert.match(html, /data-pages-move-menu/);
  assert.match(html, /data-pages-templates/);
  assert.match(html, /data-pages-template="meeting-notes"/);
  assert.match(html, /会议纪要/);
  assert.match(html, /data-pages-goal/);
  assert.match(html, /data-pages-promote/);
  assert.match(html, /data-pages-extract/);
  assert.match(html, /data-pages-more/);
  assert.match(html, /data-pages-create-more/);
  assert.match(html, /pages-template-mark/);
  assert.doesNotMatch(html, /select[^>]*data-pages-folder/);
  assert.match(html, /plugin-stage-list mw-stage-list mw-stage-tree" data-pages="directory"/);
  assert.match(html, /class="mw-btn mw-btn--ghost tree-create"[^>]*data-pages-new/);
  assert.doesNotMatch(html, /mw-btn--secondary"[^>]*data-pages-new/);
});

test("编辑器内核是 IIFE，不是 tsc 的 ESM", () => {
  const source = PAGES_CLIENT_FACTORY_SCRIPT;
  assert.match(source, /\bMolisWorkPagesEditor\b/);
  assert.match(source, /\bmount\b/);
  assert.match(source, /hoverHandlePlugin/);
  assert.match(source, /Decoration\.node/);
  assert.match(source, /is-block-hover/);
  assert.match(source, /pages-block-ghost/);
  assert.match(source, /nudgeSpan/);
  assert.match(source, /Mod-Shift-ArrowUp/);
  assert.match(source, /leaveCodeDown/);
  assert.match(source, /insertCodeIndent/);
  assert.match(source, /slashSession/);
  assert.match(source, /insertSlashBelow/);
  assert.match(source, /setRowsTone/);
  assert.match(source, /turnSpanInto/);
  assert.match(source, /enterHeading/);
  assert.match(source, /splitTaskItem/);
  assert.match(source, /revealHeading/);
  assert.match(source, /placeFloating/);
  assert.match(source, /leaveEmptyCodeLine/);
  assert.match(source, /toggleTaskChecked/);
  assert.match(source, /Mod-Alt-1/);
  assert.match(source, /Mod-Shift-8/);
  assert.match(source, /Mod-c/);
  assert.match(source, /Mod-x/);
  assert.match(source, /commitGap/);
  assert.match(source, /findHits/);
  assert.match(source, /replaceFindHit/);
  assert.match(source, /replaceAllFindHits/);
  assert.match(source, /setImageWidth/);
  assert.match(source, /setImageCaption/);
  assert.match(PAGES_STYLES, /pages-image-caption/);
  assert.match(source, /pages-image-resize/);
  assert.match(PAGES_STYLES, /pages-image-resize/);
  assert.match(source, /setColumnWidth/);
  assert.match(source, /moveTableEdge/);
  assert.match(source, /moveTableEdge\("left"\),\s*collapseEmptyColumn/, "the build minifies whitespace, so only the space between the two expressions may differ");
  assert.match(source, /toggleHeaderRow/);
  assert.match(source, /moveTableRow/);
  assert.match(source, /moveTableColumn/);
  assert.match(source, /clearInlineMarks/);
  assert.match(source, /replaceSelectedBlock/);
  assert.match(source, /replaceSpan/);
  assert.match(source, /moveSelectedBlock/);
  assert.match(source, /pasteHtml/);
  assert.match(source, /nodesInSpan/);
  assert.match(source, /hasAttribute\("data-pages-task"\)/);
  assert.match(source, /nodesToMarkdown/);
  assert.match(source, /toneFromCssColor/);
  assert.match(source, /toneCovers/);
  assert.match(source, /toggleInlineMark/);
  assert.match(source, /markCovers/);
  assert.match(source, /indentItemGroup/);
  assert.match(source, /applyHeading/);
  assert.match(source, /headingLevelAt/);
  assert.match(source, /listKindAt/);
  assert.match(source, /pages\.editor\.code["']/u);
  assert.equal(pageText("zh", "pages")("pages.editor.code"), "写代码");
  assert.equal(pageText("en", "pages")("pages.editor.code"), "Code");
  assert.match(PAGES_STYLES, /:is\(p, h1, h2, h3, code, pre\.pages-code\)\.is-empty::before/);
  assert.match(source, /data-pages-bookmark/);
  assert.match(source, /Mod-Alt-ArrowLeft/);
  assert.match(source, /linkClickOpens/);
  assert.match(source, /pages-link-preview/);
  assert.match(PAGES_STYLES, /pages-link-preview/);
  assert.match(source, /setComment/);
  assert.match(source, /pages-comment-preview/);
  assert.match(PAGES_STYLES, /pages-comment-preview/);
  assert.match(source, /nudgeColumnShare/);
  assert.match(source, /pages-column-resize/);
  assert.match(PAGES_STYLES, /pages-column-resize/);
  assert.match(source, /pages-col-resize/);
  assert.match(PAGES_STYLES, /pages-col-resize/);
  assert.match(PAGES_STYLES, /pages-find button/);
  assert.match(source, /Mod-f/);
  assert.match(source, /insertHardBreak/);
  assert.match(PAGES_STYLES, /pages-find-hit/);
  assert.match(PAGES_STYLES, /pages-image/);
  assert.match(source, /data-pages-image/);
  assert.match(source, /insertImage/);
  assert.match(source, /acceptedImageFile/);
  assert.match(source, /readPagesImage/); // the pasted or dropped image reader (readClipboardImage before 4f8eff62c)
  assert.match(source, /data-pages-columns/);
  assert.match(source, /addColumn/);
  assert.match(source, /moveColumnEdge/);
  assert.match(PAGES_STYLES, /pages-columns/);
  assert.match(PAGES_STYLES, /pages-column \{ position: relative; min-width: 0; padding-left: 48px/);
  assert.match(source, /closest\("\.pages-column"\)/);
  assert.match(source, /splitColumn/);
  assert.match(source, /collapseEmptyColumn/);
  assert.match(source, /pages-provisional/);
  assert.match(PAGES_STYLES, /pages-provisional/);
  assert.match(source, /pasteUrl/);
  assert.match(source, /setBookmarkTitle/);
  assert.match(PAGES_STYLES, /pages-bookmark-title/);
  assert.match(PAGES_STYLES, /pages-toc-jump/);
  assert.match(PAGES_STYLES, /pages-toc-jump.is-on/);
  assert.match(source, /headingIndexAt/);
  assert.match(source, /setToggleOpen/);
  assert.doesNotMatch(source, /pages-block-glow/);
  assert.doesNotMatch(source, /classList\.add\("is-block-hover"\)/);
  assert.match(source, /NodeSelection/);
  assert.match(source, /href="#icon-/);
  assert.doesNotMatch(source.slice(0, 80), /^import /);
});

test("阅读面没有粗左边线和后台表单顶栏", () => {
  assert.doesNotMatch(PAGES_STYLES, /border-left:\s*3px/);
  assert.doesNotMatch(PAGES_STYLES, /pages-search:focus-within/);
  assert.doesNotMatch(PAGES_STYLES, /tree-search\.pages-search/);
  assert.match(PAGES_STYLES, /pages-more-menu/);
  assert.match(PAGES_STYLES, /pages-block-menu/);
  assert.match(PAGES_STYLES, /ProseMirror-selectednode/);
  assert.match(PAGES_STYLES, /\.is-block-hover/);
  assert.match(PAGES_STYLES, /\.is-block-selected/);
  assert.match(PAGES_STYLES, /pages-block-ghost/);
  assert.match(PAGES_STYLES, /--pages-gutter/);
  assert.doesNotMatch(PAGES_STYLES, /margin-left:\s*-44px/);
  assert.doesNotMatch(PAGES_STYLES, /pages-block-glow/);
  assert.match(PAGES_STYLES, /--content-select/);
  assert.match(PAGES_STYLES, /outline:\s*none !important/);
  assert.doesNotMatch(PAGES_STYLES, /pages-handle-tray/);
  const events = pagesBrowserSource("events.ts");
  assert.match(pagesBrowserSource("click.ts"), /data-pages-more/);
  assert.match(events, /dialog\[open\]/);
  assert.match(events, /closeMore\(page\);\s*moreButton\?\.focus\(\)/);
  assert.match(events, /if \(moveMenu && !moveMenu\.hidden\)/);
  assert.match(events, /if \(createMenu && !createMenu\.hidden\)/);
});

test("工作台客户端保存不重挂内核", () => {
  const script = renderMolisWorkWorkbenchClientScript();
  assert.doesNotThrow(() => new Function(script));
  // Which market card is personal is the Host's mark on the card (W5-02 B1); the client keeps no list of its own.
  assert.doesNotMatch(script, /PERSONAL_PLUGIN_IDS/);
  assert.doesNotMatch(saveFunctionSource(), /fillEditor/);
  assert.doesNotMatch(saveFunctionSource(), /setDoc/);
  assert.match(fillEditorSource(), /clearTimeout\(page\.saveTimer\)/);
  assert.match(PAGES_CLIENT_FACTORY_SCRIPT, /mw-stage-entry directory-list-row/);
  assert.doesNotMatch(PAGES_CLIENT_FACTORY_SCRIPT, /plugin-stage-kind/);
  assert.doesNotMatch(PAGES_CLIENT_FACTORY_SCRIPT, /dataset\.kind = "page"/);
  const browser = pagesBrowserSources();
  assert.match(browser, /ICON\("star"\)/);
  assert.match(browser, /ICON\("note"\)/);
  assert.match(browser, /data-pages-move/);
  assert.match(browser, /data-pages-drop/);
  assert.doesNotMatch(browser, /data-pages-folder[^\-]/);
  assert.match(browser, /data-pages-promote/);
  assert.match(browser, /runAi/);
  // The page asks the shared host for the routes (RAC-158): no project prefix or route list of its own.
  assert.match(PAGES_CLIENT_FACTORY_SCRIPT, /\.pluginRoute\(/);
  assert.doesNotMatch(PAGES_CLIENT_FACTORY_SCRIPT, /dataset\.routePrefix|withProject/);
  assert.doesNotMatch(browser, /className = "pages-row"/);
  assert.doesNotMatch(PAGES_CLIENT_FACTORY_SCRIPT, /window\.prompt|window\.confirm/);
});

test("Pages：新建、改标题和正文、重开还在", async () => {
  await withHome(async (home) => {
    const store = openPagesStore(home, PROJECT);
    const { actions } = pagesTestPorts(store, PROJECT);
    const { document } = await actions.invoke(pagesActions.create, { title: "周记" });
    assert.equal(document.project_id, PROJECT);
    assert.equal(document.title, "周记");
    assert.equal(document.body.type, "doc");
    const body = {
      type: "doc" as const,
      content: [{
        type: "paragraph",
        content: [{ type: "text", marks: [{ type: "strong" }], text: "加粗一段" }],
      }],
    };
    await actions.invoke(pagesActions.update, { id: document.id, title: "周记 · 改过", body });
    store.close();

    const reopened = openPagesStore(home, PROJECT);
    const listed = reopened.list();
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.title, "周记 · 改过");
    assert.equal(JSON.stringify(pagesBodyContent(listed[0]?.body)), JSON.stringify(body), "the body reads back as written; block ids are not content");
    reopened.close();
  });
});

test("文档按项目隔离，缺项目拒绝，跨项目找不到", async () => {
  await withHome(async (home) => {
    // Each partition has its own Pages library (U2): one project's store neither lists nor reads the other's documents.
    const store = openPagesStore(home, PROJECT), other = openPagesStore(home, OTHER);
    const pageA = store.create({ title: "项目甲" });
    const pageB = other.create({ title: "项目乙" });
    assert.deepEqual(store.list().map((item) => item.title), ["项目甲"]);
    assert.deepEqual(other.list().map((item) => item.title), ["项目乙"]);
    assert.throws(() => other.get(pageA.id), { code: "pages.not_found" });
    // The project a caller works in is the bound one: it reads its own page and gets the other project's page as missing.
    const { actions } = pagesTestPorts(store, PROJECT);
    assert.deepEqual((await actions.invoke(pagesActions.list, {})).items.map((item) => item.title), ["项目甲"]);
    await assert.rejects(() => actions.invoke(pagesActions.get, { id: pageB.id }), { code: "pages.not_found" });
    store.close();
    other.close();
  });
});

test("文件夹删了之后文档回到未分类，收藏和模板会落库", async () => {
  await withHome(async (home) => {
    const store = openPagesStore(home, PROJECT), other = openPagesStore(home, OTHER);
    const folder = store.createFolder({ title: "产品" });
    other.createFolder({ title: "别的项目" });
    other.close();
    assert.deepEqual(store.listFolders().map((item) => item.title), ["产品"]);
    const created = store.create({
      folder_id: folder.id,
      template_id: "meeting-notes",
      starred: true,
    });
    assert.equal(created.folder_id, folder.id);
    assert.equal(created.starred, true);
    assert.equal(created.title, "会议纪要");
    assert.equal((created.body.content?.[0] as { type?: string } | undefined)?.type, "toc");
    store.deleteFolder(folder.id);
    const after = store.get(created.id);
    assert.equal(after.folder_id, "");
    assert.equal(after.starred, true);
    assert.throws(() => store.create({ template_id: "no-such" }), { code: "pages.invalid" });
    const templateIds = [
      "meeting-notes", "weekly-report", "project-plan", "prd", "sprint-retro",
      "user-interview", "okr", "postmortem", "tech-design", "competitor",
    ];
    const createdIds = templateIds.map((id) => store.create({ template_id: id }).id);
    store.close();
    const reopened = openPagesStore(home, PROJECT);
    for (const id of createdIds) {
      const page = reopened.get(id);
      pagesSchema.nodeFromJSON(page.body);
      assert.ok(page.title.length > 0);
    }
    reopened.close();
  });
});

test("顶层块按落点重排，原地放下不变", () => {
  const para = (text: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(text)]);
  const doc = pagesSchema.node("doc", null, [para("a"), para("b"), para("c")]);
  const toEnd = reorderTopLevel(doc, 0, 3);
  assert.equal(toEnd.child(0).textContent, "b");
  assert.equal(toEnd.child(1).textContent, "c");
  assert.equal(toEnd.child(2).textContent, "a");
  const toFront = reorderTopLevel(doc, 2, 0);
  assert.equal(toFront.child(0).textContent, "c");
  assert.equal(toFront.child(1).textContent, "a");
  assert.equal(toFront.child(2).textContent, "b");
  assert.equal(reorderTopLevel(doc, 1, 1), doc);
  assert.equal(reorderTopLevel(doc, 1, 2), doc);
});

test("拖拽右移嵌进上一个容器，左移再提出来", () => {
  const para = (value: string, marks: ReturnType<typeof pagesSchema.marks.strong.create>[] = []) => (
    pagesSchema.node("paragraph", null, value ? [pagesSchema.text(value, marks)] : [])
  );
  const item = (value: string, marks: ReturnType<typeof pagesSchema.marks.strong.create>[] = []) => (
    pagesSchema.node("list_item", null, [para(value, marks)])
  );
  const row = (doc: ReturnType<typeof pagesSchema.node>, text: string) => {
    const found = dragRows(doc).findLast((entry) => doc.nodeAt(entry.pos)?.textContent === text);
    assert.ok(found, text);
    return found;
  };

  const flat = pagesSchema.node("doc", null, [para("a"), para("b"), para("c")]);
  const b = row(flat, "b");
  const toEnd = previewDrop(flat, b.pos, dragRows(flat).length, 0);
  assert.equal(toEnd?.doc.child(2).textContent, "b");
  assert.equal(toEnd?.doc.child(1).textContent, "c");
  assert.equal(previewDrop(flat, b.pos, 1, 0), null);
  assert.equal(previewDrop(flat, b.pos, 2, 0), null);
  const flatState = pagesState(flat);
  assert.equal(run(flatState, moveRow(b.pos, 1, 0)).ok, false);

  const noted = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "orange" }, [para("内")]),
    para("外"),
  ]);
  const outer = row(noted, "外");
  const intoCallout = previewDrop(noted, outer.pos, dragRows(noted).findIndex((entry) => entry.pos === outer.pos), 5);
  assert.equal(intoCallout?.doc.childCount, 1);
  assert.equal(intoCallout?.doc.child(0).type.name, "callout");
  assert.equal(intoCallout?.doc.child(0).attrs.tone, "orange");
  assert.deepEqual(intoCallout?.doc.child(0).content.content.map((node) => node.textContent), ["内", "外"]);
  assert.equal(previewDrop(noted, dragRows(noted)[0].pos, 1, 1), null);

  const strong = pagesSchema.marks.strong.create();
  const listed = pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [item("甲"), item("乙")]),
    para("丙", [strong]),
  ]);
  const bing = row(listed, "丙");
  const sunk = previewDrop(listed, bing.pos, dragRows(listed).findIndex((entry) => entry.pos === bing.pos), 8);
  assert.equal(sunk?.doc.childCount, 1);
  const host = sunk?.doc.child(0);
  assert.equal(host?.child(1).childCount, 2);
  assert.equal(host?.child(1).child(1).type.name, "bullet_list");
  assert.equal(host?.child(1).child(1).textContent, "丙");
  assert.ok(host?.child(1).child(1).firstChild?.firstChild?.firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strong));

  const headed = pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [item("甲")]),
    pagesSchema.node("heading", { level: 2 }, [pagesSchema.text("题")]),
  ]);
  const title = row(headed, "题");
  const asItem = previewDrop(headed, title.pos, dragRows(headed).findIndex((entry) => entry.pos === title.pos), 1);
  assert.equal(asItem?.doc.child(0).childCount, 2);
  assert.equal(asItem?.doc.child(0).child(1).type.name, "list_item");
  assert.equal(asItem?.doc.child(0).child(1).textContent, "题");

  const lifted = pagesSchema.node("doc", null, [
    para("引"),
    pagesSchema.node("bullet_list", null, [item("甲"), item("乙")]),
  ]);
  const yi = row(lifted, "乙");
  const out = previewDrop(lifted, yi.pos, dragRows(lifted).length, 0);
  assert.deepEqual(out?.doc.content.content.map((node) => [node.type.name, node.textContent]), [
    ["paragraph", "引"],
    ["bullet_list", "甲"],
    ["paragraph", "乙"],
  ]);

  const tasks = pagesSchema.node("doc", null, [
    pagesSchema.node("task_list", null, [
      pagesSchema.node("task_item", { checked: true }, [para("已")]),
      pagesSchema.node("task_item", { checked: false }, [para("未")]),
    ]),
  ]);
  const pending = row(tasks, "未");
  const swapped = previewDrop(tasks, pending.pos, 0, dragRows(tasks)[0].indent);
  assert.deepEqual(swapped?.doc.child(0).content.content.map((node) => [node.attrs.checked, node.textContent]), [
    [false, "未"],
    [true, "已"],
  ]);

  const mixed = pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [item("甲")]),
    pagesSchema.node("code_block", null, [pagesSchema.text("x")]),
  ]);
  const code = dragRows(mixed).find((entry) => mixed.nodeAt(entry.pos)?.type.name === "code_block");
  assert.ok(code);
  const codeGap = dragRows(mixed).findIndex((entry) => entry.pos === code.pos);
  assert.equal(previewDrop(mixed, code.pos, codeGap, 1), null);
  const inside = previewDrop(mixed, code.pos, codeGap, 2);
  assert.equal(inside?.doc.childCount, 1);
  assert.equal(inside?.doc.child(0).child(0).lastChild?.type.name, "code_block");

  const boxed = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "cyan" }, [para("内")]),
    para("外"),
  ]);
  const inner = row(boxed, "内");
  const outerRow = row(boxed, "外");
  const left = previewDrop(boxed, inner.pos, dragRows(boxed).findIndex((entry) => entry.pos === outerRow.pos), 0);
  assert.equal(left?.doc.child(0).type.name, "callout");
  assert.equal(left?.doc.child(0).textContent, "");
  assert.equal(left?.doc.child(1).textContent, "内");
  assert.equal(left?.doc.child(2).textContent, "外");

  const single = pagesSchema.node("doc", null, [
    para("留"),
    pagesSchema.node("bullet_list", null, [item("走")]),
  ]);
  const leaving = row(single, "走");
  const removed = previewDrop(single, leaving.pos, 0, 0);
  assert.deepEqual(removed?.doc.content.content.map((node) => node.textContent), ["走", "留"]);
  assert.equal(removed?.doc.child(0).type.name, "paragraph");

  const listState = pagesState(pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [item("甲")]),
  ]));
  const only = dragRows(listState.doc)[0];
  const duplicated = run(listState, duplicateRow(only.pos));
  assert.equal(duplicated.state.doc.child(0).childCount, 2);
  const deleted = run(listState, deleteRow(only.pos));
  assert.equal(deleted.ok, true);
  assert.equal(deleted.state.doc.child(0).type.name, "paragraph");
  assert.equal(deleted.state.doc.child(0).content.size, 0);
});

test("多块选择一起移动、复制和删除，选中父块时不重复处理子块", () => {
  const para = (value: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(value)]);
  const item = (value: string) => pagesSchema.node("list_item", null, [para(value)]);
  const at = (doc: ReturnType<typeof pagesSchema.node>, text: string) => {
    const found = dragRows(doc).findLast((entry) => doc.nodeAt(entry.pos)?.textContent === text);
    assert.ok(found, text);
    return found.pos;
  };

  const flat = pagesSchema.node("doc", null, [para("a"), para("b"), para("c")]);
  const moved = previewSpan(flat, at(flat, "b"), at(flat, "c"), 0, 0);
  assert.deepEqual(moved?.doc.content.content.map((node) => node.textContent), ["b", "c", "a"]);
  assert.equal(previewSpan(flat, at(flat, "b"), at(flat, "c"), 1, 0), null);
  assert.equal(run(pagesState(flat), moveSpan(at(flat, "b"), at(flat, "c"), 1, 0)).ok, false);

  const noted = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "cyan" }, [para("内")]),
    para("甲"),
    para("乙"),
  ]);
  const sunk = previewSpan(noted, at(noted, "甲"), at(noted, "乙"), dragRows(noted).findIndex((entry) => entry.pos === at(noted, "甲")), 5);
  assert.equal(sunk?.doc.childCount, 1);
  assert.deepEqual(sunk?.doc.child(0).content.content.map((node) => node.textContent), ["内", "甲", "乙"]);

  const copied = run(pagesState(flat), duplicateSpan(at(flat, "a"), at(flat, "b")));
  assert.deepEqual(copied.state.doc.content.content.map((node) => node.textContent), ["a", "b", "a", "b", "c"]);

  const removed = run(pagesState(flat), deleteSpan(at(flat, "a"), at(flat, "b")));
  assert.deepEqual(removed.state.doc.content.content.map((node) => node.textContent), ["c"]);
  const cleared = run(pagesState(flat), deleteSpan(at(flat, "a"), at(flat, "c")));
  assert.equal(cleared.state.doc.childCount, 1);
  assert.equal(cleared.state.doc.child(0).content.size, 0);

  const boxed = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "orange" }, [para("内")]),
    para("外"),
  ]);
  const roots = spanRoots(boxed, dragRows(boxed)[0].pos, at(boxed, "内"));
  assert.deepEqual(roots.map((row) => boxed.nodeAt(row.pos)?.type.name), ["callout"]);
  const once = run(pagesState(boxed), deleteSpan(dragRows(boxed)[0].pos, at(boxed, "内")));
  assert.deepEqual(once.state.doc.content.content.map((node) => node.textContent), ["外"]);

  const list = pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [item("甲"), item("乙")]),
  ]);
  const lifted = previewSpan(list, at(list, "甲"), at(list, "乙"), 0, 0);
  assert.deepEqual(lifted?.doc.content.content.map((node) => [node.type.name, node.textContent]), [
    ["paragraph", "甲"],
    ["paragraph", "乙"],
  ]);
});

test("多块选中时复制带上每一块，只选一块仍走原来的复制", () => {
  const para = (value: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(value)]);
  const doc = pagesSchema.node("doc", null, [para("甲"), para("乙"), para("丙")]);
  const at = (text: string) => {
    const found = dragRows(doc).find((entry) => doc.nodeAt(entry.pos)?.textContent === text);
    assert.ok(found, text);
    return found.pos;
  };
  const copied = nodesInSpan(doc, at("甲"), at("丙"));
  assert.deepEqual(copied?.map((node) => node.textContent), ["甲", "乙", "丙"]);
  const reversed = nodesInSpan(doc, at("丙"), at("甲"));
  assert.deepEqual(reversed?.map((node) => node.textContent), ["甲", "乙", "丙"]);
  const tail = nodesInSpan(doc, at("乙"), at("丙"));
  assert.deepEqual(tail?.map((node) => node.textContent), ["乙", "丙"]);
  assert.ok(nodesInSpan(doc, at("乙"), at("乙")) === null);

  const list = pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [
      pagesSchema.node("list_item", null, [para("甲")]),
      pagesSchema.node("list_item", null, [para("乙")]),
    ]),
  ]);
  const rows = dragRows(list);
  const items = nodesInSpan(list, rows[0].pos, rows[1].pos);
  assert.deepEqual(items?.map((node) => [node.type.name, node.textContent]), [
    ["list_item", "甲"],
    ["list_item", "乙"],
  ]);
});

test("贴回列表项仍是列表，待办的勾选还在", () => {
  const li = (text: string, extra: { task?: boolean; checked?: boolean } = {}) => ({ tag: "li", children: [text], ...extra });
  const plain = blocksFromPaste([li("甲"), li("乙")])!;
  assert.equal(plain.length, 1);
  assert.equal(plain[0].type.name, "bullet_list");
  assert.deepEqual([...plain[0].content.content].map((node) => node.textContent), ["甲", "乙"]);

  const tasks = blocksFromPaste([
    li("甲", { task: true, checked: true }),
    li("乙", { task: true, checked: false }),
  ])!;
  assert.equal(tasks[0].type.name, "task_list");
  assert.equal(tasks[0].child(0).attrs.checked, true);
  assert.equal(tasks[0].child(1).attrs.checked, false);
  assert.equal(tasks[0].textContent, "甲乙");

  const split = blocksFromPaste([
    li("甲"),
    { tag: "p", children: ["隔"] },
    li("乙"),
  ])!;
  assert.equal(split.length, 3);
  assert.equal(split[0].type.name, "bullet_list");
  assert.equal(split[0].textContent, "甲");
  assert.equal(split[1].textContent, "隔");
  assert.equal(split[2].type.name, "bullet_list");
  assert.equal(split[2].textContent, "乙");

  const ordered = blocksFromPaste([{ tag: "ol", children: [li("甲"), li("乙")] }])!;
  assert.equal(ordered[0].type.name, "ordered_list");
  assert.equal(ordered[0].textContent, "甲乙");

  const fromList = blocksFromPaste([{
    tag: "ul",
    tasks: true,
    children: [li("甲", { task: true, checked: true })],
  }])!;
  assert.equal(fromList[0].type.name, "task_list");
  assert.equal(fromList[0].child(0).attrs.checked, true);
});

test("复制出去的纯文本保留标题、待办和代码", () => {
  const strong = pagesSchema.marks.strong.create();
  const link = pagesSchema.marks.link.create({ href: "https://molis.ai/docs" });
  const heading = pagesSchema.node("heading", { level: 2 }, [pagesSchema.text("标题")]);
  const paragraph = pagesSchema.node("paragraph", null, [
    pagesSchema.text("甲", [strong]),
    pagesSchema.text("乙", [link]),
  ]);
  const tasks = pagesSchema.node("task_list", null, [
    pagesSchema.node("task_item", { checked: true }, [pagesSchema.node("paragraph", null, [pagesSchema.text("完成")])]),
    pagesSchema.node("task_item", { checked: false }, [pagesSchema.node("paragraph", null, [pagesSchema.text("待办")])]),
  ]);
  const code = pagesSchema.node("code_block", { language: "typescript" }, [pagesSchema.text("const n = 1")]);
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const image = pagesSchema.node("image", { src: png, alt: "封面" });
  const remote = pagesSchema.node("image", { src: "https://cdn.example/a.png", alt: "图" });
  const markdown = nodesToMarkdown([heading, paragraph, tasks, code, image, remote]);
  assert.match(markdown, /^## 标题/);
  assert.match(markdown, /\*\*甲\*\*/);
  assert.match(markdown, /\[乙\]\(https:\/\/molis\.ai\/docs\)/);
  assert.match(markdown, /- \[x\] 完成/);
  assert.match(markdown, /- \[ \] 待办/);
  assert.match(markdown, /```typescript\nconst n = 1\n```/);
  assert.match(markdown, /!\[封面\]/);
  assert.doesNotMatch(markdown, /base64/);
  assert.match(markdown, /!\[图\]\(https:\/\/cdn\.example\/a\.png\)/);

  const empty = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("paragraph")]),
  });
  const pasted = empty.apply(pasteMarkdown(empty, "- [x] 完成\n- [ ] 待办")!);
  assert.equal(pasted.doc.child(0).type.name, "task_list");
  assert.equal(pasted.doc.child(0).child(0).attrs.checked, true);
  assert.equal(pasted.doc.child(0).child(1).attrs.checked, false);
  assert.equal(pasted.doc.child(0).textContent, "完成待办");
});

test("网页粘贴留下下划线、文字颜色和底色", () => {
  assert.equal(toneFromCssColor("red"), "red");
  assert.equal(toneFromCssColor(" grey "), "gray");
  assert.equal(toneFromCssColor("rgb(255, 0, 0)"), "red");
  assert.equal(toneFromCssColor("lime"), "");

  const blocks = blocksFromPaste([{
    tag: "p",
    children: [
      { tag: "u", children: ["甲"] },
      { tag: "span", ink: "blue", children: ["乙"] },
      { tag: "mark", children: ["丙"] },
      { tag: "span", wash: "not-a-color", children: ["丁"] },
    ],
  }])!;
  const para = blocks[0];
  assert.equal(para.textContent, "甲乙丙丁");
  assert.equal(para.child(0).marks[0]?.type.name, "underline");
  assert.equal(para.child(1).marks[0]?.type.name, "font_color");
  assert.equal(para.child(1).marks[0]?.attrs.tone, "blue");
  assert.equal(para.child(2).marks[0]?.type.name, "highlight");
  assert.equal(para.child(2).marks[0]?.attrs.tone, "yellow");
  assert.equal(para.child(3).marks.length, 0);

  const underlined = pagesSchema.node("paragraph", null, [
    pagesSchema.text("甲", [pagesSchema.marks.underline.create()]),
  ]);
  assert.match(nodesToMarkdown([underlined]), /<u>甲<\/u>/);
});

test("贴回图片和书签仍是原来的块", () => {
  const image = blocksFromMarkdown("![图](https://cdn.example/a.png)");
  assert.equal(image?.[0].type.name, "image");
  assert.equal(image?.[0].attrs.src, "https://cdn.example/a.png");
  assert.equal(image?.[0].attrs.alt, "图");

  const card = blocksFromMarkdown("[文档](https://molis.ai/docs)");
  assert.equal(card?.[0].type.name, "bookmark");
  assert.equal(card?.[0].attrs.title, "文档");
  assert.equal(card?.[0].attrs.href, "https://molis.ai/docs");
  assert.equal(blocksFromMarkdown("见 [文档](https://molis.ai/docs)"), null);

  const dirty = blocksFromMarkdown("![图](javascript:alert)");
  assert.equal(dirty?.[0].type.name, "paragraph");

  const html = blocksFromPaste([{
    tag: "a",
    bookmark: true,
    href: "https://www.molis.ai/docs",
    children: ["  文档名  "],
  }]);
  assert.equal(html?.[0].type.name, "bookmark");
  assert.equal(html?.[0].attrs.title, "文档名");
  assert.equal(html?.[0].attrs.href, "https://www.molis.ai/docs");
  assert.equal(blocksFromPaste([{ tag: "a", bookmark: true, href: "javascript:alert(1)", children: ["坏"] }]), null);

  const round = blocksFromMarkdown(nodesToMarkdown([
    pagesSchema.node("image", { src: "https://cdn.example/a.png", alt: "图" }),
    pagesSchema.node("bookmark", { href: "https://molis.ai/docs", title: "文档" }),
  ]));
  assert.equal(round?.[0].type.name, "image");
  assert.equal(round?.[0].attrs.alt, "图");
  assert.equal(round?.[1].type.name, "bookmark");
  assert.equal(round?.[1].attrs.title, "文档");
});

test("上移下移在同级兄弟之间换位，到头就停，选区跟着走", () => {
  const para = (value: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(value)]);
  const item = (value: string, checked = false) => pagesSchema.node("task_item", { checked }, [para(value)]);
  const at = (doc: ReturnType<typeof pagesSchema.node>, text: string) => {
    const found = dragRows(doc).findLast((entry) => doc.nodeAt(entry.pos)?.textContent === text);
    assert.ok(found, text);
    return found.pos;
  };
  const texts = (doc: ReturnType<typeof pagesSchema.node> | undefined) => doc?.content.content.map((node) => node.textContent);

  const flat = pagesSchema.node("doc", null, [para("a"), para("b"), para("c")]);
  const up = nudgeSpan(flat, at(flat, "b"), at(flat, "b"), -1);
  assert.deepEqual(texts(up?.doc), ["b", "a", "c"]);
  assert.equal(up?.doc.nodeAt(up.anchor)?.textContent, "b");
  const down = nudgeSpan(flat, at(flat, "b"), at(flat, "b"), 1);
  assert.deepEqual(texts(down?.doc), ["a", "c", "b"]);
  assert.equal(nudgeSpan(flat, at(flat, "a"), at(flat, "a"), -1), null);
  assert.equal(nudgeSpan(flat, at(flat, "c"), at(flat, "c"), 1), null);

  const pair = nudgeSpan(flat, at(flat, "a"), at(flat, "b"), 1);
  assert.deepEqual(texts(pair?.doc), ["c", "a", "b"]);
  assert.equal(pair?.doc.nodeAt(pair.anchor)?.textContent, "a");
  assert.equal(pair?.doc.nodeAt(pair.head)?.textContent, "b");

  const tasks = pagesSchema.node("doc", null, [
    pagesSchema.node("task_list", null, [item("已", true), item("未", false)]),
  ]);
  const swapped = nudgeSpan(tasks, at(tasks, "未"), at(tasks, "未"), -1);
  assert.deepEqual(swapped?.doc.child(0).content.content.map((node) => [node.attrs.checked, node.textContent]), [
    [false, "未"],
    [true, "已"],
  ]);
  assert.equal(nudgeSpan(tasks, at(tasks, "已"), at(tasks, "已"), -1), null);
});

test("敲 --- 或代码围栏会变成对应的块，代码块边缘的方向键能走出去", () => {
  const typed = (text: string) => {
    const doc = pagesSchema.node("doc", null, [
      pagesSchema.node("paragraph", null, [pagesSchema.text(text)]),
    ]);
    const state = EditorState.create({ schema: pagesSchema, doc });
    return state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1 + text.length)));
  };
  const applied = (text: string) => {
    const state = typed(text);
    const tr = markdownBlock(state, 1);
    assert.ok(tr, text);
    return state.apply(tr);
  };

  for (const marker of ["---", "***", "___"]) {
    const next = applied(marker);
    assert.equal(next.doc.child(0).type.name, "horizontal_rule");
    assert.equal(next.doc.child(1).type.name, "paragraph");
    assert.equal(next.doc.child(1).content.size, 0);
    assert.equal(next.selection.$from.parent.type.name, "paragraph");
    const kept = typed(marker + "甲");
    const split = kept.apply(markdownBlock(kept, 1, 1 + marker.length)!);
    assert.equal(split.doc.child(0).type.name, "horizontal_rule");
    assert.equal(split.doc.child(1).textContent, "甲");
    assert.equal(split.selection.$from.parent.textContent, "甲");
  }

  const strong = pagesSchema.marks.strong.create();
  const marked = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [
      pagesSchema.text("---"),
      pagesSchema.text("甲", [strong]),
    ]),
  ]);
  const styled = EditorState.create({ schema: pagesSchema, doc: marked });
  const keptMark = styled.apply(markdownBlock(styled, 1, 4)!);
  assert.equal(keptMark.doc.child(1).textContent, "甲");
  assert.ok(keptMark.doc.child(1).firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strong));

  const ruleMid = typed("甲---");
  assert.ok(markdownBlock(ruleMid, 2, 5) === null);

  const ruleCallout = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "cyan" }, [
      pagesSchema.node("paragraph", null, [pagesSchema.text("---甲")]),
    ]),
    pagesSchema.node("paragraph", null, [pagesSchema.text("丙")]),
  ]);
  const ruleInside = EditorState.create({ schema: pagesSchema, doc: ruleCallout });
  const ruleNested = ruleInside.apply(markdownBlock(ruleInside, 2, 5)!);
  assert.equal(ruleNested.doc.child(0).type.name, "callout");
  assert.equal(ruleNested.doc.child(0).attrs.tone, "cyan");
  assert.equal(ruleNested.doc.child(0).child(0).type.name, "horizontal_rule");
  assert.equal(ruleNested.doc.child(0).child(1).textContent, "甲");
  assert.equal(ruleNested.doc.child(1).textContent, "丙");

  const typescript = applied("```ts");
  assert.equal(typescript.doc.child(0).type.name, "code_block");
  assert.equal(typescript.doc.child(0).attrs.language, "typescript");
  assert.equal(typescript.selection.$from.parent.type.name, "code_block");
  assert.equal(applied("```nope").doc.child(0).attrs.language, "");
  assert.equal(markdownBlock(typed("hello"), 1), null);

  const kept = typed("```ts甲");
  const coded = kept.apply(markdownBlock(kept, 1, 6)!);
  assert.equal(coded.doc.child(0).type.name, "code_block");
  assert.equal(coded.doc.child(0).attrs.language, "typescript");
  assert.equal(coded.doc.child(0).textContent, "甲");
  assert.equal(coded.selection.from, 1);

  const plain = typed("```甲");
  const bare = plain.apply(markdownBlock(plain, 1, 4)!);
  assert.equal(bare.doc.child(0).attrs.language, "");
  assert.equal(bare.doc.child(0).textContent, "甲");

  const insideWord = typed("甲```");
  assert.ok(markdownBlock(insideWord, 2, 5) === null);

  const callout = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "cyan" }, [
      pagesSchema.node("paragraph", null, [pagesSchema.text("```ts甲")]),
    ]),
  ]);
  const inside = EditorState.create({ schema: pagesSchema, doc: callout });
  const nested = inside.apply(markdownBlock(inside, 2, 7)!);
  assert.equal(nested.doc.child(0).type.name, "callout");
  assert.equal(nested.doc.child(0).attrs.tone, "cyan");
  assert.equal(nested.doc.child(0).child(0).type.name, "code_block");
  assert.equal(nested.doc.child(0).textContent, "甲");

  const codeItem = pagesSchema.node("list_item", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("```ts")]),
  ]);
  const codeList = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("bullet_list", null, [codeItem])]),
  });
  assert.ok(markdownBlock(codeList, 3, 8) === null);

  const item = pagesSchema.node("list_item", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("---")]),
  ]);
  const listed = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("bullet_list", null, [item])]),
  });
  assert.ok(markdownBlock(listed, 3) === null);
  assert.ok(markdownBlock(listed, 3, 6) === null);

  const code = pagesSchema.node("code_block", { language: "" }, [pagesSchema.text("ab")]);
  const alone = EditorState.create({ schema: pagesSchema, doc: pagesSchema.node("doc", null, [code]) });
  const atEnd = alone.apply(alone.tr.setSelection(TextSelection.create(alone.doc, 3)));
  const stepped = run(atEnd, leaveCodeDown);
  assert.equal(stepped.ok, true);
  assert.equal(stepped.state.doc.child(1).type.name, "paragraph");
  assert.equal(stepped.state.selection.$from.parent.type.name, "paragraph");
  const mid = alone.apply(alone.tr.setSelection(TextSelection.create(alone.doc, 2)));
  assert.equal(run(mid, leaveCodeDown).ok, false);

  const followed = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [code, pagesSchema.node("paragraph", null, [pagesSchema.text("后")])]),
  });
  const out = run(followed.apply(followed.tr.setSelection(TextSelection.create(followed.doc, 3))), leaveCodeDown);
  assert.equal(out.state.doc.childCount, 2);
  assert.equal(out.state.selection.$from.parent.textContent, "后");

  const lead = pagesSchema.node("paragraph", null, [pagesSchema.text("前")]);
  const before = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [lead, code]),
  });
  const up = run(before.apply(before.tr.setSelection(TextSelection.create(before.doc, lead.nodeSize + 1))), leaveCodeUp);
  assert.equal(up.ok, true);
  assert.equal(up.state.doc.childCount, 2);
  assert.equal(up.state.selection.$from.parent.textContent, "前");
});

test("空行粘贴 Markdown 会变成块，普通多行和写到一半的段落保持原样", () => {
  const empty = () => EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("paragraph")]),
  });
  const sample = [
    "# 标题",
    "",
    "- 甲",
    "- **乙**",
    "",
    "1. 第一",
    "",
    "[] 待办",
    "[x] 完成",
    "",
    "---",
    "",
    "```ts",
    "const n = 1",
    "```",
    "",
    "见 [文档](https://molis.ai/docs) 和 [坏](javascript:alert(1))",
  ].join("\n");
  const tr = pasteMarkdown(empty(), sample);
  assert.ok(tr);
  const next = empty().apply(tr);
  assert.deepEqual(next.doc.content.content.map((node) => node.type.name), [
    "heading", "bullet_list", "ordered_list", "task_list", "horizontal_rule", "code_block", "paragraph",
  ]);
  assert.equal(next.doc.child(0).attrs.level, 1);
  assert.equal(next.doc.child(0).textContent, "标题");
  assert.equal(next.doc.child(1).child(1).textContent, "乙");
  assert.ok(next.doc.child(1).child(1).firstChild?.firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strong));
  assert.deepEqual(
    next.doc.child(3).content.content.map((node) => [node.attrs.checked, node.textContent]),
    [[false, "待办"], [true, "完成"]],
  );
  assert.equal(next.doc.child(5).attrs.language, "typescript");
  assert.equal(next.doc.child(5).textContent, "const n = 1");
  let href = "";
  next.doc.child(6).forEach((node) => {
    const mark = node.marks.find((item) => item.type === pagesSchema.marks.link);
    if (mark) href = String(mark.attrs.href);
  });
  assert.equal(href, "https://molis.ai/docs");
  assert.match(next.doc.child(6).textContent, /javascript:alert/);

  assert.equal(pasteMarkdown(empty(), "hello\nworld"), null);
  const writing = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("写到一半")])]),
  });
  assert.equal(pasteMarkdown(writing, "# 标题"), null);
  const item = pagesSchema.node("list_item", null, [pagesSchema.node("paragraph")]);
  const listed = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("bullet_list", null, [item])]),
  });
  assert.equal(pasteMarkdown(listed, "# 标题"), null);
});

test("空行粘贴 GFM 表格会变成表头加正文，分隔行不进格子", () => {
  const empty = () => EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("paragraph")]),
  });
  const sample = ["| 甲 | 乙 |", "| --- | --- |", "| 1 | **2** |", "", "说明"].join("\n");
  const tr = pasteMarkdown(empty(), sample);
  assert.ok(tr);
  const doc = empty().apply(tr).doc;
  assert.deepEqual(doc.content.content.map((node) => node.type.name), ["table", "paragraph"]);
  const table = doc.child(0);
  assert.equal(table.childCount, 2);
  assert.equal(table.child(0).child(0).type.name, "table_header");
  assert.equal(table.child(0).textContent, "甲乙");
  assert.equal(table.child(1).child(0).type.name, "table_cell");
  assert.equal(table.child(1).child(0).textContent, "1");
  assert.equal(table.child(1).child(1).textContent, "2");
  assert.ok(table.child(1).child(1).firstChild?.firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strong));
  assert.equal(doc.child(1).textContent, "说明");
  assert.equal(pasteMarkdown(empty(), "| 只有一格 |"), null);
});

test("表格能加行加列，最后一格才算走到头，删到只剩一格时表格消失", () => {
  const cell = (value: string, header = false) => pagesSchema.node(header ? "table_header" : "table_cell", null, [
    pagesSchema.node("paragraph", null, value ? [pagesSchema.text(value)] : []),
  ]);
  const row = (...cells: ReturnType<typeof cell>[]) => pagesSchema.node("table_row", null, cells);
  const table = pagesSchema.node("table", null, [
    row(cell("甲", true), cell("乙", true)),
    row(cell("1"), cell("2")),
  ]);
  const base = EditorState.create({ schema: pagesSchema, doc: pagesSchema.node("doc", null, [table]) });
  const at = (doc: ReturnType<typeof pagesSchema.node>, text: string) => {
    let found = -1;
    doc.descendants((node, pos) => {
      if (node.isText && node.text === text) found = pos;
    });
    assert.ok(found >= 0, text);
    return found;
  };
  const inCell = (state: EditorState, text: string) => (
    state.apply(state.tr.setSelection(TextSelection.create(state.doc, at(state.doc, text))))
  );
  const corner = inCell(base, "2");
  assert.equal(atLastTableCell(corner), true);
  assert.equal(atLastTableCell(inCell(base, "1")), false);

  const grown = corner.apply(addTableRow(corner)!);
  assert.equal(grown.doc.child(0).childCount, 3);
  const added = grown.doc.child(0).child(2);
  assert.equal(added.childCount, 2);
  assert.equal(added.child(0).type.name, "table_cell");
  assert.equal(added.child(0).textContent, "");
  assert.equal(grown.selection.$from.parent.type.name, "paragraph");

  const wider = inCell(base, "乙").apply(addTableColumn(inCell(base, "乙"))!);
  assert.equal(wider.doc.child(0).child(0).childCount, 3);
  assert.equal(wider.doc.child(0).child(0).child(2).type.name, "table_header");
  assert.equal(wider.doc.child(0).child(1).childCount, 3);
  assert.equal(wider.doc.child(0).child(1).child(2).type.name, "table_cell");

  const dropped = inCell(base, "1").apply(deleteTableRow(inCell(base, "1"))!);
  assert.equal(dropped.doc.child(0).childCount, 1);
  assert.equal(dropped.doc.child(0).textContent, "甲乙");
  const gone = dropped.apply(deleteTableRow(dropped)!);
  assert.equal(gone.doc.child(0).type.name, "paragraph");

  const narrowed = inCell(base, "乙").apply(deleteTableColumn(inCell(base, "乙"))!);
  assert.equal(narrowed.doc.child(0).child(0).childCount, 1);
  assert.equal(narrowed.doc.child(0).textContent, "甲1");
  const plain = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("paragraph")]),
  });
  assert.equal(addTableRow(plain), null);
  const onTable = base.apply(base.tr.setSelection(NodeSelection.create(base.doc, 0)));
  const trimmed = onTable.apply(deleteTableRow(onTable, 0)!);
  assert.equal(trimmed.doc.child(0).childCount, 1);
  assert.equal(trimmed.doc.child(0).textContent, "甲乙");
});

test("敲 > 空格变成引用，连续的引用行粘在同一块里", () => {
  const typed = (text: string) => {
    const doc = pagesSchema.node("doc", null, [
      pagesSchema.node("paragraph", null, [pagesSchema.text(text)]),
    ]);
    const state = EditorState.create({ schema: pagesSchema, doc });
    return state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1 + text.length)));
  };
  const quote = typed("> ");
  const tr = markdownBlock(quote, 1);
  assert.ok(tr);
  const next = quote.apply(tr);
  assert.equal(next.doc.child(0).type.name, "blockquote");
  assert.equal(next.doc.child(0).child(0).type.name, "paragraph");
  assert.equal(next.doc.child(0).child(0).content.size, 0);
  assert.equal(next.selection.$from.parent.type.name, "paragraph");

  const kept = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [
      pagesSchema.text("> "),
      pagesSchema.text("引用", [pagesSchema.marks.strong.create()]),
    ]),
  ]);
  const withWords = EditorState.create({ schema: pagesSchema, doc: kept });
  const quoted = withWords.apply(markdownBlock(withWords, 1, 3)!);
  assert.equal(quoted.doc.child(0).type.name, "blockquote");
  assert.equal(quoted.doc.textContent, "引用");
  assert.equal(quoted.selection.from, 2);
  assert.ok(quoted.doc.child(0).child(0).firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strong));

  const mid = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("甲> ")]),
  ]);
  assert.ok(markdownBlock(EditorState.create({ schema: pagesSchema, doc: mid }), 2, 4) === null);

  const callout = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "cyan" }, [
      pagesSchema.node("paragraph", null, [pagesSchema.text("> 甲")]),
    ]),
  ]);
  const inside = EditorState.create({ schema: pagesSchema, doc: callout });
  const nested = inside.apply(markdownBlock(inside, 2, 4)!);
  assert.equal(nested.doc.child(0).type.name, "callout");
  assert.equal(nested.doc.child(0).attrs.tone, "cyan");
  assert.equal(nested.doc.child(0).child(0).type.name, "blockquote");
  assert.equal(nested.doc.child(0).textContent, "甲");

  const item = pagesSchema.node("list_item", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("> ")]),
  ]);
  const listed = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("bullet_list", null, [item])]),
  });
  assert.ok(markdownBlock(listed, 3) === null);
  assert.ok(markdownBlock(listed, 3, 5) === null);

  const empty = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("paragraph")]),
  });
  const pasted = pasteMarkdown(empty, ["> 甲", "> **乙**", "", "普通"].join("\n"));
  assert.ok(pasted);
  const doc = empty.apply(pasted).doc;
  assert.equal(doc.child(0).type.name, "blockquote");
  assert.deepEqual(doc.child(0).content.content.map((node) => node.textContent), ["甲", "乙"]);
  assert.ok(doc.child(0).child(1).firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strong));
  assert.equal(doc.child(1).type.name, "paragraph");
  assert.equal(doc.child(1).textContent, "普通");

  const source = pagesSchema.node("paragraph", null, [pagesSchema.text("一句")]);
  const turned = convertedBlocks("blockquote", source);
  assert.equal(turned?.[0].type.name, "blockquote");
  assert.equal(turned?.[0].textContent, "一句");
  assert.equal(convertedBlocks("paragraph", turned![0])?.[0].textContent, "一句");

  const holder = pagesSchema.node("doc", null, [
    pagesSchema.node("blockquote", null, [pagesSchema.node("paragraph")]),
  ]);
  assert.equal(placeholderText(holder.resolve(2)), "引用");
  const rendered = pagesSchema.nodes.blockquote.spec.toDOM?.(holder.child(0));
  assert.equal(Array.isArray(rendered) ? rendered[0] : "", "blockquote");
  assert.equal(Array.isArray(rendered) ? (rendered[1] as { class?: string }).class : "", "pages-quote");
});

test("空行回车和行首退格能离开引用、Callout，不拆掉折叠块的标题", () => {
  const para = (value: string) => pagesSchema.node("paragraph", null, value ? [pagesSchema.text(value)] : []);
  const caret = (doc: ReturnType<typeof pagesSchema.node>, pos: number) => (
    pagesState(doc).apply(pagesState(doc).tr.setSelection(TextSelection.create(doc, pos)))
  );

  const quote = pagesSchema.node("doc", null, [pagesSchema.node("blockquote", null, [para("甲")])]);
  const peeled = run(caret(quote, 2), unwrapAtStart);
  assert.equal(peeled.ok, true);
  assert.equal(peeled.state.doc.child(0).type.name, "paragraph");
  assert.equal(peeled.state.doc.child(0).textContent, "甲");

  const emptyQuote = pagesSchema.node("doc", null, [pagesSchema.node("blockquote", null, [para("")])]);
  const exited = run(caret(emptyQuote, 2), exitWrappedBlock);
  assert.equal(exited.ok, true);
  assert.equal(exited.state.doc.child(0).type.name, "paragraph");
  assert.equal(exited.state.doc.child(0).content.size, 0);

  const trailing = pagesSchema.node("doc", null, [
    pagesSchema.node("blockquote", null, [para("甲"), para("")]),
  ]);
  const out = run(caret(trailing, 2 + para("甲").nodeSize), exitWrappedBlock);
  assert.equal(out.ok, true);
  assert.equal(out.state.doc.child(0).type.name, "blockquote");
  assert.equal(out.state.doc.child(0).textContent, "甲");
  assert.equal(out.state.doc.child(1).type.name, "paragraph");

  const noted = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "cyan" }, [para("注意")]),
  ]);
  const callout = run(caret(noted, 2), unwrapAtStart);
  assert.equal(callout.state.doc.child(0).type.name, "paragraph");
  assert.equal(callout.state.doc.child(0).textContent, "注意");

  const folded = pagesSchema.node("doc", null, [
    pagesSchema.node("toggle", { open: true }, [para("标题"), para("里面")]),
  ]);
  assert.equal(run(caret(folded, 2), unwrapAtStart).ok, false);
  const onlySummary = pagesSchema.node("doc", null, [
    pagesSchema.node("toggle", { open: true }, [para("")]),
  ]);
  const opened = run(caret(onlySummary, 2), exitWrappedBlock);
  assert.equal(opened.ok, true);
  assert.equal(opened.state.doc.child(0).type.name, "paragraph");
});

test("折叠块标题按回车，后半段进到里面，关着的会打开", () => {
  const para = (value: string, strong = false) => pagesSchema.node("paragraph", null, value
    ? [pagesSchema.text(value, strong ? [pagesSchema.marks.strong.create()] : [])]
    : []);
  const caret = (doc: ReturnType<typeof pagesSchema.node>, pos: number) => (
    pagesState(doc).apply(pagesState(doc).tr.setSelection(TextSelection.create(doc, pos)))
  );
  const title = (open: boolean, ...children: ReturnType<typeof para>[]) => pagesSchema.node("doc", null, [
    pagesSchema.node("toggle", { open }, children),
  ]);

  const end = run(caret(title(true, para("甲乙")), 4), enterInToggle);
  assert.equal(end.ok, true);
  assert.equal(end.state.doc.child(0).type.name, "toggle");
  assert.equal(end.state.doc.child(0).attrs.open, true);
  assert.equal(end.state.doc.child(0).child(0).textContent, "甲乙");
  assert.equal(end.state.doc.child(0).child(1).textContent, "");
  assert.equal(end.state.selection.$from.parent.textContent, "");

  const closed = run(caret(title(false, para("甲乙")), 4), enterInToggle);
  assert.equal(closed.ok, true);
  assert.equal(closed.state.doc.child(0).attrs.open, true);
  assert.equal(closed.state.doc.child(0).child(0).textContent, "甲乙");
  assert.equal(closed.state.doc.child(0).childCount, 2);

  const marked = pagesSchema.node("paragraph", null, [
    pagesSchema.text("甲"),
    pagesSchema.text("乙", [pagesSchema.marks.strong.create()]),
  ]);
  const mid = run(caret(title(false, marked), 3), enterInToggle);
  assert.equal(mid.ok, true);
  assert.equal(mid.state.doc.child(0).attrs.open, true);
  assert.equal(mid.state.doc.child(0).child(0).textContent, "甲");
  assert.equal(mid.state.doc.child(0).child(1).textContent, "乙");
  assert.equal(mid.state.doc.child(0).child(1).firstChild?.marks[0]?.type.name, "strong");

  const above = run(caret(title(false, para("甲乙"), para("丙")), 2), enterInToggle);
  assert.equal(above.ok, true);
  assert.equal(above.state.doc.child(0).type.name, "paragraph");
  assert.equal(above.state.doc.child(0).textContent, "");
  assert.equal(above.state.doc.child(1).type.name, "toggle");
  assert.equal(above.state.doc.child(1).attrs.open, false);
  assert.equal(above.state.doc.child(1).child(0).textContent, "甲乙");
  assert.equal(above.state.doc.child(1).child(1).textContent, "丙");
  assert.equal(above.state.selection.$from.parent.content.size, 0);

  const empty = title(true, para(""));
  assert.equal(run(caret(empty, 2), enterInToggle).ok, false);
  const body = title(true, para("甲"), para("丙"));
  let inside = 1;
  body.descendants((node, pos) => {
    if (node.isText && node.text === "丙") inside = pos;
  });
  assert.equal(run(caret(body, inside), enterInToggle).ok, false);

  const editor = readFileSync(new URL("../plugins/native/pages/src/editor-keyboard.ts", import.meta.url), "utf8");
  const enter = editor.indexOf("Enter: chainCommands");
  const leave = editor.indexOf("exitWrappedBlock", enter);
  assert.ok(editor.indexOf("enterInToggle", enter) > enter);
  assert.ok(editor.indexOf("enterInToggle", enter) < leave);
});

test("斜杠菜单按回车或 Tab 选中当前项，没有匹配时不换行", () => {
  assert.equal(menuKey("Enter", 4), "choose");
  assert.equal(menuKey("Tab", 4), "choose");
  assert.equal(menuKey("Enter", 0), "hold");
  assert.equal(menuKey("Tab", 0), "hold");
  assert.equal(menuKey("ArrowDown", 4), "next");
  assert.equal(menuKey("ArrowUp", 4), "prev");
  assert.equal(menuKey("ArrowDown", 0), "hold");
  assert.equal(menuKey("Escape", 0), "close");
  assert.equal(menuKey("a", 4), "pass");
  assert.equal(popEscape(true, "Escape"), true);
  assert.equal(popEscape(false, "Escape"), false);
  assert.equal(popEscape(true, "Enter"), false);
  const popEditor = readFileSync(new URL("../plugins/native/pages/src/editor-browser.ts", import.meta.url), "utf8");
  assert.match(popEditor, /addEventListener\("keydown", onPopEscape, true\)/);
  assert.match(popEditor, /removeEventListener\("keydown", onPopEscape, true\)/);
  const editor = readFileSync(new URL("../plugins/native/pages/src/editor-browser.ts", import.meta.url), "utf8");
  const slashAt = editor.indexOf("slashPlugin(options.translate)");
  const mentionAt = editor.indexOf("mentionPlugin(options)");
  const typingAt = editor.indexOf("keymap(baseKeymap)");
  assert.ok(slashAt > 0 && mentionAt > slashAt && typingAt > mentionAt);
});

test("点走斜杠或引用菜单会清掉没选中的记号", () => {
  assert.equal(dismissedMenuRange(false, false, false, { from: 1, to: 3 }, 8, 8), null);
  assert.equal(dismissedMenuRange(true, true, false, { from: 1, to: 3 }, 8, 8), null);
  assert.equal(dismissedMenuRange(true, false, true, { from: 1, to: 3 }, 8, 8), null);
  assert.equal(dismissedMenuRange(true, false, false, { from: 1, to: 3 }, 2, 2), null);
  assert.equal(dismissedMenuRange(true, false, false, { from: 1, to: 1 }, 8, 8), null);
  assert.deepEqual(dismissedMenuRange(true, false, false, { from: 1, to: 3 }, 8, 8), { from: 1, to: 3 });

  const doc = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("/代码")]),
    pagesSchema.node("paragraph", null, [pagesSchema.text("乙")]),
  ]);
  const end = 1 + "/代码".length;
  const state = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, end) });
  const session = slashSession(state);
  assert.ok(session);
  const second = doc.child(0).nodeSize + 1;
  const range = dismissedMenuRange(true, false, false, { from: session.from, to: session.to }, second, second);
  assert.deepEqual(range, { from: session.from, to: session.to });
  const cleared = state.apply(state.tr.delete(range!.from, range!.to));
  assert.equal(cleared.doc.child(0).textContent, "");
  assert.equal(cleared.doc.child(1).textContent, "乙");

  const editor = readFileSync(new URL("../plugins/native/pages/src/editor-insert-menu.ts", import.meta.url), "utf8");
  const slash = editor.indexOf("function slashPlugin");
  const mention = editor.indexOf("function mentionPlugin");
  assert.ok(slash >= 0 && mention > slash);
  assert.ok(editor.indexOf("dismissedMenuRange(", slash) > slash);
  assert.ok(editor.indexOf("dismissedMenuRange(", slash) < mention);
  assert.ok(editor.indexOf("dismissedMenuRange(", mention) > mention);
});

test("块菜单开着时上下键移动高亮，回车才执行", () => {
  assert.equal(blockMenuKey(0, 6, "ArrowDown"), 1);
  assert.equal(blockMenuKey(5, 6, "ArrowDown"), 0);
  assert.equal(blockMenuKey(0, 6, "ArrowUp"), 5);
  assert.equal(blockMenuKey(-1, 6, "ArrowDown"), 0);
  assert.equal(blockMenuKey(2, 6, "Enter"), "run");
  assert.equal(blockMenuKey(2, 6, "Escape"), "close");
  assert.equal(blockMenuKey(2, 0, "Enter"), null);
  assert.equal(blockMenuKey(2, 6, "a"), null);
  assert.equal(blockMenuKey(1, 6, "ArrowRight"), "stay");
  assert.equal(blockMenuKey(1, 6, "ArrowRight", false, true), "run");
  assert.equal(blockMenuKey(1, 6, "ArrowLeft"), "stay");
  assert.equal(blockMenuKey(1, 6, "ArrowLeft", true), "back");
  assert.match(PAGES_STYLES, /data-pages-menu-open/);
  const handle = readFileSync(new URL("../plugins/native/pages/src/editor-block-handle.ts", import.meta.url), "utf8");
  assert.match(handle, /on\(document, "keydown", onKey, \{ capture: true \}\)/);
  assert.match(PAGES_STYLES, /pages-block-menu \.mw-menu__item\.is-on/);
});

test("鼠标移到菜单项上，高亮跟着走", () => {
  assert.equal(hoverMenuIndex(0, 2, 5), 2);
  assert.equal(hoverMenuIndex(2, 2, 5), null);
  assert.equal(hoverMenuIndex(0, -1, 5), null);
  assert.equal(hoverMenuIndex(0, 5, 5), null);
  assert.equal(hoverMenuIndex(0, 0, 0), null);
  const menus = readFileSync(new URL("../plugins/native/pages/src/editor-insert-menu.ts", import.meta.url), "utf8");
  const blocks = readFileSync(new URL("../plugins/native/pages/src/editor-block-menu.ts", import.meta.url), "utf8");
  const slash = menus.indexOf("function slashPlugin");
  const mention = menus.indexOf("function mentionPlugin");
  const block = blocks.indexOf("pages-block-menu");
  assert.ok(slash >= 0 && mention > slash && block >= 0);
  assert.ok(menus.indexOf("hoverMenuIndex(current.index, index, items.length)", slash) > slash);
  assert.ok(menus.indexOf("hoverMenuIndex(current.index, index, items.length)", slash) < mention);
  assert.ok(menus.indexOf("hoverMenuIndex(current.index, index, items.length)", mention) > mention);
  assert.ok(blocks.indexOf("hoverMenuIndex(current, items.indexOf(button), items.length)", block) > block);
});

test("Cmd+/ 打开光标所在块的菜单，Tab 留在编辑器里", () => {
  assert.equal(blockMenuShortcut("/", true, false, false), true);
  assert.equal(blockMenuShortcut("/", false, false, false), false);
  assert.equal(blockMenuShortcut("/", true, true, false), false);
  assert.equal(blockMenuShortcut("/", true, false, true), false);
  assert.equal(blockMenuShortcut("a", true, false, false), false);
  const text = (value: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(value)]);
  const doc = pagesSchema.node("doc", null, [text("甲"), text("乙")]);
  assert.equal(blockMenuTarget(doc, 1), 0);
  const second = doc.child(0).nodeSize;
  assert.equal(blockMenuTarget(doc, second + 1), second);
  assert.equal(blockMenuTarget(doc, doc.content.size), null);
  const callout = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "cyan" }, [text("甲")]),
  ]);
  assert.equal(blockMenuTarget(callout, 2), 1);
  const editor = readFileSync(new URL("../plugins/native/pages/src/editor-keyboard.ts", import.meta.url), "utf8");
  const plugin = readFileSync(new URL("../plugins/native/pages/src/editor-block-plugin.ts", import.meta.url), "utf8");
  const handle = readFileSync(new URL("../plugins/native/pages/src/editor-block-handle.ts", import.meta.url), "utf8");
  const keys = plugin.indexOf("blockMenuShortcut(event.key");
  assert.ok(keys > 0);
  assert.ok(plugin.indexOf("openMenu: true", keys) > keys);
  const tick = handle.indexOf("hover.menuTick !== menuTick");
  assert.ok(handle.indexOf("openMenu()", tick) > tick);
  // W5-10-PGK-01: both directions use the same ordered Tab handler.
  assert.match(editor, /Tab: tabKey\(1\)/);
  assert.match(editor, /"Shift-Tab": tabKey\(-1\)/);
  const tab = editor.slice(editor.indexOf("function tabKey("));
  assert.match(tab, /dir > 0 \? insertCodeIndent : removeCodeIndent/);
  assert.match(tab, /dir > 0 \? indentListItem : outdentListItem/);
  assert.match(tab, /dir > 0 \? indentUnderPrevious : outdentFromContainer/);
  const cell = tab.indexOf("cellNav(view, dir)");
  const code = tab.indexOf("code(state, dispatch)");
  const list = tab.indexOf("list(state, dispatch)");
  const nest = tab.indexOf("nest(state,");
  assert.ok(cell > 0 && code > cell && list > code && nest > list);
  assert.match(tab.slice(nest), /if \(changed && dispatch\) dispatch\(changed\.setMeta\(hoverKey, \{ span: null \}\)\.scrollIntoView\(\)\);\s*return true;/);
});

test("握把跟着光标，鼠标停在别的块上时才让开", () => {
  const hovered = handleAnchor(8, 2);
  assert.equal(hovered?.pos, 8);
  assert.equal(hovered?.followingCaret, false);
  const caret = handleAnchor(-1, 2);
  assert.equal(caret?.pos, 2);
  assert.equal(caret?.followingCaret, true);
  assert.equal(handleAnchor(-1, -1), null);
  assert.equal(hoverPosAfter(8, false, undefined), 8);
  assert.equal(hoverPosAfter(8, true, undefined), -1);
  assert.equal(hoverPosAfter(8, true, 4), 4);
  assert.match(PAGES_STYLES, /pages-block-handle\.is-caret/);
});

test("整段选中后再按 Shift 加上下，会把旁边的块一起选上", () => {
  const para = (text: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(text)]);
  const doc = pagesSchema.node("doc", null, [para("甲乙"), para("丙"), para("丁")]);
  const down = blockSpanFromSelection(doc, 1, 3, 1);
  assert.deepEqual(down, { anchor: 0, head: 4 });
  assert.equal(blockSpanFromSelection(doc, 1, 2, 1), null);
  assert.equal(blockSpanFromSelection(doc, 2, 2, 1), null);
  const further = blockSpanStep(doc, down!.anchor, down!.head, 1, true);
  assert.deepEqual(further, { anchor: 0, head: 4 + para("丙").nodeSize });
  assert.deepEqual(blockSpanStep(doc, 0, further!.head, 1, true), further);
  assert.deepEqual(blockSpanStep(doc, 0, 4, -1, false), { anchor: 0, head: 0 });
});

test("划过整块时按块选中，半句仍是文字", () => {
  const para = (text: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(text)]);
  const doc = pagesSchema.node("doc", null, [para("甲"), para("乙"), para("丙")]);
  const first = doc.child(0).nodeSize;
  const second = doc.child(1).nodeSize;
  assert.deepEqual(blockSpanFromRange(doc, 1, first + second - 1), { anchor: 0, head: first });
  assert.equal(blockSpanFromRange(doc, 1, first - 1), null);
  assert.equal(blockSpanFromRange(doc, 2, first + second - 1), null);
  assert.equal(blockSpanFromRange(doc, 1, 1), null);

  const items = pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [
      pagesSchema.node("list_item", null, [para("甲")]),
      pagesSchema.node("list_item", null, [para("乙")]),
    ]),
  ]);
  let firstText = -1;
  let secondEnd = -1;
  let itemA = -1;
  let itemB = -1;
  items.descendants((node, pos) => {
    if (node.isText && node.text === "甲") firstText = pos;
    if (node.isText && node.text === "乙") secondEnd = pos + node.nodeSize;
    if (node.type.name === "list_item" && node.textContent === "甲") itemA = pos;
    if (node.type.name === "list_item" && node.textContent === "乙") itemB = pos;
  });
  assert.deepEqual(blockSpanFromRange(items, firstText, secondEnd), { anchor: itemA, head: itemB });

  const callout = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "cyan" }, [para("甲"), para("乙")]),
  ]);
  let inside = -1;
  let insideEnd = -1;
  let paraA = -1;
  let paraB = -1;
  callout.descendants((node, pos) => {
    if (node.isText && node.text === "甲") inside = pos;
    if (node.isText && node.text === "乙") insideEnd = pos + node.nodeSize;
    if (node.type.name === "paragraph" && node.textContent === "甲") paraA = pos;
    if (node.type.name === "paragraph" && node.textContent === "乙") paraB = pos;
  });
  assert.deepEqual(blockSpanFromRange(callout, inside, insideEnd), { anchor: paraA, head: paraB });
  const plugin = readFileSync(new URL("../plugins/native/pages/src/editor-block-plugin.ts", import.meta.url), "utf8");
  assert.match(plugin, /blockSpanFromRange\(tr\.doc, tr\.selection\.from, tr\.selection\.to\)/);
});

test("选中几块再删除或复制，动的是整组", () => {
  const para = (text: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(text)]);
  const doc = pagesSchema.node("doc", null, [para("甲"), para("乙"), para("丙")]);
  assert.equal(spanIsGroup(doc, 0, para("甲").nodeSize), true);
  assert.equal(spanIsGroup(doc, 0, 0), false);
  assert.equal(spanIsGroup(doc, -1, para("甲").nodeSize), false);
  const editor = readFileSync(new URL("../plugins/native/pages/src/editor-keyboard.ts", import.meta.url), "utf8");
  const backspace = editor.indexOf("dropHoveredGroup(editor)");
  const single = editor.indexOf("dropSelectedBlock, moveTableEdge(\"left\")");
  const duplicate = editor.indexOf("duplicateHoveredGroup(view)");
  const oneRow = editor.indexOf("duplicateEnclosingRow(view.state)");
  assert.ok(backspace > 0 && single > backspace);
  assert.ok(duplicate > 0 && oneRow > duplicate);
});

test("选中几块再加粗，整组一起变，再按一次才去掉", () => {
  const strong = pagesSchema.marks.strong.create();
  const plain = (text: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(text)]);
  const doc = pagesSchema.node("doc", null, [plain("甲"), plain("乙"), plain("丙")]);
  const state = pagesState(doc);
  const head = doc.child(0).nodeSize;
  assert.equal(toggleSpanMark(state, 0, 0, "strong"), null);
  const filled = state.apply(toggleSpanMark(state, 0, head, "strong")!);
  assert.equal(filled.doc.child(0).firstChild?.marks[0]?.type.name, "strong");
  assert.equal(filled.doc.child(1).firstChild?.marks[0]?.type.name, "strong");
  assert.equal(filled.doc.child(2).firstChild?.marks.length ?? 0, 0);
  const cleared = filled.apply(toggleSpanMark(filled, 0, head, "strong")!);
  assert.equal(cleared.doc.child(0).firstChild?.marks.length, 0);
  assert.equal(cleared.doc.child(1).firstChild?.marks.length, 0);
  const mixed = pagesState(pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("甲", [strong])]),
    plain("乙"),
  ]));
  const both = mixed.apply(toggleSpanMark(mixed, 0, mixed.doc.child(0).nodeSize, "strong")!);
  assert.equal(both.doc.child(0).firstChild?.marks[0]?.type.name, "strong");
  assert.equal(both.doc.child(1).firstChild?.marks[0]?.type.name, "strong");
  assert.equal(both.doc.textContent, "甲乙");
});

test("选中几块再改标题或清除格式，整组一起变", () => {
  const text = (value: string, marks: ReturnType<typeof pagesSchema.marks.strong.create>[] = []) =>
    pagesSchema.node("paragraph", null, [pagesSchema.text(value, marks)]);
  const doc = pagesSchema.node("doc", null, [text("甲"), text("乙"), text("丙")]);
  const state = pagesState(doc);
  const head = doc.child(0).nodeSize;
  assert.equal(turnGroup(state, 0, 0, "heading2"), null);
  const headed = state.apply(turnGroup(state, 0, head, "heading2")!);
  assert.equal(headed.doc.child(0).type.name, "heading");
  assert.equal(headed.doc.child(0).attrs.level, 2);
  assert.equal(headed.doc.child(1).type.name, "heading");
  assert.equal(headed.doc.child(2).type.name, "paragraph");
  assert.equal(headed.doc.child(2).textContent, "丙");
  const back = headed.apply(turnGroup(headed, 0, headed.doc.child(0).nodeSize, "heading2")!);
  assert.equal(back.doc.child(0).type.name, "paragraph");
  assert.equal(back.doc.child(1).type.name, "paragraph");

  const listed = state.apply(turnGroup(state, 0, head, "bullet_list")!);
  assert.equal(listed.doc.child(0).type.name, "bullet_list");
  assert.deepEqual(
    listed.doc.child(0).content.content.map((node) => node.textContent),
    ["甲", "乙"],
  );
  assert.equal(listed.doc.child(1).textContent, "丙");

  const strong = pagesSchema.marks.strong.create();
  const link = pagesSchema.marks.link.create({ href: "https://molis.ai" });
  const marked = pagesSchema.node("doc", null, [
    text("甲", [strong, link]),
    text("乙", [strong]),
    text("丙", [strong]),
  ]);
  const styled = pagesState(marked);
  const cleared = styled.apply(clearSpanMarks(styled, 0, marked.child(0).nodeSize)!);
  assert.equal(cleared.doc.child(0).firstChild?.marks.length, 0);
  assert.equal(cleared.doc.child(1).firstChild?.marks.length, 0);
  assert.equal(cleared.doc.child(2).firstChild?.marks[0]?.type.name, "strong");
  assert.equal(clearSpanMarks(styled, 0, 0), null);
});

test("斜杠换的是光标下这一行，列表里的其他项还在", () => {
  const para = (value: string) => pagesSchema.node("paragraph", null, value ? [pagesSchema.text(value)] : []);
  const item = (value: string) => pagesSchema.node("list_item", null, [para(value)]);
  const heading = pagesSchema.nodes.heading.create({ level: 2 });
  const list = pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [item("甲"), item("乙"), item("丙")]),
  ]);
  const inYi = pagesState(list).apply(pagesState(list).tr.setSelection(TextSelection.create(list, 2 + item("甲").nodeSize + 1)));
  assert.equal(inYi.selection.$from.parent.textContent, "乙");
  const replaced = replaceEnclosingRow(inYi, heading);
  assert.ok(replaced);
  const next = inYi.apply(replaced);
  assert.deepEqual(next.doc.content.content.map((node) => [node.type.name, node.textContent]), [
    ["bullet_list", "甲"],
    ["heading", ""],
    ["bullet_list", "丙"],
  ]);
  assert.equal(next.selection.$from.parent.type.name, "heading");

  const only = pagesSchema.node("doc", null, [pagesSchema.node("bullet_list", null, [item("乙")])]);
  const alone = pagesState(only).apply(pagesState(only).tr.setSelection(TextSelection.create(only, 3)));
  const one = alone.apply(replaceEnclosingRow(alone, heading)!);
  assert.equal(one.doc.childCount, 1);
  assert.equal(one.doc.child(0).type.name, "heading");

  const noted = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "cyan" }, [para("内"), para("外")]),
  ]);
  const inWai = pagesState(noted).apply(
    pagesState(noted).tr.setSelection(TextSelection.create(noted, 2 + para("内").nodeSize + 1)),
  );
  assert.equal(inWai.selection.$from.parent.textContent, "外");
  const callout = inWai.apply(replaceEnclosingRow(inWai, heading)!);
  assert.equal(callout.doc.childCount, 1);
  assert.equal(callout.doc.child(0).type.name, "callout");
  assert.equal(callout.doc.child(0).child(0).textContent, "内");
  assert.equal(callout.doc.child(0).child(1).type.name, "heading");
});

test("斜杠在嵌套块和半句话里都能换块，代码和表格里保持原文", () => {
  const para = (value: string) => pagesSchema.node("paragraph", null, value ? [pagesSchema.text(value)] : []);
  const heading = pagesSchema.nodes.heading.create({ level: 2 });
  const atEnd = (doc: ReturnType<typeof pagesSchema.node>, text: string) => {
    let pos = -1;
    doc.descendants((node, position) => {
      if (pos < 0 && node.isText && node.text === text) pos = position + text.length;
    });
    assert.ok(pos > 0, text);
    return EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, pos) });
  };

  const top = atEnd(pagesSchema.node("doc", null, [para("/标题")]), "/标题");
  const topSession = slashSession(top);
  assert.equal(topSession?.query, "标题");
  assert.equal(topSession?.replacesRow, true);
  const topped = top.apply(applySlash(top, heading)!);
  assert.equal(topped.doc.child(0).type.name, "heading");
  assert.equal(topped.doc.child(0).attrs.level, 2);
  assert.equal(topped.doc.child(0).textContent, "");

  const item = (value: string) => pagesSchema.node("list_item", null, [para(value)]);
  const list = pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [item("甲"), item("/代码"), item("丙")]),
  ]);
  const inCode = atEnd(list, "/代码");
  assert.equal(slashSession(inCode)?.replacesRow, true);
  const split = inCode.apply(applySlash(inCode, pagesSchema.nodes.code_block.create())!);
  assert.deepEqual(split.doc.content.content.map((node) => [node.type.name, node.textContent]), [
    ["bullet_list", "甲"],
    ["code_block", ""],
    ["bullet_list", "丙"],
  ]);

  const noted = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "orange", icon: "star" }, [para("留下"), para("/标题")]),
  ]);
  const inCallout = atEnd(noted, "/标题");
  assert.equal(slashSession(inCallout)?.query, "标题");
  const kept = inCallout.apply(applySlash(inCallout, heading)!);
  assert.equal(kept.doc.child(0).type.name, "callout");
  assert.equal(kept.doc.child(0).attrs.tone, "orange");
  assert.equal(kept.doc.child(0).attrs.icon, "star");
  assert.equal(kept.doc.child(0).child(0).textContent, "留下");
  assert.equal(kept.doc.child(0).child(1).type.name, "heading");

  const partial = atEnd(pagesSchema.node("doc", null, [para("写到一半 /标题")]), "写到一半 /标题");
  assert.equal(slashSession(partial)?.replacesRow, false);
  assert.equal(slashSession(partial)?.query, "标题");
  const beside = partial.apply(applySlash(partial, heading)!);
  assert.equal(beside.doc.child(0).textContent, "写到一半");
  assert.equal(beside.doc.child(1).type.name, "heading");
  assert.equal(beside.selection.$from.parent.type.name, "heading");

  const folded = pagesSchema.node("doc", null, [
    pagesSchema.node("toggle", { open: true }, [para("/标题"), para("内文")]),
  ]);
  const inToggle = atEnd(folded, "/标题");
  assert.equal(slashSession(inToggle)?.replacesRow, false);
  const afterToggle = inToggle.apply(applySlash(inToggle, heading)!);
  assert.equal(afterToggle.doc.child(0).type.name, "toggle");
  assert.equal(afterToggle.doc.child(0).child(1).textContent, "内文");
  assert.equal(afterToggle.doc.child(1).type.name, "heading");

  const task = pagesSchema.node("doc", null, [
    pagesSchema.node("task_list", null, [
      pagesSchema.node("task_item", { checked: true }, [para("写到一半 /清")]),
    ]),
  ]);
  const inTask = atEnd(task, "写到一半 /清");
  const callout = pagesSchema.nodes.callout.create({ tone: "cyan" }, para(""));
  const tasked = inTask.apply(applySlash(inTask, callout)!);
  assert.equal(tasked.doc.child(0).type.name, "task_list");
  assert.equal(tasked.doc.child(0).child(0).attrs.checked, true);
  assert.equal(tasked.doc.child(0).child(0).textContent, "写到一半");
  assert.equal(tasked.doc.child(1).type.name, "callout");

  assert.equal(slashSession(atEnd(pagesSchema.node("doc", null, [para("你好")]), "你好")), null);
  assert.equal(slashSession(atEnd(
    pagesSchema.node("doc", null, [pagesSchema.node("code_block", null, [pagesSchema.text("/码")])]),
    "/码",
  )), null);
  const cell = pagesSchema.node("table_cell", null, [para("/表")]);
  const table = pagesSchema.node("doc", null, [
    pagesSchema.node("table", null, [pagesSchema.node("table_row", null, [cell])]),
  ]);
  assert.equal(slashSession(atEnd(table, "/表")), null);
  const rangedDoc = pagesSchema.node("doc", null, [para("/标题")]);
  const ranged = EditorState.create({
    schema: pagesSchema,
    doc: rangedDoc,
    selection: TextSelection.create(rangedDoc, 1, 3),
  });
  assert.equal(slashSession(ranged), null);
});

test("加号在空行写入斜杠，有字时在下面新开一行", () => {
  const para = (value: string) => pagesSchema.node("paragraph", null, value ? [pagesSchema.text(value)] : []);
  const applyAt = (doc: ReturnType<typeof pagesSchema.node>, pos: number, where?: "auto" | "after") => {
    const state = EditorState.create({ schema: pagesSchema, doc });
    const tr = insertSlashBelow(state, pos, where);
    assert.ok(tr, `${pos}:${where ?? "auto"}`);
    return state.apply(tr);
  };

  const empty = applyAt(pagesSchema.node("doc", null, [para("")]), 0);
  assert.equal(empty.doc.childCount, 1);
  assert.equal(empty.doc.textContent, "/");
  assert.equal(slashSession(empty)?.query, "");
  assert.equal(empty.selection.$from.parentOffset, 1);

  const below = applyAt(pagesSchema.node("doc", null, [para("甲")]), 0);
  assert.deepEqual(below.doc.content.content.map((node) => node.textContent), ["甲", "/"]);
  assert.equal(slashSession(below)?.query, "");
  assert.equal(below.selection.$from.parent.textContent, "/");

  const item = (value: string) => pagesSchema.node("list_item", null, [para(value)]);
  const list = pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [item("甲"), item("乙"), item("丙")]),
  ]);
  let yi = -1;
  list.descendants((node, pos) => {
    if (yi < 0 && node.type.name === "list_item" && node.textContent === "乙") yi = pos;
  });
  const listed = applyAt(list, yi);
  assert.deepEqual(listed.doc.child(0).content.content.map((node) => node.textContent), ["甲", "乙", "/", "丙"]);
  assert.equal(listed.selection.$from.parent.textContent, "/");

  const blankItem = pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [item("")]),
  ]);
  const filled = applyAt(blankItem, 1);
  assert.equal(filled.doc.child(0).childCount, 1);
  assert.equal(filled.doc.textContent, "/");

  const task = pagesSchema.node("doc", null, [
    pagesSchema.node("task_list", null, [
      pagesSchema.node("task_item", { checked: true }, [para("做完")]),
    ]),
  ]);
  const tasked = applyAt(task, 1);
  assert.equal(tasked.doc.child(0).child(0).attrs.checked, true);
  assert.equal(tasked.doc.child(0).child(0).textContent, "做完");
  assert.equal(tasked.doc.child(0).child(1).attrs.checked, false);
  assert.equal(tasked.doc.child(0).child(1).textContent, "/");

  const noted = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "orange", icon: "star" }, [para("留下")]),
  ]);
  let inner = -1;
  noted.descendants((node, pos) => {
    if (inner < 0 && node.type.name === "paragraph") inner = pos;
  });
  const callout = applyAt(noted, inner);
  assert.equal(callout.doc.child(0).attrs.tone, "orange");
  assert.equal(callout.doc.child(0).attrs.icon, "star");
  assert.deepEqual(callout.doc.child(0).content.content.map((node) => node.textContent), ["留下", "/"]);

  const code = pagesSchema.node("doc", null, [
    pagesSchema.node("code_block", { language: "typescript" }, [pagesSchema.text("const a")]),
  ]);
  const afterCode = applyAt(code, 0);
  assert.equal(afterCode.doc.child(0).textContent, "const a");
  assert.equal(afterCode.doc.child(0).attrs.language, "typescript");
  assert.equal(afterCode.doc.child(1).textContent, "/");

  const between = pagesSchema.node("doc", null, [para("甲"), para(""), para("丙")]);
  const emptyPos = para("甲").nodeSize;
  const gap = applyAt(between, emptyPos, "after");
  assert.deepEqual(gap.doc.content.content.map((node) => node.textContent), ["甲", "", "/", "丙"]);
  const intoEmpty = applyAt(between, emptyPos);
  assert.deepEqual(intoEmpty.doc.content.content.map((node) => node.textContent), ["甲", "/", "丙"]);
  assert.equal(insertSlashBelow(EditorState.create({ schema: pagesSchema, doc: between }), 99), null);
});

test("复制和转换也只动光标下这一行，列表项的文字会带过去", () => {
  const para = (value: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(value)]);
  const item = (value: string) => pagesSchema.node("list_item", null, [para(value)]);
  const list = pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [item("甲"), item("乙")]),
  ]);
  const inYi = pagesState(list).apply(
    pagesState(list).tr.setSelection(TextSelection.create(list, 2 + item("甲").nodeSize + 1)),
  );
  const copied = inYi.apply(duplicateEnclosingRow(inYi)!);
  assert.equal(copied.doc.child(0).type.name, "bullet_list");
  assert.deepEqual(
    copied.doc.child(0).content.content.map((node) => node.textContent),
    ["甲", "乙", "乙"],
  );

  const turned = turnRowInto(inYi, "heading2");
  assert.ok(turned);
  const next = inYi.apply(turned);
  assert.deepEqual(next.doc.content.content.map((node) => [node.type.name, node.textContent]), [
    ["bullet_list", "甲"],
    ["heading", "乙"],
  ]);
  assert.equal(next.doc.child(1).attrs.level, 2);
});

test("多选的连续几行能一起转换，隔着别的容器或表格时不动", () => {
  const strong = pagesSchema.marks.strong.create();
  const para = (value: string, marks: ReturnType<typeof pagesSchema.marks.strong.create>[] = []) =>
    pagesSchema.node("paragraph", null, [pagesSchema.text(value, marks)]);
  const apply = (doc: ReturnType<typeof pagesSchema.node>, anchor: number, head: number, id: string) => {
    const state = EditorState.create({ schema: pagesSchema, doc });
    const tr = turnSpanInto(state, anchor, head, id);
    assert.ok(tr, id);
    return state.apply(tr);
  };

  const first = para("甲", [strong]);
  const second = para("乙");
  const third = para("丙");
  const three = pagesSchema.node("doc", null, [first, second, third]);
  const end = first.nodeSize + second.nodeSize;
  const listed = apply(three, 0, end, "bullet_list");
  assert.equal(listed.doc.childCount, 1);
  assert.equal(listed.doc.child(0).type.name, "bullet_list");
  assert.deepEqual(listed.doc.child(0).content.content.map((node) => node.textContent), ["甲", "乙", "丙"]);
  const kept = listed.doc.child(0).child(0).firstChild?.firstChild;
  assert.ok(kept?.marks.some((mark) => mark.type === pagesSchema.marks.strong));

  const headings = apply(three, 0, end, "heading2");
  assert.deepEqual(headings.doc.content.content.map((node) => [node.type.name, node.attrs.level, node.textContent]), [
    ["heading", 2, "甲"],
    ["heading", 2, "乙"],
    ["heading", 2, "丙"],
  ]);

  const coded = apply(three, 0, first.nodeSize, "code_block");
  assert.equal(coded.doc.child(0).type.name, "code_block");
  assert.equal(coded.doc.child(0).textContent, "甲\n乙");
  assert.equal(coded.doc.child(1).textContent, "丙");

  const item = (value: string) => pagesSchema.node("list_item", null, [para(value)]);
  const list = pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [item("甲"), item("乙"), item("丙")]),
  ]);
  let yi = -1;
  let bing = -1;
  list.descendants((node, pos) => {
    if (node.type.name !== "list_item") return;
    if (node.textContent === "乙") yi = pos;
    if (node.textContent === "丙") bing = pos;
  });
  const split = apply(list, yi, bing, "heading1");
  assert.deepEqual(split.doc.content.content.map((node) => [node.type.name, node.textContent]), [
    ["bullet_list", "甲"],
    ["heading", "乙"],
    ["heading", "丙"],
  ]);
  assert.equal(split.doc.child(1).attrs.level, 1);

  const noted = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "orange", icon: "star" }, [para("内"), para("外")]),
  ]);
  let nei = -1;
  let wai = -1;
  noted.descendants((node, pos) => {
    if (node.type.name !== "paragraph") return;
    if (node.textContent === "内") nei = pos;
    if (node.textContent === "外") wai = pos;
  });
  const inside = apply(noted, nei, wai, "bullet_list");
  assert.equal(inside.doc.child(0).type.name, "callout");
  assert.equal(inside.doc.child(0).attrs.tone, "orange");
  assert.equal(inside.doc.child(0).attrs.icon, "star");
  assert.equal(inside.doc.child(0).childCount, 1);
  assert.equal(inside.doc.child(0).child(0).type.name, "bullet_list");
  assert.deepEqual(inside.doc.child(0).child(0).content.content.map((node) => node.textContent), ["内", "外"]);

  const callout = pagesSchema.node("callout", { tone: "cyan" }, [para("内")]);
  const mixed = pagesSchema.node("doc", null, [callout, para("外")]);
  const mixedState = EditorState.create({ schema: pagesSchema, doc: mixed });
  assert.equal(turnSpanInto(mixedState, 1, callout.nodeSize, "heading2"), null);
  assert.equal(mixedState.doc.child(1).textContent, "外");

  const cell = pagesSchema.node("table_cell", null, [para("格")]);
  const table = pagesSchema.node("table", null, [pagesSchema.node("table_row", null, [cell])]);
  const withTable = pagesSchema.node("doc", null, [para("甲"), table]);
  const tableState = EditorState.create({ schema: pagesSchema, doc: withTable });
  assert.equal(turnSpanInto(tableState, 0, para("甲").nodeSize, "paragraph"), null);
  assert.equal(tableState.doc.child(1).type.name, "table");

  const sample = EditorState.create({ schema: pagesSchema, doc: three });
  assert.equal(turnSpanInto(sample, 0, end, "nope"), null);
});

test("打完 **甲**、*乙*、~~删~~、`码` 会变成对应的行内样式并去掉记号", () => {
  const wrap = (text: string, open: string, close: string, markName: "strong" | "em" | "code" | "strike") => {
    const doc = pagesSchema.node("doc", null, [
      pagesSchema.node("paragraph", null, [pagesSchema.text(text)]),
    ]);
    const state = EditorState.create({ schema: pagesSchema, doc });
    const tr = markdownWrapMark(state, 1, 1 + text.length, open, close, markName);
    assert.ok(tr, text);
    return state.apply(tr);
  };
  const bold = wrap("**甲**", "**", "**", "strong");
  assert.equal(bold.doc.textContent, "甲");
  assert.ok(bold.doc.child(0).firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strong));
  const em = wrap("*乙*", "*", "*", "em");
  assert.equal(em.doc.textContent, "乙");
  assert.ok(em.doc.child(0).firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.em));
  const strike = wrap("~~删~~", "~~", "~~", "strike");
  assert.equal(strike.doc.textContent, "删");
  assert.ok(strike.doc.child(0).firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strike));
  const code = wrap("`码`", "`", "`", "code");
  assert.equal(code.doc.textContent, "码");
  assert.ok(code.doc.child(0).firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.code));

  const doc = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("**甲**")]),
  ]);
  const state = EditorState.create({ schema: pagesSchema, doc });
  assert.equal(markdownWrapMark(state, 1, 1 + "**甲**".length, "*", "*", "em"), null);

  const fenced = pagesSchema.node("doc", null, [
    pagesSchema.node("code_block", null, [pagesSchema.text("**甲**")]),
  ]);
  const inCode = EditorState.create({ schema: pagesSchema, doc: fenced });
  assert.equal(markdownWrapMark(inCode, 1, 1 + "**甲**".length, "**", "**", "strong"), null);
});

test("打完 [文档](地址) 或网址加空格会变成链接，脚本地址不会", () => {
  const apply = (text: string) => {
    const doc = pagesSchema.node("doc", null, [
      pagesSchema.node("paragraph", null, [pagesSchema.text(text)]),
    ]);
    const state = EditorState.create({ schema: pagesSchema, doc });
    const tr = markdownLink(state, 1, 1 + text.length);
    assert.ok(tr, text);
    return state.apply(tr);
  };
  const linked = apply("[文档](molis.ai/docs)");
  assert.equal(linked.doc.textContent, "文档");
  assert.equal(linked.doc.child(0).firstChild?.marks.find((mark) => mark.type === pagesSchema.marks.link)?.attrs.href, "https://molis.ai/docs");
  assert.equal(markdownLink(
    EditorState.create({
      schema: pagesSchema,
      doc: pagesSchema.node("doc", null, [
        pagesSchema.node("paragraph", null, [pagesSchema.text("[坏](javascript:alert(1))")]),
      ]),
    }),
    1,
    1 + "[坏](javascript:alert(1))".length,
  ), null);

  const bare = apply("https://molis.ai/docs ");
  assert.equal(bare.doc.textContent, "https://molis.ai/docs ");
  const url = bare.doc.child(0).firstChild;
  assert.equal(url?.marks.find((mark) => mark.type === pagesSchema.marks.link)?.attrs.href, "https://molis.ai/docs");
  assert.equal(bare.doc.child(0).lastChild?.marks.length ?? 0, 0);
});

test("打完 [ ] 或 [x] 会变成待办，后面的字还在", () => {
  const turn = (text: string, marker: string) => {
    const doc = pagesSchema.node("doc", null, [
      pagesSchema.node("paragraph", null, [pagesSchema.text(text)]),
    ]);
    const state = EditorState.create({ schema: pagesSchema, doc });
    const tr = markdownTask(state, 1, 1 + marker.length);
    assert.ok(tr, text);
    return state.apply(tr);
  };
  const empty = turn("[] ", "[] ");
  assert.equal(empty.doc.child(0).type.name, "task_list");
  assert.equal(empty.doc.child(0).child(0).attrs.checked, false);
  assert.equal(empty.doc.child(0).textContent, "");
  assert.equal(empty.selection.from, 3);

  const spaced = turn("[ ] ", "[ ] ");
  assert.equal(spaced.doc.child(0).child(0).attrs.checked, false);
  assert.equal(spaced.doc.textContent, "");

  const done = turn("[x] 完成", "[x] ");
  assert.equal(done.doc.child(0).child(0).attrs.checked, true);
  assert.equal(done.doc.textContent, "完成");
  assert.equal(done.selection.from, 3);

  const upper = turn("[X] ", "[X] ");
  assert.equal(upper.doc.child(0).child(0).attrs.checked, true);

  const strong = pagesSchema.marks.strong.create();
  const marked = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [
      pagesSchema.text("[ ] "),
      pagesSchema.text("买菜", [strong]),
    ]),
  ]);
  const kept = EditorState.create({ schema: pagesSchema, doc: marked }).apply(markdownTask(
    EditorState.create({ schema: pagesSchema, doc: marked }),
    1,
    5,
  )!);
  const word = kept.doc.child(0).child(0).child(0).firstChild;
  assert.equal(word?.text, "买菜");
  assert.ok(word?.marks.some((mark) => mark.type === pagesSchema.marks.strong));

  const prose = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("甲[ ] ")]),
  ]);
  assert.ok(markdownTask(EditorState.create({ schema: pagesSchema, doc: prose }), 2, 6) === null);

  const listed = pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [
      pagesSchema.node("list_item", null, [
        pagesSchema.node("paragraph", null, [pagesSchema.text("[] ")]),
      ]),
    ]),
  ]);
  assert.ok(markdownTask(EditorState.create({ schema: pagesSchema, doc: listed }), 3, 6) === null);

  const callout = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "cyan" }, [
      pagesSchema.node("paragraph", null, [pagesSchema.text("[ ] 甲")]),
    ]),
  ]);
  const inside = EditorState.create({ schema: pagesSchema, doc: callout });
  const nested = inside.apply(markdownTask(inside, 2, 6)!);
  assert.equal(nested.doc.child(0).type.name, "callout");
  assert.equal(nested.doc.child(0).attrs.tone, "cyan");
  assert.equal(nested.doc.child(0).child(0).type.name, "task_list");
  assert.equal(nested.doc.child(0).textContent, "甲");

});

test("按住 Shift 粘贴只留下文字，标题记号和网址都不会变块", () => {
  const strong = pagesSchema.marks.strong.create();
  const blank = pagesSchema.node("doc", null, [pagesSchema.node("paragraph")]);
  const empty = EditorState.create({
    schema: pagesSchema,
    doc: blank,
    selection: TextSelection.create(blank, 1),
  });
  const literal = empty.apply(pastePlain(empty, "# 标题\nhttps://molis.ai")!);
  assert.deepEqual(literal.doc.content.content.map((node) => node.type.name), ["paragraph", "paragraph"]);
  assert.equal(literal.doc.child(0).textContent, "# 标题");
  assert.equal(literal.doc.child(1).textContent, "https://molis.ai");
  assert.equal(literal.doc.child(0).firstChild?.marks.length, 0);

  const bold = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("甲乙", [strong])]),
  ]);
  const mid = EditorState.create({ schema: pagesSchema, doc: bold, selection: TextSelection.create(bold, 2) });
  const split = mid.apply(pastePlain(mid, "1\n2")!);
  assert.equal(split.doc.child(0).textContent, "甲1");
  assert.equal(split.doc.child(0).child(0)?.marks[0]?.type.name, "strong");
  assert.equal(split.doc.child(1).textContent, "2乙");
  assert.equal(split.doc.child(1).child(0)?.text, "2");
  assert.equal(split.doc.child(1).child(0)?.marks.length, 0);
  assert.equal(split.doc.child(1).child(1)?.marks[0]?.type.name, "strong");

  const codeDoc = pagesSchema.node("doc", null, [
    pagesSchema.node("code_block", { language: "typescript" }, [pagesSchema.text("ab")]),
  ]);
  const inCode = EditorState.create({ schema: pagesSchema, doc: codeDoc, selection: TextSelection.create(codeDoc, 2) });
  const coded = inCode.apply(pastePlain(inCode, "x\ny")!);
  assert.equal(coded.doc.child(0).type.name, "code_block");
  assert.equal(coded.doc.child(0).textContent, "ax\nyb");
  assert.equal(pastePlain(empty, ""), null);
  const editor = readFileSync(new URL("../plugins/native/pages/src/editor-paste.ts", import.meta.url), "utf8");
  const gate = editor.indexOf("const plainPaste");
  const plain = editor.indexOf("pastePlain(current.state, text)");
  const url = editor.indexOf("pasteUrl(current.state, text)");
  assert.ok(gate > 0 && plain > gate && url > plain);
});

test("代码块里 Tab 插入两个空格，Shift-Tab 只收回光标前的空格", () => {
  const code = (text: string, pos: number, head = pos) => {
    const state = EditorState.create({
      schema: pagesSchema,
      doc: pagesSchema.node("doc", null, [
        pagesSchema.node("code_block", { language: "typescript" }, text ? [pagesSchema.text(text)] : []),
      ]),
    });
    return state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos, head)));
  };
  const indented = run(code("ab", 2), insertCodeIndent);
  assert.equal(indented.ok, true);
  assert.equal(indented.state.doc.child(0).textContent, "a  b");
  assert.equal(indented.state.doc.child(0).attrs.language, "typescript");
  assert.equal(indented.state.selection.from, 4);

  const out = run(code("a  b", 4), removeCodeIndent);
  assert.equal(out.ok, true);
  assert.equal(out.state.doc.textContent, "ab");
  assert.equal(out.state.selection.from, 2);
  const one = run(code("a b", 3), removeCodeIndent);
  assert.equal(one.ok, true);
  assert.equal(one.state.doc.textContent, "ab");

  assert.equal(run(code("ab", 2), removeCodeIndent).ok, false);
  assert.equal(run(code("ab", 1), removeCodeIndent).ok, false);
  assert.equal(run(code("ab", 1, 3), insertCodeIndent).ok, false);
  const prose = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("ab")])]),
  });
  const inParagraph = prose.apply(prose.tr.setSelection(TextSelection.create(prose.doc, 2)));
  assert.equal(run(inParagraph, insertCodeIndent).ok, false);
  assert.equal(run(inParagraph, removeCodeIndent).ok, false);
});

test("折叠块开关只翻转 open，标题和内文留在原地", () => {
  const summary = pagesSchema.node("paragraph", null, [pagesSchema.text("标题")]);
  const body = pagesSchema.node("paragraph", null, [pagesSchema.text("内文")]);
  const doc = pagesSchema.node("doc", null, [
    pagesSchema.node("toggle", { open: true }, [summary, body]),
  ]);
  const state = EditorState.create({ schema: pagesSchema, doc });
  const closed = setToggleOpen(state, 0);
  assert.ok(closed);
  const folded = state.apply(closed);
  assert.equal(folded.doc.child(0).attrs.open, false);
  assert.deepEqual(folded.doc.child(0).content.content.map((node) => node.textContent), ["标题", "内文"]);
  const opened = setToggleOpen(folded, 0);
  assert.ok(opened);
  assert.equal(folded.apply(opened).doc.child(0).attrs.open, true);
  assert.equal(setToggleOpen(state, 1), null);
});

test("转换为：按行拆开与合并，正文和行内 mark 都带过去", () => {
  const strong = pagesSchema.marks.strong.create();
  const list = pagesSchema.node("bullet_list", null, [
    pagesSchema.node("list_item", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("一", [strong])])]),
    pagesSchema.node("list_item", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("二")])]),
  ]);

  const headings = convertedBlocks("heading2", list);
  assert.deepEqual(headings?.map((node) => [node.type.name, node.attrs.level, node.textContent]), [
    ["heading", 2, "一"],
    ["heading", 2, "二"],
  ]);
  assert.ok(headings?.[0].firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strong));

  const tasks = convertedBlocks("task_list", list);
  assert.equal(tasks?.length, 1);
  assert.equal(tasks?.[0].type.name, "task_list");
  assert.deepEqual(
    tasks?.[0].content.content.map((item) => [item.attrs.checked, item.textContent]),
    [[false, "一"], [false, "二"]],
  );

  const code = convertedBlocks("code_block", list);
  assert.equal(code?.[0].type.name, "code_block");
  assert.equal(code?.[0].textContent, "一\n二");
  assert.equal(code?.[0].firstChild?.marks.length, 0);

  const back = convertedBlocks("paragraph", pagesSchema.node("callout", { tone: "cyan" }, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("提示")]),
  ]));
  assert.deepEqual(back?.map((node) => [node.type.name, node.textContent]), [["paragraph", "提示"]]);

  assert.equal(convertedBlocks("table", list), null);
  assert.equal(
    convertedBlocks("paragraph", pagesSchema.node("horizontal_rule"))?.[0].textContent,
    "",
  );
});

function pagesState(doc: ReturnType<typeof pagesSchema.node>): EditorState {
  return EditorState.create({ schema: pagesSchema, doc });
}

/** Run a command the way a keymap would and hand back the resulting state. */
function run(state: EditorState, command: Command): { ok: boolean; state: EditorState } {
  let next = state;
  const ok = command(state, (tr) => { next = state.apply(tr); });
  return { ok, state: next };
}

function blockNames(state: EditorState): string[] {
  return state.doc.content.content.map((node) => node.type.name);
}

test("标题中间回车后半段变成正文，待办拆开后新的一条不勾选", () => {
  const strong = pagesSchema.marks.strong.create();
  const heading = pagesSchema.nodes.heading.create({ level: 2 }, [
    pagesSchema.text("甲"),
    pagesSchema.text("乙", [strong]),
  ]);
  const doc = pagesSchema.node("doc", null, [heading]);
  const at = (pos: number, head = pos) => EditorState.create({
    schema: pagesSchema,
    doc,
    selection: TextSelection.create(doc, pos, head),
  });

  const mid = run(at(2), enterHeading);
  assert.equal(mid.ok, true);
  assert.equal(mid.state.doc.child(0).type.name, "heading");
  assert.equal(mid.state.doc.child(0).attrs.level, 2);
  assert.equal(mid.state.doc.child(0).textContent, "甲");
  assert.equal(mid.state.doc.child(1).type.name, "paragraph");
  assert.equal(mid.state.doc.child(1).textContent, "乙");
  assert.ok(mid.state.doc.child(1).firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strong));
  assert.equal(mid.state.selection.$from.parent.textContent, "乙");

  const end = run(at(3), enterHeading);
  assert.equal(end.state.doc.child(0).textContent, "甲乙");
  assert.equal(end.state.doc.child(1).type.name, "paragraph");
  assert.equal(end.state.doc.child(1).textContent, "");
  assert.equal(end.state.selection.$from.parent.type.name, "paragraph");

  const start = run(at(1), enterHeading);
  assert.equal(start.state.doc.child(0).type.name, "paragraph");
  assert.equal(start.state.doc.child(0).textContent, "");
  assert.equal(start.state.doc.child(1).type.name, "heading");
  assert.equal(start.state.doc.child(1).textContent, "甲乙");

  const selected = run(at(2, 3), enterHeading);
  assert.equal(selected.state.doc.child(0).type.name, "heading");
  assert.equal(selected.state.doc.child(0).textContent, "甲");
  assert.equal(selected.state.doc.child(1).type.name, "paragraph");
  assert.equal(selected.state.doc.child(1).textContent, "");

  const prose = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("甲")])]),
  });
  assert.equal(run(prose.apply(prose.tr.setSelection(TextSelection.create(prose.doc, 2))), enterHeading).ok, false);

  const task = (checked: boolean, text: string) => pagesSchema.nodes.task_item.create(
    { checked },
    pagesSchema.nodes.paragraph.create(null, text ? [pagesSchema.text(text)] : []),
  );
  const checked = pagesSchema.node("doc", null, [
    pagesSchema.nodes.task_list.create(null, [task(true, "甲乙")]),
  ]);
  const split = run(
    EditorState.create({ schema: pagesSchema, doc: checked, selection: TextSelection.create(checked, 4) }),
    splitTaskItem,
  );
  assert.equal(split.ok, true);
  assert.deepEqual(split.state.doc.child(0).content.content.map((node) => [node.attrs.checked, node.textContent]), [
    [true, "甲"],
    [false, "乙"],
  ]);

  const open = pagesSchema.node("doc", null, [
    pagesSchema.nodes.task_list.create(null, [task(false, "甲乙")]),
  ]);
  const both = run(
    EditorState.create({ schema: pagesSchema, doc: open, selection: TextSelection.create(open, 4) }),
    splitTaskItem,
  );
  assert.deepEqual(both.state.doc.child(0).content.content.map((node) => [node.attrs.checked, node.textContent]), [
    [false, "甲"],
    [false, "乙"],
  ]);
  assert.equal(run(prose, splitTaskItem).ok, false);
});

test("目录按顺序跳到标题，关着的折叠块会先打开", () => {
  const para = (value: string) => pagesSchema.node("paragraph", null, value ? [pagesSchema.text(value)] : []);
  const heading = (level: number, value: string) => pagesSchema.nodes.heading.create({ level }, [pagesSchema.text(value)]);
  const apply = (doc: ReturnType<typeof pagesSchema.node>, index: number) => {
    const state = EditorState.create({ schema: pagesSchema, doc });
    const tr = revealHeading(state, index);
    assert.ok(tr, String(index));
    return state.apply(tr);
  };

  const firstHeading = heading(1, "甲");
  const gap = para("分隔");
  const doc = pagesSchema.node("doc", null, [firstHeading, gap, heading(2, "甲")]);
  const first = apply(doc, 0);
  assert.equal(first.selection.$from.parent.attrs.level, 1);
  assert.equal(first.selection.$from.parent.textContent, "甲");
  assert.equal(first.selection.$from.before(), 0);

  const second = apply(doc, 1);
  assert.equal(second.selection.$from.parent.attrs.level, 2);
  assert.equal(second.selection.$from.before(), firstHeading.nodeSize + gap.nodeSize);

  const sample = EditorState.create({ schema: pagesSchema, doc });
  assert.equal(revealHeading(sample, 2), null);
  assert.equal(revealHeading(sample, -1), null);

  const folded = pagesSchema.node("doc", null, [
    pagesSchema.node("toggle", { open: false }, [para("标题"), heading(2, "里面")]),
  ]);
  const opened = apply(folded, 0);
  assert.equal(opened.doc.child(0).attrs.open, true);
  assert.equal(opened.doc.child(0).child(0).textContent, "标题");
  assert.equal(opened.doc.child(0).child(1).textContent, "里面");
  assert.equal(opened.selection.$from.parent.textContent, "里面");

  const inner = pagesSchema.node("toggle", { open: false }, [para("内"), heading(3, "目标")]);
  const outer = pagesSchema.node("doc", null, [
    pagesSchema.node("toggle", { open: false }, [para("外"), inner]),
  ]);
  const both = apply(outer, 0);
  assert.equal(both.doc.child(0).attrs.open, true);
  assert.equal(both.doc.child(0).child(1).type.name, "toggle");
  assert.equal(both.doc.child(0).child(1).attrs.open, true);
  assert.equal(both.selection.$from.parent.textContent, "目标");
  assert.equal(both.selection.$from.parent.attrs.level, 3);

  const noted = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "orange", icon: "star" }, [para("留下"), heading(1, "重点")]),
  ]);
  const inside = apply(noted, 0);
  assert.equal(inside.doc.child(0).attrs.tone, "orange");
  assert.equal(inside.doc.child(0).attrs.icon, "star");
  assert.equal(inside.selection.$from.parent.textContent, "重点");
});

test("目录标出光标所在的标题", () => {
  const heading = (level: number, value: string) => pagesSchema.nodes.heading.create({ level }, [pagesSchema.text(value)]);
  const para = (value: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(value)]);
  const doc = pagesSchema.node("doc", null, [heading(1, "甲"), para("乙"), heading(2, "丙"), para("丁")]);
  let jia = -1;
  let yi = -1;
  let bing = -1;
  let ding = -1;
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    if (node.text === "甲") jia = pos;
    if (node.text === "乙") yi = pos;
    if (node.text === "丙") bing = pos;
    if (node.text === "丁") ding = pos;
  });
  assert.equal(headingIndexAt(doc, 0), -1);
  assert.equal(headingIndexAt(doc, jia), 0);
  assert.equal(headingIndexAt(doc, yi), 0);
  assert.equal(headingIndexAt(doc, bing), 1);
  assert.equal(headingIndexAt(doc, ding), 1);
});

test("浮层放不下就翻到另一边，菜单里的当前项滚进视野", () => {
  const anchor = { left: 40, right: 48, top: 700, bottom: 720 };
  const size = { width: 280, height: 380 };
  const screen = { width: 1000, height: 760 };
  const flipped = placeFloating(anchor, size, screen, "below");
  assert.equal(flipped.top, 700 - 8 - 380);
  assert.equal(flipped.left, 40);

  const room = placeFloating({ left: 40, right: 48, top: 80, bottom: 100 }, size, screen, "below");
  assert.equal(room.top, 108);
  assert.equal(room.left, 40);

  const edge = placeFloating({ left: 900, right: 920, top: 80, bottom: 100 }, size, screen, "below");
  assert.equal(edge.left, 1000 - 8 - 280);

  const beside = placeFloating({ left: 20, right: 48, top: 100, bottom: 132 }, { width: 220, height: 180 }, screen, "beside");
  assert.equal(beside.left, 56);
  assert.equal(beside.top, 100);
  const besideLeft = placeFloating({ left: 330, right: 360, top: 100, bottom: 132 }, { width: 220, height: 180 }, { width: 400, height: 800 }, "beside");
  assert.equal(besideLeft.left, 330 - 8 - 220);

  const bar = placeFloating({ left: 100, right: 260, top: 12, bottom: 28 }, { width: 160, height: 36 }, screen, "above");
  assert.equal(bar.top, 36);

  assert.equal(scrollChildIntoView({ scrollTop: 0, clientHeight: 100 }, { offsetTop: 180, offsetHeight: 20 }), 100);
  assert.equal(scrollChildIntoView({ scrollTop: 50, clientHeight: 100 }, { offsetTop: 10, offsetHeight: 20 }), 10);
  assert.equal(scrollChildIntoView({ scrollTop: 30, clientHeight: 100 }, { offsetTop: 40, offsetHeight: 20 }), 30);
  assert.equal(scrollShouldFollow(null, null), true);
  const editor = readFileSync(new URL("../plugins/native/pages/src/editor-browser.ts", import.meta.url), "utf8");
  const menus = readFileSync(new URL("../plugins/native/pages/src/editor-insert-menu.ts", import.meta.url), "utf8");
  const handle = readFileSync(new URL("../plugins/native/pages/src/editor-block-handle.ts", import.meta.url), "utf8");
  assert.equal(handle.match(/followScroll\(menu/g)?.length, 1);
  assert.doesNotMatch(editor, /followScroll\(menu/);
  assert.equal(menus.match(/followScroll\(menu/g)?.length, 2);
  const previews = readFileSync(new URL("../plugins/native/pages/src/editor-previews.ts", import.meta.url), "utf8");
  assert.match(previews, /followScroll\(linkPreview/);
});

test("代码块空行回车走出去，快捷键只翻转当前待办", () => {
  const code = (text: string) => pagesSchema.node(
    "code_block",
    { language: "typescript" },
    text ? [pagesSchema.text(text)] : [],
  );
  const atEnd = (block: ReturnType<typeof pagesSchema.node>, rest: ReturnType<typeof pagesSchema.node>[] = []) => {
    const doc = pagesSchema.node("doc", null, [block, ...rest]);
    return EditorState.create({
      schema: pagesSchema,
      doc,
      selection: TextSelection.create(doc, 1 + block.content.size),
    });
  };

  const stepped = run(atEnd(code("const a\n"), [
    pagesSchema.node("paragraph", null, [pagesSchema.text("后")]),
  ]), leaveEmptyCodeLine);
  assert.equal(stepped.ok, true);
  assert.equal(stepped.state.doc.child(0).textContent, "const a");
  assert.equal(stepped.state.doc.child(0).attrs.language, "typescript");
  assert.equal(stepped.state.doc.child(1).type.name, "paragraph");
  assert.equal(stepped.state.doc.child(1).textContent, "");
  assert.equal(stepped.state.doc.child(2).textContent, "后");
  assert.equal(stepped.state.selection.$from.parent.textContent, "");

  const emptied = run(atEnd(code("")), leaveEmptyCodeLine);
  assert.equal(emptied.ok, true);
  assert.equal(emptied.state.doc.childCount, 1);
  assert.equal(emptied.state.doc.child(0).type.name, "paragraph");

  assert.equal(run(atEnd(code("const a")), leaveEmptyCodeLine).ok, false);
  const midDoc = pagesSchema.node("doc", null, [code("ab")]);
  const mid = EditorState.create({ schema: pagesSchema, doc: midDoc, selection: TextSelection.create(midDoc, 2) });
  assert.equal(run(mid, leaveEmptyCodeLine).ok, false);

  const task = (checked: boolean, text: string) => pagesSchema.nodes.task_item.create(
    { checked },
    pagesSchema.nodes.paragraph.create(null, [pagesSchema.text(text)]),
  );
  const list = pagesSchema.node("doc", null, [
    pagesSchema.nodes.task_list.create(null, [task(true, "甲"), task(false, "乙")]),
  ]);
  let yi = -1;
  list.descendants((node, pos) => {
    if (yi < 0 && node.isText && node.text === "乙") yi = pos;
  });
  const inYi = EditorState.create({ schema: pagesSchema, doc: list, selection: TextSelection.create(list, yi) });
  const flipped = run(inYi, toggleTaskChecked);
  assert.equal(flipped.ok, true);
  assert.deepEqual(flipped.state.doc.child(0).content.content.map((node) => [node.attrs.checked, node.textContent]), [
    [true, "甲"],
    [true, "乙"],
  ]);
  const back = run(flipped.state, toggleTaskChecked);
  assert.equal(back.state.doc.child(0).child(0).attrs.checked, true);
  assert.equal(back.state.doc.child(0).child(1).attrs.checked, false);

  const prose = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("甲")])]),
  });
  assert.equal(run(prose, toggleTaskChecked).ok, false);
});

test("选中待办再按空格是勾选，不是换成空格", () => {
  const task = (checked: boolean, value: string) => pagesSchema.nodes.task_item.create(
    { checked },
    pagesSchema.nodes.paragraph.create(null, [pagesSchema.text(value)]),
  );
  const doc = pagesSchema.node("doc", null, [
    pagesSchema.nodes.task_list.create(null, [task(true, "甲"), task(false, "乙"), task(false, "丙")]),
  ]);
  let jia = -1;
  let yi = -1;
  doc.descendants((node, pos) => {
    if (node.type.name !== "task_item") return;
    if (jia < 0 && node.textContent === "甲") jia = pos;
    if (yi < 0 && node.textContent === "乙") yi = pos;
  });
  const selected = EditorState.create({ schema: pagesSchema, doc, selection: NodeSelection.create(doc, yi) });
  const flipped = run(selected, toggleTaskChecked);
  assert.equal(flipped.state.doc.child(0).child(1).attrs.checked, true);
  assert.equal(flipped.state.doc.child(0).child(1).textContent, "乙");
  assert.equal(flipped.state.doc.child(0).child(0).attrs.checked, true);

  const state = pagesState(doc);
  const group = state.apply(toggleTaskGroup(state, jia, yi)!);
  assert.deepEqual(group.doc.child(0).content.content.map((node) => node.attrs.checked), [true, true, false]);
  const cleared = group.apply(toggleTaskGroup(group, jia, yi)!);
  assert.deepEqual(cleared.doc.child(0).content.content.map((node) => node.attrs.checked), [false, false, false]);
  assert.equal(toggleTaskGroup(state, jia, jia), null);

  const mixed = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("甲")]),
    pagesSchema.nodes.task_list.create(null, [task(false, "乙")]),
  ]);
  let item = -1;
  mixed.descendants((node, pos) => {
    if (item < 0 && node.type.name === "task_item") item = pos;
  });
  assert.equal(toggleTaskGroup(pagesState(mixed), 0, item), null);
  const editor = readFileSync(new URL("../plugins/native/pages/src/editor-view-props.ts", import.meta.url), "utf8");
  const space = editor.indexOf("toggleTaskGroup(current.state");
  const replace = editor.indexOf("replaceSelectedBlock(current.state, text)");
  assert.ok(space > 0 && replace > space);
  const mounted = readFileSync(new URL("../plugins/native/pages/src/editor-browser.ts", import.meta.url), "utf8");
  assert.match(mounted, /handleTextInput: handlePagesTextInput/);
});

test("空行粘贴网址变成书签，选中的字只加链接", () => {
  const apply = (state: EditorState, raw: string) => {
    const tr = pasteUrl(state, raw);
    assert.ok(tr, raw);
    return state.apply(tr);
  };
  const empty = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("paragraph")]),
  });
  const card = apply(empty, "  https://www.molis.ai/docs  ");
  assert.equal(card.doc.child(0).type.name, "bookmark");
  assert.equal(card.doc.child(0).attrs.href, "https://www.molis.ai/docs");
  assert.equal(card.doc.child(0).attrs.title, "molis.ai");
  assert.ok(card.selection instanceof NodeSelection);

  const mail = apply(empty, "mailto:hello@molis.ai");
  assert.equal(mail.doc.child(0).type.name, "bookmark");
  assert.equal(mail.doc.child(0).attrs.title, "hello@molis.ai");

  const labeled = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("文档")]),
  ]);
  const selected = EditorState.create({
    schema: pagesSchema,
    doc: labeled,
    selection: TextSelection.create(labeled, 1, 3),
  });
  const linked = apply(selected, "https://molis.ai/docs");
  assert.equal(linked.doc.textContent, "文档");
  assert.equal(linked.doc.child(0).type.name, "paragraph");
  assert.equal(
    linked.doc.child(0).firstChild?.marks.find((mark) => mark.type === pagesSchema.marks.link)?.attrs.href,
    "https://molis.ai/docs",
  );

  const prose = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("见")]),
  ]);
  const atEnd = EditorState.create({
    schema: pagesSchema,
    doc: prose,
    selection: TextSelection.create(prose, 2),
  });
  const inline = apply(atEnd, "https://molis.ai/docs");
  assert.equal(inline.doc.child(0).type.name, "paragraph");
  assert.equal(inline.doc.textContent, "见https://molis.ai/docs");
  assert.equal(inline.doc.child(0).firstChild?.marks.length ?? 0, 0);
  assert.equal(
    inline.doc.child(0).lastChild?.marks.find((mark) => mark.type === pagesSchema.marks.link)?.attrs.href,
    "https://molis.ai/docs",
  );

  const item = pagesSchema.node("list_item", null, [pagesSchema.node("paragraph")]);
  const list = pagesSchema.node("doc", null, [pagesSchema.node("bullet_list", null, [item])]);
  const inItem = EditorState.create({
    schema: pagesSchema,
    doc: list,
    selection: TextSelection.create(list, 3),
  });
  const listed = apply(inItem, "https://molis.ai/docs");
  assert.equal(listed.doc.child(0).type.name, "bullet_list");
  assert.equal(listed.doc.child(0).child(0).firstChild?.type.name, "paragraph");
  assert.equal(listed.doc.textContent, "https://molis.ai/docs");

  const noted = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "orange", icon: "star" }, [pagesSchema.node("paragraph")]),
  ]);
  const inCallout = EditorState.create({
    schema: pagesSchema,
    doc: noted,
    selection: TextSelection.create(noted, 2),
  });
  const kept = apply(inCallout, "https://molis.ai/docs");
  assert.equal(kept.doc.child(0).type.name, "callout");
  assert.equal(kept.doc.child(0).attrs.tone, "orange");
  assert.equal(kept.doc.child(0).attrs.icon, "star");
  assert.equal(kept.doc.child(0).child(0).type.name, "bookmark");

  const fenced = pagesSchema.node("doc", null, [
    pagesSchema.node("code_block", null, [pagesSchema.text("x")]),
  ]);
  const inCode = EditorState.create({
    schema: pagesSchema,
    doc: fenced,
    selection: TextSelection.create(fenced, 2),
  });
  assert.equal(pasteUrl(inCode, "https://molis.ai/docs"), null);
  assert.equal(pasteUrl(empty, "javascript:alert(1)"), null);
  assert.equal(pasteUrl(empty, "不是网址"), null);

  const dirty = pagesSchema.nodes.bookmark.create({ href: "javascript:alert(1)", title: "坏" });
  const dom = pagesSchema.nodes.bookmark.spec.toDOM?.(dirty) as [string, Record<string, string>];
  assert.equal(dom[0], "div");
  assert.equal(dom[1].href, undefined);
});

test("书签名称照原样保留，只去掉首尾空白，地址不动", () => {
  assert.equal(safePagesBookmarkTitle("  文档\n名  "), "文档\n名");
  assert.equal(safePagesBookmarkTitle(""), "");

  const href = "https://www.molis.ai/docs";
  const bookmark = pagesSchema.nodes.bookmark.create({ href, title: "molis.ai" });
  const doc = pagesSchema.node("doc", null, [bookmark]);
  const state = EditorState.create({ schema: pagesSchema, doc });
  const named = state.apply(setBookmarkTitle(state, 0, "  文档\n名  ")!);
  assert.equal(named.doc.child(0).attrs.title, "文档\n名");
  assert.equal(named.doc.child(0).attrs.href, href);
  assert.ok(setBookmarkTitle(named, 0, "文档\n名") === null);
  assert.ok(setBookmarkTitle(named, 2, "丙") === null);
  const cleared = named.apply(setBookmarkTitle(named, 0, "   ")!);
  assert.equal(cleared.doc.child(0).attrs.title, "");
  assert.equal(cleared.doc.child(0).attrs.href, href);

  const rendered = pagesSchema.nodes.bookmark.spec.toDOM?.(named.doc.child(0)) as [string, Record<string, string>, [string, string], [string, string]];
  assert.equal(rendered[0], "a");
  assert.equal(rendered[1].href, href);
  assert.equal(rendered[2][0], "strong");
  assert.equal(rendered[2][1], "文档\n名");
  const fallback = pagesSchema.nodes.bookmark.spec.toDOM?.(cleared.doc.child(0)) as [string, Record<string, string>, [string, string]];
  assert.equal(fallback[2][1], "molis.ai");
});

test("提示线没输入就不插入，输入之后才落成一块", () => {
  const para = (value: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(value)]);
  const doc = pagesSchema.node("doc", null, [para("甲"), para("丙")]);
  const state = EditorState.create({ schema: pagesSchema, doc });
  assert.equal(commitGap(state, 0, ""), null);
  assert.equal(commitGap(state, 0, "   "), null);
  assert.equal(state.doc.childCount, 2);
  assert.equal(commitGap(state, 4, "乙"), null);

  const typed = state.apply(commitGap(state, 0, "乙")!);
  assert.deepEqual(typed.doc.content.content.map((node) => [node.type.name, node.textContent]), [
    ["paragraph", "甲"],
    ["paragraph", "乙"],
    ["paragraph", "丙"],
  ]);
  assert.equal(typed.selection.$from.parent.textContent, "乙");

  const card = state.apply(commitGap(state, 0, "https://molis.ai/docs")!);
  assert.equal(card.doc.child(0).textContent, "甲");
  assert.equal(card.doc.child(1).type.name, "bookmark");
  assert.equal(card.doc.child(1).attrs.title, "molis.ai");
  assert.equal(card.doc.child(2).textContent, "丙");
});

test("格式条列表再点一次取消，换一种只转当前项", () => {
  const para = (value: string) => pagesSchema.node("paragraph", null, value ? [pagesSchema.text(value)] : []);
  const plainDoc = pagesSchema.node("doc", null, [para("甲")]);
  const prose = EditorState.create({ schema: pagesSchema, doc: plainDoc, selection: TextSelection.create(plainDoc, 2) });
  assert.equal(activeList(prose), null);
  const listed = prose.apply(applyList(prose, "bullet_list")!);
  assert.equal(listed.doc.child(0).type.name, "bullet_list");
  assert.equal(listed.doc.textContent, "甲");
  assert.equal(activeList(listed), "bullet_list");
  const back = listed.apply(applyList(listed, "bullet_list")!);
  assert.equal(back.doc.child(0).type.name, "paragraph");
  assert.equal(back.doc.textContent, "甲");

  const item = (value: string) => pagesSchema.node("list_item", null, [para(value)]);
  const list = pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [item("甲"), item("乙"), item("丙")]),
  ]);
  let yi = -1;
  list.descendants((node, pos) => {
    if (yi < 0 && node.isText && node.text === "乙") yi = pos + 1;
  });
  const inYi = EditorState.create({ schema: pagesSchema, doc: list, selection: TextSelection.create(list, yi) });
  const ordered = inYi.apply(applyList(inYi, "ordered_list")!);
  assert.deepEqual(ordered.doc.content.content.map((node) => [node.type.name, node.textContent]), [
    ["bullet_list", "甲"],
    ["ordered_list", "乙"],
    ["bullet_list", "丙"],
  ]);
});

test("页内查找能对上原文并绕回，Shift-Enter 在段内换行", () => {
  const para = (value: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(value)]);
  const doc = pagesSchema.node("doc", null, [para("甲乙甲"), para("甲乙")]);
  const hits = findHits(doc, "甲");
  assert.equal(hits.length, 3);
  assert.deepEqual(hits.map((hit) => doc.textBetween(hit.from, hit.to)), ["甲", "甲", "甲"]);
  const phrase = findHits(doc, "甲乙");
  assert.equal(phrase.length, 2);
  assert.equal(doc.textBetween(phrase[1].from, phrase[1].to), "甲乙");
  assert.deepEqual(findHits(doc, "   "), []);
  assert.equal(stepFindHit(hits, hits[0].from, 1), 1);
  assert.equal(stepFindHit(hits, hits[2].from, 1), 0);
  assert.equal(stepFindHit(hits, hits[0].from, -1), 2);

  const mixed = pagesSchema.node("doc", null, [para("AbC")]);
  const folded = findHits(mixed, "abc");
  assert.equal(folded.length, 1);
  assert.equal(mixed.textBetween(folded[0].from, folded[0].to), "AbC");

  const broken = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [
      pagesSchema.text("甲"),
      pagesSchema.nodes.hard_break.create(),
      pagesSchema.text("乙"),
    ]),
  ]);
  assert.deepEqual(findHits(broken, "甲乙"), []);

  const line = pagesSchema.node("doc", null, [para("甲乙")]);
  const split = run(
    EditorState.create({ schema: pagesSchema, doc: line, selection: TextSelection.create(line, 2) }),
    insertHardBreak,
  );
  assert.equal(split.ok, true);
  assert.equal(split.state.doc.child(0).child(0).text, "甲");
  assert.equal(split.state.doc.child(0).child(1).type.name, "hard_break");
  assert.equal(split.state.doc.child(0).child(2).text, "乙");

  const code = pagesSchema.node("code_block", { language: "typescript" }, [pagesSchema.text("ab")]);
  const coded = pagesSchema.node("doc", null, [code]);
  const newline = run(
    EditorState.create({ schema: pagesSchema, doc: coded, selection: TextSelection.create(coded, 2) }),
    insertHardBreak,
  );
  assert.equal(newline.state.doc.child(0).textContent, "a\nb");
  assert.equal(newline.state.doc.child(0).attrs.language, "typescript");
});

test("查找能替换当前一处或全部，加粗留在新字上", () => {
  const strong = pagesSchema.marks.strong.create();
  const para = (value: string, marks: ReturnType<typeof pagesSchema.marks.strong.create>[] = []) => (
    pagesSchema.node("paragraph", null, [pagesSchema.text(value, marks)])
  );
  const doc = pagesSchema.node("doc", null, [para("甲乙甲", [strong]), para("甲乙")]);
  const one = replaceFindHit(doc, "甲", 0, "丙");
  assert.ok(one?.text);
  const replaced = doc.replace(one.from, one.to, new Slice(Fragment.from(one.text), 0, 0));
  assert.equal(replaced.textContent, "丙乙甲甲乙");
  assert.ok(replaced.child(0).firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strong));
  assert.equal(replaceFindHit(doc, "甲", 0, "甲"), null);
  assert.equal(replaceFindHit(doc, "   ", 0, "丙"), null);

  const all = replaceAllFindHits(doc, "甲", "丙");
  assert.equal(all?.textContent, "丙乙丙丙乙");
  assert.ok(all?.child(0).firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strong));
  assert.equal(replaceAllFindHits(doc, "甲", "甲"), null);

  const doubled = replaceAllFindHits(para("aa"), "a", "ba");
  assert.equal(doubled?.textContent, "baba");
  const cleared = replaceAllFindHits(doc, "甲", "");
  assert.equal(cleared?.textContent, "乙乙");

  const folded = pagesSchema.node("doc", null, [para("AbC")]);
  const foldedPlan = replaceFindHit(folded, "abc", 0, "甲");
  assert.ok(foldedPlan?.text);
  assert.equal(folded.replace(foldedPlan.from, foldedPlan.to, new Slice(Fragment.from(foldedPlan.text), 0, 0)).textContent, "甲");

  const code = pagesSchema.node("doc", null, [
    pagesSchema.node("code_block", { language: "typescript" }, [pagesSchema.text("ab")]),
  ]);
  const coded = replaceAllFindHits(code, "a", "甲");
  assert.equal(coded?.textContent, "甲b");
  assert.equal(coded?.child(0).attrs.language, "typescript");
  assert.equal(coded?.child(0).firstChild?.marks.length, 0);

  // F-pm3-17: variable-length case folding (İ U+0130 -> i\u0307) must map hits back to original UTF-16 offsets.
  const expanded = pagesSchema.node("doc", null, [para("İİİabc")]);
  const expandedHits = findHits(expanded, "abc");
  assert.equal(expandedHits.length, 1);
  assert.equal(expanded.textBetween(expandedHits[0]!.from, expandedHits[0]!.to), "abc");
  const singlePlan = replaceFindHit(expanded, "abc", 0, "XYZ");
  assert.ok(singlePlan?.text);
  assert.equal(expanded.replace(singlePlan.from, singlePlan.to, new Slice(Fragment.from(singlePlan.text), 0, 0)).textContent, "İİİXYZ");
  assert.equal(replaceAllFindHits(expanded, "abc", "XYZ")?.textContent, "İİİXYZ");

  const repeated = pagesSchema.node("doc", null, [para("İabcİabc")]);
  assert.equal(replaceAllFindHits(repeated, "abc", "XY")?.textContent, "İXYİXY");

  const dotted = pagesSchema.node("doc", null, [para("İİa")]);
  assert.equal(findHits(dotted, "İ").length, 2);
  assert.equal(replaceAllFindHits(dotted, "İ", "I")?.textContent, "IIa");

  const mixedI = pagesSchema.node("doc", null, [para("İi")]);
  assert.equal(findHits(mixedI, "i").length, 1);
  assert.equal(replaceAllFindHits(mixedI, "i", "X")?.textContent, "İX");
});

test("空行粘贴图片地址变成图片，普通网址仍是书签", () => {
  const empty = () => EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("paragraph")]),
  });
  const state = empty();
  const next = state.apply(pasteUrl(state, "https://molis.ai/cover.png")!);
  assert.equal(next.doc.child(0).type.name, "image");
  assert.equal(next.doc.child(0).attrs.src, "https://molis.ai/cover.png");
  assert.equal(next.doc.child(0).attrs.alt, "cover.png");
  assert.ok(next.selection instanceof NodeSelection);

  const page = empty();
  const card = page.apply(pasteUrl(page, "https://molis.ai/docs")!);
  assert.equal(card.doc.child(0).type.name, "bookmark");

  const insecure = empty();
  const http = insecure.apply(pasteUrl(insecure, "http://molis.ai/cover.png")!);
  assert.equal(http.doc.child(0).type.name, "bookmark");

  const labeled = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("文档")]),
  ]);
  const selected = EditorState.create({
    schema: pagesSchema,
    doc: labeled,
    selection: TextSelection.create(labeled, 1, 3),
  });
  const linked = selected.apply(pasteUrl(selected, "https://molis.ai/cover.png")!);
  assert.equal(linked.doc.child(0).type.name, "paragraph");
  assert.equal(linked.doc.textContent, "文档");
  assert.equal(
    linked.doc.child(0).firstChild?.marks.find((mark) => mark.type === pagesSchema.marks.link)?.attrs.href,
    "https://molis.ai/cover.png",
  );

  const noted = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "orange", icon: "star" }, [pagesSchema.node("paragraph")]),
  ]);
  const inCallout = EditorState.create({
    schema: pagesSchema,
    doc: noted,
    selection: TextSelection.create(noted, 2),
  });
  const kept = inCallout.apply(pasteUrl(inCallout, "https://cdn.molis.ai/a.webp?w=10")!);
  assert.equal(kept.doc.child(0).attrs.tone, "orange");
  assert.equal(kept.doc.child(0).attrs.icon, "star");
  assert.equal(kept.doc.child(0).child(0).type.name, "image");
  assert.equal(kept.doc.child(0).child(0).attrs.alt, "a.webp");

  const pair = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("甲")]),
    pagesSchema.node("paragraph", null, [pagesSchema.text("丙")]),
  ]);
  const gapped = EditorState.create({ schema: pagesSchema, doc: pair });
  const inserted = gapped.apply(commitGap(gapped, 0, "https://molis.ai/%E5%B0%81%E9%9D%A2.png")!);
  assert.equal(inserted.doc.child(1).type.name, "image");
  assert.equal(inserted.doc.child(1).attrs.alt, "封面.png");
  assert.equal(inserted.doc.child(2).textContent, "丙");

  assert.equal(pasteUrl(empty(), "javascript:alert(1).png"), null);
  const dirty = pagesSchema.nodes.image.create({ src: "javascript:alert(1)", alt: "坏" });
  const dom = pagesSchema.nodes.image.spec.toDOM?.(dirty) as [string, Record<string, string>];
  assert.equal(dom[0], "div");
  assert.equal(dom[1].src, undefined);
});

test("本机图片只收 png jpeg gif webp，过大的文件不读", () => {
  assert.equal(acceptedImageFile({ type: "image/png", size: 32 }), true);
  assert.equal(acceptedImageFile({ type: "IMAGE/JPEG", size: 32 }), true);
  assert.equal(acceptedImageFile({ type: "image/gif", size: 8 }), true);
  assert.equal(acceptedImageFile({ type: "image/webp", size: 8 }), true);
  assert.equal(acceptedImageFile({ type: "image/svg+xml", size: 32 }), false);
  assert.equal(acceptedImageFile({ type: "image/png", size: 0 }), false);
  assert.equal(acceptedImageFile({ type: "", size: 32 }), false);
  const prefix = "data:image/png;base64,".length;
  const groups = Math.floor((1_500_000 - prefix) / 4);
  const maxBytes = groups * 3;
  assert.equal(acceptedImageFile({ type: "image/png", size: maxBytes }), true);
  assert.equal(acceptedImageFile({ type: "image/png", size: maxBytes + 1 }), false);
});

test("剪贴板图片能嵌进文档，脚本和超大图不会", () => {
  const png = "data:image/png;base64,iVBORw0KGgo=";
  assert.equal(safePagesImageSrc(png), png);
  assert.equal(safePagesImageSrc("data:image/svg+xml;base64,PHN2Zw=="), "");
  assert.equal(safePagesImageSrc(`data:image/png;base64,${"a".repeat(1_500_000)}`), "");
  assert.equal(safePagesImageSrc("javascript:alert(1)"), "");

  const empty = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("paragraph")]),
  });
  const placed = empty.apply(insertImage(empty, png)!);
  assert.equal(placed.doc.child(0).type.name, "image");
  assert.equal(placed.doc.child(0).attrs.src, png);
  assert.equal(placed.doc.child(0).attrs.alt, "图片");
  assert.ok(placed.selection instanceof NodeSelection);

  const prose = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("见")]),
  ]);
  const beside = EditorState.create({
    schema: pagesSchema,
    doc: prose,
    selection: TextSelection.create(prose, 2),
  });
  const after = beside.apply(insertImage(beside, png, "截图")!);
  assert.equal(after.doc.child(0).textContent, "见");
  assert.equal(after.doc.child(1).type.name, "image");
  assert.equal(after.doc.child(1).attrs.alt, "截图");

  const noted = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "orange", icon: "star" }, [pagesSchema.node("paragraph")]),
  ]);
  const inCallout = EditorState.create({
    schema: pagesSchema,
    doc: noted,
    selection: TextSelection.create(noted, 2),
  });
  const kept = inCallout.apply(insertImage(inCallout, png)!);
  assert.equal(kept.doc.child(0).type.name, "callout");
  assert.equal(kept.doc.child(0).attrs.tone, "orange");
  assert.equal(kept.doc.child(0).child(0).type.name, "image");

  const pair = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("甲")]),
    pagesSchema.node("paragraph", null, [pagesSchema.text("丙")]),
  ]);
  const gapped = EditorState.create({ schema: pagesSchema, doc: pair });
  const fromGap = gapped.apply(commitGap(gapped, 0, png)!);
  assert.equal(fromGap.doc.child(1).type.name, "image");
  assert.equal(fromGap.doc.child(1).attrs.alt, "图片");
  assert.equal(fromGap.doc.child(2).textContent, "丙");

  assert.equal(insertImage(empty, "javascript:alert(1)"), null);
  const dirty = pagesSchema.nodes.image.create({ src: "data:image/svg+xml;base64,PHN2Zw==", alt: "坏" });
  const dom = pagesSchema.nodes.image.spec.toDOM?.(dirty) as [string, Record<string, string>];
  assert.equal(dom[0], "div");
  assert.equal(dom[1].src, undefined);
});

test("图片宽度只收像素，拉到整行就恢复满宽", () => {
  assert.equal(safePagesImageWidth(" 480 "), 480);
  assert.equal(safePagesImageWidth(40), 120);
  assert.equal(safePagesImageWidth(9000), 1600);
  assert.equal(safePagesImageWidth("12px; background:url(x)"), 0);
  assert.equal(safePagesImageWidth(""), 0);

  const png = "data:image/png;base64,iVBORw0KGgo=";
  const image = pagesSchema.nodes.image.create({ src: png, alt: "封面" });
  const doc = pagesSchema.node("doc", null, [image]);
  const state = EditorState.create({ schema: pagesSchema, doc });
  const sized = state.apply(setImageWidth(state, 0, 480)!);
  assert.equal(sized.doc.child(0).attrs.width, 480);
  assert.equal(sized.doc.child(0).attrs.src, png);
  assert.equal(sized.doc.child(0).attrs.alt, "封面");
  assert.equal(setImageWidth(sized, 0, 480), null);
  const clamped = sized.apply(setImageWidth(sized, 0, 40)!);
  assert.equal(clamped.doc.child(0).attrs.width, 120);
  const full = sized.apply(setImageWidth(sized, 0, 0)!);
  assert.equal(full.doc.child(0).attrs.width, 0);
  assert.equal(setImageWidth(state, 2, 480), null);

  const wide = pagesSchema.nodes.image.create({ src: png, alt: "封面", width: 480 });
  const rendered = pagesSchema.nodes.image.spec.toDOM?.(wide) as [string, Record<string, string>];
  assert.equal(rendered[1].style, "width: 480px");
  assert.equal(rendered[1]["data-pages-width"], "480");
  const plain = pagesSchema.nodes.image.spec.toDOM?.(image) as [string, Record<string, string>];
  assert.equal(plain[1].style, undefined);
  const dirtyWidth = pagesSchema.nodes.image.create({ src: png, alt: "封面", width: "12px; background:url(x)" });
  const guarded = pagesSchema.nodes.image.spec.toDOM?.(dirtyWidth) as [string, Record<string, string>];
  assert.equal(guarded[1].style, undefined);
});

test("图片说明照原样保留，只去掉首尾空白，地址和宽度不动", () => {
  assert.equal(safePagesImageCaption("  封面说明  "), "封面说明");
  assert.equal(safePagesImageCaption("甲\n乙"), "甲\n乙");
  assert.equal(safePagesImageCaption(""), "");

  const png = "data:image/png;base64,iVBORw0KGgo=";
  const image = pagesSchema.nodes.image.create({ src: png, alt: "封面", width: 480 });
  const doc = pagesSchema.node("doc", null, [image]);
  const state = EditorState.create({ schema: pagesSchema, doc });
  const noted = state.apply(setImageCaption(state, 0, "  甲\n乙  ")!);
  assert.equal(noted.doc.child(0).attrs.caption, "甲\n乙");
  assert.equal(noted.doc.child(0).attrs.src, png);
  assert.equal(noted.doc.child(0).attrs.alt, "封面");
  assert.equal(noted.doc.child(0).attrs.width, 480);
  assert.ok(setImageCaption(noted, 0, "甲\n乙") === null);
  assert.ok(setImageCaption(noted, 2, "丙") === null);

  const rendered = pagesSchema.nodes.image.spec.toDOM?.(noted.doc.child(0)) as [string, Record<string, string>, [string, Record<string, string>], [string, Record<string, string>, string]];
  assert.equal(rendered[0], "figure");
  assert.equal(rendered[1]["data-pages-image"], "1");
  assert.equal(rendered[2][0], "img");
  assert.equal(rendered[2][1].style, "width: 480px");
  assert.equal(rendered[3][0], "figcaption");
  assert.equal(rendered[3][2], "甲\n乙");

  const rule = pagesSchema.nodes.image.spec.parseDOM?.find((item) => item.tag === "figure[data-pages-image]");
  const parsed = rule?.getAttrs?.({
    querySelector(selector: string) {
      if (selector === "img") {
        return {
          getAttribute(name: string) {
            if (name === "src") return png;
            if (name === "alt") return "封面";
            if (name === "data-pages-width") return "480";
            return null;
          },
        };
      }
      if (selector === "figcaption") return { textContent: "  甲\n乙  " };
      return null;
    },
  } as unknown as HTMLElement) as { caption: string; width: number; src: string };
  assert.equal(parsed.caption, "甲\n乙");
  assert.equal(parsed.width, 480);
  assert.equal(parsed.src, png);
});

test("表格列宽只收像素，同一列的表头和正文一起变", () => {
  assert.equal(safePagesColumnWidth(200), 200);
  assert.equal(safePagesColumnWidth(20), 80);
  assert.equal(safePagesColumnWidth(9000), 640);
  assert.equal(safePagesColumnWidth("12px; color:red"), 0);

  const cell = (text: string, header = false) => pagesSchema.node(header ? "table_header" : "table_cell", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text(text)]),
  ]);
  const table = pagesSchema.node("table", null, [
    pagesSchema.node("table_row", null, [cell("甲", true), cell("乙", true)]),
    pagesSchema.node("table_row", null, [cell("1"), cell("2")]),
  ]);
  const state = EditorState.create({ schema: pagesSchema, doc: pagesSchema.node("doc", null, [table]) });
  const sized = state.apply(setColumnWidth(state, 0, 0, 200)!);
  const next = sized.doc.child(0);
  assert.equal(next.child(0).child(0).attrs.colwidth, 200);
  assert.equal(next.child(1).child(0).attrs.colwidth, 200);
  assert.equal(next.child(0).child(1).attrs.colwidth, 0);
  assert.equal(next.child(0).child(0).textContent, "甲");
  assert.equal(setColumnWidth(sized, 0, 0, 200), null);
  const narrow = sized.apply(setColumnWidth(sized, 0, 0, 10)!);
  assert.equal(narrow.doc.child(0).child(0).child(0).attrs.colwidth, 80);
  const cleared = sized.apply(setColumnWidth(sized, 0, 0, 0)!);
  assert.equal(cleared.doc.child(0).child(0).child(0).attrs.colwidth, 0);
  assert.equal(setColumnWidth(state, 0, 4, 200), null);
  assert.equal(setColumnWidth(state, 2, 0, 200), null);

  const header = sized.doc.child(0).child(0).child(0);
  const dom = pagesSchema.nodes.table_header.spec.toDOM?.(header) as [string, Record<string, string>, number];
  assert.equal(dom[0], "th");
  assert.equal(dom[1].style, "width: 200px");
  assert.equal(dom[1]["data-pages-colwidth"], "200");
  const plain = pagesSchema.nodes.table_cell.spec.toDOM?.(sized.doc.child(0).child(0).child(1)) as [string, Record<string, string>];
  assert.equal(plain[1].style, undefined);
  const dirty = pagesSchema.nodes.table_cell.create(
    { colwidth: "12px; color:red" },
    pagesSchema.nodes.paragraph.create(),
  );
  const guarded = pagesSchema.nodes.table_cell.spec.toDOM?.(dirty) as [string, Record<string, string>];
  assert.equal(guarded[1].style, undefined);
});

test("表头行可以收成普通格，再点一次又变回表头", () => {
  const strong = pagesSchema.marks.strong.create();
  const header = (text: string, marks: ReturnType<typeof pagesSchema.marks.strong.create>[] = []) => (
    pagesSchema.node("table_header", { colwidth: text === "甲" ? 200 : 0 }, [
      pagesSchema.node("paragraph", null, [pagesSchema.text(text, marks)]),
    ])
  );
  const cell = (text: string) => pagesSchema.node("table_cell", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text(text)]),
  ]);
  const table = pagesSchema.node("table", null, [
    pagesSchema.node("table_row", null, [header("甲", [strong]), header("乙")]),
    pagesSchema.node("table_row", null, [cell("1"), cell("2")]),
  ]);
  const state = EditorState.create({ schema: pagesSchema, doc: pagesSchema.node("doc", null, [table]) });
  const plain = state.apply(toggleHeaderRow(state, 0)!);
  const first = plain.doc.child(0).child(0);
  assert.equal(first.child(0).type.name, "table_cell");
  assert.equal(first.child(1).type.name, "table_cell");
  assert.equal(first.child(0).attrs.colwidth, 200);
  assert.equal(first.child(0).textContent, "甲");
  assert.ok(first.child(0).firstChild?.firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strong));
  assert.equal(plain.doc.child(0).child(1).textContent, "12");
  const again = plain.apply(toggleHeaderRow(plain, 0)!);
  assert.equal(again.doc.child(0).child(0).child(0).type.name, "table_header");
  assert.equal(again.doc.child(0).child(0).child(0).attrs.colwidth, 200);
  assert.equal(again.doc.child(0).child(1).child(0).type.name, "table_cell");
  const outer = pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("外")]), table]);
  const outside = EditorState.create({ schema: pagesSchema, doc: outer, selection: TextSelection.create(outer, 1) });
  assert.equal(outside.selection.$from.parent.textContent, "外");
  assert.ok(toggleHeaderRow(outside, 99) === null);
});

test("表格里的行能上下换位，到头就停，字和列宽跟着走", () => {
  const strong = pagesSchema.marks.strong.create();
  const cell = (text: string, header = false, width = 0, marks: ReturnType<typeof pagesSchema.marks.strong.create>[] = []) => (
    pagesSchema.node(header ? "table_header" : "table_cell", { colwidth: width }, [
      pagesSchema.node("paragraph", null, [pagesSchema.text(text, marks)]),
    ])
  );
  const table = pagesSchema.node("table", null, [
    pagesSchema.node("table_row", null, [cell("甲", true, 200, [strong]), cell("乙", true)]),
    pagesSchema.node("table_row", null, [cell("丙"), cell("丁")]),
    pagesSchema.node("table_row", null, [cell("戊"), cell("己")]),
  ]);
  const doc = pagesSchema.node("doc", null, [table]);
  let atBing = -1;
  doc.descendants((node, position) => {
    if (atBing < 0 && node.isText && node.text === "丙") atBing = position + 1;
  });
  const state = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, atBing) });
  assert.equal(moveTableRow(state, -1) === null, false);
  const up = state.apply(moveTableRow(state, -1)!);
  assert.deepEqual(up.doc.child(0).content.content.map((row) => row.textContent), ["丙丁", "甲乙", "戊己"]);
  assert.equal(up.doc.child(0).child(1).child(0).type.name, "table_header");
  assert.equal(up.doc.child(0).child(1).child(0).attrs.colwidth, 200);
  assert.ok(up.doc.child(0).child(1).child(0).firstChild?.firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strong));
  assert.equal(up.selection.$from.parent.textContent, "丙");
  assert.ok(moveTableRow(up, -1) === null);
  const down = up.apply(moveTableRow(up, 1)!);
  assert.equal(down.doc.child(0).child(0).textContent, "甲乙");
  assert.equal(down.doc.child(0).child(1).textContent, "丙丁");
  const outside = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("外")])]),
  });
  assert.equal(moveTableRow(outside, 1), null);
});

test("表格里的列能左右对调，到头就停，字和列宽跟着走", () => {
  const strong = pagesSchema.marks.strong.create();
  const cell = (text: string, header = false, width = 0, marks: ReturnType<typeof pagesSchema.marks.strong.create>[] = []) => (
    pagesSchema.node(header ? "table_header" : "table_cell", { colwidth: width }, [
      pagesSchema.node("paragraph", null, [pagesSchema.text(text, marks)]),
    ])
  );
  const table = pagesSchema.node("table", null, [
    pagesSchema.node("table_row", null, [cell("甲", true, 200, [strong]), cell("乙", true), cell("丙", true)]),
    pagesSchema.node("table_row", null, [cell("1"), cell("2"), cell("3")]),
  ]);
  const doc = pagesSchema.node("doc", null, [table]);
  let atYi = -1;
  doc.descendants((node, position) => {
    if (atYi < 0 && node.isText && node.text === "乙") atYi = position + 1;
  });
  const state = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, atYi) });
  const left = state.apply(moveTableColumn(state, -1)!);
  assert.equal(left.doc.child(0).child(0).textContent, "乙甲丙");
  assert.equal(left.doc.child(0).child(1).textContent, "213");
  assert.equal(left.doc.child(0).child(0).child(0).type.name, "table_header");
  assert.equal(left.doc.child(0).child(0).child(0).textContent, "乙");
  assert.equal(left.doc.child(0).child(0).child(1).attrs.colwidth, 200);
  assert.ok(left.doc.child(0).child(0).child(1).firstChild?.firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strong));
  assert.equal(left.selection.$from.parent.textContent, "乙");
  assert.ok(moveTableColumn(left, -1) === null);
  const right = left.apply(moveTableColumn(left, 1)!);
  assert.equal(right.doc.child(0).child(0).textContent, "甲乙丙");
  assert.equal(right.doc.child(0).child(1).textContent, "123");
  const outside = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("外")])]),
  });
  assert.equal(moveTableColumn(outside, 1), null);
});

test("格子开头退格走到左边那格末尾，这一格的字还在", () => {
  const cell = (text: string, header = false) => pagesSchema.node(header ? "table_header" : "table_cell", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text(text)]),
  ]);
  const table = pagesSchema.node("table", null, [
    pagesSchema.node("table_row", null, [cell("甲", true), cell("乙丙", true)]),
  ]);
  const doc = pagesSchema.node("doc", null, [table]);
  let at = -1;
  doc.descendants((node, position) => {
    if (at < 0 && node.isText && node.text === "乙丙") at = position;
  });
  const state = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, at) });
  const moved = run(state, moveTableEdge("left"));
  assert.equal(moved.ok, true);
  assert.equal(moved.state.selection.$from.parent.textContent, "甲");
  assert.equal(moved.state.selection.$from.parentOffset, 1);
  assert.equal(moved.state.doc.child(0).textContent, "甲乙丙");
  const middle = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, at + 1) });
  assert.ok(moveTableEdge("left")(middle, undefined) === false);
  assert.ok(moveTableEdge("right")(state, undefined) === false);
});

test("方向键在表格格子边上换格，格子中间仍留在原处", () => {
  const cell = (text: string, header = false) => pagesSchema.node(header ? "table_header" : "table_cell", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text(text)]),
  ]);
  const table = pagesSchema.node("table", null, [
    pagesSchema.node("table_row", null, [cell("甲", true), cell("乙丙", true)]),
    pagesSchema.node("table_row", null, [cell("丁"), cell("戊")]),
  ]);
  const doc = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("上")]),
    table,
    pagesSchema.node("paragraph", null, [pagesSchema.text("下")]),
  ]);
  const at = (text: string, end: boolean, offset = end ? text.length : 0) => {
    let pos = -1;
    doc.descendants((node, position) => {
      if (pos < 0 && node.isText && node.text === text) pos = position + offset;
    });
    assert.ok(pos > 0, text);
    return EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, pos) });
  };
  const land = (state: EditorState, edge: "left" | "right" | "up" | "down") => {
    const moved = run(state, moveTableEdge(edge));
    assert.equal(moved.ok, true, edge);
    return moved.state.selection.$from;
  };

  const fromYi = land(at("乙丙", false), "left");
  assert.equal(fromYi.parent.textContent, "甲");
  assert.equal(fromYi.parentOffset, 1);
  const fromJia = land(at("甲", true), "right");
  assert.equal(fromJia.parent.textContent, "乙丙");
  assert.equal(fromJia.parentOffset, 0);
  const above = land(at("丁", false), "up");
  assert.equal(above.parent.textContent, "甲");
  assert.equal(above.parentOffset, 1);
  const below = land(at("甲", true), "down");
  assert.equal(below.parent.textContent, "丁");
  assert.equal(below.parentOffset, 0);
  const wrapped = land(at("丁", false), "left");
  assert.equal(wrapped.parent.textContent, "乙丙");
  assert.equal(wrapped.parentOffset, 2);
  const outUp = land(at("甲", false), "up");
  assert.equal(outUp.parent.textContent, "上");
  const outDown = land(at("戊", true), "down");
  assert.equal(outDown.parent.textContent, "下");

  assert.equal(tableEdgeTarget(at("乙丙", false, 1), "left"), null);
  assert.equal(tableEdgeTarget(at("上", true), "right"), null);
  const only = pagesSchema.node("doc", null, [table]);
  let start = -1;
  only.descendants((node, position) => {
    if (start < 0 && node.isText && node.text === "甲") start = position;
  });
  const trapped = EditorState.create({ schema: pagesSchema, doc: only, selection: TextSelection.create(only, start) });
  assert.equal(tableEdgeTarget(trapped, "up"), null);
  assert.equal(run(trapped, moveTableEdge("up")).ok, false);
});

test("分栏并排两栏，可以再加一栏，取消后正文按顺序留下", () => {
  const paragraph = pagesSchema.nodes.paragraph.create();
  const columns = pagesSchema.nodes.column_list.create(null, [
    pagesSchema.nodes.column.create(null, paragraph),
    pagesSchema.nodes.column.create(null, pagesSchema.nodes.paragraph.create()),
  ]);
  const doc = pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("/分栏")])]);
  const state = EditorState.create({
    schema: pagesSchema,
    doc,
    selection: TextSelection.create(doc, 1 + "/分栏".length),
  });
  const opened = state.apply(applySlash(state, columns)!);
  assert.equal(opened.doc.child(0).type.name, "column_list");
  assert.equal(opened.doc.child(0).childCount, 2);
  assert.equal(opened.doc.child(0).child(0).type.name, "column");
  assert.equal(placeholderText(opened.selection.$from), "这一栏");

  const wider = opened.apply(addColumn(opened, 0)!);
  assert.equal(wider.doc.child(0).childCount, 3);
  assert.equal(wider.selection.$from.parent.type.name, "paragraph");

  const filled = pagesSchema.nodes.column_list.create(null, [
    pagesSchema.nodes.column.create(null, pagesSchema.node("paragraph", null, [pagesSchema.text("甲")])),
    pagesSchema.nodes.column.create(null, pagesSchema.node("paragraph", null, [pagesSchema.text("乙")])),
  ]);
  const laid = EditorState.create({ schema: pagesSchema, doc: pagesSchema.node("doc", null, [filled]) });
  const flat = laid.apply(unwrapColumns(laid, 0)!);
  assert.deepEqual(flat.doc.content.content.map((node) => [node.type.name, node.textContent]), [
    ["paragraph", "甲"],
    ["paragraph", "乙"],
  ]);
  assert.equal(addColumn(laid, 4), null);

  const dom = pagesSchema.nodes.column_list.spec.toDOM?.(filled) as [string, Record<string, string>];
  assert.equal(dom[0], "div");
  assert.equal(dom[1].class, "pages-columns");
});

test("拖两栏之间的缝，一边变宽另一边变窄，总宽不变", () => {
  assert.equal(safePagesColumnShare(1.5), 1.5);
  assert.equal(safePagesColumnShare(0.05), 0.2);
  assert.equal(safePagesColumnShare(20), 8);
  assert.equal(safePagesColumnShare("2fr; color:red"), 1);
  assert.equal(safePagesColumnShare(""), 1);

  const column = (text: string) => pagesSchema.nodes.column.create(null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text(text)]),
  ]);
  const laid = pagesSchema.nodes.column_list.create(null, [column("甲"), column("乙")]);
  const state = EditorState.create({ schema: pagesSchema, doc: pagesSchema.node("doc", null, [laid]) });
  const nudged = state.apply(nudgeColumnShare(state, 0, 0, 0.5)!);
  assert.equal(nudged.doc.child(0).child(0).attrs.width, 1.5);
  assert.equal(nudged.doc.child(0).child(1).attrs.width, 0.5);
  assert.equal(nudged.doc.child(0).child(0).textContent, "甲");
  assert.equal(nudged.doc.child(0).child(1).textContent, "乙");
  assert.equal(nudgeColumnShare(nudged, 0, 0, 0), null);
  const pinned = nudged.apply(nudgeColumnShare(nudged, 0, 0, 5)!);
  assert.equal(pinned.doc.child(0).child(0).attrs.width, 1.8);
  assert.equal(pinned.doc.child(0).child(1).attrs.width, 0.2);
  assert.equal(nudgeColumnShare(state, 0, 1, 0.2), null);
  assert.equal(nudgeColumnShare(state, 2, 0, 0.2), null);

  const dom = pagesSchema.nodes.column_list.spec.toDOM?.(nudged.doc.child(0)) as [string, Record<string, string>];
  assert.equal(dom[1].style, "grid-template-columns: 1.5fr 0.5fr");
});

test("方向键在栏边换栏，上下则离开整组分栏", () => {
  const para = (text: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(text)]);
  const column = (...blocks: ReturnType<typeof para>[]) => pagesSchema.nodes.column.create(null, blocks);
  const columns = pagesSchema.nodes.column_list.create(null, [column(para("甲"), para("乙")), column(para("丙丁"))]);
  const doc = pagesSchema.node("doc", null, [para("上"), columns, para("下")]);
  const at = (text: string, end: boolean, offset = end ? text.length : 0) => {
    let pos = -1;
    doc.descendants((node, position) => {
      if (pos < 0 && node.isText && node.text === text) pos = position + offset;
    });
    assert.ok(pos > 0, text);
    return EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, pos) });
  };
  const land = (state: EditorState, edge: "left" | "right" | "up" | "down") => {
    const moved = run(state, moveColumnEdge(edge));
    assert.equal(moved.ok, true);
    return moved.state.selection.$from;
  };

  const fromRight = land(at("丙丁", false), "left");
  assert.equal(fromRight.parent.textContent, "乙");
  assert.equal(fromRight.parentOffset, 1);
  const fromLeft = land(at("乙", true), "right");
  assert.equal(fromLeft.parent.textContent, "丙丁");
  assert.equal(fromLeft.parentOffset, 0);
  const above = land(at("丙丁", false), "up");
  assert.equal(above.parent.textContent, "上");
  assert.equal(above.parentOffset, 1);
  const below = land(at("乙", true), "down");
  assert.equal(below.parent.textContent, "下");
  assert.equal(below.parentOffset, 0);
  const outLeft = land(at("甲", false), "left");
  assert.equal(outLeft.parent.textContent, "上");
  const outRight = land(at("丙丁", true), "right");
  assert.equal(outRight.parent.textContent, "下");

  assert.equal(columnEdgeTarget(at("丙丁", false, 1), "left"), null);
  assert.equal(columnEdgeTarget(at("甲", true), "down"), null);
  assert.equal(columnEdgeTarget(at("乙", false), "up"), null);
  const only = pagesSchema.node("doc", null, [columns]);
  const trapped = EditorState.create({
    schema: pagesSchema,
    doc: only,
    selection: TextSelection.create(only, 3),
  });
  assert.equal(trapped.selection.$from.parent.textContent, "甲");
  assert.equal(columnEdgeTarget(trapped, "up"), null);
  assert.equal(columnEdgeTarget(trapped, "left"), null);
  assert.equal(run(trapped, moveColumnEdge("up")).ok, false);
  assert.equal(run(at("上", true), moveColumnEdge("right")).ok, false);
});

test("段落能拖进分栏，拖出唯一一块后栏里留下空行", () => {
  const strong = pagesSchema.marks.strong.create();
  const para = (value: string, marks: ReturnType<typeof pagesSchema.marks.strong.create>[] = []) => (
    pagesSchema.node("paragraph", null, value ? [pagesSchema.text(value, marks)] : [])
  );
  const column = (...blocks: ReturnType<typeof para>[]) => pagesSchema.nodes.column.create(null, blocks);
  const columns = pagesSchema.nodes.column_list.create(null, [column(para("甲")), column(para("乙"))]);
  const doc = pagesSchema.node("doc", null, [columns, para("丙", [strong])]);
  const row = (text: string) => {
    const found = dragRows(doc).find((entry) => doc.nodeAt(entry.pos)?.textContent === text);
    assert.ok(found, text);
    return found;
  };
  const rows = dragRows(doc);
  assert.deepEqual(rows.map((entry) => {
    const node = doc.nodeAt(entry.pos);
    return node?.type.name === "column_list" ? "column_list" : node?.textContent;
  }), [
    "column_list", "甲", "乙", "丙",
  ]);
  assert.equal(row("甲").parentPos, 1);
  assert.equal(row("乙").indent, 1);

  const into = previewDrop(doc, row("丙").pos, rows.findIndex((entry) => entry.pos === row("甲").pos), row("甲").indent);
  assert.ok(into);
  assert.equal(into.doc.childCount, 1);
  assert.equal(into.doc.child(0).type.name, "column_list");
  assert.deepEqual(into.doc.child(0).child(0).content.content.map((node) => node.textContent), ["丙", "甲"]);
  assert.equal(into.doc.child(0).child(1).textContent, "乙");
  assert.ok(into.doc.child(0).child(0).child(0).firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strong));

  const out = previewDrop(doc, row("乙").pos, rows.length, 0);
  assert.ok(out);
  assert.equal(out.doc.child(0).type.name, "column_list");
  assert.equal(out.doc.child(0).child(0).textContent, "甲");
  assert.equal(out.doc.child(0).child(1).childCount, 1);
  assert.equal(out.doc.child(0).child(1).child(0).textContent, "");
  assert.equal(out.doc.child(1).textContent, "丙");
  assert.equal(out.doc.child(2).textContent, "乙");

  const layout = rows[0];
  assert.equal(layout?.pos, 0);
  assert.equal(previewDrop(doc, layout.pos, rows.findIndex((entry) => entry.pos === row("乙").pos), row("乙").indent), null);
});

test("往右拖到一段旁边会分成两栏，平拖仍只是换位", () => {
  const strong = pagesSchema.marks.strong.create();
  const para = (value: string, marks: ReturnType<typeof pagesSchema.marks.strong.create>[] = []) => (
    pagesSchema.node("paragraph", null, value ? [pagesSchema.text(value, marks)] : [])
  );
  const doc = pagesSchema.node("doc", null, [para("甲"), para("乙", [strong]), para("丙")]);
  const rows = dragRows(doc);
  const jia = rows[0];
  const yi = rows[1];
  assert.ok(jia && yi);
  assert.equal(jia.columnWrap, true);

  const beside = previewDrop(doc, yi.pos, 1, 1);
  assert.ok(beside);
  assert.equal(beside.level, 1);
  assert.equal(beside.doc.childCount, 2);
  assert.equal(beside.doc.child(0).type.name, "column_list");
  assert.equal(beside.doc.child(0).child(0).textContent, "甲");
  assert.equal(beside.doc.child(0).child(1).textContent, "乙");
  assert.ok(beside.doc.child(0).child(1).firstChild?.firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strong));
  assert.equal(beside.doc.child(1).textContent, "丙");
  assert.equal(columnDropAnchor(doc, yi.pos, 1, 1), jia.pos);
  assert.equal(columnDropAnchor(doc, yi.pos, 1, 0), null);
  assert.equal(previewDrop(doc, yi.pos, 1, 0), null);

  const flipped = previewDrop(doc, jia.pos, 2, 1);
  assert.ok(flipped);
  assert.equal(flipped.doc.child(0).child(0).textContent, "乙");
  assert.equal(flipped.doc.child(0).child(1).textContent, "甲");
  assert.equal(flipped.doc.child(1).textContent, "丙");
});

test("往右拖到一栏旁边会再加一栏，对齐栏内则掉进这一栏", () => {
  const strong = pagesSchema.marks.strong.create();
  const para = (value: string, marks: ReturnType<typeof pagesSchema.marks.strong.create>[] = []) => (
    pagesSchema.node("paragraph", null, value ? [pagesSchema.text(value, marks)] : [])
  );
  const column = (...blocks: ReturnType<typeof para>[]) => pagesSchema.nodes.column.create(null, blocks);
  const laid = pagesSchema.nodes.column_list.create(null, [column(para("甲")), column(para("乙"))]);
  const doc = pagesSchema.node("doc", null, [laid, para("丙", [strong])]);
  const row = (text: string) => {
    const found = dragRows(doc).find((entry) => doc.nodeAt(entry.pos)?.textContent === text);
    assert.ok(found, text);
    return found;
  };
  const yi = row("乙");
  const bing = row("丙");
  assert.equal(yi.columnSplit, true);
  assert.equal(bing.columnSplit, false);
  const gap = dragRows(doc).findIndex((entry) => entry.pos === bing.pos);

  const added = previewDrop(doc, bing.pos, gap, yi.indent + 1);
  assert.ok(added);
  assert.equal(added.doc.childCount, 1);
  assert.equal(added.doc.child(0).childCount, 3);
  assert.deepEqual(
    [0, 1, 2].map((index) => added.doc.child(0).child(index).textContent),
    ["甲", "乙", "丙"],
  );
  assert.ok(added.doc.child(0).child(2).firstChild?.firstChild?.marks.some((mark) => mark.type === pagesSchema.marks.strong));
  assert.equal(columnDropAnchor(doc, bing.pos, gap, yi.indent + 1), yi.parentPos);

  const inside = previewDrop(doc, bing.pos, gap, yi.indent);
  assert.ok(inside);
  assert.equal(inside.doc.child(0).childCount, 2);
  assert.deepEqual(inside.doc.child(0).child(1).content.content.map((node) => node.textContent), ["乙", "丙"]);

  const jia = row("甲");
  const beforeYi = dragRows(doc).findIndex((entry) => entry.pos === yi.pos);
  const between = previewDrop(doc, bing.pos, beforeYi, jia.indent + 1);
  assert.ok(between);
  assert.deepEqual(
    [0, 1, 2].map((index) => between.doc.child(0).child(index).textContent),
    ["甲", "丙", "乙"],
  );
  const lifted = previewDrop(doc, yi.pos, gap, yi.indent + 1);
  assert.equal(lifted?.level, 0);
  assert.equal(lifted?.doc.child(0).childCount, 2);
  assert.equal(lifted?.doc.child(0).child(1).textContent, "");
  assert.equal(lifted?.doc.child(1).textContent, "乙");
  assert.equal(lifted?.doc.child(2).textContent, "丙");
  assert.equal(columnDropAnchor(doc, yi.pos, gap, yi.indent + 1), null);
});

test("空栏按退格会收掉这一栏，只剩两栏时分栏也拆开", () => {
  const para = (text: string) => pagesSchema.node("paragraph", null, text ? [pagesSchema.text(text)] : []);
  const column = (...blocks: ReturnType<typeof para>[]) => pagesSchema.nodes.column.create(null, blocks);
  const columns = (...cols: ReturnType<typeof column>[]) => pagesSchema.nodes.column_list.create(null, cols);
  const inEmpty = (doc: ReturnType<typeof pagesSchema.node>) => {
    let pos = -1;
    doc.descendants((node, position) => {
      if (pos < 0 && node.type.name === "paragraph" && node.content.size === 0) pos = position + 1;
    });
    assert.ok(pos > 0);
    return EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, pos) });
  };

  const three = pagesSchema.node("doc", null, [columns(column(para("甲")), column(para("")), column(para("丙")))]);
  const dropped = run(inEmpty(three), collapseEmptyColumn);
  assert.equal(dropped.ok, true);
  assert.equal(dropped.state.doc.child(0).type.name, "column_list");
  assert.deepEqual([0, 1].map((index) => dropped.state.doc.child(0).child(index).textContent), ["甲", "丙"]);
  assert.equal(dropped.state.selection.$from.parent.textContent, "甲");
  assert.equal(dropped.state.selection.$from.parentOffset, 1);

  const right = pagesSchema.node("doc", null, [para("上"), columns(column(para("甲")), column(para("")))]);
  const unwrapped = run(inEmpty(right), collapseEmptyColumn);
  assert.equal(unwrapped.ok, true);
  assert.deepEqual(unwrapped.state.doc.content.content.map((node) => [node.type.name, node.textContent]), [
    ["paragraph", "上"],
    ["paragraph", "甲"],
  ]);
  assert.equal(unwrapped.state.selection.$from.parent.textContent, "甲");
  assert.equal(unwrapped.state.selection.$from.parentOffset, 1);

  const left = pagesSchema.node("doc", null, [columns(column(para("")), column(para("乙")))]);
  const kept = run(inEmpty(left), collapseEmptyColumn);
  assert.equal(kept.ok, true);
  assert.equal(kept.state.doc.childCount, 1);
  assert.equal(kept.state.doc.child(0).textContent, "乙");
  assert.equal(kept.state.selection.$from.parentOffset, 0);

  const paired = pagesSchema.node("doc", null, [columns(column(para("甲"), para("")), column(para("乙")))]);
  assert.equal(run(inEmpty(paired), collapseEmptyColumn).ok, false);
  const busy = pagesSchema.node("doc", null, [columns(column(para("甲")), column(para("乙")))]);
  const inJia = EditorState.create({ schema: pagesSchema, doc: busy, selection: TextSelection.create(busy, 3) });
  assert.equal(inJia.selection.$from.parent.textContent, "甲");
  assert.equal(run(inJia, collapseEmptyColumn).ok, false);
});

test("块命令：复制插在原块之后，删除到最后一块退化成空段落", () => {
  const para = (text: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(text)]);
  const three = pagesState(pagesSchema.node("doc", null, [para("a"), para("b"), para("c")]));

  const dup = run(three, duplicateBlock(1));
  assert.equal(dup.ok, true);
  assert.deepEqual(dup.state.doc.content.content.map((node) => node.textContent), ["a", "b", "b", "c"]);
  assert.equal(dup.state.selection.$from.node(1).textContent, "b");

  const gone = run(three, deleteBlock(1));
  assert.equal(gone.ok, true);
  assert.deepEqual(gone.state.doc.content.content.map((node) => node.textContent), ["a", "c"]);

  const only = pagesState(pagesSchema.node("doc", null, [para("唯一一块")]));
  const emptied = run(only, deleteBlock(0));
  assert.equal(emptied.ok, true);
  assert.equal(emptied.state.doc.childCount, 1);
  assert.equal(emptied.state.doc.child(0).type.name, "paragraph");
  assert.equal(emptied.state.doc.child(0).textContent, "");

  assert.equal(run(three, deleteBlock(9)).ok, false);
  assert.equal(run(three, duplicateBlock(-1)).ok, false);
});

test("块命令：转换为落到文档上，不认的块型不动文档", () => {
  const list = pagesSchema.node("bullet_list", null, [
    pagesSchema.node("list_item", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("甲")])]),
    pagesSchema.node("list_item", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("乙")])]),
  ]);
  const state = pagesState(pagesSchema.node("doc", null, [pagesSchema.node("paragraph"), list]));

  const headings = run(state, turnBlockInto(1, "heading3"));
  assert.equal(headings.ok, true);
  assert.deepEqual(blockNames(headings.state), ["paragraph", "heading", "heading"]);
  assert.deepEqual(headings.state.doc.content.content.map((node) => node.textContent), ["", "甲", "乙"]);
  assert.ok(headings.state.selection.$from.node(1).type === pagesSchema.nodes.heading);

  const untouched = run(state, turnBlockInto(1, "table"));
  assert.equal(untouched.ok, false);
  assert.deepEqual(blockNames(untouched.state), ["paragraph", "bullet_list"]);
});

test("行首 Backspace 先脱一层：标题回段落、列表项提出来", () => {
  const heading = pagesSchema.node("heading", { level: 2 }, [pagesSchema.text("小标题")]);
  const before = pagesSchema.node("paragraph", null, [pagesSchema.text("上一块")]);
  const doc = pagesSchema.node("doc", null, [before, heading]);
  const atStart = pagesState(doc).apply(
    pagesState(doc).tr.setSelection(TextSelection.create(doc, 1 + before.nodeSize)),
  );
  assert.equal(atStart.selection.$from.parent.type.name, "heading");
  assert.equal(atStart.selection.$from.parentOffset, 0);

  const peeled = run(atStart, unwrapAtStart);
  assert.equal(peeled.ok, true);
  assert.deepEqual(blockNames(peeled.state), ["paragraph", "paragraph"]);
  assert.equal(peeled.state.doc.child(1).textContent, "小标题");

  // Second press has nothing left to peel, so the default Backspace can merge.
  assert.equal(run(peeled.state, unwrapAtStart).ok, false);

  const listDoc = pagesSchema.node("doc", null, [pagesSchema.node("bullet_list", null, [
    pagesSchema.node("list_item", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("一项")])]),
  ])]);
  const inItem = pagesState(listDoc).apply(pagesState(listDoc).tr.setSelection(TextSelection.create(listDoc, 3)));
  assert.equal(inItem.selection.$from.parentOffset, 0);
  const lifted = run(inItem, unwrapAtStart);
  assert.equal(lifted.ok, true);
  assert.deepEqual(blockNames(lifted.state), ["paragraph"]);
  assert.equal(lifted.state.doc.child(0).textContent, "一项");

  const middle = pagesState(doc).apply(
    pagesState(doc).tr.setSelection(TextSelection.create(doc, 1 + before.nodeSize + 2)),
  );
  assert.equal(run(middle, unwrapAtStart).ok, false);
});

test("Esc 把光标提成整块选中，再按不重复选", () => {
  const doc = pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("一段话")])]);
  const caret = pagesState(doc).apply(pagesState(doc).tr.setSelection(TextSelection.create(doc, 2)));
  const picked = run(caret, selectEnclosingBlock);
  assert.equal(picked.ok, true);
  assert.ok(picked.state.selection instanceof NodeSelection);
  assert.equal((picked.state.selection as NodeSelection).node.type.name, "paragraph");
  assert.equal(run(picked.state, selectEnclosingBlock).ok, false);
});

test("Esc 和 Mod-A 先选当前块，再选包着它的容器", () => {
  const text = (value: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(value)]);
  const callout = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "cyan" }, [text("甲"), text("乙")]),
  ]);
  const inCallout = pagesState(callout).apply(pagesState(callout).tr.setSelection(TextSelection.create(callout, 2)));
  const calloutLine = run(inCallout, selectEnclosingBlock);
  assert.equal((calloutLine.state.selection as NodeSelection).node.textContent, "甲");
  const calloutBox = run(calloutLine.state, selectEnclosingBlock);
  assert.equal((calloutBox.state.selection as NodeSelection).node.type.name, "callout");
  assert.equal((calloutBox.state.selection as NodeSelection).node.textContent, "甲乙");
  assert.equal(run(calloutBox.state, selectEnclosingBlock).ok, false);

  const widened = run(inCallout, selectBlockThenAll);
  assert.equal(widened.state.doc.textBetween(widened.state.selection.from, widened.state.selection.to), "甲");
  const boxed = run(widened.state, selectBlockThenAll);
  assert.equal((boxed.state.selection as NodeSelection).node.type.name, "callout");
  const page = run(boxed.state, selectBlockThenAll);
  assert.equal(page.state.selection.from, 0);
  assert.equal(page.state.selection.to, callout.content.size);

  const list = pagesSchema.node("doc", null, [pagesSchema.node("bullet_list", null, [
    pagesSchema.node("list_item", null, [text("甲")]),
    pagesSchema.node("list_item", null, [text("乙")]),
  ])]);
  const inItem = pagesState(list).apply(pagesState(list).tr.setSelection(TextSelection.create(list, 3)));
  const item = run(inItem, selectEnclosingBlock);
  assert.equal((item.state.selection as NodeSelection).node.type.name, "list_item");
  assert.equal((item.state.selection as NodeSelection).node.textContent, "甲");
  assert.equal(run(item.state, selectEnclosingBlock).ok, false);

  const toggle = pagesSchema.node("doc", null, [pagesSchema.node("toggle", { open: true }, [
    text("标题"),
    text("里面"),
  ])]);
  const inSummary = pagesState(toggle).apply(pagesState(toggle).tr.setSelection(TextSelection.create(toggle, 2)));
  const summary = run(inSummary, selectEnclosingBlock);
  assert.equal((summary.state.selection as NodeSelection).node.type.name, "toggle");
  const inBody = pagesState(toggle).apply(pagesState(toggle).tr.setSelection(TextSelection.create(toggle, 6)));
  const body = run(inBody, selectEnclosingBlock);
  assert.equal((body.state.selection as NodeSelection).node.textContent, "里面");
  assert.equal((run(body.state, selectEnclosingBlock).state.selection as NodeSelection).node.type.name, "toggle");
});

test("选中整块后打字换成这一段，退格删掉这一块", () => {
  const heading = pagesSchema.node("heading", { level: 1 }, [
    pagesSchema.text("标题", [pagesSchema.marks.strong.create()]),
  ]);
  const rest = pagesSchema.node("paragraph", null, [pagesSchema.text("乙")]);
  const doc = pagesSchema.node("doc", null, [heading, rest]);
  const selected = EditorState.create({ schema: pagesSchema, doc, selection: NodeSelection.create(doc, 0) });
  const typed = selected.apply(replaceSelectedBlock(selected, "甲")!);
  assert.equal(typed.doc.child(0).type.name, "paragraph");
  assert.equal(typed.doc.child(0).textContent, "甲");
  assert.equal(typed.doc.child(0).firstChild?.marks.length, 0);
  assert.equal(typed.doc.child(1).textContent, "乙");
  assert.equal(typed.selection.$from.parentOffset, 1);

  const caret = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, 2) });
  assert.ok(replaceSelectedBlock(caret, "甲") === null);
  assert.ok(deleteSelectedBlock(caret) === null);

  const only = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [heading]),
    selection: NodeSelection.create(pagesSchema.node("doc", null, [heading]), 0),
  });
  const blank = only.apply(deleteSelectedBlock(only)!);
  assert.equal(blank.doc.childCount, 1);
  assert.equal(blank.doc.child(0).type.name, "paragraph");
  assert.equal(blank.doc.child(0).textContent, "");

  const secondAt = doc.child(0).nodeSize;
  const onSecond = EditorState.create({ schema: pagesSchema, doc, selection: NodeSelection.create(doc, secondAt) });
  const removed = onSecond.apply(deleteSelectedBlock(onSecond)!);
  assert.equal(removed.doc.childCount, 1);
  assert.equal(removed.doc.child(0).textContent, "标题");
  assert.equal(removed.selection.$from.parent.textContent, "标题");

  const image = pagesSchema.node("image", { src: "https://cdn.example/a.png", alt: "图" });
  const withImage = pagesSchema.node("doc", null, [image]);
  const onImage = EditorState.create({ schema: pagesSchema, doc: withImage, selection: NodeSelection.create(withImage, 0) });
  const replaced = onImage.apply(replaceSelectedBlock(onImage, "图")!);
  assert.equal(replaced.doc.child(0).type.name, "paragraph");
  assert.equal(replaced.doc.child(0).textContent, "图");
});

test("多块选中后打字收成一段，旁边的块不动", () => {
  const strong = pagesSchema.marks.strong.create();
  const doc = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("甲", [strong])]),
    pagesSchema.node("paragraph", null, [pagesSchema.text("乙")]),
    pagesSchema.node("paragraph", null, [pagesSchema.text("丙")]),
    pagesSchema.node("paragraph", null, [pagesSchema.text("丁")]),
  ]);
  const at = (text: string) => {
    const found = dragRows(doc).find((entry) => doc.nodeAt(entry.pos)?.textContent === text);
    assert.ok(found, text);
    return found.pos;
  };
  const state = EditorState.create({ schema: pagesSchema, doc });
  const typed = state.apply(replaceSpan(state, at("甲"), at("丙"), "戊")!);
  assert.deepEqual(typed.doc.content.content.map((node) => node.textContent), ["戊", "丁"]);
  assert.equal(typed.doc.child(0).firstChild?.marks.length, 0);
  assert.equal(typed.selection.$from.parentOffset, 1);
  const reversed = state.apply(replaceSpan(state, at("丙"), at("甲"), "戊")!);
  assert.deepEqual(reversed.doc.content.content.map((node) => node.textContent), ["戊", "丁"]);
  assert.ok(replaceSpan(state, at("乙"), at("乙"), "戊") === null);
});

test("选中整块后方向键换块，回车在下面开一段", () => {
  const para = (text: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(text)]);
  const doc = pagesSchema.node("doc", null, [para("甲"), para("乙"), para("丙")]);
  const onSecond = EditorState.create({ schema: pagesSchema, doc, selection: NodeSelection.create(doc, doc.child(0).nodeSize) });
  const down = onSecond.apply(moveSelectedBlock(onSecond, 1)!);
  assert.equal((down.selection as NodeSelection).node.textContent, "丙");
  const up = onSecond.apply(moveSelectedBlock(onSecond, -1)!);
  assert.equal((up.selection as NodeSelection).node.textContent, "甲");
  const onFirst = EditorState.create({ schema: pagesSchema, doc, selection: NodeSelection.create(doc, 0) });
  const stayed = onFirst.apply(moveSelectedBlock(onFirst, -1)!);
  assert.equal((stayed.selection as NodeSelection).node.textContent, "甲");
  assert.equal(stayed.doc.textContent, "甲乙丙");

  const into = onSecond.apply(collapseSelectedBlock(onSecond, "start")!);
  assert.equal(into.selection.$from.parent.textContent, "乙");
  assert.equal(into.selection.$from.parentOffset, 0);
  const out = onSecond.apply(collapseSelectedBlock(onSecond, "end")!);
  assert.equal(out.selection.$from.parentOffset, 1);

  const opened = onSecond.apply(insertAfterSelectedBlock(onSecond)!);
  assert.equal(opened.doc.childCount, 4);
  assert.equal(opened.doc.child(1).textContent, "乙");
  assert.equal(opened.doc.child(2).textContent, "");
  assert.equal(opened.doc.child(3).textContent, "丙");
  assert.equal(opened.selection.$from.parent.textContent, "");

  const caret = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, 2) });
  assert.ok(moveSelectedBlock(caret, 1) === null);
  assert.ok(collapseSelectedBlock(caret, "start") === null);
  assert.ok(insertAfterSelectedBlock(caret) === null);

  const list = pagesSchema.node("bullet_list", null, [
    pagesSchema.node("list_item", null, [para("甲")]),
  ]);
  const listed = pagesSchema.node("doc", null, [list]);
  const onList = EditorState.create({ schema: pagesSchema, doc: listed, selection: NodeSelection.create(listed, 0) });
  const listStart = onList.apply(collapseSelectedBlock(onList, "start")!);
  assert.equal(listStart.selection.$from.parent.textContent, "甲");
  assert.equal(listStart.selection.$from.parentOffset, 0);

  const image = pagesSchema.node("image", { src: "https://cdn.example/a.png", alt: "图" });
  const around = pagesSchema.node("doc", null, [para("甲"), image, para("乙")]);
  const imageAt = around.child(0).nodeSize;
  const onImage = EditorState.create({ schema: pagesSchema, doc: around, selection: NodeSelection.create(around, imageAt) });
  const before = onImage.apply(collapseSelectedBlock(onImage, "start")!);
  assert.equal(before.selection.$from.parent.textContent, "甲");
  assert.equal(before.selection.$from.parentOffset, 1);
  const after = onImage.apply(collapseSelectedBlock(onImage, "end")!);
  assert.equal(after.selection.$from.parent.textContent, "乙");
  assert.equal(after.selection.$from.parentOffset, 0);
});

test("选中几块再按回车，空段落开在最后一块下面", () => {
  const para = (text: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(text)]);
  const doc = pagesSchema.node("doc", null, [para("甲"), para("乙"), para("丙")]);
  const first = doc.child(0).nodeSize;
  const state = EditorState.create({ schema: pagesSchema, doc });
  const opened = state.apply(insertAfterSpan(state, 0, first)!);
  assert.equal(opened.doc.childCount, 4);
  assert.deepEqual(opened.doc.content.content.map((node) => node.textContent), ["甲", "乙", "", "丙"]);
  assert.equal(opened.selection.$from.parent.textContent, "");
  assert.ok(insertAfterSpan(state, 0, 0) === null);

  const callout = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "cyan" }, [para("甲"), para("乙")]),
    para("丙"),
  ]);
  let paraA = -1;
  let paraB = -1;
  callout.descendants((node, pos) => {
    if (node.type.name === "paragraph" && node.textContent === "甲") paraA = pos;
    if (node.type.name === "paragraph" && node.textContent === "乙") paraB = pos;
  });
  const inside = EditorState.create({ schema: pagesSchema, doc: callout });
  const nested = inside.apply(insertAfterSpan(inside, paraA, paraB)!);
  assert.equal(nested.doc.child(0).type.name, "callout");
  assert.equal(nested.doc.child(0).attrs.tone, "cyan");
  assert.equal(nested.doc.child(0).childCount, 3);
  assert.equal(nested.doc.child(0).child(2).textContent, "");
  assert.equal(nested.doc.child(1).textContent, "丙");

  const editor = readFileSync(new URL("../plugins/native/pages/src/editor-keyboard.ts", import.meta.url), "utf8");
  const enter = editor.indexOf("Enter: chainCommands(");
  const selected = editor.indexOf("insertAfterSelectedBlock(state)", enter);
  assert.ok(editor.indexOf("insertAfterSpan(state, group.anchor, group.head)", enter) > enter);
  assert.ok(selected > editor.indexOf("insertAfterSpan(state, group.anchor, group.head)", enter));
});

test("选中几块再按 Shift 回车，在最后一块末尾换行", () => {
  const para = (text: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(text)]);
  const doc = pagesSchema.node("doc", null, [para("甲"), para("乙"), para("丙")]);
  const first = doc.child(0).nodeSize;
  const state = EditorState.create({ schema: pagesSchema, doc });
  const broken = state.apply(hardBreakAtSpanEnd(state, 0, first)!);
  assert.equal(broken.doc.childCount, 3);
  assert.equal(broken.doc.child(0).textContent, "甲");
  assert.equal(broken.doc.child(1).textContent, "乙");
  assert.equal(broken.doc.child(1).lastChild?.type.name, "hard_break");
  assert.equal(broken.doc.child(2).textContent, "丙");
  assert.equal(broken.selection.$from.parent.textContent, "乙");
  assert.ok(hardBreakAtSpanEnd(state, 0, 0) === null);

  const code = pagesSchema.node("code_block", { language: "typescript" }, [pagesSchema.text("甲")]);
  const coded = pagesSchema.node("doc", null, [para("上"), code]);
  const codeState = EditorState.create({ schema: pagesSchema, doc: coded });
  const withLine = codeState.apply(hardBreakAtSpanEnd(codeState, 0, coded.child(0).nodeSize)!);
  assert.equal(withLine.doc.child(1).type.name, "code_block");
  assert.equal(withLine.doc.child(1).textContent, "甲\n");
  assert.equal(withLine.doc.child(1).attrs.language, "typescript");

  const editor = readFileSync(new URL("../plugins/native/pages/src/editor-keyboard.ts", import.meta.url), "utf8");
  assert.match(editor, /hardBreakAtSpanEnd\(state, group\.anchor, group\.head\)/);
  assert.ok(editor.indexOf("return insertHardBreak(state, dispatch)") > editor.indexOf("hardBreakAtSpanEnd(state, group.anchor, group.head)"));
});

test("选中几块再粘贴，换成贴进来的块", () => {
  const para = (text: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(text)]);
  const doc = pagesSchema.node("doc", null, [para("甲"), para("乙"), para("丙")]);
  const first = doc.child(0).nodeSize;
  const state = EditorState.create({ schema: pagesSchema, doc });
  const heading = pagesSchema.node("heading", { level: 2 }, [pagesSchema.text("标题")]);
  const replaced = state.apply(replaceSpanWithNodes(state, 0, first, [heading, para("正文")])!);
  assert.equal(replaced.doc.child(0).type.name, "heading");
  assert.equal(replaced.doc.child(0).attrs.level, 2);
  assert.equal(replaced.doc.child(0).textContent, "标题");
  assert.equal(replaced.doc.child(1).textContent, "正文");
  assert.equal(replaced.doc.child(2).textContent, "丙");
  assert.ok(replaceSpanWithNodes(state, 0, 0, [para("甲")]) === null);

  const callout = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "cyan" }, [para("甲")]),
    para("乙"),
  ]);
  let inside = -1;
  let outside = -1;
  callout.descendants((node, pos) => {
    if (node.type.name === "paragraph" && node.textContent === "甲") inside = pos;
    if (node.type.name === "paragraph" && node.textContent === "乙") outside = pos;
  });
  assert.ok(replaceSpanWithNodes(EditorState.create({ schema: pagesSchema, doc: callout }), inside, outside, [para("丁")]) === null);

  const structured = nodesForSpanPaste("# 标题\n正文", false);
  assert.equal(structured?.[0].type.name, "heading");
  assert.equal(structured?.[0].textContent, "标题");
  assert.equal(structured?.[1].textContent, "正文");
  const literal = nodesForSpanPaste("# 标题", true);
  assert.equal(literal?.[0].type.name, "paragraph");
  assert.equal(literal?.[0].textContent, "# 标题");
  assert.equal(nodesForSpanPaste("", false), null);

  // W5-10-PGP-01: paste order belongs to the shared clipboard implementation.
  const editor = readFileSync(new URL("../plugins/native/pages/src/editor-paste.ts", import.meta.url), "utf8");
  const paste = editor.indexOf("handlePaste(current: EditorView, event: ClipboardEvent)");
  assert.ok(paste >= 0);
  const markdown = editor.indexOf("pasteMarkdown(current.state, text)", paste);
  assert.ok(editor.indexOf("replaceSpanWithNodes(current.state, group.anchor, group.head, nodes)", paste) > paste);
  assert.ok(markdown > editor.indexOf("replaceSpanWithNodes(current.state, group.anchor, group.head, nodes)", paste));
});

test("网页粘贴留下加粗和链接，脚本和危险地址丢掉", () => {
  assert.equal(markdownLooksStructured("## 标题"), true);
  assert.equal(markdownLooksStructured("普通的一句话"), false);
  const leaf = (tag: string, children: Array<{ tag: string; href?: string; children: Array<string | { tag: string; children: string[] }> } | string>, href?: string) => ({ tag, href, children });
  const blocks = blocksFromPaste([
    leaf("h2", ["标题"]),
    leaf("p", ["甲", { tag: "strong", children: [{ tag: "em", children: ["乙"] }] }, "丙"]),
    leaf("p", [{ tag: "a", href: "https://molis.ai/docs", children: ["文档"] }, { tag: "a", href: "javascript:alert(1)", children: ["点"] }]),
    leaf("ul", [{ tag: "li", children: ["一行"] }]),
    { tag: "script", children: ["alert(1)"] },
  ])!;
  assert.equal(blocks.length, 4);
  assert.equal(blocks[0].type.name, "heading");
  assert.equal(blocks[0].attrs.level, 2);
  assert.equal(blocks[1].textContent, "甲乙丙");
  const marked = blocks[1].child(1);
  assert.equal(marked.text, "乙");
  assert.ok(marked.marks.some((mark) => mark.type.name === "strong"));
  assert.ok(marked.marks.some((mark) => mark.type.name === "em"));
  assert.equal(blocks[2].textContent, "文档点");
  assert.equal(blocks[2].child(0).marks[0]?.attrs.href, "https://molis.ai/docs");
  assert.equal(blocks[2].child(1).marks.length, 0);
  assert.equal(blocks[3].type.name, "bullet_list");
  assert.equal(blocks[3].textContent, "一行");
  assert.ok(blocksFromPaste([{ tag: "script", children: ["alert(1)"] }]) === null);

  const table = blocksFromPaste([{
    tag: "table",
    children: [{
      tag: "tr",
      children: [{ tag: "th", children: ["甲"] }, { tag: "th", children: ["乙"] }],
    }, {
      tag: "tr",
      children: [{ tag: "td", children: ["1"] }, { tag: "td", children: ["2"] }],
    }],
  }])!;
  assert.equal(table[0].type.name, "table");
  assert.equal(table[0].child(0).child(0).type.name, "table_header");
  assert.equal(table[0].textContent, "甲乙12");

  const empty = EditorState.create({
    schema: pagesSchema,
    doc: pagesSchema.node("doc", null, [pagesSchema.node("paragraph")]),
  });
  const placed = empty.apply(pasteHtml(empty, [leaf("p", [{ tag: "strong", children: ["甲"] }])])!);
  assert.equal(placed.doc.child(0).textContent, "甲");
  assert.equal(placed.doc.child(0).firstChild?.marks[0]?.type.name, "strong");

  const sentence = pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("甲乙")])]);
  const selected = EditorState.create({ schema: pagesSchema, doc: sentence, selection: TextSelection.create(sentence, 2, 3) });
  const swapped = selected.apply(pasteHtml(selected, [leaf("p", [{ tag: "strong", children: ["丙"] }])])!);
  assert.equal(swapped.doc.textContent, "甲丙");
  assert.equal(swapped.doc.child(0).child(1).marks[0]?.type.name, "strong");

  const code = pagesSchema.node("doc", null, [pagesSchema.node("code_block", null, [pagesSchema.text("x")])]);
  const inCode = EditorState.create({ schema: pagesSchema, doc: code, selection: TextSelection.create(code, 1) });
  assert.ok(pasteHtml(inCode, [leaf("p", ["甲"])]) === null);
});

test("链接命令：加链、改链、移除，脏地址等于移除", () => {
  const doc = pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("看这里")])]);
  const state = pagesState(doc);

  const added = run(state, setLink(1, 4, "molis.ai"));
  assert.equal(added.ok, true);
  assert.deepEqual(
    added.state.doc.child(0).firstChild?.marks.map((mark) => [mark.type.name, mark.attrs.href]),
    [["link", "https://molis.ai/"]],
  );

  const inLink = added.state.apply(added.state.tr.setSelection(TextSelection.create(added.state.doc, 2)));
  assert.deepEqual(linkAt(inLink.doc, inLink.selection), { from: 1, to: 4, href: "https://molis.ai/" });

  const changed = run(added.state, setLink(1, 4, "https://molis.ai/docs"));
  assert.equal(changed.state.doc.child(0).firstChild?.marks[0].attrs.href, "https://molis.ai/docs");

  const removed = run(added.state, setLink(1, 4, ""));
  assert.equal(removed.state.doc.child(0).firstChild?.marks.length, 0);

  const rejected = run(added.state, setLink(1, 4, "javascript:alert(1)"));
  assert.equal(rejected.state.doc.child(0).firstChild?.marks.length, 0);

  const plain = state.apply(state.tr.setSelection(TextSelection.create(doc, 2)));
  assert.equal(linkAt(plain.doc, plain.selection), null);
  assert.deepEqual(
    linkAt(state.doc, TextSelection.create(doc, 1, 3)),
    { from: 1, to: 3, href: "" },
  );
  assert.equal(run(state, setLink(2, 2, "https://molis.ai")).ok, false);
});

test("普通点击留在链接里，按住 Command 或 Control 才打开", () => {
  const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
  assert.equal(linkClickOpens(click), false);
  assert.equal(linkClickOpens({ ...click, metaKey: true }), true);
  assert.equal(linkClickOpens({ ...click, ctrlKey: true }), true);
  assert.equal(linkClickOpens({ ...click, metaKey: true, shiftKey: true }), false);
  assert.equal(linkClickOpens({ ...click, metaKey: true, altKey: true }), false);
  assert.equal(linkClickOpens({ ...click, metaKey: true, button: 1 }), false);

  const link = pagesSchema.marks.link.create({ href: "https://www.molis.ai/docs" });
  const doc = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("文档", [link])]),
  ]);
  const inside = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, 2) });
  assert.deepEqual(linkAt(inside.doc, inside.selection), { from: 1, to: 3, href: "https://www.molis.ai/docs" });
  assert.equal(bookmarkLabel("https://www.molis.ai/docs"), "molis.ai");
});

test("评论盖在选区上，光标停在里面能读到全文，留空就去掉", () => {
  const doc = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("核对文档")]),
  ]);
  const state = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, 1, 3) });
  assert.equal(state.selection.$from.parent.textBetween(0, 2), "核对");
  const noted = state.apply(state.tr);
  const saved = run(noted, setComment(1, 3, "  明天再看  ", "c1"));
  assert.equal(saved.ok, true);
  assert.equal(saved.state.doc.textContent, "核对文档");
  const mark = saved.state.doc.child(0).firstChild?.marks.find((item) => item.type === pagesSchema.marks.comment);
  assert.equal(mark?.attrs.text, "明天再看");
  assert.equal(mark?.attrs.id, "c1");
  const inside = EditorState.create({
    schema: pagesSchema,
    doc: saved.state.doc,
    selection: TextSelection.create(saved.state.doc, 2),
  });
  assert.deepEqual(commentAt(inside.doc, inside.selection), { from: 1, to: 3, text: "明天再看", id: "c1" });
  const cleared = run(inside, setComment(1, 3, "   "));
  assert.equal(cleared.ok, true);
  assert.equal(cleared.state.doc.textContent, "核对文档");
  assert.equal(cleared.state.doc.child(0).firstChild?.marks.some((item) => item.type === pagesSchema.marks.comment), false);
  assert.equal(commentAt(cleared.state.doc, TextSelection.create(cleared.state.doc, 2)), null);
  assert.equal(run(state, setComment(2, 2, "无")).ok, false);
});

test("清除格式去掉选区上的行内样式，旁边的字不动", () => {
  const strong = pagesSchema.marks.strong.create();
  const link = pagesSchema.marks.link.create({ href: "https://molis.ai" });
  const ink = pagesSchema.marks.font_color.create({ tone: "red" });
  const doc = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [
      pagesSchema.text("甲", [strong, link, ink]),
      pagesSchema.text("乙", [strong]),
    ]),
  ]);
  const state = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, 1, 2) });
  const cleared = run(state, clearInlineMarks);
  assert.equal(cleared.ok, true);
  assert.equal(cleared.state.doc.textContent, "甲乙");
  assert.equal(cleared.state.doc.child(0).child(0)?.marks.length, 0);
  assert.ok(cleared.state.doc.child(0).child(1)?.marks.some((mark) => mark.type === pagesSchema.marks.strong));
  const plainDoc = pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("丙")])]);
  const plain = EditorState.create({ schema: pagesSchema, doc: plainDoc, selection: TextSelection.create(plainDoc, 1, 2) });
  assert.ok(clearInlineMarks(plain, undefined) === false);

  const caret = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, 1) });
  const stored = caret.apply(caret.tr.addStoredMark(strong));
  const next = run(stored, clearInlineMarks);
  assert.equal(next.ok, true);
  assert.equal(next.state.storedMarks?.some((mark) => mark.type === pagesSchema.marks.strong) ?? false, false);
});

test("链接只收可导航地址，脚本伪协议被丢掉", () => {
  assert.equal(safePagesHref("https://molis.ai/a?b=1#c"), "https://molis.ai/a?b=1#c");
  assert.equal(safePagesHref("  molis.ai/docs "), "https://molis.ai/docs");
  assert.equal(safePagesHref("mailto:a@b.com"), "mailto:a@b.com");
  assert.equal(safePagesHref("/projects/p1"), "/projects/p1");
  assert.equal(safePagesHref("/projects/p1/?openPlugin=pages"), "/projects/p1/?openPlugin=pages");
  assert.equal(safePagesHref("#section-1"), "#section-1");
  // F-pm3-16: protocol-relative, backslash-relative, whitespace, and control characters must be rejected.
  assert.equal(safePagesHref("//evil.example/x"), "");
  assert.equal(safePagesHref("/\\evil.example"), "");
  assert.equal(safePagesHref("/a\nb"), "");
  assert.equal(safePagesHref("/a\n"), "");
  assert.equal(safePagesHref("/a\u0000b"), "");
  assert.equal(safePagesHref("/a b"), "");
  assert.equal(safePagesHref("#sec\nb"), "");
  assert.equal(safePagesHref("#sec\u0000b"), "");
  assert.equal(safePagesHref("#sec bad"), "");
  assert.equal(safePagesHref("https://molis.ai/\nb"), "");
  assert.equal(safePagesHref("java\tscript:alert(1)"), "");
  assert.equal(safePagesHref("javascript:alert(1)"), "");
  assert.equal(safePagesHref("JaVaScRiPt:alert(1)"), "");
  assert.equal(safePagesHref("data:text/html,<script>"), "");
  assert.equal(safePagesHref("随便写点字"), "");
  assert.equal(safePagesHref(""), "");

  const mark = pagesSchema.marks.link.create({ href: "javascript:alert(1)" });
  assert.equal((pagesSchema.marks.link.spec.toDOM?.(mark, false) as [string, ...unknown[]])[0], "span");
  const safe = pagesSchema.marks.link.create({ href: "https://molis.ai" });
  const dom = pagesSchema.marks.link.spec.toDOM?.(safe, false) as [string, Record<string, string>];
  assert.equal(dom[0], "a");
  assert.equal(dom[1].href, "https://molis.ai/");
  assert.equal(dom[1].rel, "noreferrer noopener");
});

test("F-pm3-15: heading level is clamped safely in toDOM/to-markdown and malformed levels are rejected by parsePagesBody", () => {
  assert.equal(safePagesHeadingLevel(1), 1);
  assert.equal(safePagesHeadingLevel(2), 2);
  assert.equal(safePagesHeadingLevel(3), 3);
  assert.equal(safePagesHeadingLevel(0), 1);
  assert.equal(safePagesHeadingLevel(4), 3);
  assert.equal(safePagesHeadingLevel(1e9), 3);
  assert.equal(safePagesHeadingLevel("1 bad"), 1);
  assert.equal(safePagesHeadingLevel("r"), 1);
  assert.equal(safePagesHeadingLevel("tml"), 1);

  for (const level of ["1 bad", "r", "tml", 1e9, 0, -2, 1.5, null]) {
    const node = pagesSchema.node("heading", { level }, [pagesSchema.text("Heading")]);
    const dom = pagesSchema.nodes.heading.spec.toDOM?.(node) as [string, Record<string, string>, number];
    assert.ok(dom[0] === "h1" || dom[0] === "h2" || dom[0] === "h3");
    const markdown = nodesToMarkdown([node]);
    assert.match(markdown, /^#{1,3} Heading$/u);
    assert.throws(
      () => parsePagesBody({ type: "doc", content: [{ type: "heading", attrs: { level }, content: [{ type: "text", text: "Heading" }] }] }),
      { code: "pages.invalid" },
    );
  }
  assert.doesNotThrow(() => parsePagesBody({ type: "doc", content: [{ type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Ok" }] }] }));
  assert.doesNotThrow(() => parsePagesBody({ type: "doc", content: [{ type: "heading", content: [{ type: "text", text: "Default" }] }] }));
});

test("Tab 嵌套对待办列表同样生效，Shift-Tab 能原路退回", () => {
  const item = (type: "list_item" | "task_item", text: string) =>
    pagesSchema.node(type, type === "task_item" ? { checked: true } : null, [
      pagesSchema.node("paragraph", null, [pagesSchema.text(text)]),
    ]);
  const depths = (state: EditorState) => {
    const found: Array<[string, number]> = [];
    state.doc.descendants((node, _pos, _parent) => {
      if (node.type.name === "list_item" || node.type.name === "task_item") found.push([node.textContent, 0]);
    });
    return found.map(([text]) => text);
  };
  const nestedUnder = (state: EditorState, listType: string) => {
    let count = 0;
    state.doc.descendants((node) => { if (node.type.name === listType) count += 1; });
    return count;
  };

  for (const [listType, itemType] of [["task_list", "task_item"], ["bullet_list", "list_item"]] as const) {
    const doc = pagesSchema.node("doc", null, [
      pagesSchema.node(listType, null, [item(itemType, "一"), item(itemType, "二")]),
    ]);
    const state = pagesState(doc);
    // Caret inside the second item, the only place Tab may nest from.
    const inSecond = state.apply(state.tr.setSelection(TextSelection.create(doc, doc.content.size - 3)));
    assert.equal(inSecond.selection.$from.parent.textContent, "二", listType);

    const nested = run(inSecond, indentListItem);
    assert.equal(nested.ok, true, listType + " 应能嵌套");
    assert.equal(nestedUnder(nested.state, listType), 2, listType + " 嵌套后应有内层列表");
    assert.deepEqual(depths(nested.state), ["一二", "二"], listType);
    if (itemType === "task_item") {
      let checked: unknown;
      nested.state.doc.descendants((node) => {
        if (node.type.name === "task_item" && node.textContent === "二") checked = node.attrs.checked;
      });
      assert.equal(checked, true, "嵌套不该丢掉勾选状态");
    }

    const back = run(nested.state, outdentListItem);
    assert.equal(back.ok, true, listType + " 应能退回");
    assert.equal(nestedUnder(back.state, listType), 1, listType + " 退回后内层列表应消失");
    assert.deepEqual(back.state.doc.toJSON(), doc.toJSON(), listType + " 退回应回到原结构");
  }

  const plain = pagesState(pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("普通段落")]),
  ]));
  assert.equal(run(plain, indentListItem).ok, false, "段落不该被 Tab 缩进");
});

test("Tab 把这一块收进上一块，Shift+Tab 再提出来", () => {
  const para = (text: string, strong = false) => pagesSchema.node("paragraph", null, [
    pagesSchema.text(text, strong ? [pagesSchema.marks.strong.create()] : []),
  ]);
  const caretIn = (doc: PmNode, text: string) => {
    let at = 1;
    doc.descendants((node, pos) => {
      if (node.isText && node.text === text) at = pos;
    });
    return EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, at) });
  };
  const start = caretIn(pagesSchema.node("doc", null, [para("甲"), para("乙", true)]), "乙");
  const nested = indentUnderPrevious(start);
  assert.ok(nested);
  const toggle = nested!.doc.child(0);
  assert.equal(toggle.type.name, "toggle");
  assert.equal(toggle.attrs.open, true);
  assert.equal(toggle.child(0).textContent, "甲");
  assert.equal(toggle.child(1).textContent, "乙");
  assert.equal(toggle.child(1).firstChild?.marks[0]?.type.name, "strong");
  assert.equal(nested!.selection.$from.parent.textContent, "乙");

  const lifted = outdentFromContainer(start.apply(nested!));
  assert.ok(lifted);
  assert.equal(lifted!.doc.childCount, 2);
  assert.equal(lifted!.doc.child(0).type.name, "toggle");
  assert.equal(lifted!.doc.child(0).textContent, "甲");
  assert.equal(lifted!.doc.child(1).textContent, "乙");
  assert.equal(lifted!.doc.child(1).firstChild?.marks[0]?.type.name, "strong");
  const titled = EditorState.create({
    schema: pagesSchema,
    doc: lifted!.doc,
    selection: TextSelection.create(lifted!.doc, 2),
  });
  const plain = outdentFromContainer(titled);
  assert.ok(plain);
  assert.deepEqual(plain!.doc.content.content.map((node) => node.type.name), ["paragraph", "paragraph"]);
  assert.deepEqual(plain!.doc.content.content.map((node) => node.textContent), ["甲", "乙"]);

  const closed = pagesSchema.node("doc", null, [
    pagesSchema.node("toggle", { open: false }, [para("甲")]),
    para("乙"),
  ]);
  const opened = indentUnderPrevious(caretIn(closed, "乙"));
  assert.ok(opened);
  assert.equal(opened!.doc.child(0).attrs.open, true);
  assert.deepEqual(opened!.doc.child(0).content.content.map((node) => node.textContent), ["甲", "乙"]);

  const callout = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "orange", icon: "star" }, [para("甲")]),
    para("乙"),
  ]);
  const into = indentUnderPrevious(caretIn(callout, "乙"));
  assert.ok(into);
  assert.equal(into!.doc.child(0).type.name, "callout");
  assert.equal(into!.doc.child(0).attrs.tone, "orange");
  assert.equal(into!.doc.child(0).attrs.icon, "star");
  assert.deepEqual(into!.doc.child(0).content.content.map((node) => node.textContent), ["甲", "乙"]);

  const inside = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "orange", icon: "star" }, [para("甲"), para("乙")]),
  ]);
  const deeper = indentUnderPrevious(caretIn(inside, "乙"));
  assert.ok(deeper);
  assert.equal(deeper!.doc.child(0).attrs.tone, "orange");
  assert.equal(deeper!.doc.child(0).child(0).type.name, "toggle");
  assert.equal(deeper!.doc.child(0).child(0).child(1).textContent, "乙");

  const three = pagesSchema.node("doc", null, [para("甲"), para("乙"), para("丙")]);
  const second = three.child(0).nodeSize;
  const third = second + three.child(1).nodeSize;
  const group = indentUnderPrevious(caretIn(three, "甲"), second, third);
  assert.ok(group);
  assert.equal(group!.doc.child(0).type.name, "toggle");
  assert.deepEqual(group!.doc.child(0).content.content.map((node) => node.textContent), ["甲", "乙", "丙"]);

  assert.equal(indentUnderPrevious(caretIn(pagesSchema.node("doc", null, [para("甲")]), "甲")), null);
  const heading = pagesSchema.node("doc", null, [
    pagesSchema.node("heading", { level: 1 }, [pagesSchema.text("甲")]),
    para("乙"),
  ]);
  assert.equal(indentUnderPrevious(caretIn(heading, "乙")), null);
  const titleKept = pagesSchema.node("doc", null, [
    pagesSchema.node("toggle", { open: true }, [para("甲"), para("乙")]),
  ]);
  assert.equal(outdentFromContainer(caretIn(titleKept, "甲")), null);

  const only = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "orange", icon: "star" }, [para("乙")]),
  ]);
  const unwrapped = outdentFromContainer(caretIn(only, "乙"));
  assert.ok(unwrapped);
  assert.equal(unwrapped!.doc.child(0).type.name, "paragraph");
  assert.equal(unwrapped!.doc.child(0).textContent, "乙");
});

test("选中相邻几条再按 Tab，会一起嵌到上一条下面", () => {
  const item = (text: string, checked = false) => pagesSchema.node("task_item", { checked }, [
    pagesSchema.node("paragraph", null, [pagesSchema.text(text)]),
  ]);
  const doc = pagesSchema.node("doc", null, [
    pagesSchema.node("task_list", null, [item("甲", true), item("乙", false), item("丙", true)]),
  ]);
  let yi = -1;
  let bingEnd = -1;
  doc.descendants((node, pos) => {
    if (node.isText && node.text === "乙") yi = pos;
    if (node.isText && node.text === "丙") bingEnd = pos + node.nodeSize;
  });
  const selected = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, yi, bingEnd) });
  const nested = run(selected, indentListItem);
  assert.equal(nested.ok, true);
  const root = nested.state.doc.child(0);
  assert.equal(root.childCount, 1);
  assert.equal(root.child(0).child(0).textContent, "甲");
  assert.equal(root.child(0).child(1).type.name, "task_list");
  assert.equal(root.child(0).child(1).textContent, "乙丙");
  assert.equal(root.child(0).child(1).child(0).attrs.checked, false);
  assert.equal(root.child(0).child(1).child(1).attrs.checked, true);

  let nestedYi = -1;
  let nestedBing = -1;
  nested.state.doc.descendants((node, pos) => {
    if (node.isText && node.text === "乙") nestedYi = pos;
    if (node.isText && node.text === "丙") nestedBing = pos + node.nodeSize;
  });
  const inside = EditorState.create({
    schema: pagesSchema,
    doc: nested.state.doc,
    selection: TextSelection.create(nested.state.doc, nestedYi, nestedBing),
  });
  const lifted = run(inside, outdentListItem);
  assert.equal(lifted.ok, true);
  assert.equal(lifted.state.doc.child(0).childCount, 3);
  assert.deepEqual(
    [0, 1, 2].map((index) => lifted.state.doc.child(0).child(index).textContent),
    ["甲", "乙", "丙"],
  );
  assert.equal(lifted.state.doc.child(0).child(2).attrs.checked, true);

  let jia = -1;
  doc.descendants((node, pos) => {
    if (node.isText && node.text === "甲") jia = pos;
  });
  const head = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, jia, yi + 1) });
  const stayed = run(head, indentListItem);
  assert.equal(stayed.ok, true);
  assert.equal(stayed.state.doc.child(0).childCount, 3);
  assert.equal(stayed.state.doc.textContent, "甲乙丙");
});

test("选中连续几段再设标题或列表，会一起变", () => {
  const strong = pagesSchema.marks.strong.create();
  const doc = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("甲", [strong])]),
    pagesSchema.node("paragraph", null, [pagesSchema.text("乙")]),
    pagesSchema.node("paragraph", null, [pagesSchema.text("丙")]),
  ]);
  let jia = -1;
  let yiEnd = -1;
  doc.descendants((node, pos) => {
    if (node.isText && node.text === "甲") jia = pos;
    if (node.isText && node.text === "乙") yiEnd = pos + node.nodeSize;
  });
  const selected = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, jia, yiEnd) });
  const headed = selected.apply(applyHeading(selected, 2)!);
  assert.equal(headed.doc.child(0).type.name, "heading");
  assert.equal(headed.doc.child(0).attrs.level, 2);
  assert.equal(headed.doc.child(1).type.name, "heading");
  assert.equal(headed.doc.child(1).attrs.level, 2);
  assert.equal(headed.doc.child(2).type.name, "paragraph");
  assert.equal(headed.doc.child(2).textContent, "丙");
  assert.equal(headed.doc.child(0).firstChild?.marks[0]?.type.name, "strong");

  let headJia = -1;
  let headYi = -1;
  headed.doc.descendants((node, pos) => {
    if (node.isText && node.text === "甲") headJia = pos;
    if (node.isText && node.text === "乙") headYi = pos + node.nodeSize;
  });
  const again = EditorState.create({ schema: pagesSchema, doc: headed.doc, selection: TextSelection.create(headed.doc, headJia, headYi) });
  const back = again.apply(applyHeading(again, 2)!);
  assert.equal(back.doc.child(0).type.name, "paragraph");
  assert.equal(back.doc.child(1).type.name, "paragraph");
  assert.equal(back.doc.textContent, "甲乙丙");

  const listed = selected.apply(applyListSelection(selected, "bullet_list")!);
  assert.equal(listed.doc.child(0).type.name, "bullet_list");
  assert.equal(listed.doc.child(0).textContent, "甲乙");
  assert.equal(listed.doc.child(1).textContent, "丙");
  assert.equal(listed.doc.child(0).child(0).firstChild?.firstChild?.marks[0]?.type.name, "strong");

  let listJia = -1;
  let listYi = -1;
  listed.doc.descendants((node, pos) => {
    if (node.isText && node.text === "甲") listJia = pos;
    if (node.isText && node.text === "乙") listYi = pos + node.nodeSize;
  });
  const inList = EditorState.create({ schema: pagesSchema, doc: listed.doc, selection: TextSelection.create(listed.doc, listJia, listYi) });
  const lifted = inList.apply(applyListSelection(inList, "bullet_list")!);
  assert.equal(lifted.doc.child(0).type.name, "paragraph");
  assert.equal(lifted.doc.child(1).type.name, "paragraph");
  assert.equal(lifted.doc.child(2).textContent, "丙");
  assert.ok(applyHeading(EditorState.create({ schema: pagesSchema, doc }), 1) === null);
});

test("选中连续几段再转换成引用或代码，会收成一块", () => {
  const strong = pagesSchema.marks.strong.create();
  const doc = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("甲", [strong])]),
    pagesSchema.node("paragraph", null, [pagesSchema.text("乙")]),
    pagesSchema.node("paragraph", null, [pagesSchema.text("丙")]),
  ]);
  let jia = -1;
  let yiEnd = -1;
  doc.descendants((node, pos) => {
    if (node.isText && node.text === "甲") jia = pos;
    if (node.isText && node.text === "乙") yiEnd = pos + node.nodeSize;
  });
  const selected = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, jia, yiEnd) });
  const quoted = selected.apply(applyTurn(selected, "blockquote")!);
  assert.equal(quoted.doc.childCount, 2);
  assert.equal(quoted.doc.child(0).type.name, "blockquote");
  assert.equal(quoted.doc.child(0).textContent, "甲乙");
  assert.equal(quoted.doc.child(0).child(0).firstChild?.marks[0]?.type.name, "strong");
  assert.equal(quoted.doc.child(1).textContent, "丙");

  const coded = selected.apply(applyTurn(selected, "code_block")!);
  assert.equal(coded.doc.child(0).type.name, "code_block");
  assert.equal(coded.doc.child(0).textContent, "甲\n乙");
  assert.equal(coded.doc.child(1).textContent, "丙");

  const folded = selected.apply(applyTurn(selected, "toggle")!);
  assert.equal(folded.doc.child(0).type.name, "toggle");
  assert.equal(folded.doc.child(0).attrs.open, true);
  assert.equal(folded.doc.child(0).textContent, "甲乙");

  const caret = EditorState.create({ schema: pagesSchema, doc });
  assert.ok(applyTurn(caret, "blockquote") === null);
  const table = pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("甲")]),
    pagesSchema.node("table", null, [
      pagesSchema.node("table_row", null, [
        pagesSchema.node("table_cell", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("乙")])]),
      ]),
    ]),
  ]);
  let tableJia = -1;
  let tableYi = -1;
  table.descendants((node, pos) => {
    if (node.isText && node.text === "甲") tableJia = pos;
    if (node.isText && node.text === "乙") tableYi = pos + node.nodeSize;
  });
  const mixed = EditorState.create({ schema: pagesSchema, doc: table, selection: TextSelection.create(table, tableJia, tableYi) });
  assert.ok(applyTurn(mixed, "blockquote") === null);
});

test("格式条只在整段都是同一级标题时亮起", () => {
  const heading = (level: number, value: string) => pagesSchema.nodes.heading.create({ level }, [pagesSchema.text(value)]);
  const para = (value: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(value)]);
  const doc = pagesSchema.node("doc", null, [heading(2, "甲"), heading(2, "乙"), para("丙")]);
  let jia = -1;
  let yiEnd = -1;
  let bing = -1;
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    if (node.text === "甲") jia = pos;
    if (node.text === "乙") yiEnd = pos + node.nodeSize;
    if (node.text === "丙") bing = pos;
  });
  const inHeading = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, jia) });
  assert.equal(headingLevelAt(inHeading), 2);
  const both = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, jia, yiEnd) });
  assert.equal(headingLevelAt(both), 2);
  const mixed = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, jia, bing + 1) });
  assert.equal(headingLevelAt(mixed), null);
  const plain = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, bing) });
  assert.equal(headingLevelAt(plain), null);
});

test("格式条只在整段都是同一种列表时亮起", () => {
  const item = (text: string) => pagesSchema.node("list_item", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text(text)]),
  ]);
  const doc = pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [item("甲"), item("乙")]),
    pagesSchema.node("paragraph", null, [pagesSchema.text("丙")]),
  ]);
  let jia = -1;
  let yiEnd = -1;
  let bing = -1;
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    if (node.text === "甲") jia = pos;
    if (node.text === "乙") yiEnd = pos + node.nodeSize;
    if (node.text === "丙") bing = pos;
  });
  const caret = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, jia) });
  assert.equal(listKindAt(caret), "bullet_list");
  const both = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, jia, yiEnd) });
  assert.equal(listKindAt(both), "bullet_list");
  const mixed = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, jia, bing + 1) });
  assert.equal(listKindAt(mixed), null);
  const plain = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, bing) });
  assert.equal(listKindAt(plain), null);
});

test("Callout 的图标和颜色各自独立，四个色调各有默认图标", () => {
  const defaults: Array<[string, string]> = [["cyan", "info"], ["orange", "alert"], ["green", "check"], ["gray", "idea"]];
  for (const [hue, icon] of defaults) {
    assert.equal(safePagesCalloutTone(hue), hue);
    assert.equal(calloutIconFor("", hue), icon, hue + " 的默认图标不该变");
    const node = pagesSchema.node("callout", { tone: hue }, [pagesSchema.node("paragraph")]);
    const dom = pagesSchema.nodes.callout.spec.toDOM?.(node) as [string, Record<string, string>, unknown];
    assert.equal(dom[1]["data-pages-callout"], hue);
    assert.equal(dom[1]["data-pages-icon"], icon);
  }
  assert.equal(pagesSchema.nodes.callout.create().attrs.tone, "cyan", "新建的 Callout 直接用调色板里的色");

  assert.equal(safePagesCalloutTone("purple"), "purple", "调色板里的九个色应直接可用");
  assert.equal(safePagesCalloutTone("chartreuse"), "cyan", "不认的色退回默认");
  assert.equal(safePagesCalloutIcon("star"), "star");
  assert.equal(safePagesCalloutIcon("skull"), "", "不在图标表里的一律作废");
  assert.equal(calloutIconFor("star", "orange"), "star", "选过图标后不再跟着色调走");
  assert.equal(calloutIconFor("skull", "orange"), "alert", "作废的图标回落到色调默认");

  const doc = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "cyan" }, [pagesSchema.node("paragraph", null, [pagesSchema.text("注意")])]),
  ]);
  const state = pagesState(doc);

  const recoloured = run(state, setCalloutStyle(0, { tone: "purple" }));
  assert.equal(recoloured.ok, true);
  assert.equal(recoloured.state.doc.child(0).attrs.tone, "purple");
  assert.equal(recoloured.state.doc.child(0).attrs.icon, "", "只改颜色不该把图标钉死");
  assert.equal(calloutIconFor(recoloured.state.doc.child(0).attrs.icon, "purple"), "info");
  assert.equal(recoloured.state.doc.child(0).textContent, "注意", "改样式不该动正文");

  const marked = run(recoloured.state, setCalloutStyle(0, { icon: "star" }));
  assert.equal(marked.state.doc.child(0).attrs.icon, "star");
  assert.equal(marked.state.doc.child(0).attrs.tone, "purple", "换图标不该改颜色");

  const reset = run(marked.state, setCalloutStyle(0, { icon: "" }));
  assert.equal(reset.state.doc.child(0).attrs.icon, "", "选回自动应清掉图标");

  const notCallout = pagesState(pagesSchema.node("doc", null, [pagesSchema.node("paragraph")]));
  assert.equal(run(notCallout, setCalloutStyle(0, { tone: "red" })).ok, false);
  assert.equal(run(state, setCalloutStyle(999, { tone: "red" })).ok, false);
});

test("代码语言只认注册过的语法，常见别名折过去", () => {
  assert.equal(safePagesLanguage("TypeScript"), "typescript");
  assert.equal(safePagesLanguage(" ts "), "typescript");
  assert.equal(safePagesLanguage("tsx"), "typescript");
  assert.equal(safePagesLanguage("html"), "xml");
  assert.equal(safePagesLanguage("sh"), "bash");
  assert.equal(safePagesLanguage(""), "");
  assert.equal(safePagesLanguage("brainfuck"), "", "没注册的语法应退回纯文本");
  assert.equal(safePagesLanguage("<script>"), "");
  assert.equal(safePagesLanguage(undefined), "");
  assert.deepEqual(
    PAGES_CODE_LANGUAGES.map((item) => item.id).filter((id) => id && !safePagesLanguage(id)),
    [],
    "菜单里列出的每个语言都得能解析",
  );

  const dirty = pagesSchema.node("code_block", { language: "'; DROP TABLE" }, [pagesSchema.text("x")]);
  const dom = pagesSchema.nodes.code_block.spec.toDOM?.(dirty) as [string, Record<string, string>, unknown];
  assert.equal(dom[1]["data-language"], "", "脏语言名不该写进 DOM 属性");
});

test("代码高亮给出的区间能对回原文，中文也不串位", () => {
  const code = "const answer = 42;";
  const ranges = highlightRanges(code, "javascript");
  const sliced = ranges.map((range) => [code.slice(range.from, range.to), range.className] as const);
  assert.ok(
    sliced.some(([text, cls]) => text === "const" && cls.includes("hljs-keyword")),
    "应把 const 标成关键字，实得 " + JSON.stringify(sliced),
  );
  assert.ok(sliced.some(([text, cls]) => text === "42" && cls.includes("hljs-number")), "应把 42 标成数字");
  for (const range of ranges) {
    assert.ok(range.from >= 0 && range.to <= code.length && range.from < range.to, "区间必须落在原文范围内");
  }

  // Offsets are UTF-16 units on both sides; a multibyte comment ahead of the token
  // is where a byte-based implementation would drift.
  const mixed = "// 说明：这是中文注释\nconst answer = 42;";
  const after = highlightRanges(mixed, "javascript");
  const keyword = after.find((range) => range.className.includes("hljs-keyword"));
  assert.ok(keyword, "中文注释之后仍应识别出关键字");
  assert.equal(mixed.slice(keyword.from, keyword.to), "const", "中文之后的区间不能串位");
  const comment = after.find((range) => range.className.includes("hljs-comment"));
  assert.ok(comment);
  assert.equal(mixed.slice(comment.from, comment.to), "// 说明：这是中文注释");

  assert.deepEqual(highlightRanges(code, "brainfuck"), [], "没注册的语法不高亮");
  assert.deepEqual(highlightRanges(code, ""), [], "纯文本不高亮");
  assert.deepEqual(highlightRanges("", "javascript"), []);
});

test("占位按块型和它的容器给词，写了字就不再提示", () => {
  const empty = (type: string, attrs?: Record<string, unknown>) => pagesSchema.node(type, attrs ?? null);
  const wrap = (holder: string, inner = empty("paragraph"), attrs?: Record<string, unknown>) =>
    pagesSchema.node(holder, attrs ?? null, [inner]);

  const cases: Array<[string, ReturnType<typeof pagesSchema.node>, string]> = [
    ["顶层空段落", empty("paragraph"), "输入 / 插入块，或直接写"],
    ["空 H1", empty("heading", { level: 1 }), "标题 1"],
    ["空代码", empty("code_block"), "写代码"],
    ["列表项", pagesSchema.node("bullet_list", null, [wrap("list_item")]), "列表项"],
    ["待办项", pagesSchema.node("task_list", null, [wrap("task_item", empty("paragraph"), { checked: false })]), "待办事项"],
    ["Callout", wrap("callout", empty("paragraph"), { tone: "cyan" }), "想强调的话"],
    ["Toggle", wrap("toggle", empty("paragraph"), { open: true }), "折叠起来的内容"],
  ];

  for (const [name, block, expected] of cases) {
    const state = pagesState(pagesSchema.node("doc", null, [block]));
    // Land the caret in the first text position, which is where a typing user sits.
    const caret = TextSelection.near(state.doc.resolve(1));
    assert.equal(placeholderText(caret.$from), expected, name);
  }

  const written = pagesState(pagesSchema.node("doc", null, [
    pagesSchema.node("paragraph", null, [pagesSchema.text("已经写了字")]),
  ]));
  assert.equal(placeholderText(written.doc.resolve(1)), "", "有内容的块不该出现占位");

  const cell = pagesState(pagesSchema.node("doc", null, [
    pagesSchema.node("table", null, [
      pagesSchema.node("table_row", null, [
        pagesSchema.node("table_header", null, [empty("paragraph")]),
        pagesSchema.node("table_cell", null, [empty("paragraph")]),
      ]),
    ]),
  ]));
  assert.equal(placeholderText(TextSelection.near(cell.doc.resolve(1)).$from), "", "表格单元格不给占位");
});

test("Mod-A 先圈住当前块，再按才铺到整篇", () => {
  const para = (text: string) => pagesSchema.node("paragraph", null, [pagesSchema.text(text)]);
  const doc = pagesSchema.node("doc", null, [para("第一段"), para("第二段")]);
  const state = pagesState(doc);
  const caret = state.apply(state.tr.setSelection(TextSelection.create(doc, 7)));

  const block = run(caret, selectBlockThenAll);
  assert.equal(block.ok, true);
  assert.equal(block.state.doc.textBetween(block.state.selection.from, block.state.selection.to), "第二段");

  const whole = run(block.state, selectBlockThenAll);
  assert.equal(whole.state.selection.from, 0);
  assert.equal(whole.state.selection.to, doc.content.size);

  const blank = pagesState(pagesSchema.node("doc", null, [pagesSchema.node("paragraph")]));
  assert.equal(run(blank, selectBlockThenAll).state.selection.to, blank.doc.content.size);
});

test("文字颜色与背景色：同色再点是取消，换色是替换，选区混色读作无色", () => {
  const doc = pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("彩色文字")])]);
  const base = pagesState(doc);
  const pick = (state: EditorState, from: number, to: number) =>
    state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
  const marksOn = (state: EditorState) =>
    state.doc.child(0).content.content.map((node) => node.marks.map((mark) => [mark.type.name, mark.attrs.tone]));

  const inked = run(pick(base, 1, 3), setTone("font_color", "red"));
  assert.equal(inked.ok, true);
  assert.deepEqual(marksOn(inked.state), [[["font_color", "red"]], []]);
  assert.equal(toneAt(inked.state, "font_color"), "red");

  const swapped = run(inked.state, setTone("font_color", "blue"));
  assert.deepEqual(marksOn(swapped.state), [[["font_color", "blue"]], []]);

  const cleared = run(inked.state, setTone("font_color", "red"));
  assert.deepEqual(marksOn(cleared.state), [[]]);

  const washed = run(pick(inked.state, 1, 3), setTone("highlight", "yellow"));
  assert.deepEqual(
    washed.state.doc.child(0).firstChild?.marks.map((mark) => mark.type.name).sort(),
    ["font_color", "highlight"],
  );

  assert.equal(toneAt(pick(inked.state, 1, 5), "font_color"), "");
  assert.equal(toneAt(base, "font_color"), "");

  const ignored = run(pick(base, 1, 3), setTone("font_color", "chartreuse"));
  assert.deepEqual(marksOn(ignored.state), [[]]);

  const caret = run(base.apply(base.tr.setSelection(TextSelection.create(doc, 2))), setTone("font_color", "green"));
  assert.equal(caret.state.storedMarks?.[0]?.attrs.tone, "green");
  assert.equal(toneAt(caret.state, "font_color"), "green");
});

test("选区里只有一部分有颜色时，再点这个颜色会铺满", () => {
  const red = pagesSchema.marks.font_color.create({ tone: "red" });
  const doc = pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [
    pagesSchema.text("甲", [red]),
    pagesSchema.text("乙"),
  ])]);
  const all = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, 1, 3) });
  assert.equal(toneCovers(doc, 1, 3, "font_color", "red"), false);
  const filled = run(all, setTone("font_color", "red"));
  assert.equal(filled.ok, true);
  assert.equal(filled.state.doc.textContent, "甲乙");
  assert.equal(filled.state.doc.child(0).childCount, 1);
  assert.equal(filled.state.doc.child(0).firstChild?.marks[0]?.attrs.tone, "red");

  const covered = EditorState.create({
    schema: pagesSchema,
    doc: filled.state.doc,
    selection: TextSelection.create(filled.state.doc, 1, 3),
  });
  assert.equal(toneCovers(covered.doc, 1, 3, "font_color", "red"), true);
  const cleared = run(covered, setTone("font_color", "red"));
  assert.equal(cleared.state.doc.child(0).textContent, "甲乙");
  assert.equal(cleared.state.doc.child(0).firstChild?.marks.length, 0);
});

test("选区里只有一部分加粗时，再按加粗会铺满", () => {
  const strong = pagesSchema.marks.strong.create();
  const doc = pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [
    pagesSchema.text("甲", [strong]),
    pagesSchema.text("乙"),
  ])]);
  const all = EditorState.create({ schema: pagesSchema, doc, selection: TextSelection.create(doc, 1, 3) });
  const filled = run(all, toggleInlineMark("strong"));
  assert.equal(filled.ok, true);
  assert.equal(filled.state.doc.textContent, "甲乙");
  assert.equal(filled.state.doc.child(0).childCount, 1);
  assert.equal(filled.state.doc.child(0).firstChild?.marks[0]?.type.name, "strong");

  const covered = EditorState.create({
    schema: pagesSchema,
    doc: filled.state.doc,
    selection: TextSelection.create(filled.state.doc, 1, 3),
  });
  const cleared = run(covered, toggleInlineMark("strong"));
  assert.equal(cleared.state.doc.child(0).textContent, "甲乙");
  assert.equal(cleared.state.doc.child(0).firstChild?.marks.length, 0);

  const code = pagesSchema.node("doc", null, [pagesSchema.node("code_block", null, [pagesSchema.text("甲")])]);
  const inCode = EditorState.create({ schema: pagesSchema, doc: code, selection: TextSelection.create(code, 1) });
  assert.ok(toggleInlineMark("strong")(inCode, undefined) === false);

  const italic = pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [
    pagesSchema.text("甲", [pagesSchema.marks.em.create()]),
    pagesSchema.text("乙"),
  ])]);
  const slant = EditorState.create({ schema: pagesSchema, doc: italic, selection: TextSelection.create(italic, 1, 3) });
  const both = run(slant, toggleInlineMark("em"));
  assert.equal(both.state.doc.child(0).firstChild?.marks[0]?.type.name, "em");
  assert.equal(both.state.doc.textContent, "甲乙");
});

test("格式条只在整段都有这个样式时亮起", () => {
  const strong = pagesSchema.marks.strong.create();
  const doc = pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [
    pagesSchema.text("甲", [strong]),
    pagesSchema.text("乙"),
  ])]);
  assert.equal(markCovers(doc, 1, 2, "strong"), true);
  assert.equal(markCovers(doc, 1, 3, "strong"), false);
  assert.equal(markCovers(doc, 2, 3, "strong"), false);
  const both = pagesSchema.node("doc", null, [pagesSchema.node("paragraph", null, [
    pagesSchema.text("甲乙", [strong]),
  ])]);
  assert.equal(markCovers(both, 1, 3, "strong"), true);
  assert.equal(markCovers(both, 1, 1, "strong"), false);
});

test("块菜单上色铺满整块，代码块不接 mark 也不会炸", () => {
  const doc = pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [
      pagesSchema.node("list_item", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("第一项")])]),
      pagesSchema.node("list_item", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("第二项")])]),
    ]),
    pagesSchema.node("code_block", null, [pagesSchema.text("const a = 1")]),
  ]);
  const state = pagesState(doc);

  const painted = run(state, setBlockTone(0, "highlight", "yellow"));
  assert.equal(painted.ok, true);
  const tones: string[] = [];
  painted.state.doc.child(0).descendants((node) => {
    if (node.isText) tones.push(String(node.marks.find((mark) => mark.type.name === "highlight")?.attrs.tone ?? ""));
  });
  assert.deepEqual(tones, ["yellow", "yellow"], "整块每一行都应上色");

  const cleared = run(painted.state, setBlockTone(0, "highlight", ""));
  assert.deepEqual(cleared.state.doc.child(0).toJSON(), doc.child(0).toJSON(), "选默认应还原");

  const code = run(state, setBlockTone(1, "font_color", "red"));
  assert.equal(code.ok, true);
  assert.deepEqual(code.state.doc.child(1).toJSON(), doc.child(1).toJSON(), "代码块不收行内 mark，应原样不动");

  assert.equal(run(state, setBlockTone(9, "font_color", "red")).ok, false);
});

test("上色可以只铺一行，多选时只铺选中的行，代码块不接收", () => {
  const para = (value: string, marks: ReturnType<typeof pagesSchema.marks.strong.create>[] = []) =>
    pagesSchema.node("paragraph", null, value ? [pagesSchema.text(value, marks)] : []);
  const tones = (node: ReturnType<typeof pagesSchema.node>, kind: "highlight" | "font_color") => {
    const found: string[] = [];
    node.descendants((child) => {
      if (child.isText) found.push(String(child.marks.find((mark) => mark.type.name === kind)?.attrs.tone ?? ""));
    });
    return found;
  };
  const apply = (doc: ReturnType<typeof pagesSchema.node>, positions: number[], kind: "highlight" | "font_color", tone: string) => {
    const state = EditorState.create({ schema: pagesSchema, doc });
    const tr = setRowsTone(state, positions, kind, tone);
    assert.ok(tr);
    return state.apply(tr);
  };

  const strong = pagesSchema.marks.strong.create();
  const list = pagesSchema.node("doc", null, [
    pagesSchema.node("bullet_list", null, [
      pagesSchema.node("list_item", null, [para("甲")]),
      pagesSchema.node("list_item", null, [para("乙", [strong])]),
    ]),
  ]);
  let yi = -1;
  list.descendants((node, pos) => {
    if (yi < 0 && node.type.name === "list_item" && node.textContent === "乙") yi = pos;
  });
  const painted = apply(list, [yi], "highlight", "yellow");
  assert.deepEqual(tones(painted.doc, "highlight"), ["", "yellow"]);
  let keptStrong = false;
  painted.doc.descendants((node) => {
    if (node.isText && node.text === "乙") keptStrong = node.marks.some((mark) => mark.type === pagesSchema.marks.strong);
  });
  assert.equal(keptStrong, true);
  const cleared = apply(painted.doc, [yi], "highlight", "");
  assert.deepEqual(tones(cleared.doc, "highlight"), ["", ""]);
  assert.equal(cleared.doc.textContent, "甲乙");

  const noted = pagesSchema.node("doc", null, [
    pagesSchema.node("callout", { tone: "orange", icon: "star" }, [para("留下"), para("外")]),
  ]);
  let wai = -1;
  noted.descendants((node, pos) => {
    if (wai < 0 && node.type.name === "paragraph" && node.textContent === "外") wai = pos;
  });
  const callout = apply(noted, [wai], "highlight", "yellow");
  assert.equal(callout.doc.child(0).attrs.tone, "orange");
  assert.equal(callout.doc.child(0).attrs.icon, "star");
  assert.deepEqual(tones(callout.doc, "highlight"), ["", "yellow"]);
  const whole = apply(noted, [0], "font_color", "red");
  assert.deepEqual(tones(whole.doc, "font_color"), ["red", "red"]);

  const three = pagesSchema.node("doc", null, [para("甲"), para("乙"), para("丙")]);
  const third = para("甲").nodeSize + para("乙").nodeSize;
  const ends = apply(three, [0, third], "highlight", "yellow");
  assert.deepEqual(tones(ends.doc, "highlight"), ["yellow", "", "yellow"]);
  const washed = apply(ends.doc, [0, third], "highlight", "chartreuse");
  assert.deepEqual(tones(washed.doc, "highlight"), ["", "", ""]);

  const code = pagesSchema.node("doc", null, [
    pagesSchema.node("code_block", { language: "typescript" }, [pagesSchema.text("const a")]),
  ]);
  const untouched = apply(code, [0], "font_color", "red");
  assert.deepEqual(untouched.doc.toJSON(), code.toJSON());

  const sample = EditorState.create({ schema: pagesSchema, doc: three });
  assert.equal(setRowsTone(sample, [], "highlight", "yellow"), null);
  assert.equal(setRowsTone(sample, [99], "highlight", "yellow"), null);
});

test("色调只认设计系统色板，未知色不会写进 DOM", () => {
  assert.equal(safePagesTone(" RED "), "red");
  assert.equal(safePagesTone("chartreuse"), "");
  assert.equal(safePagesTone("var(--ink); background:url(x)"), "");
  assert.equal(safePagesTone(undefined), "");
  assert.deepEqual(PAGES_TONES.map((tone) => tone.id).filter((id) => !safePagesTone(id)), []);

  const ink = pagesSchema.marks.font_color.create({ tone: "green" });
  assert.deepEqual(
    pagesSchema.marks.font_color.spec.toDOM?.(ink, false),
    ["span", { class: "pages-ink", "data-pages-ink": "green" }, 0],
  );
  const bogus = pagesSchema.marks.highlight.create({ tone: "javascript:alert(1)" });
  assert.deepEqual(pagesSchema.marks.highlight.spec.toDOM?.(bogus, false), ["span", {}, 0]);
});

test("WI3 块进 schema，十份模板都能被内核吃进去", () => {
  const sample = {
    type: "doc",
    content: [
      { type: "callout", attrs: { tone: "cyan" }, content: [{ type: "paragraph" }] },
      { type: "task_list", content: [{ type: "task_item", attrs: { checked: false }, content: [{ type: "paragraph" }] }] },
      { type: "code_block" },
      { type: "table", content: [{ type: "table_row", content: [{ type: "table_cell", content: [{ type: "paragraph" }] }] }] },
      { type: "toggle", attrs: { open: true }, content: [{ type: "paragraph" }] },
      { type: "horizontal_rule" },
      { type: "toc" },
    ],
  };
  assert.deepEqual(
    pagesSchema.nodeFromJSON(sample).content.content.map((node) => node.type.name),
    ["callout", "task_list", "code_block", "table", "toggle", "horizontal_rule", "toc"],
  );
  const kinds = ["callout", "task_list", "code_block", "table", "toggle", "horizontal_rule", "toc"];
  assert.equal(PAGES_TEMPLATES.length, 10);
  for (const template of PAGES_TEMPLATES) {
    pagesSchema.nodeFromJSON(template.body);
    const json = JSON.stringify(template.body);
    assert.ok(kinds.some((kind) => json.includes(`"type":"${kind}"`)), template.id);
  }
});

test("动作能从模板新建、改收藏，搜和文件夹入口挂在工作台", async () => {
  await withHome(async (home) => {
    const store = openPagesStore(home, PROJECT);
    const { actions } = pagesTestPorts(store, PROJECT);
    assert.equal((await actions.invoke(pagesActions.templates, {})).items.length, 10);
    const first = await actions.invoke(pagesActions.templates, { page_size: 4 });
    assert.ok(first.next_cursor);
    const remaining = await actions.invoke(pagesActions.templates, { cursor: first.next_cursor });
    assert.deepEqual([...first.items, ...remaining.items].map(template => template.id), PAGES_TEMPLATES.map(template => template.id).sort());
    assert.equal(remaining.next_cursor, null);
    const { document } = await actions.invoke(pagesActions.create, { template_id: "weekly-report" });
    assert.equal(document.title, "周报");
    const { document: starred } = await actions.invoke(pagesActions.update, { id: document.id, starred: true });
    assert.equal(starred.starred, true);
    const { folder } = await actions.invoke(pagesActions.createFolder, { title: "产品" });
    assert.equal(folder.title, "产品");
    await actions.invoke(pagesActions.updateFolder, { id: folder.id, title: "产品组" });
    const { document: moved } = await actions.invoke(pagesActions.update, { id: document.id, folder_id: folder.id });
    assert.equal(moved.folder_id, folder.id);
    await actions.invoke(pagesActions.deleteFolder, { id: folder.id });
    const payload = await actions.invoke(pagesActions.list, {});
    assert.equal(payload.items[0]?.starred, true);
    assert.equal(payload.items[0]?.folder_id, "");
    assert.deepEqual((await actions.invoke(pagesActions.folders, {})).items, []);
    store.close();
  });
});

test("备注、评论、提及和卡能进 schema，抽取会写出任务卡和新文档", () => {
  const sample = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", marks: [{ type: "comment", attrs: { id: "c1", text: "改口径" } }], text: "对外稿" },
          { type: "page_mention", attrs: { page_id: "p1", title: "会议纪要" } },
        ],
      },
      { type: "paragraph", attrs: { note: "别外发" } },
      { type: "page_ref", attrs: { page_id: "p1", title: "会议纪要" } },
      { type: "task_card", attrs: { title: "交稿", description: "", status: "todo", due: "2026-09-26" } },
      { type: "event_card", attrs: { title: "评审", at: "2026-09-26" } },
      { type: "calendar" },
    ],
  };
  assert.deepEqual(
    pagesSchema.nodeFromJSON(sample).content.content.map((node) => node.type.name),
    ["paragraph", "paragraph", "page_ref", "task_card", "event_card", "calendar"],
  );
  assert.equal(pagesSchema.nodeFromJSON(sample).content.child(0).child(0).marks[0]?.type.name, "comment");
  const extracted = extractFromPagesBody("周报", {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "完成" }] },
      { type: "paragraph", content: [{ type: "text", text: "把发布清单写清楚，并核对验收。" }] },
      { type: "task_list", content: [{ type: "task_item", attrs: { checked: false }, content: [{ type: "paragraph", content: [{ type: "text", text: "周五交稿" }] }] }] },
    ],
  });
  assert.equal(extracted.cards, 1);
  assert.equal(extracted.knowledge.length, 1);
  assert.equal(extracted.knowledge[0]?.title.includes("完成"), true);
  assert.ok(JSON.stringify(extracted.body).includes("task_card"));
});

test("写作助手只依据原文：提示词约束事实与长度；BP pages 「更短」没变短照给候选并标「没有比原文短」", async () => {
  const original = "材料仅为一段会议纪要，记录了几项分工与时限，涉及方案修订、预算、评审会和市场部文案方向。";
  let prompt = "";
  const longerText = original + "另外，预算须在本周五前提交。";
  const longer = await runPagesAi({ command: "rewrite", style: "concise", text: original }, async given => { prompt = JSON.stringify(given); return longerText; });
  assert.deepEqual(longer, { text: longerText, command: "rewrite", style: "concise", not_shorter: true }, "the paid result comes back, marked, for the person to decide");
  assert.match(prompt, /命令：改写 · 更短/);
  assert.match(prompt, /BEGIN_[0-9a-f]{16}/);
  assert.match(prompt, /不添加原文没有的事实、人名、日期、时间、数字/);
  assert.match(prompt, /结果必须比原文短/);
  const shorter = await runPagesAi({ command: "rewrite", style: "concise", text: original }, async () => "会议纪要记录了方案修订、预算、评审会和文案方向的分工与时限。");
  assert.equal(shorter.text, "会议纪要记录了方案修订、预算、评审会和文案方向的分工与时限。");
  assert.equal(shorter.not_shorter, undefined, "a shorter one carries no mark");
  // Other commands are not held to the length: an expansion may be longer.
  const expanded = await runPagesAi({ command: "expand", text: "评审会定在下周三。" }, async () => "评审会定在下周三下午，届时（待补充）需要到场。");
  assert.match(expanded.text, /（待补充）/);
});

test("BSH-01 AI 缺模型拒绝，配置模型返回候选，Promote 经统一动作发出 Artifact", async t => {
  await assert.rejects(runPagesAi({ command: "summarize", text: "第一句。第二句。" }), { code: "actions.connection_required" });
  const runtime = await openTestHome(t, { host: { completeText: async () => "先写目标，再写范围。" } });
  const project = await runtime.createProject("Pages fixed revisions", ["pages"]), caller = await runtime.host.localPersonContext(project.reference);
  const actions = bindActionClient(runtime.host.actionClient(project.reference), () => caller);
  const { document: created } = await actions.invoke(pagesActions.create, {
    title: "周报",
    body: { type: "doc", content: [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "完成" }] },
      { type: "paragraph", content: [{ type: "text", text: "核对发布清单并写清验收。" }] },
      { type: "task_list", content: [{ type: "task_item", attrs: { checked: false }, content: [{ type: "paragraph", content: [{ type: "text", text: "交稿" }] }] }] },
    ] },
  });
  const { document: linked } = await actions.invoke(pagesActions.update, { id: created.id, goal_id: "GOAL-SHIP" });
  assert.equal(linked.goal_id, "GOAL-SHIP");
  const { document } = await actions.invoke(pagesActions.promote, { id: created.id, goal_id: "GOAL-SHIP" });
  assert.equal(document.artifact_id, "pages-" + created.id);
  assert.equal(document.artifact_version, 1);
  const saved = await runtime.host.withProject(project.reference, ({ artifacts }) =>
    artifacts.query.getArtifactVersion(project.project_id, { artifact_id: document.artifact_id, version: 1 }));
  assert.deepEqual([saved?.metadata.page_id, saved?.version, saved?.metadata.goal_id], [created.id, 1, "GOAL-SHIP"]);
  const { document: again } = await actions.invoke(pagesActions.promote, { id: created.id });
  assert.equal(again.artifact_version, 2);
  const extractBody = await actions.invoke(pagesActions.extract, { id: created.id });
  assert.equal(extractBody.cards, 1);
  assert.equal(extractBody.created.length, 1);
  const extractedAgain = await actions.invoke(pagesActions.extract, { id: created.id });
  assert.equal(extractedAgain.created.length, 0);
  assert.equal((await actions.invoke(pagesActions.list, {})).items.filter(item => item.title.includes("完成")).length, 1);
  const ai = await actions.invoke(pagesActions.ai, { id: created.id, command: "outline", text: "先写目标再写范围" });
  assert.equal("stub" in ai, false);
  assert.equal(ai.text, "先写目标，再写范围。");

  await withHome(async (home) => {
    const store = openPagesStore(home, PROJECT);
    const page = store.create({ title: "只挂" });
    const { actions } = pagesTestPorts(store, PROJECT);
    await assert.rejects(actions.invoke(pagesActions.promote, { id: page.id, goal_id: "GOAL-ONLY" }), { code: "pages.unavailable" });

    assert.notEqual(store.get(page.id).goal_id, "GOAL-ONLY");
    store.close();
  });
});

test("B2 P2: pages.ai keeps its paid candidate when the person edits the document while the model writes", async () => {
  await withHome(async (home) => {
    const store = openPagesStore(home, PROJECT);
    const page = store.create({ title: "边写边改" });
    const { actions } = pagesTestPorts(store, PROJECT, { completeText: async () => {
      store.update(page.id, { title: "本人中途改了标题" });
      return "先写目标，再写范围。";
    } });
    const ai = await actions.invoke(pagesActions.ai, { id: page.id, command: "outline", text: "先写目标再写范围" });
    assert.equal(ai.text, "先写目标，再写范围。", "the candidate comes back; the editor offers it beside the person's edit");
    assert.equal(store.get(page.id).title, "本人中途改了标题", "the person's edit stays");
    store.close();
  });
});

test("the focus hands over every selected block whole, and the heading above it whole, however long", () => {
  const heading = "标题 " + "🟢".repeat(300);
  const texts = Array.from({ length: 12 }, (_, index) => `第 ${index} 段  ${"😀很长".repeat(1500)} 结尾`);
  const doc = pagesSchema.node("doc", null, [pagesSchema.node("heading", { level: 2 }, pagesSchema.text(heading)),
    ...texts.map(text => pagesSchema.node("paragraph", null, pagesSchema.text(text)))]);
  const state = EditorState.create({ doc, plugins: [pagesFocusPlugin()] });
  const start = doc.child(0).nodeSize + 1;
  const blocks = readPagesFocus(state.apply(state.tr.setSelection(TextSelection.create(doc, start, doc.content.size - 1))))!;
  assert.equal(blocks.granularity, "blocks");
  assert.deepEqual(blocks.targets.map(target => target.text), texts, "all twelve blocks, each whole");
  assert.deepEqual(blocks.surroundings.heading_path, [heading]);
  const one = readPagesFocus(state.apply(state.tr.setSelection(TextSelection.create(doc, start, start + texts[0]!.length))))!;
  assert.deepEqual(one.targets.map(target => target.text), [texts[0]], "one long selection, whole");
});

test("pages.ai hands the model the whole text, far past any old limit, emoji and line breaks included", async () => {
  await withHome(async (home) => {
    const store = openPagesStore(home, PROJECT);
    const page = store.create({ title: "长选区" });
    const sent: string[] = [];
    const { actions } = pagesTestPorts(store, PROJECT, { completeText: async (prompt) => { sent.push(typeof prompt === "string" ? prompt : prompt.data); return "要点"; } });
    const long = `第一段  两个空格\n\n${"😀很长".repeat(70_000)}\n最后一行`;
    await actions.invoke(pagesActions.ai, { id: page.id, command: "summarize", text: long });
    assert.equal(sent.length, 1);
    assert.ok(sent[0]!.includes(JSON.stringify({ text: long })), "the whole selection is in the prompt");
    store.close();
  });
});

test("RAC-1980 a picture caption and a bookmark name are kept whole however long, emoji and spacing included", () => {
  const long = `开头  两个空格 ${"🟢甲".repeat(3000)}\n第二行 结尾`;
  assert.equal(safePagesImageCaption("  " + long + "\n"), long);
  assert.equal(safePagesBookmarkTitle("\t" + long + "  "), long);
  const image = pagesSchema.nodes.image.create({ src: "https://example.com/a.png", caption: long });
  assert.equal(safePagesImageCaption(image.attrs.caption), long, "the stored caption reads back whole");
});
