import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { Script } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { openBoardBrowser as openGoalBrowser } from "./board-browser.js";
import { layoutFindings } from "./layout-audit.js";
import { pageText } from "./page-text.js";
import { renderInteractionNextSteps } from "@molis-ai/molis-work-design-system";
import { browserBundle } from "./workbench-browser-module.js";
import { assistantTextHtml } from "@molis-ai/molis-work-app-workbench";
import { agentQuestionHtml } from "@molis-ai/molis-work-app-local-host/testing";

// DESIGN.md → Focus and accessibility: every target is 44px wherever the pointer is coarse (a phone, a phone held sideways, a
// tablet) or the window is a phone's width, and the desktop window's chrome (the title bar's tab strip and the bottom bar) keeps
// one written, scoped exception for fine-pointer windows. This measures both sides on the real shell. Touch windows, 390×844,
// 852×393 and 1024×768: every control of the strip and of the bar is 44px on its short side, the bar and the strip lay out
// cleanly with them. The Assistant's input is the platform's unified composer (unified-input K3): the status circle, conversation
// key, ＋ menu, send and the bell stay 44px targets and
// inside the composer in the states the seeded project does not start in (a current work, with a notice; a new work a plugin
// carries, with who does it and its mode) at the widths where it is tight: 320, 360 and 390px phones and the 640, 667, 740 and
// 852px sideways phones. The ＋ menu holds the scene controls at every width. A tap into the input and away leaves the same
// actions in place. What the next Send carries is the strip above the composer
// (context-program §21.2 point 1), measured with what the bar opens.
// A fine-pointer window of 1280px keeps the sizes the exception names and does not sink below its floor, also in a short window
// and at 700px and 620px.

type Control = { kind: string; area: "strip" | "bar"; label: string; w: number; h: number };
type Part = { name: string; left: number; right: number };
type LineFit = { overflow: number; left: number; right: number; vw: number; toolsInAdd: boolean; input: number; touchRules: boolean; parts: Part[] };

const KINDS: Record<string, string> = {
  "[data-assistant-composer] .mw-composer__input": "assistant input",
  "[data-assistant-composer] [data-composer-add]": "assistant attach",
  "[data-assistant-composer] [data-composer-voice]": "voice input",
  "[data-assistant-composer] [data-composer-send]": "assistant send",
  "[data-assistant-composer] [data-composer-receiver]": "assistant receiver",
  "[data-bar-menu=plugins]": "plugin switcher",
  "[data-bar-menu=projects]": "project",
  "[data-directory-toggle]": "directory toggle",
  "[data-workspace-history]": "history",
  ".tab-item-trigger": "tab",
  ".tab-item-close": "tab close",
  "[data-side-more]": "more tools",
  "[data-side-tool]": "side tool",
  "[data-tab-add]": "add tab",
  "[data-tab-all]": "all tabs",
  "[data-layout-open]": "layout", // 07-S2: the titlebar's one layout button replaces each strip's
  ".tab-view-chip-close": "cover close",
  "[data-assistant-composer] .mw-composer__to [data-tag-remove]": "work chip clear",
  ".assistant-strip-act, .assistant-strip-chip.is-work": "strip chip",
  "[data-assistant-composer] [data-composer-more]": "composer more",
  // A select control is drawn by the platform's select picker: the native select is hidden and its trigger is what is pressed.
  "[data-assistant-composer] .mw-composer__controls :is([data-composer-control], .mw-select-picker__trigger)": "composer control",
  "[data-assistant-composer] [data-compose-menu-toggle]": "delivery toggle",
  "[data-assistant-composer] [data-composer-stop]": "stop",
  "[data-bar-you]": "account",
  "[data-work-state]": "work state",
  "button[data-dialog-open]": "open conversation",
};
/** The parts of the Assistant's composer that exist only in some states; the base screens do not show them. The receiver is one
 * of them: a new conversation has none on its line and names one through 更多 (work-line spec §4). */
const LINE_KINDS = ["assistant receiver", "work chip clear", "strip chip", "composer more", "composer control", "delivery toggle", "stop"];

/** A page object on show, with a passage of it selected: the strip above the line offers the object as a dashed chip with + and
 * carries the passage as a chip with ×, so both of its buttons are measured. */
const PAGE_TITLE = "本周需求说明文档";
const lookAtPage = (on: boolean) => `(() => {
  document.querySelectorAll("[data-test-page-object]").forEach(el => el.remove());
  if (!${on}) return;
  const page = document.createElement("div");
  page.setAttribute("data-test-page-object", "");
  page.style.cssText = "position:fixed;top:60px;left:10px;width:50px;height:20px";
  document.body.append(page);
  page.setAttribute("data-assistant-context", JSON.stringify({ plugin_id: "${builtinPluginUuid("todo")}", object: { kind: "todo_item", id: "touch-targets-page", title: ${JSON.stringify(PAGE_TITLE)} } }));
  page.textContent = "本周需求";
  const range = document.createRange(); range.selectNodeContents(page);
  getSelection().removeAllRanges(); getSelection().addRange(range);
})()`;

/** Every shown control of the strip and of the bar (not what opens from them), with its kind and box. */
const SHELL_CONTROLS = `(() => {
  const kinds = ${JSON.stringify(KINDS)};
  const out = [];
  const roots = [["bar", ".workbench-bar"], ["strip", "nav.tab-strip"], ["strip", ".immersive-titlebar"]];
  for (const [area, root] of roots) {
    for (const el of document.querySelectorAll(root + " :is(button, summary, input, textarea, select, [role=tab], a[href])")) {
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || el.closest("[hidden], [inert], .assistant-panel, .assistant-popover, [data-bar-panel], [data-work-pop], [data-compose-menu], [data-work-lists]")) continue;
      const box = el.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) continue;
      const kind = Object.entries(kinds).find(([selector]) => el.matches(selector))?.[1];
      // What a finger can press: the box, or the empty, absolutely placed ::after a target reaches past its drawn line with (the bell).
      const after = getComputedStyle(el, "::after"), px = (value) => parseFloat(value) || 0, reach = after.content === '""' && after.position === "absolute" && after.pointerEvents !== "none";
      const w = reach ? Math.max(box.width, box.width - px(after.left) - px(after.right)) : box.width, h = reach ? Math.max(box.height, box.height - px(after.top) - px(after.bottom)) : box.height;
      out.push({ kind: kind ?? "unlisted " + el.tagName.toLowerCase() + "." + String(el.className).split(" ")[0], area, label: el.getAttribute("aria-label") || el.textContent.trim().slice(0, 20), w: Math.round(w * 10) / 10, h: Math.round(h * 10) / 10 });
    }
  }
  return out;
})()`;

/** Where the parts of the Assistant's composer sit against its box and the window: nothing may run past either. The ＋ key opens the actions on every width. */
const LINE_FIT = `(() => {
  const composer = document.querySelector("[data-assistant-composer]"), box = composer.querySelector(".mw-composer__box"), pill = box.getBoundingClientRect();
  const parts = [];
  for (const el of composer.querySelectorAll(".mw-composer__to > *, .mw-composer__foot :is(button, select), .assistant-attention")) {
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || el.closest("[data-compose-menu], .mw-composer__controls:not(:has(> *:first-child:not([hidden])))")) continue;
    const b = el.getBoundingClientRect();
    if (b.width < 2 || b.height < 2) continue;
    parts.push({ name: el.getAttribute("data-composer-control") || el.closest(".mw-select-picker")?.querySelector("select")?.dataset.composerControl || String(el.className).split(" ")[0] || el.tagName.toLowerCase(), left: Math.round(b.left * 10) / 10, right: Math.round(b.right * 10) / 10 });
  }
  const add = composer.querySelector("[data-composer-add]");
  return { overflow: Math.max(box.scrollWidth - box.clientWidth, composer.scrollWidth - composer.clientWidth), left: Math.round(pill.left * 10) / 10, right: Math.round(pill.right * 10) / 10, vw: document.documentElement.clientWidth,
    toolsInAdd: Boolean(add?.checkVisibility() && !composer.querySelector("[data-composer-more]")), touchRules: matchMedia("(max-width: 600px), (pointer: coarse)").matches,
    input: Math.round(composer.querySelector(".mw-composer__input").getBoundingClientRect().width * 10) / 10, parts };
})()`;

/** The phone bar's second row (the switcher and the Dock at the start; the residents, a directory button and the project at the end),
 * as boxes in a line: no target may sit on its neighbour and none may leave the window. It is the row of 44px targets that touch
 * one another, so the room it needs is an exact sum of them. */
const ROW_FIT = `(() => {
  const vw = document.documentElement.clientWidth;
  const boxes = [...document.querySelectorAll(".workbench-header :is(button, summary, input, textarea, [role=tab], a[href])")]
    .filter(el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && !el.closest("[hidden], [inert], [data-bar-panel], [data-work-pop], [data-titlebar-tabs]"))
    .map(el => ({ name: el.getAttribute("aria-label") || el.textContent.trim().slice(0, 12), box: el.getBoundingClientRect() }))
    .filter(item => item.box.width >= 2)
    .sort((a, b) => Math.round(a.box.top / 20) - Math.round(b.box.top / 20) || a.box.left - b.box.left);
  let overlap = 0, where = "";
  for (let index = 1; index < boxes.length; index++) {
    if (Math.round(boxes[index - 1].box.top / 20) !== Math.round(boxes[index].box.top / 20)) continue;
    const over = boxes[index - 1].box.right - boxes[index].box.left;
    if (over > overlap) { overlap = over; where = boxes[index - 1].name + " / " + boxes[index].name; }
  }
  const outside = Math.max(0, ...boxes.map(item => Math.max(-item.box.left, item.box.right - vw)));
  return { count: boxes.length, vw, overlap: Math.round(overlap * 10) / 10, where, outside: Math.round(outside * 10) / 10, width: boxes.reduce((sum, item) => sum + item.box.width, 0) };
})()`;

/** Every popover the bar opens, with the controls inside it that are shorter or narrower than 44px. The notifications are fed by
 * an answer to the page's read of them; the strip has a page object to offer. `present` names what must be in the list, so a
 * list that did not open (or lost its buttons) cannot pass by having nothing to measure. */
const POPOVER_CONTENTS: Array<[string, string, string, string[]]> = [
  // K3: who does it, the mode and the Character are the composer's selects now (measured on the bar); the ＋ menu lists files and the `/` commands.
  ["the + menu", "[data-assistant-composer] [data-composer-add]", "[data-assistant-composer] .mw-composer__start [data-compose-menu]", ["[data-composer-files]", "[data-composer-command]"]],
  ["the strip", "[data-assistant-composer] .mw-composer__input", "[data-assistant-context-strip]", [".assistant-strip-act[aria-label^='加入：']", ".assistant-strip-act[aria-label^='移除：']"]],
  ["the notices", "[data-bar-notices]", "[data-notifications]", ["[data-notice-open]", "[data-notice-more]", "[data-notice-mute]", "[data-notice-settings]"]],
  ["the plugin switcher", "[data-bar-menu=plugins]", "[data-plugin-panel]", ["[data-plugin-toggle]", "[data-plugin-find]"]],
  ["the project menu", "[data-bar-menu=projects]", "[data-project-panel]", ["[data-project-choose]", "[data-ml-create-open]", "[data-mainline-all]", "[data-project-more]"]],
  ["project actions", "[data-bar-menu=projects]", "[data-project-actions]", ["[data-project-home]", "[data-directory-open=project-settings]", "[data-work-surface-open=artifacts]"]],
  ["project picker", "[data-bar-menu=projects]", "[data-project-picker]", ["[data-project-find]", "[data-project-choice]"]],
  ["the account menu", "[data-bar-you]", "#mw-account-menu", ["[data-personal-action]", "[data-unified-account-link]", "[data-bar-notices]"]],
  ["work overview", "[data-work-state]", "[data-work-pop]", []],
  ["a suggestion", "", "[data-assistant-next-row]", ["[data-step-offer]"]],
];
/** Search exposes the tile's membership and open-beside actions on both pointer types. */
const findOwnedPlugin = `(() => {
  const panel = document.querySelector("[data-plugin-panel]");
  const tile = panel.querySelector("[data-plugin-tile]:not([hidden]):has([data-plugin-toggle][data-state=added]:enabled)");
  const input = panel.querySelector("[data-plugin-find]");
  input.value = tile.querySelector(".plugin-rail-item > span").textContent.trim();
  input.dispatchEvent(new Event("input", { bubbles: true }));
})()`;
const popoversScript = (floor: number) => `(async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const item = (notification_id, channel_id, literal, more) => ({ notification_id, owner_id: "system.platform", channel_id, partition_id: null, level: "gentle", unseen: true, arrived_at: new Date().toISOString(), from: "平台", text: { literal }, banner: false, ...more });
  const items = [
    item("t1", "confirm", "需要你决定发布时间", { level: "strong", waits: true, work_id: "w1" }),
    item("t2", "reminder", "下午三点的评审", { level: "strong", open: { surface: "${builtinPluginUuid("todo")}", id: "x", title: "评审", project_id: null } }),
    item("t3", "done", "整理待办已完成", { work_id: "w3" }),
  ];
  const real = window.fetch;
  // The notifications come with the page's one attention read (W4-10): the test's replace the person's in its answer.
  window.fetch = (input, init) => /\\/api\\/attention\\b/.test(String(input?.url ?? input)) && !(init && init.method && init.method !== "GET")
    ? real(input, init).then(response => response.json()).then(body => new Response(JSON.stringify({ ...body, notifications: { items, put_off: [] } }), { status: 200, headers: { "content-type": "application/json" } }))
    : real(input, init);
  await new Promise((resolve, reject) => {
    const listen = event => {
      if (!event.detail?.notifications?.items.some(one => one.notification_id === "t1")) return;
      clearTimeout(timer); document.removeEventListener("molis-work:attention", listen); resolve();
    };
    const timer = setTimeout(() => { document.removeEventListener("molis-work:attention", listen); reject(new Error("Test notifications did not reach the page")); }, 10000);
    document.addEventListener("molis-work:attention", listen);
    document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"));
  });
  const out = {};
  for (const [name, button, popover, present] of ${JSON.stringify(POPOVER_CONTENTS)}) {
    // A suggestion has no button: a plugin's page hands one over and it waits above the bar.
    const opener = button ? document.querySelector(button) : { isConnected: true, click() {}, hidden: false };
    if (!opener || !opener.isConnected) { out[name] = null; continue; }
    if (name === "the notices") document.querySelector("[data-bar-you]").click();
    if (button && !opener.checkVisibility()) { out[name] = null; continue; }
    // The strip shows while the input has focus.
    if (button) { if (opener.matches("input, textarea")) opener.focus(); else opener.click(); }
    else window.dispatchEvent(new CustomEvent("molis:assistant-message", { detail: { message_id: "touch-offer", purpose: "suggest", source: { surface: "${builtinPluginUuid("todo")}", title: "待办" }, text: "整理本周的待办" } }));
    await wait(300);
    // Its program is fetched the first time.
    if (name === "the notices") for (let tries = 0; tries < 50 && !document.querySelector(popover)?.checkVisibility(); tries++) await wait(100);
    if (name === "the plugin switcher") ${findOwnedPlugin};
    if (name === "project actions") document.querySelector("[data-project-more]").click();
    if (name === "project picker") document.querySelector("[data-project-choose]").click();
    const pop = document.querySelector(popover);
    const shown = !!pop && !pop.hidden && pop.checkVisibility();
    const controls = shown ? [...pop.querySelectorAll("button, summary, a[href], input, select, textarea, [role=menuitem], [role=option]")].filter(el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) : [];
    out[name] = {
      shown, missing: present.filter(selector => !controls.some(el => el.matches(selector))),
      small: controls.map(el => { const box = el.getBoundingClientRect(); return { cls: String(el.className).split(" ")[0] || el.tagName.toLowerCase(), label: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 16), w: Math.round(box.width), h: Math.round(box.height) }; }).filter(item => Math.min(item.w, item.h) < ${floor}),
    };
    if (name === "the notices") document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true, cancelable: true}));
    else if (shown && button) { if (opener.matches("input, textarea")) opener.blur(); else opener.click(); }
    await wait(120);
  }
  window.fetch = real;
  return out;
})()`;

/** The page's account status with the login expired: the Host's own answer plus the person and `expired` (personal-menu's BLIND-10 probe
 * answers the same way). Only this page's later status reads are changed; nothing is sent to the Host. */
const EXPIRED_STATUS = `(() => {
  const real = window.fetch;
  window.fetch = (input, init) => new URL(String(input?.url ?? input), location.href).pathname === "/api/personal/status"
    ? real(input, init).then(response => response.json()).then(body => Response.json({ ...body, configured: true, expired: true,
      identity: body.identity ?? { userId: "test-alice", displayName: "测试用户", email: "alice@example.test" } }))
    : real(input, init);
  const channel = new BroadcastChannel("molis-work-account"); channel.postMessage("changed"); channel.close();
})()`;

/** The composer as a person sees it around typing: where it ends, and whether ＋ is the only tool opener. */
const TYPING = `(() => {
  const composer = document.querySelector("[data-assistant-composer]"), pill = composer.querySelector(".mw-composer__box").getBoundingClientRect(), send = composer.querySelector("[data-composer-send]").getBoundingClientRect();
  const add = composer.querySelector("[data-composer-add]");
  return { toolsInAdd: Boolean(add?.checkVisibility() && !composer.querySelector("[data-composer-more]")), overflow: composer.scrollWidth - composer.clientWidth, sendRight: Math.round(send.right), pillRight: Math.round(pill.right),
    focused: document.activeElement?.matches("[data-assistant-composer] .mw-composer__input") === true };
})()`;

/** The menus the strip opens, as a person opens them: the "+" of the strip (open a plugin), the layout button, a right-click on a tab (it makes
 * a group, so that the group's own menu has a label to open from). `rows` are the menu's rows (their size is the menu's), the rest are what sits
 * in them: the name input and the colour swatches of a group. */
type SwitcherOps = { floor: number; tileHeight: number; textRoom: number; buttons: Array<{ label: string; w: number; h: number; shown: boolean; inside: boolean }> };
type StripMenu = { shown: boolean; missing: string[]; rows: number[]; parts: Array<{ label: string; w: number; h: number; dot?: number }> };
const STRIP_MENUS = `(async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const tabMenu = document.querySelector("[data-workspace-tab-menu]"), layout = document.querySelector("[data-workspace-layout]"), plus = document.querySelector("[data-workspace-open-menu]");
  const close = async () => { for (const menu of [tabMenu, layout, plus]) if (menu.matches(":popover-open")) menu.hidePopover(); await wait(100); };
  const read = (menu, present) => {
    const shown = menu.matches(":popover-open");
    const controls = shown ? [...menu.querySelectorAll("button, summary, a[href], input")].filter(el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) : [];
    // A colour swatch is a target with a dot drawn inside it (::before): the dot is what a person sees, the box is what answers to a finger.
    // A field in a group (＋'s search, 07-S2) answers to the whole group, its label: that box is its target.
    const size = (el) => { const box = (el.closest(".mw-input-group") || el).getBoundingClientRect(), swatch = (el.dataset.tabMenuAction || "").startsWith("color-");
      return { label: el.dataset.tabMenuAction || el.dataset.layoutSplit || el.dataset.layoutAction || el.tagName.toLowerCase(), w: Math.round(box.width), h: Math.round(box.height),
        dot: swatch ? Math.round(parseFloat(getComputedStyle(el, "::before").width)) : undefined }; };
    const isRow = (el) => el.matches("[data-layout-split], [data-layout-action], [data-tab-menu-action]:not([data-tab-menu-action^=color-])");
    return { shown, missing: present.filter(selector => !controls.some(el => el.matches(selector))), rows: controls.filter(isRow).map(el => Math.round(el.getBoundingClientRect().height)), parts: controls.filter(el => !isRow(el)).map(size) };
  };
  const out = {};
  document.querySelector(".tab-add-button").click(); await wait(300);
  // 07-S2: ＋ has a menu of its own that only opens plugins; the project home has its own fixed tab.
  out["the open-plugin menu"] = read(plus, ["[data-tab-menu-action^=open-]", "input"]); await close();
  document.querySelector("[data-layout-open]").click(); await wait(300);
  out["the layout menu"] = read(layout, ["[data-layout-split=right]", "[data-layout-split=bottom]"]); await close();
  document.querySelector("[data-tab-id] .tab-item-trigger").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); await wait(300);
  out["a tab's menu"] = read(tabMenu, ["[data-tab-menu-action=pin]", "[data-tab-menu-action=new-group]", "[data-tab-menu-action=close]"]);
  tabMenu.querySelector("[data-tab-menu-action=new-group]")?.click(); await wait(300); await close();
  document.querySelector("[data-tab-group-toggle]")?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); await wait(300);
  out["a tab group's menu"] = read(tabMenu, ["input", "[data-tab-menu-action^=color-]", "[data-tab-menu-action=ungroup]"]); await close();
  return out;
})()`;

/** The one line over the opened conversation (what is being talked about, and its keys), opened from the expand key inside the input. */
type PanelHeader = { shown: boolean; height: number; title: number; whole: boolean; controls: Array<{ label: string; w: number; h: number; inside: boolean }> };
const PANEL_HEADER = `(async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  document.querySelector("button[data-dialog-open]")?.click(); await wait(800);
  const panel = document.querySelector("[data-assistant-panel]"), bar = panel.querySelector("[data-assistant-head]"), box = panel.getBoundingClientRect();
  const controls = [...bar.querySelectorAll(".assistant-head-actions > button")].filter(el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })).map(el => {
    const at = el.getBoundingClientRect(), b = at;
    return { label: el.getAttribute("aria-label") || String(el.className).split(" ")[0], w: Math.round(b.width), h: Math.round(b.height), inside: at.left >= box.left - 1 && at.right <= box.right + 1 };
  });
  const title = panel.querySelector("[data-assistant-head-title]");
  const out = { shown: !panel.hidden, height: Math.round(bar.getBoundingClientRect().height), title: title ? Math.round(title.clientWidth) : 0, whole: !!title && title.scrollWidth <= title.clientWidth + 1, controls };
  panel.querySelector("[data-assistant-panel-close]").click(); await wait(200);
  return out;
})()`;

/** The body of the opened Assistant panel: what the panel really shows with a current work (the details pane with its blocks and the list
 * of all works), and every kind of control the island can put into a thread or the details of a work. The latter are read from the
 * Assistant module before minification and put into the thread one each, because the states that make a person's work
 * produce them (a reply with code, a link, a question, an approval, a step list, a usage budget) need a model. A control is a target by
 * its box, except what sits inside a sentence: a link is as wide as its words and its box is 44px tall; an object chip's box is the chip,
 * and what is 44px is the area that answers to a finger (read by hit testing above and below it). */
/** The next steps above the input as the Host draws them for a work: a step that waits on the person, plain ones and the fold. */
const NEXT_STEPS_HTML = renderInteractionNextSteps([
  { id: "question:q1", label: "去回答（2 题）", source: "等你回答", primary: false, waiting: true, waitingLabel: "等你：" },
  { id: "card:c1:run", label: "记成待办：整理周报", source: "来自操作卡", primary: false },
  { id: "open:page:p1", label: "打开「周报」", source: "这一轮做出的结果", primary: false },
  { id: "retry", label: "用同样的话再试一次", source: "整理周报", primary: false },
], "下一步", { max: 3, more: count => `还有 ${count} 项` });
type BodyControl = { cls: string; w: number; h: number; hit?: boolean };
type PanelBody = { real: Record<string, BodyControl[]>; made: BodyControl[]; kinds: number; overflow: number };
// The same attachment can be a button or plain text, and a block heading can be a summary or a paragraph.
// Enumerate the interactive branches before the bundler renames the element factory and pools its strings.
function panelClientKinds() {
  const source = ts.createSourceFile("island.js", browserBundle("browser/assistant/island"), ts.ScriptTarget.Latest);
  const controls = new Set(["button", "summary", "a", "input", "select", "textarea", "label"]);
  const kinds: [string, string][] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^el\d*$/.test(node.expression.text)) {
      const [tag, classes] = node.arguments;
      const base = classes && ts.isBinaryExpression(classes) && classes.operatorToken.kind === ts.SyntaxKind.PlusToken ? classes.left : classes;
      if (tag && base && ts.isStringLiteral(base) && (base.text.startsWith("assistant-") || base.text.startsWith("mw-"))) {
        for (const option of ts.isConditionalExpression(tag) ? [tag.whenTrue, tag.whenFalse] : [tag]) {
          if (ts.isStringLiteral(option) && controls.has(option.text)) kinds.push([option.text, base.text]);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return kinds;
}
const PANEL_CLIENT_KINDS = panelClientKinds();
const PANEL_HOST_CONTROLS = assistantTextHtml('[link](https://example.test) 「固定资料」\n\n```ts\n' + 'const value = 1;\n'.repeat(20) + '```', [
  { title: '固定资料', subject: { kind: 'page', id: 'fixed-page' }, relation: 'material', state: 'current',
    open: { surface: builtinPluginUuid("pages"), id: 'fixed-page' }, recorded_revision: null, current_revision: null, recorded_at: '' },
], text => text) + agentQuestionHtml({ pending_id: 'touch-question', kind: 'clarify', prompt: '怎么继续？',
  options: [{ value: 'one', label: '继续整理' }], allows_free_text: true }, text => text);
const PANEL_BODY = `(async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  document.querySelector("button[data-dialog-open]")?.click(); await wait(800);
  const panel = document.querySelector("[data-assistant-panel]");
  const sizes = (root) => [...root.querySelectorAll("button, summary, a[href], input, select, textarea, [role=tab]")]
    .filter(el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && !el.closest("[data-test-made]"))
    .map(el => { const b = el.getBoundingClientRect(); return { cls: el.tagName.toLowerCase() + "." + String(el.className).split(" ").join("."), w: Math.round(b.width), h: Math.round(b.height) }; })
    .filter(item => item.w >= 2 && item.h >= 2);
  const real = {};
  if (panel.dataset.side !== "open") panel.querySelector("[data-assistant-side-toggle]").click();
  await wait(500);
  // The details of the work (its blocks and actions) open over the information column from 更多 › 详情 (36A-3).
  panel.querySelector("[data-info-details-open]").click(); await wait(400);
  real["the details"] = sizes(panel.querySelector("[data-info-details]"));
  panel.querySelector("[data-info-details-close]").click(); await wait(200);
  panel.querySelector("[data-assistant-works-toggle]").click(); await wait(300);
  real["all works"] = sizes(panel.querySelector("[data-assistant-works]"));
  panel.querySelector("[data-assistant-works-toggle]").click(); await wait(200);
  const source = [...document.scripts].find(script => /molis-work-workbench\\.js/.test(script.src));
  if (!source) throw new Error('The actual workbench client must be present');
  const response = await fetch(source.src); if (!response.ok) throw new Error('The workbench client must load');
  const text = await response.text(); if (!text.trim()) throw new Error('The workbench client must not be empty');
  const kinds = new Map(${JSON.stringify(PANEL_CLIENT_KINDS)}.map(([tag, classes]) => [tag + '.' + classes, [tag, classes]]));
  const rendered = document.createElement('template'); rendered.innerHTML = ${JSON.stringify(PANEL_HOST_CONTROLS)};
  for (const element of rendered.content.querySelectorAll('button, summary, a[href], input, select, textarea, label')) {
    if (!element.className) continue;
    const tag = element.tagName.toLowerCase(), classes = element.className;
    kinds.set(tag + '.' + classes, [tag, classes]);
  }
  // RING-06: built clients remove JavaScript trivia; every control still gets measured. The bundler renames the helper where
  // a factory takes it as a parameter (\`el2\`, \`el3\`), so those calls are read too.
  for (const match of text.matchAll(/\\bel\\d*\\(\\s*"(button|summary|a|input|select|textarea|label)"\\s*,\\s*"((?:assistant|mw)-[^"]*)"/g)) kinds.set(match[1] + "." + match[2], [match[1], match[2]]);
  const thread = panel.querySelector(".assistant-thread");
  if (panel.dataset.side === "open" && panel.dataset.layout === "drawer") panel.querySelector("[data-assistant-side-toggle]").click();
  await wait(300);
  // The panel's own markup holds controls that the island shows only in some states of a work (pause, resume and stop, in the details and
  // on the strip above the thread; the jump to what waits). They are shown here, with a word in them, and put back.
  const waiting = [...panel.querySelectorAll("[data-assistant-strip], [data-assistant-control], [data-assistant-jump]")];
  const hiddenBefore = waiting.map(el => [el.hidden, el.textContent]);
  waiting.forEach(el => { el.hidden = false; if (!el.textContent.trim()) el.textContent = "文字"; });
  await wait(200);
  // The island draws itself again whenever its work is read again, which puts them away: measured as they are shown.
  waiting.forEach(el => { el.hidden = false; });
  real["what a work shows when it runs"] = sizes(panel).filter(item => /assistant-control|assistant-jump|mw-btn/.test(item.cls));
  waiting.forEach((el, index) => { el.hidden = hiddenBefore[index][0]; el.textContent = hiddenBefore[index][1]; });
  // The next steps above the input (the suggestion there is measured with the popovers), drawn into the row and put back.
  const nextRow = document.querySelector("[data-assistant-next-row]"), rowBefore = [nextRow.hidden, nextRow.innerHTML];
  nextRow.innerHTML = ${JSON.stringify(NEXT_STEPS_HTML)}; nextRow.hidden = false; await wait(200);
  real["the next steps"] = sizes(nextRow);
  [nextRow.hidden, nextRow.innerHTML] = rowBefore;
  const holder = document.createElement("div"); holder.className = "assistant-rich"; holder.setAttribute("data-test-made", "");
  const made = [];
  for (const [tag, classes] of kinds.values()) {
    const row = document.createElement("p"); row.style.cssText = "margin:0 0 12px;position:relative";
    let control;
    if (tag === "label") { control = document.createElement("label"); control.className = classes; const box = document.createElement("input"); box.type = "radio"; control.append(box, document.createTextNode("一个选项")); }
    else { control = document.createElement(tag); control.className = classes; if (tag === "a") { control.href = "https://example.com"; control.textContent = "链接"; } else if (tag === "select") control.append(new Option("一个选项")); else if (tag !== "input" && tag !== "textarea") control.textContent = "文字"; }
    if (/assistant-link|assistant-inline-object/.test(classes)) row.append("前面的话 ", control, " 后面的话"); else row.append(control);
    holder.append(row); made.push([tag, classes, control]);
  }
  thread.append(holder); thread.scrollTop = 0; await wait(200);
  const out = made.map(([tag, classes, drawn]) => {
    // A select is drawn as a picker: the button that opens it is the target (the native select is hidden).
    const control = drawn.closest(".mw-select-picker")?.querySelector(".mw-select-picker__trigger") ?? drawn;
    control.scrollIntoView({ block: "center", behavior: "instant" }); const b = control.getBoundingClientRect();
    const seen = [];
    const hits = (y) => { const at = document.elementFromPoint(b.left + b.width / 2, y); seen.push(at ? at.tagName.toLowerCase() + "." + String(at.className).split(" ")[0] : "nothing"); return !!at && (at === control || control.contains(at)); };
    const inline = /assistant-inline-object/.test(classes);
    const hit = inline ? [hits(b.top + b.height / 2 - 21), hits(b.top + b.height / 2 + 21)].every(Boolean) : undefined;
    return { cls: tag + "." + classes.split(" ").join(".") + (hit === false ? " (hit " + seen.join(" / ") + ")" : ""), w: Math.round(b.width), h: Math.round(b.height), hit };
  });
  const result = { real, made: out, kinds: kinds.size, overflow: thread.scrollWidth - thread.clientWidth, script: text };
  holder.remove();
  panel.querySelector("[data-assistant-panel-close]").click(); await wait(200);
  return result;
})()`;

/** A finding that is about the strip or the bar (the page behind them has its own audits). */
const IN_SHELL = /bar-composer|assistant-composer|mw-bar-circle|mw-bar-tool|work-state|bar-panel|workbench-header|workbench-bar|bar-start|bar-end|tab-view-chip|tab-item|tab-strip|tab-add|tab-split|workspace-history/;

type Browser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;

/** What a phone's list of side views was asked about a Home tool (see assertHomeToolsReachable). */
type HomeToolPhone = {
  count: number;
  left: boolean;
  right: boolean;
  sideways: boolean;
  inList: boolean;
  stayed: boolean;
};

/** ISSUE-30: the Home tools must accept a press at their top, middle and bottom, including in the overflow menu. */
async function assertHomeToolsReachable(browser: Browser, width: number): Promise<void> {
  const report = await browser.evaluate<{ count: number; blocked: string[]; phone: HomeToolPhone | null; restored: boolean }>(`(async () => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const tools = [...document.querySelectorAll('[data-side-tool][data-side-keys]:not([hidden])')];
    const before = tools.map(tool => tool.getAttribute("aria-pressed"));
    const more = document.querySelector('[data-side-more]');
    const overflow = tools.some(tool => tool.hasAttribute('data-tucked'));
    if (overflow) { more.click(); await frame(); }
    const strip = document.querySelector('.side-tools-menu:popover-open');
    const rows = [...(strip?.querySelectorAll('button') || [])];
    const nodes = tools.map(tool => tool.hasAttribute('data-tucked')
      ? rows.find(row => row.textContent.trim() === tool.ariaLabel) : tool);
    const stayed = () => tools.every((tool,i) => tool.getAttribute("aria-pressed") === before[i]);
    const blocked = nodes.flatMap((el, i) => {
      if (!el) return ['Missing ' + tools[i].ariaLabel];
      el.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      const r = el.getBoundingClientRect(), x = r.left + r.width / 2, style = getComputedStyle(el);
      const inside = r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
      const over = [r.top + 2, r.top + r.height / 2, r.bottom - 2].map(y => document.elementFromPoint(x, y)).filter(at => !el.contains(at));
      if (inside && !el.disabled && style.pointerEvents !== 'none' && !over.length) return [];
      const name = el.textContent.trim() || el.getAttribute('aria-label') || el.parentElement.title;
      // What is in the way, for whoever reads the failure.
      return [name + ' ' + Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + '×' + Math.round(r.height) + ' in ' + innerWidth + '×' + innerHeight
        + (over.length ? ' under ' + over.map(at => at ? at.tagName.toLowerCase() + '.' + String(at.className).split(' ')[0] : 'nothing').join(' / ') : '')];
    });
    let phone = null;
    const button = nodes[0] ?? null;
    if (button && matchMedia('(max-width: 600px)').matches) {
      const ordered = rows;
      const box = button.getBoundingClientRect(), listBox = strip.getBoundingClientRect();
      // The keys are cancelable, as a real press is: the list takes them (preventDefault), so the page's roving focus does not
      // move the focus a second time.
      let left = true, right = true;
      const at = ordered.indexOf(button);
      if (ordered.length > 1) {
        const from = ordered[(at + 1) % ordered.length];
        from.focus({ preventScroll: true });
        from.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
        left = document.activeElement === button;
        button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
        right = document.activeElement === from;
      }
      phone = { count: ordered.length, left, right, sideways: strip.scrollWidth > strip.clientWidth + 1, stayed: stayed(),
        inList: box.left >= listBox.left - 0.5 && box.right <= listBox.right + 0.5 && listBox.left >= 0 && listBox.right <= innerWidth };
    }
    let restored = stayed();
    if (overflow) {
      document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await frame();
      restored = restored && !strip.matches(':popover-open') && document.activeElement === more;
    }
    document.activeElement?.blur();
    return { count: nodes.length, blocked, phone, restored };
  })()`);
  assert.ok(report.count > 0, "the current Home tools are present");
  assert.deepEqual(report.blocked, [], "Home tools, in the side's list, are neither clipped nor covered, including their target's top and bottom");
  assert.equal(report.restored, true, "the side and its list are back as they were before the shell is measured");
  const phone = report.phone;
  if (!phone) return;
  assert.equal(phone.sideways, false, `ISSUE-30 / BL-phone-home-tools-stay-visible: a phone's list of side views does not scroll sideways (${width}px)`);
  assert.equal(phone.inList, true, `ISSUE-30 / BL-phone-home-tools-stay-visible: the Home tool is inside the list, and the list inside the window (${width}px)`);
  if (phone.count > 1) {
    assert.equal(phone.left, true, `ISSUE-30 07-AUDIT: ↑ from the view drawn after the Home tool reaches it (${width}px)`);
    assert.equal(phone.right, true, `ISSUE-30 07-AUDIT: ↓ from the Home tool goes to the view drawn after it (${width}px)`);
    assert.equal(phone.stayed, true, `POLISH-05: the arrow keys in the list move the focus only; the side still shows the view it showed (${width}px)`);
  }
}

/** The windows of one test: open a size on a path, measure the shell, and put the Assistant line in a state. */
function windowsOf(browser: Browser, scheme: "light" | "dark", touch: boolean) {
  const { command, sessionId, evaluate, waitFor, navigate, origin, projectId } = browser;
  const short = (control: Control) => Math.min(control.w, control.h);
  const settle = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 150))))");
  const start = async () => {
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }, { name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
    if (touch) await command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, sessionId);
    // A page nobody has focused answers `:focus` to nothing: the phone's typing rule needs a focused page to be seen at all.
    await command("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
  };
  const open = async (width: number, height: number, path: string, ready: string) => {
    await command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: touch }, sessionId);
    await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/${path}` }, sessionId));
    await waitFor(`${ready} && !!document.querySelector('[data-bar-menu=projects]')`, 20_000);
    // Text widths feed the Dock's fold; wait for the fonts, but a slow machine's font load is not what is under test.
    await waitFor("document.fonts.status === 'loaded'", 10_000).catch(() => undefined);
    assert.equal(await evaluate("document.documentElement.dataset.resolvedTheme"), scheme, "the page follows the emulated scheme");
    assert.equal(await evaluate(`matchMedia('(pointer: coarse)').matches`), touch, `the window is a ${touch ? "coarse" : "fine"}-pointer one`);
    // The Dock folds what does not fit after its first paint; let it settle before measuring.
    await settle();
    await assertHomeToolsReachable(browser, width);
    return evaluate<Control[]>(SHELL_CONTROLS);
  };
  // The directory's resize grip runs the full height of the window's grid and crosses the bar between 601 and about 900px wide
  // whatever the control sizes are; it is not what is measured here.
  const shellFindings = async () => (await layoutFindings(evaluate)).filter(finding => IN_SHELL.test(`${finding.a ?? ""} ${finding.b ?? ""}`) && !/tree-resizer/.test(`${finding.a ?? ""} ${finding.b ?? ""}`));

  /** Inspect the bar and the actual choices reached through ＋ on every width. */
  const line = async (name: string, actions: string[], floor: number, chipWidthFree = false, insidePill = true) => {
    if (actions.includes("new")) await waitFor("document.querySelector('[data-assistant-head]')?.dataset.about !== 'new' && document.querySelector('[data-assistant-head-title]')?.textContent", 10_000);
    await waitFor("document.querySelector('[data-assistant-composer] [data-composer-add]')?.checkVisibility()", 10_000);
    await evaluate(lookAtPage(false));
    let bar: Control[] = [];
    let kinds = new Set<string>();
    let fit = await evaluate<LineFit>(LINE_FIT);
    const expected = ["assistant attach", "assistant input", "assistant send"];
    for (let attempt = 0; attempt < 5; attempt++) {
      await settle();
      bar = (await evaluate<Control[]>(SHELL_CONTROLS)).filter(control => control.area === "bar");
      kinds = new Set(bar.map(control => control.kind));
      fit = await evaluate<LineFit>(LINE_FIT);
      if (expected.every(kind => kinds.has(kind))) break;
    }
    assert.deepEqual(expected.filter(kind => !kinds.has(kind)), [], `${name}: every part of the state is there to measure (toolsInAdd: ${fit.toolsInAdd})`);
    const small = (control: Control) => (chipWidthFree && LINE_KINDS.includes(control.kind) ? control.h : short(control)) < floor;
    assert.deepEqual(bar.filter(small).map(control => `${control.kind} 「${control.label}」 ${control.w}×${control.h}`), [], `${name}: no control of the bar is under ${floor}px`);
    assert.deepEqual(bar.filter(control => control.kind.startsWith("unlisted")).map(control => control.kind), [], `${name}: every control is a known one`);
    if (insidePill) {
      assert.ok(fit.overflow <= 1, `${name}: the composer does not overflow (by ${fit.overflow}px; ${JSON.stringify(fit)})`);
      assert.deepEqual(fit.parts.filter(part => part.left < fit.left - 1 || part.right > fit.right + 1 || part.right > fit.vw).map(part => `${part.name} ${part.left}–${part.right}`), [],
        `${name}: every part of the composer is inside its box (${fit.left}–${fit.right}) and the window (${fit.vw})`);
    }
    assert.ok(fit.input >= (floor >= 44 ? 44 : 28), `${name}: the input keeps its box (${fit.input}px)`);
    assert.equal(fit.toolsInAdd, true, `${name}: ＋ is the only tools button`);
    if (actions.includes("new")) assert.equal(kinds.has("work chip clear") || kinds.has("assistant receiver"), false, `${name}: no conversation chip`);
    await browser.click("[data-assistant-composer] [data-composer-add]");
    await waitFor("document.querySelector('[data-assistant-composer] [data-composer-control=conversations]')?.checkVisibility()");
    await settle();
    const opened = await evaluate<{ ids: string[]; small: string[]; outside: string[] }>(`(() => {
      const controls = [...document.querySelectorAll("[data-assistant-composer] [data-compose-menu] [data-composer-control]")].filter(el => el.checkVisibility());
      const name = el => el.dataset.composerControl;
      return { ids: controls.map(name), small: controls.filter(el => Math.min(el.getBoundingClientRect().width, el.getBoundingClientRect().height) < ${floor}).map(name),
        outside: controls.filter(el => { const b = el.getBoundingClientRect(); return b.left < 0 || b.right > document.documentElement.clientWidth + 1 || b.top < 0; }).map(name) };
    })()`);
    await browser.click("[data-assistant-composer] [data-composer-add]");
    await settle();
    assert.deepEqual(actions.filter(id => !opened.ids.includes(id)), [], `${name}: expected controls in ＋ (${opened.ids})`);
    assert.deepEqual(opened.small, [], `${name}: actions keep ${floor}px targets`);
    assert.deepEqual(opened.outside, [], `${name}: inside the window`);
    return { fit, expected };
  };

  /** A tap into the input and away again, as a person does to type and dismiss the keyboard: the composer comes back as it was,
   * with the same tools and inside its box. */
  const typeAndLeave = async (name: string, before: LineFit) => {
    type Typing = { toolsInAdd: boolean; overflow: number; sendRight: number; pillRight: number; focused: boolean };
    await evaluate(`document.querySelector("[data-assistant-composer] .mw-composer__input").focus()`);
    await settle();
    const typing = await evaluate<Typing>(TYPING);
    await evaluate(`document.querySelector("[data-assistant-composer] .mw-composer__input").blur()`);
    await settle();
    const after = await evaluate<Typing>(TYPING);
    assert.equal(typing.focused, true, `${name}: the input has focus while typing`);
    assert.deepEqual([typing.toolsInAdd, after.toolsInAdd], [before.toolsInAdd, before.toolsInAdd], `${name}: the tools do not change with focus (typing: ${JSON.stringify(typing)})`);
    assert.ok(after.overflow <= 1, `${name}: and it does not overflow (by ${after.overflow}px)`);
    assert.ok(after.sendRight <= after.pillRight + 1, `${name}: send ends inside the box (${after.sendRight} of ${after.pillRight})`);
  };

  const carriedByCoding = async () => {
    await evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { new: true } }))`);
    await waitFor("document.querySelector('[data-assistant-panel-close]')?.checkVisibility()");
    await browser.click("[data-assistant-more]");
    await browser.click("[data-info-details-open]");
    // The default executor renders first. Wait for the actual plugin offer before choosing it.
    const who = pageText("zh")("workbench.assistant-island.who-does");
    const coding = `[...document.querySelectorAll('[data-assistant-panel] .assistant-segmented[role=group]')]
      .find(group => group.getAttribute("aria-label") === ${JSON.stringify(who)})?.querySelectorAll(".assistant-segment:enabled")`;
    const offer = `[...(${coding} ?? [])].find(one => one.textContent.includes("Coding"))`;
    await waitFor(`${offer}?.checkVisibility()`, 15_000);
    await evaluate(`${offer}.click()`);
    await waitFor(`${offer}?.getAttribute("aria-pressed") === "true"`);
    await waitFor("document.querySelector('[data-assistant-composer] [data-composer-receiver]')?.textContent.includes('Coding')");
    await browser.click("[data-assistant-panel-close]");
    await waitFor("document.querySelector('[data-assistant-panel]').hidden");
  };

  /** A send without a model keeps the work, which the island remembers as this viewer's current work. */
  const makeCurrentWork = () => evaluate(`(async () => {
    const api = ${JSON.stringify(`/projects/${projectId}/api/assistant`)};
    await fetch(api + "/send", { method: "POST", headers: { ...(globalThis.molisWorkControlHeaders?.() || {}), "content-type": "application/json" },
      body: JSON.stringify({ text: "整理一下本周的待办", request_id: "touch-targets-1" }) });
    const { items: works } = await fetch(api + "/works").then(response => response.json());
    localStorage.setItem(${JSON.stringify(`molis.assistant.current:${projectId}`)}, works[0].work_id);
  })()`);

  /** The rows of the "+" menu, as a person who opens it sees them. */
  const moreLabels = () => evaluate<string[]>(`(async () => {
    const attach = document.querySelector("[data-assistant-composer] [data-composer-add]"), more = document.querySelector("[data-assistant-composer] .mw-composer__start [data-compose-menu]");
    attach.click(); await new Promise((resolve) => setTimeout(resolve, 300));
    const labels = [...more.querySelectorAll("[role=menuitem]")].map((row) => [(row.querySelector("[id$='-label']") || row.querySelector("[data-slot=menu-item-label]")).textContent, row.querySelector(".mw-menu__shortcut")?.textContent].filter(Boolean).join(" "));
    attach.click();
    return labels;
  })()`);

  /** The bar's second row against the window, and the Dock's fold against its list: what a window of this width shows must fit and be reachable. */
  const rowFit = () => evaluate<{ count: number; vw: number; overlap: number; where: string; outside: number; width: number }>(ROW_FIT);
  /** Opens every popover of the bar and the strip (the page has an object on show for it) and reports what is in each and which controls are under 44px. */
  const popovers = async (floor: number) => {
    await evaluate(lookAtPage(true));
    await settle();
    return evaluate<Record<string, { shown: boolean; missing: string[]; items: Array<{ pin: string; h: number }>; small: Array<{ cls: string; label: string; w: number; h: number }> } | null>>(popoversScript(floor));
  };
  /** The account menu once the login has expired (BLIND-10): 重新登录 becomes the menu's bounded primary button (`mw-btn--md`), whose own
   * size rule must not undercut the coarse-pointer floor. The Host's real status answer is kept (its generation too, so the page stays)
   * with the person and `expired` added, and the page is told the way another tab's check tells it. */
  const expiredLogin = async () => {
    await evaluate(EXPIRED_STATUS);
    await waitFor("!!document.querySelector('#mw-account-menu [data-account-renew][data-expired]')", 10_000);
    await evaluate(`document.querySelector("[data-bar-you]").click()`);
    await waitFor("!document.querySelector('#mw-account-menu').hidden");
    await settle();
    return evaluate<{ label: string; primary: boolean; shown: boolean; w: number; h: number }>(`(() => {
      const button = document.querySelector("#mw-account-menu [data-personal-action=login]"), box = button.getBoundingClientRect();
      return { label: button.textContent.trim(), primary: button.classList.contains("mw-btn--primary"), shown: button.checkVisibility(), w: Math.round(box.width), h: Math.round(box.height) };
    })()`);
  };
  /** Measure both controls on a search result and ensure its title leaves room for them. */
  const switcherOps = async () => {
    await evaluate(`(async () => { document.querySelector("[data-bar-menu=plugins]").click(); await new Promise(resolve => setTimeout(resolve, 400)); })()`);
    await evaluate(findOwnedPlugin);
    const out: Record<string, SwitcherOps | null> = {};
    for (const [kind, selector] of [["a plugin the project has", "[data-plugin-tile]:not([hidden]):has([data-plugin-toggle][data-state=added]:enabled)"]] as const) {
      const point = await evaluate<{ x: number; y: number } | null>(`(() => {
        const tile = document.querySelector(${JSON.stringify("[data-plugin-panel] " + selector)}); if (!tile) return null;
        tile.scrollIntoView({ block: "center", behavior: "instant" });
        const box = tile.querySelector(":scope > .plugin-rail-item").getBoundingClientRect(); return { x: box.left + box.width / 3, y: box.top + box.height / 2 };
      })()`);
      if (!point) { out[kind] = null; continue; }
      await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y }, sessionId);
      await evaluate(`new Promise(resolve => setTimeout(resolve, 500))`);
      out[kind] = await evaluate<SwitcherOps>(`(() => {
        const tile = document.elementFromPoint(${point.x}, ${point.y})?.closest(".plugin-rail-tile"), popover = document.querySelector("[data-plugin-panel]");
        const item = tile.querySelector(":scope > .plugin-rail-item"), ops = tile.querySelector(":scope > .plugin-rail-ops"), box = tile.getBoundingClientRect();
        const itemBox = item.getBoundingClientRect(), opsBox = ops.getBoundingClientRect();
        return { floor: parseFloat(getComputedStyle(popover).getPropertyValue("--control-h")), tileHeight: Math.round(box.height),
          buttons: [...ops.querySelectorAll(":scope > button")].map(button => { const b = button.getBoundingClientRect();
            return { label: button.hasAttribute("data-rail-beside") ? "open beside" : "add or remove", w: Math.round(b.width), h: Math.round(b.height), shown: parseFloat(getComputedStyle(button).opacity) > 0 && getComputedStyle(button).transform === "none",
              inside: b.top >= box.top - 0.5 && b.bottom <= box.bottom + 0.5 && b.right <= box.right + 0.5 }; }),
          textRoom: Math.round((opsBox.left - (itemBox.right - parseFloat(getComputedStyle(item).paddingRight))) * 10) / 10 };
      })()`);
    }
    await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 }, sessionId);
    await evaluate(`document.querySelector("[data-bar-menu=plugins]").click()`);
    return out;
  };
  /** The menus the strip opens (open plugin, layout, a tab, a tab group) and the opened Assistant panel's tab bar. */
  const stripMenus = () => evaluate<Record<string, StripMenu>>(STRIP_MENUS);
  const panelHeader = () => evaluate<PanelHeader>(PANEL_HEADER);
  const panelBody = async () => {
    const {script,...body} = await evaluate<PanelBody & {script:string}>(PANEL_BODY);
    // Parse the exact bytes fetched by this browser without bypassing or relaxing its CSP.
    new Script(script);
    return body;
  };

  /**
   * The heights of the visible `mw-menu` items on the specimen board, which shows the menu as the plugin pages use it, in two lists:
   * `plain` rows (a name only) and `described` rows (`mw-menu__item--described`: a 12px description under the name, the "Menu
   * Description" specimen added by K1 #1850). A described row grows with its description and has its own rule in DESIGN.md's `mw-menu` paragraph.
   */
  const menuRows = async (width: number, height: number) => {
    await command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: touch }, sessionId);
    await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=all` }, sessionId));
    await waitFor("document.querySelectorAll('.mw-menu__item').length > 0", 20_000);
    await settle();
    return evaluate<Array<{ h: number; described: boolean; descriptionFits: boolean }>>(`[...document.querySelectorAll(".mw-menu .mw-menu__item")].filter(el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })).map(el => {
      const box = el.getBoundingClientRect(), description = el.querySelector(".mw-menu__desc"), desc = description?.getBoundingClientRect();
      return { h: Math.round(box.height), described: el.classList.contains("mw-menu__item--described"),
        descriptionFits: !!desc && desc.height > 0 && desc.top >= box.top && desc.bottom <= box.bottom && desc.left >= box.left && desc.right <= box.right
          && description.scrollWidth <= description.clientWidth && description.scrollHeight <= description.clientHeight };
    })`);
  };

  return { start, open, short, settle, shellFindings, rowFit, popovers, expiredLogin, switcherOps, stripMenus, panelHeader, panelBody, menuRows, line, typeAndLeave, moreLabels, makeCurrentWork, carriedByCoding, evaluate, waitFor };
}

/** A new work a plugin carries: who does it and its mode are the composer's controls (K3, UIV-12). */
const NEW_WORK_KINDS = ["executor", "mode"];
const CURRENT_WORK_KINDS = ["new", "character"];
/** The windows where a phone's Assistant composer is tight: 320 and 360 are the narrow phones, 390 the common one, and 640, 667 and
 * 740 are phones held sideways (the Dock and residents trays leave the composer 214, 241 and 314px), 852 the one that has room. */
const LINE_WINDOWS = [[320, 568], [360, 740], [390, 844], [640, 360], [667, 375], [740, 360], [852, 393]] as const;
const LINE_STATES = [
  ["a current work", CURRENT_WORK_KINDS],
] as const;

export function testTouchTargets(scheme: "light" | "dark") {
  test(`touch windows: the shell's controls are 44px and the Assistant line stays inside its pill · ${scheme}`, { timeout: 600_000 }, async t => {
    const browser = await openGoalBrowser(t, "seeded");
    if (!browser) return;
    const w = windowsOf(browser, scheme, true);
    await w.start();

    // A phone. Three screens carry every control: the project's home, a plugin's page (its plugin tab), and the project's
    // settings (a cover chip with its close mark, and the directory toggle: the widest the row gets). Since specs/screen-polish §3
    // 方案 C (POLISH-07) the strip is one row of 44px targets that touch one another — the way back, 项目主页, the tabs' own box
    // (which scrolls inside itself), ＋, the side's switch, the directory button and the project — and no window overlaps the
    // targets, shrinks one or pushes one off the edge. The Dock keeps 项目主页 alone there, and the switcher lists the rest.
    const seen = new Set<string>();
    const HOME = ["home", "", "true"] as const, PLUGIN = ["a plugin's page", `?openPlugin=${builtinPluginUuid("todo")}`, "!!document.querySelector('[data-tab-kind=\"plugin\"]')"] as const;
    const SETTINGS = ["the project's settings", "settings", "!!document.querySelector('.tab-view-chip-close')"] as const;
    await w.open(390, 844, HOME[1], HOME[2]);
    for (const [width, height] of [[390, 844], [375, 667], [360, 740], [350, 640], [320, 568]] as const) {
      for (const [name, path, ready] of [HOME, PLUGIN, SETTINGS]) {
        const controls = await w.open(width, height, path, ready);
        for (const control of controls) seen.add(control.kind);
        assert.deepEqual(controls.filter(control => w.short(control) < 44).map(control => `${control.kind} 「${control.label}」 ${control.w}×${control.h}`), [],
          `${name} · ${width}: every control of the strip and the bar is a 44px target`);
        assert.deepEqual(controls.filter(control => control.kind.startsWith("unlisted")).map(control => control.kind), [], `${name} · ${width}: a control this test does not know is a control nobody measured`);
        const row = await w.rowFit();
        assert.ok(row.overlap <= 0.5, `${name} · ${width}: no target of the second row sits on its neighbour (${row.overlap}px at ${row.where}; ${JSON.stringify(row)})`);
        assert.equal(row.outside, 0, `${name} · ${width}: and none leaves the window (${JSON.stringify(row)})`);
        assert.deepEqual(await w.shellFindings(), [], `${name} · ${width}: the bar and the strip lay out cleanly with 44px targets`);
      }
    }
    const WIDER = ["layout", "history", "side tool"];
    assert.deepEqual(Object.values(KINDS).filter(kind => !LINE_KINDS.includes(kind) && !WIDER.includes(kind) && !seen.has(kind)), [], "the three screens showed every other kind of control, so none went unmeasured");

    // The Assistant's composer stays a 44px input with room to type, and its ＋ and send keep their size while typing.
    await w.evaluate(`(() => { const input = document.querySelector('[data-assistant-composer] .mw-composer__input'); input.focus(); input.value = '整理一下本周的待办'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const typing = (await w.evaluate<Control[]>(SHELL_CONTROLS)).filter(control => control.kind.startsWith("assistant"));
    assert.deepEqual(typing.map(control => control.kind).sort(), ["assistant attach", "assistant input", "assistant send"], "B10-R6: input, attach and send are all there while typing");
    assert.deepEqual(typing.filter(control => w.short(control) < 44), [], "and are still 44px");
    assert.ok(typing.find(control => control.kind === "assistant input")!.w >= 120, "the input keeps room to type");

    // A phone held sideways (852×393) and a tablet (1024×768) are wider than 600px but their pointer is coarse: the strip and
    // the bar are 44px there too, and a short window does not take the desktop's 34px Dock buttons.
    for (const [name, width, height] of [["a phone held sideways", 852, 393], ["a tablet", 1024, 768]] as const) {
      for (const [screen, path, ready] of [["home", "", "true"], ["the project's settings", "settings", "!!document.querySelector('.tab-view-chip-close')"]] as const) {
        const controls = await w.open(width, height, path, ready);
        assert.deepEqual(controls.filter(control => w.short(control) < 44).map(control => `${control.kind} 「${control.label}」 ${control.w}×${control.h}`), [],
          `${name} · ${screen} · ${width}×${height}: every control of the strip and the bar is a 44px target`);
        assert.deepEqual(controls.filter(control => control.kind.startsWith("unlisted")).map(control => control.kind), [], `${name} · ${screen}: every control is a known one`);
        assert.ok(controls.some(control => control.kind === "layout"), `${name} · ${screen}: the layout button is on the strip, so it is among the 44px targets measured`);
        assert.ok(controls.some(control => control.kind === "history"), `${name} · ${screen}: the way back is on the strip, so it is among the 44px targets measured`);
        assert.ok(controls.some(control => control.kind === "account"), "the personal menu is reachable");
        assert.deepEqual(await w.shellFindings(), [], `${name} · ${screen} · ${width}×${height}: the bar and the strip lay out cleanly with 44px targets`);
      }
    }

    // What the bar opens is a 44px target too: the lists of the Assistant's composer (the "+" menu, the notices with their buttons,
    // the strip's add and remove buttons), the plugin switcher with its add buttons and the project menu.
    for (const [name, width, height] of [["a phone", 390, 844], ["a narrow phone", 360, 740], ["a tablet", 1024, 768]] as const) {
      await w.open(width, height, "", "true");
      const lists = await w.popovers(44);
      for (const [list] of POPOVER_CONTENTS) {
        const report = lists[list];
        assert.ok(report, `${name} · ${width}: ${list} has a button that opens it`);
        assert.equal(report.shown, true, `${name} · ${width}: ${list} opens`);
        assert.deepEqual(report.missing, [], `${name} · ${width}: ${list} holds the controls this test measures`);
        assert.deepEqual(report.small.map(item => `${item.cls} 「${item.label}」 ${item.w}×${item.h}`), [], `${name} · ${width}: every control in ${list} is a 44px target`);
      }
    }

    // BLIND-10: with the login expired, 重新登录 is the account menu's primary button, and on a tablet it is a 44px target like the rows it
    // replaces (the account bar is drawn from 960px, so the tablet is the touch window that has it).
    await w.open(1024, 768, "", "true");
    const renew = await w.expiredLogin();
    assert.deepEqual([renew.shown, renew.primary, renew.label], [true, true, await w.evaluate<string>("globalThis.t.text('workbench.account.sign-in-again')")],
      "a tablet · 1024: the expired menu shows 重新登录 as its primary button");
    assert.ok(Math.min(renew.w, renew.h) >= 44, `a tablet · 1024: 重新登录 is a 44px target (${renew.w}×${renew.h})`);

    // The strip's own menus (open a plugin, the layout, a tab, a tab group) are lists too: their rows, the group's name input and its colour
    // swatches are 44px targets on a phone and on a tablet, the swatches drawn small inside their target.
    for (const [name, width, height] of [["a phone", 390, 844], ["a narrow phone", 360, 740], ["a tablet", 1024, 768]] as const) {
      await w.open(width, height, `?openPlugin=${builtinPluginUuid("todo")}`, "!!document.querySelector('[data-tab-kind=\"plugin\"]') && !!document.querySelector('.tab-item-trigger')");
      const menus = await w.stripMenus();
      for (const [menu, report] of Object.entries(menus)) {
        assert.equal(report.shown, true, `${name} · ${width}: ${menu} opens`);
        assert.deepEqual(report.missing, [], `${name} · ${width}: ${menu} holds the controls this test measures`);
        assert.deepEqual(report.rows.filter(row => row < 44), [], `${name} · ${width}: every row of ${menu} is 44px tall (${report.rows})`);
        assert.deepEqual(report.parts.filter(part => Math.min(part.w, part.h) < 44).map(part => `${part.label} ${part.w}×${part.h}`), [], `${name} · ${width}: and what sits in ${menu} is a 44px target`);
      }
      assert.ok(menus["a tab group's menu"].parts.filter(part => part.label.startsWith("color-")).length >= 8, `${name} · ${width}: the group's menu offers its colours`);
      assert.deepEqual([...new Set(menus["a tab group's menu"].parts.filter(part => part.label.startsWith("color-")).map(part => part.dot))], [18], `${name} · ${width}: and each is drawn as an 18px dot inside its target`);
    }

    // A menu a plugin page opens (the specimen board shows `mw-menu` as the pages use it) has 44px items on a phone and on a tablet.
    for (const [width, height] of [[390, 844], [1024, 768]] as const) {
      const rows = await w.menuRows(width, height);
      assert.ok(rows.length > 0, `the specimen board shows menu items at ${width}`);
      const plainRows = rows.filter(row => !row.described);
      assert.ok(plainRows.length > 0, `plain menu items are present at ${width}`);
      assert.deepEqual(plainRows.filter(row => row.h !== 44), [], `plain mw-menu items are exactly 44px tall at ${width}`);
      assert.deepEqual(rows.filter(row => row.h < 44), [], `mw-menu items are 44px tall at ${width} (${rows})`);
      const describedRows = rows.filter(row => row.described);
      assert.ok(describedRows.length > 0, `T01-MENU-01: described menu items are present at ${width}`);
      assert.deepEqual(describedRows.filter(row => !row.descriptionFits), [], `descriptions fit their touch targets at ${width}`);
    }

    // A new work carried by Coding and an existing conversation have different actions under ＋.
    for (const [width, height] of [[390, 844], [852, 393]] as const) {
      await w.open(width, height, "", "true");
      await w.carriedByCoding();
      await w.line(`a new work Coding carries · ${width}`, NEW_WORK_KINDS, 44);
      assert.deepEqual(await w.shellFindings(), [], `a new work · ${width}: the bar lays out cleanly with 44px controls`);
    }
    await w.makeCurrentWork();
    // POLISH-18 (as rewritten): the keys at the right of the conversation's one line (the information column's key at the widths
    // where it is a drawer, maximise, more, close) are 44px targets that stay inside the panel and leave the name room, at the
    // phones' widths, held sideways and on a tablet.
    for (const [width, height] of [[320, 568], [360, 740], [390, 844], [852, 393], [1024, 768]] as const) {
      await w.open(width, height, "", "true");
      const header = await w.panelHeader();
      assert.equal(header.shown, true, `the panel opens from 展开对话, above the input, at ${width}`);
      assert.ok(header.controls.length >= 2, `the conversation's line has more and close at least at ${width} (${JSON.stringify(header.controls)})`);
      assert.deepEqual(header.controls.filter(control => Math.min(control.w, control.h) < 44).map(control => `${control.label} ${control.w}×${control.h}`), [], `panel header · ${width}: every control is a 44px target`);
      assert.deepEqual(header.controls.filter(control => !control.inside).map(control => control.label), [], `panel header · ${width}: and none leaves the panel`);
      // The line names what is being talked about: a short name shown whole is room enough.
      assert.ok(header.title >= 40 || header.whole, `panel header · ${width}: the name keeps room (${header.title}px)`);
    }
    // The opened panel's body is 44px too: the details of the work (its blocks, actions and the hint to add a file), the list of all works,
    // and each kind of control the island can put into a thread or into the details of a work. A kind this test has not seen the
    // island create cannot slip in: enumerate its module and the served script, then measure the controls in the page.
    for (const [width, height] of [[320, 568], [360, 740], [390, 844], [852, 393], [1024, 768]] as const) {
      await w.open(width, height, "", "true");
      const body = await w.panelBody();
      assert.ok(body.kinds >= 30, `panel body · ${width}: the island's controls were read from its module and page (${body.kinds} kinds)`);
      assert.ok(body.made.length === body.kinds, `panel body · ${width}: and each was put into the thread`);
      for (const [place, kinds] of [["the details", ["assistant-block-head", "assistant-side-action"]], ["all works", ["assistant-works-item"]], ["what a work shows when it runs", ["assistant-control", "assistant-jump"]], ["the next steps", ["mw-ix-step", "mw-ix-steps__more"]]] as const) {
        assert.ok(kinds.every(kind => body.real[place].some(item => item.cls.includes(kind))), `panel body · ${width}: ${place} shows what this test measures (${JSON.stringify(body.real[place])})`);
        assert.deepEqual(body.real[place].filter(item => Math.min(item.w, item.h) < 44).map(item => `${item.cls} ${item.w}×${item.h}`), [], `panel body · ${width}: every control in ${place} is a 44px target`);
      }
      const inSentence = (item: BodyControl) => /assistant-link|assistant-inline-object/.test(item.cls);
      assert.deepEqual(body.made.filter(item => !inSentence(item) && Math.min(item.w, item.h) < 44).map(item => `${item.cls} ${item.w}×${item.h}`), [], `panel body · ${width}: every kind of control the island makes is a 44px target`);
      assert.deepEqual(body.made.filter(item => /assistant-link/.test(item.cls) && item.h < 44).map(item => `${item.cls} ${item.w}×${item.h}`), [], `panel body · ${width}: a link in a sentence is 44px tall (as wide as its words)`);
      assert.deepEqual(body.made.filter(item => /assistant-inline-object/.test(item.cls) && !(item.hit && item.w >= 44)).map(item => `${item.cls} ${item.w}×${item.h}`), [], `panel body · ${width}: an object chip in a sentence answers to a finger 44px above and below it`);
      assert.ok(body.overflow <= 1, `panel body · ${width}: and they do not push the thread sideways (${body.overflow}px)`);
    }
    for (const [width, height] of LINE_WINDOWS) {
      await w.open(width, height, "", "true");
      for (const [name, kinds] of LINE_STATES) {
        const { fit } = await w.line(`${name} · ${width}`, [...kinds], 44);
        await w.typeAndLeave(`${name} · ${width}`, fit);
        assert.deepEqual(await w.shellFindings(), [], `${name} · ${width}: the bar lays out cleanly with 44px targets`);
        assert.ok(fit.input >= (width <= 600 ? 64 : 44), `${name} · ${width}: the input keeps its floor (${fit.input}px)`);
      }
    }
    // A tablet's composer, with every part a current work shows.
    await w.open(1024, 768, "", "true");
    await w.line("a current work · 1024", CURRENT_WORK_KINDS, 44);
    assert.deepEqual(await w.shellFindings(), [], "a current work with a notice · 1024: the bar lays out cleanly");
  });
}

export function testFinePointerTargets(scheme: "light" | "dark") {
  test(`a fine-pointer window keeps the desktop bar's written sizes and its floor · ${scheme}`, { timeout: 300_000 }, async t => {
    const browser = await openGoalBrowser(t, "seeded");
    if (!browser) return;
    const w = windowsOf(browser, scheme, false);
    await w.start();

    // A desktop window: the exception is the sizes DESIGN.md names, and its floor holds.
    const floors = { strip: 20, bar: 28 };
    for (const [name, path, ready] of [
      ["home", "", "true"],
      ["the project's settings", "settings", "!!document.querySelector('.tab-view-chip-close')"],
    ] as const) {
      const controls = await w.open(1280, 800, path, ready);
      assert.deepEqual(controls.filter(control => w.short(control) < floors[control.area]).map(control => `${control.kind} ${control.w}×${control.h}`), [],
        `${name} · 1280: nothing in the strip is under ${floors.strip}px or in the bar under ${floors.bar}px`);
      assert.deepEqual(controls.filter(control => control.kind.startsWith("unlisted")).map(control => control.kind), [], `${name} · 1280: every control is a known one`);
      const input = controls.find(control => control.kind === "assistant input");
      assert.ok(input && input.h <= 46, "the desktop Assistant input is the composer's two lines (44px) to start, not grown");
      assert.ok(controls.some(control => w.short(control) < 44), `${name} · 1280: the desktop chrome is denser than 44px, as the exception says`);
    }

    // Ordinary plugin menu rows are 34px on a desktop window, as DESIGN.md writes it.
    // T01-MENU-01 / UIC-04: ordinary rows stay compact; descriptions added by the composer board wrap without clipping.
    const menuRows = await w.menuRows(1280, 800);
    assert.deepEqual([...new Set(menuRows.filter(row => !row.described).map(row => row.h))], [34], "ordinary mw-menu items keep their 34px with a fine pointer");
    const describedRows = menuRows.filter(row => row.described);
    assert.ok(describedRows.length > 0, "the specimen board includes described menu items");
    assert.deepEqual(describedRows.filter(row => ![56, 74].includes(row.h)), [], "described desktop items keep their one-line or two-line description heights");
    assert.deepEqual(describedRows.filter(row => row.h <= 34 || !row.descriptionFits), [], "described menu items expand to show their complete description");

    // What the bar opens keeps the desktop floor too (32px, 28px compact): nothing in its lists is smaller.
    await w.open(1280, 800, "", "true");
    const lists = await w.popovers(32);
    for (const [list] of POPOVER_CONTENTS) {
      const report = lists[list];
      assert.ok(report, `1280: ${list} has a button that opens it`);
      assert.equal(report.shown, true, `1280: ${list} opens`);
      assert.deepEqual(report.missing, [], `1280: ${list} holds the controls this test measures`);
      assert.deepEqual(report.small.map(item => `${item.cls} 「${item.label}」 ${item.w}×${item.h}`), [], `1280: every control in ${list} is at least 32px`);
    }

    await w.open(1280, 800, "", "true");
    const ops = await w.switcherOps();
    for (const [kind, report] of Object.entries(ops)) {
      assert.ok(report, `1280: the switcher lists ${kind}`);
      assert.equal(report.floor, 32, "1280: standard density, whose floor is 32px");
      assert.equal(report.buttons.length, 2, `1280: ${kind} shows open beside and an add or remove button`);
      assert.deepEqual(report.buttons.filter(button => !button.shown).map(button => button.label), [], `1280: ${kind}: both show while the mouse is on its row`);
      assert.deepEqual(report.buttons.filter(button => Math.min(button.w, button.h) < report.floor).map(button => `${button.label} ${button.w}×${button.h}`), [], `1280: ${kind}: each is at least the ${report.floor}px floor`);
      assert.deepEqual(report.buttons.filter(button => !button.inside).map(button => button.label), [], `1280: ${kind}: and sits inside its row (${report.tileHeight}px tall)`);
      assert.ok(report.textRoom >= 0, `1280: ${kind}: the row's text ends before the buttons begin (${report.textRoom}px)`);
    }

    // The strip's own menus keep the rows they have on a desktop window (34px and up, short of 44px), the name input and the swatches included.
    await w.open(1280, 800, `?openPlugin=${builtinPluginUuid("todo")}`, "!!document.querySelector('[data-tab-kind=\"plugin\"]') && !!document.querySelector('.tab-item-trigger')");
    for (const [menu, report] of Object.entries(await w.stripMenus())) {
      assert.equal(report.shown, true, `1280: ${menu} opens`);
      assert.deepEqual(report.rows.filter(row => row < 34 || row >= 44), [], `1280: the rows of ${menu} stay a desktop menu's rows, 34px at least and short of the 44px of touch (${report.rows})`);
      // A colour swatch is a 32px target (the desktop floor) with the same 18px dot drawn inside it: the dot is not the target.
      const swatches = report.parts.filter(part => part.label.startsWith("color-"));
      assert.deepEqual(swatches.filter(part => Math.min(part.w, part.h) < 32 || Math.max(part.w, part.h) >= 44).map(part => `${part.label} ${part.w}×${part.h}`), [], `1280: the group's swatches are 32px targets, short of the 44px of touch`);
      assert.equal(swatches.length >= 8, menu === "a tab group's menu", `1280: ${menu}: only a group's menu offers colours, and it offers them all`);
      assert.deepEqual([...new Set(swatches.map(part => part.dot))], swatches.length ? [18] : [], `1280: ${menu}: drawn as 18px dots`);
      assert.deepEqual(report.parts.filter(part => !part.label.startsWith("color-") && Math.min(part.w, part.h) < 32).map(part => `${part.label} ${part.w}×${part.h}`), [], `1280: and nothing else a strip menu holds is under 32px`);
    }

    // A short window (1280×500): v13 strip and foot controls stay present and above their floors.
    const shortWindow = await w.open(1280, 500, "", "true");
    assert.deepEqual(shortWindow.filter(control => w.short(control) < floors[control.area]).map(control => `${control.kind} ${control.w}×${control.h}`), [],
      "a short window · 1280×500: nothing in the strip is under 20px or in the bar under 28px");
    for (const [area, kind] of [["strip", "directory toggle"], ["bar", "plugin switcher"], ["bar", "project"], ["bar", "account"], ["bar", "assistant input"], ["bar", "assistant send"], ["bar", "work state"]] as const) {
      assert.ok(shortWindow.some(control => control.area === area && control.kind === kind), `a short window · 1280×500: ${area} renders ${kind} so the floor check covers live controls`);
    }

    // The Assistant's composer in the states the seeded project does not start in, on the desktop bar's 28px floor.
    await w.open(1280, 800, "", "true");
    await w.carriedByCoding();
    await w.line("a new work Coding carries · 1280", NEW_WORK_KINDS, floors.bar);
    await w.makeCurrentWork();
    await w.open(1280, 800, "", "true");
    await w.line("a current work · 1280", CURRENT_WORK_KINDS, floors.bar);
    // The opened panel's body is where the touch rules end: with a fine pointer its details and conversation controls keep the denser
    // sizes they have on a desktop, and what is long or wide enough to read is not stretched. Those sizes are on the compact floor,
    // 28px (BL-127, closed with 36A-3); the copy keys keep their 22px look and take the rest of the 28px around it (their ::after).
    const panel = await w.panelBody();
    assert.deepEqual([...panel.real["the details"], ...panel.made].filter(item => /assistant-(segment|side-action|control)\b/.test(item.cls) && item.h < 28).map(item => `${item.cls} ${item.w}×${item.h}`), [],
      "1280: BL-127 — the conversation's segments, detail actions and controls are at least 28px with a fine pointer");
    assert.deepEqual(panel.real["the details"].filter(item => /assistant-side-action/.test(item.cls) && item.h >= 44).map(item => `${item.cls} ${item.w}×${item.h}`), [], "1280: the panel's details keep their desktop sizes with a fine pointer");
    assert.deepEqual(panel.made.filter(item => /assistant-(copy|segment|side-action|code-copy)\b/.test(item.cls) && item.h >= 44).map(item => `${item.cls} ${item.w}×${item.h}`), [], "1280: and so do the conversation's own small buttons");
    assert.ok(panel.real["all works"].filter(item => /assistant-works-new/.test(item.cls)).every(item => item.h < 44), "1280: the list of all works keeps its desktop rows (the one-line row is not 44px)");
    await w.open(1280, 500, "", "true");
    await w.line("a current work · short window 1280×500", CURRENT_WORK_KINDS, floors.bar);

    // A narrow desktop window (700px, where the Assistant's column is 302px): the composer stays inside its box and keeps its input,
    // ＋ and send at their sizes, with the scene controls in the ＋ menu.
    await w.open(700, 800, "", "true");
    for (const [name, kinds] of LINE_STATES) {
      const { fit } = await w.line(`${name} · 700`, [...kinds], floors.bar, true);
      assert.equal(fit.touchRules, false, "a fine-pointer window of 700px does not take the phone's rules");
    }

    // Just wider than a phone (620px, fine pointer) the bar is not a touch window either, and the "+" menu lists its usual rows.
    await w.open(620, 800, "", "true");
    for (const [name, kinds] of LINE_STATES) {
      const { fit } = await w.line(`${name} · 620`, [...kinds], floors.bar, true, false);
      assert.equal(fit.touchRules, false, "a fine-pointer window of 620px does not take the phone's rules");
      // In a project the menu also offers the project-knowledge picker (PMAT-17; specs/project-knowledge/spec.md §9 and §14), as a `/` command.
      const labels = await w.moreLabels();
      assert.equal(labels[0], "添加文件或图片…", `${name} · 620: the "+" menu starts with files (${labels})`);
      // Since batch 11 a command's row is its name, with the `/word` that finds it where a shortcut stands (composer-parts.ts).
      assert.ok(labels.includes("选择项目资料… /资料"), `${name} · 620: and offers the project's material (${labels})`);
    }
  });
}
