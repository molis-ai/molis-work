import assert from "node:assert/strict";
import test from "node:test";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { renderMolisWorkProjectIndex, renderMolisWorkArrivalStylesheet } from "./workbench-renderer-fixture.js";
import { pageText } from "./fixtures/page-text.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

// The project list (docs/design/whole-product, 项目入口): names set like a film's credits, the line of matters of the one shown at their
// right, the workbench's bar. Server-rendered with every line it has, so what the first paint and every name after it show is here.

// Local time, so “yesterday” and “3 hours ago” read the same wherever the suite runs.
const NOW = "2026-10-01T10:00:00";
const hoursAgo = (n: number) => new Date(Date.parse(NOW) - n * 3_600_000).toISOString();
const projects = [
  { project_id: "local-1", display_name: "工作台" },
  { project_id: "demo-1", display_name: "Molis Work 示例项目" },
  { project_id: "local-2", display_name: "另一份项目" },
];
const arrival = (extra: Partial<Parameters<typeof renderMolisWorkProjectIndex>[2] & object> = {}) =>
  ({ now: NOW, last_project_id: null, opened: {}, ...extra });

/** The rows' own tags, in the order they are listed. */
const rows = (html: string) => [...html.matchAll(/<a class="credit"[^>]*>/g)].map(match => match[0]);
const rowIds = (html: string) => rows(html).map(row => / data-id="([^"]+)"/.exec(row)![1]);
const rowOf = (html: string, id: string) => rows(html).find(row => row.includes(` id="row-${id}"`)) ?? "";
const pageData = (html: string) => JSON.parse(/<script type="application\/json" id="arrival-data">([\s\S]*?)<\/script>/.exec(html)![1]!) as { loadError: boolean };
const visibleText = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<template[\s\S]*?<\/template>/g, "").replace(/<style[\s\S]*?<\/style>/g, "").replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ");

test("the project list stands in the workbench's frame: its strip, its stage, and its bar", () => {
  const html = renderMolisWorkProjectIndex(projects, "", arrival());
  assert.match(html, /<body class="arrival-page immersive-workbench" data-arrival="chooser">/);
  assert.match(html, /<link rel="stylesheet" href="\/assets\/molis-work-arrival\.css">/);
  assert.match(html, /<header class="arrival-titlebar" data-region="titlebar" data-tauri-drag-region="deep">/);
  assert.match(html, /role="img" aria-label="Molis Work"/, "the wordmark");
  const header = /<header class="arrival-titlebar"[\s\S]*?<\/header>/.exec(html)![0], bar = html.slice(html.indexOf('<div class="workbench-bar arrival-bar" data-bar="chooser"'));
  assert.match(header, /data-global-search-open[^>]*aria-keyshortcuts="Meta\+K"[^>]*aria-label="搜索"/, "one place to find anything");
  assert.match(header, /data-act="new" aria-label="新建项目"/, "a phone shows only the icon, so the link carries its name");
  assert.doesNotMatch(header, /mw-caption|\/settings\/|data-side-tool/, "what is the person's own is behind their circle, what opens beside is by the input");
  assert.match(bar, /class="mw-bar-circle" aria-label="个人与设置"[^>]*data-account-link[^>]*data-bar-you/);
  const personalMenu = html.split("<template data-account-menu-rows>")[1]!.split("</template>")[0]!;
  assert.ok(personalMenu.includes('href="/projects/personal/?openPlugin=sessions"'), "the chooser opens session history in personal space");
  assert.match(html, /<template data-account-menu-rows>[\s\S]*?href="\/settings\/memory"[\s\S]*?href="\/settings\/kit"[\s\S]*?href="\/settings\/appearance"[\s\S]*?<\/template>/);
  const tool = bar.split("<button ").find(part => part.split(">")[0]!.includes('data-side-tool="tasks"'));
  const block = html.split("<section ").find(part => part.split(">")[0]!.includes('data-side-block="tasks"'));
  const label = tool?.split('aria-label="')[1]?.split('"')[0];
  assert.ok(label && block?.split(">")[0]!.includes(`aria-label="${label}"`), "the tasks tool and block share an accessible name");
  assert.ok(tool?.includes('aria-pressed="false"'));
  assert.ok(block?.split("</section>")[0]!.includes('data-side-body="tasks"'));
  assert.match(bar, /data-assistant-island|mw-composer__input/, "the bar's centre is the assistant");
  assert.match(html, /<main class="arrival-stage" id="stage"><div class="chooser" data-view="chooser"/);
  assert.match(html, /<section class="credits-line" id="chooser-line" aria-label="事项">/);
});

test("the workbench stays pinned above recently opened projects and the rest of the catalogue", () => {
  const opened = { "local-2": hoursAgo(2), "local-1": hoursAgo(30) };
  assert.deepEqual(rowIds(renderMolisWorkProjectIndex(projects, "", arrival({ opened, last_project_id: "local-2" }))), ["personal", "local-2", "local-1", "demo-1"]);
  assert.deepEqual(rowIds(renderMolisWorkProjectIndex(projects, "", arrival({ opened, last_project_id: "local-1" }))), ["personal", "local-1", "local-2", "demo-1"], "what was opened last leads, whatever the clock says");
  assert.deepEqual(rowIds(renderMolisWorkProjectIndex(projects, "", arrival({ opened: { ...opened, personal: hoursAgo(1) }, last_project_id: "personal" }))), ["personal", "local-2", "local-1", "demo-1"]);
  assert.deepEqual(rowIds(renderMolisWorkProjectIndex(projects, "", arrival())), ["personal", "local-1", "demo-1", "local-2"]);
});

test("the last opened project stays selected, a link like every other, and the one the input speaks to", () => {
  const html = renderMolisWorkProjectIndex(projects, "", arrival({ opened: { "local-2": hoursAgo(2), "local-1": hoursAgo(30) }, last_project_id: "local-1" }));
  assert.match(html, /data-selected="local-1"/);
  assert.match(rowOf(html, "local-1"), /href="\/projects\/local-1\/"[^>]*--d:0[^>]*tabindex="0"[^>]*aria-current="true"/);
  assert.match(rowOf(html, "local-2"), /href="\/projects\/local-2\/"[^>]*--d:1[^>]*tabindex="-1"/, "one tab stop in the list, and it stands back by how far it is");
  assert.equal(rows(html).filter(row => row.includes('aria-current="true"')).length, 1);
  // A last project that no longer exists falls back to the newest one, never to a dead link.
  const gone = renderMolisWorkProjectIndex(projects, "", arrival({ opened: { "local-2": hoursAgo(2) }, last_project_id: "deleted" }));
  assert.match(gone, /data-selected="local-2"/);
  assert.doesNotMatch(gone, /\/projects\/deleted/);
});

test("the pinned workbench uses the project clock and previews only its work in every space", () => {
  for (const locale of ["zh", "en", "ja"] as const) runWithLocale(locale, () => {
    const text = pageText(locale);
    const preview = (html: string) => visibleText("<section " + html.split('id="chooser-line"')[1]!.split("</section>")[0]!).trim();
    for (const space_kind of ["team", "local", "personal"] as const) {
      const first = renderMolisWorkProjectIndex([], "", arrival({ space_kind }));
      const when = (html: string, id: string) => visibleText(html.split('id="row-' + id + '"')[1]!.split('class="credit-when">')[1]!.split("</span>")[0]!).trim();
      assert.equal(when(first, "personal"), text("workbench.chooser.not-opened-yet"));
      assert.equal(preview(first), text("workbench.project-line.begin-personal"));
      const opened = { personal: hoursAgo(1), "local-1": hoursAgo(1) };
      const workbench = renderMolisWorkProjectIndex(projects, "", arrival({ space_kind, last_project_id: "personal", opened }));
      assert.equal(rowIds(workbench)[0], "personal");
      assert.ok(rowOf(workbench, "personal").includes(opened.personal));
      assert.equal(when(workbench, "personal"), when(workbench, "local-1"));
      assert.equal(preview(workbench), text("workbench.project-line.begin-personal"));
      const selected = renderMolisWorkProjectIndex(projects, "", arrival({ space_kind, last_project_id: "local-1", opened }));
      assert.equal(rowIds(selected)[0], "personal");
      assert.notEqual(preview(selected), preview(workbench));
    }
  });
});

test("each name says how long ago it was opened", () => {
  const html = renderMolisWorkProjectIndex(projects, "", arrival({ opened: { "local-2": hoursAgo(2) } }));
  assert.match(rowOf(html, "local-2"), /data-opened-at="/);
  assert.match(html, /2 小时前/);
  assert.match(html, /还未打开过/);
  assert.ok(!rowOf(html, "personal").includes("data-opened-at"));
});

test("every name brings its line with it: what was kept, what is being read, and what to do where nothing was", () => {
  const line = { read_at: hoursAgo(1), waiting: 2, yours: 2, past: null, now: { title: "确认入场指引", subjects: [], reason: { code: "asked" as const, who: "编辑", since: hoursAgo(3) }, open: null },
    rows: [{ title: "跑用例", subjects: [], way: { code: "running" as const, who: "开发者" }, open: null }] };
  const html = renderMolisWorkProjectIndex(projects, "", arrival({ last_project_id: "local-1", live: new Set(["demo-1", "local-2"]),
    lines: { "local-1": { line, description: null }, "demo-1": { line: { ...line, waiting: 0, now: null }, description: null } } }));
  const lineOf = (id: string) => html.split(`<template data-line-of="${id}">`)[1]!.split("</template>")[0]!;
  assert.match(html, /id="chooser-line"[^>]*><div class="mt-line">[\s\S]*?确认入场指引/, "the first name's is there before any script");
  assert.match(lineOf("local-1"), /确认入场指引/);
  assert.match(html.slice(html.indexOf('id="row-local-1"')), /^[\s\S]*?data-waiting>2</);
  assert.doesNotMatch(lineOf("local-1"), /data-stop="running"/, "a project that is not open runs nothing, whatever was going when it was kept");
  assert.match(lineOf("demo-1"), /data-stop="running"/);
  assert.match(html.slice(html.indexOf('id="row-demo-1"')), /^[\s\S]*?data-waiting hidden><\/span><i class="credit-running" data-running aria-hidden/);
  assert.match(lineOf("local-2"), /aria-busy="true"/, "open and never read: it is on its way");
  const never = renderMolisWorkProjectIndex(projects, "", arrival());
  assert.ok(never.split('<template data-line-of="demo-1">')[1]!.startsWith(`<p class="credits-say"><span>${pageText("zh")("workbench.project-line.not-kept")}</span>`));
  assert.match(never.split('<template data-line-of="personal">')[1]!, /^<p class="credits-say"><span>存放不属于任何项目的资料/);
});

test("a Home with no project still opens the workbench and offers project creation", () => {
  const html = renderMolisWorkProjectIndex([], "", arrival());
  assert.deepEqual(rowIds(html), ["personal", "new"]);
  assert.match(html, /data-selected="personal"[^>]*data-projects="0"/, "what is written here goes to the personal space");
  assert.match(rowOf(html, "new"), /href="\/onboarding\?mode=new-project"/);
  assert.match(html, /id="chooser-line"[^>]*><p class="credits-say"><span>存放不属于任何项目的资料/);
  assert.doesNotMatch(/<header class="arrival-titlebar"[\s\S]*?<\/header>/.exec(html)![0], /data-act="new"/, "it is not offered twice");
});

test("a project list that could not be read says so in the line, with the way to read it again, and the personal space still opens", () => {
  const html = renderMolisWorkProjectIndex([], "", arrival({ load_error: true }));
  assert.match(html, /<p class="credits-say" role="alert"><span>未能读取项目列表，我的工作台仍可正常使用。<\/span>[\s\S]*?data-act="reload-list"/);
  // It must not claim there are no projects: that is not known. The page is told, so the line stays.
  assert.deepEqual(rowIds(html), ["personal"]);
  assert.match(/<header class="arrival-titlebar"[\s\S]*?<\/header>/.exec(html)![0], /data-act="new"/);
  assert.equal(pageData(html).loadError, true);
  assert.equal(pageData(renderMolisWorkProjectIndex([], "", arrival())).loadError, false);
});

test("what a person named a project is text, never markup", () => {
  const hostile = [{ project_id: "x1", display_name: `<img src=x onerror="alert(1)"> & "引号"` }];
  const html = renderMolisWorkProjectIndex(hostile, "", arrival());
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; &amp; &quot;引号&quot;/);
  assert.match(rowOf(html, "x1"), /data-name="&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; &amp; &quot;引号&quot;"/);
});

test("the desktop app and the browser get the same list; no way on carries a desktop flag (D6-01)", () => {
  const page = renderMolisWorkProjectIndex(projects, "", arrival({ opened: { "local-1": hoursAgo(1) }, last_project_id: "local-1" }));
  assert.match(page, /<header class="arrival-titlebar" data-region="titlebar" data-tauri-drag-region="deep">/);
  assert.match(page, /<body class="arrival-page immersive-workbench" data-arrival="chooser">/);
  assert.match(page, /data-act="new"[^>]*href="\/onboarding\?mode=new-project"/);
  assert.match(rowOf(page, "local-2"), /href="\/projects\/local-2\/"/);
  assert.match(page, /href="\/settings\/appearance"/);
  assert.doesNotMatch(page, /desktop=1|data-native-desktop/);
});

test("the control token rides in the page head and nowhere else", () => {
  const html = renderMolisWorkProjectIndex(projects, "token-123", arrival());
  assert.equal(html.match(/token-123/g)?.length, 1);
  assert.match(html, /<meta name="molis-work-page-session" content="token-123">/);
});

test("in English the page says nothing in Chinese except what a person named", () => {
  const html = runWithLocale("en", () => renderMolisWorkProjectIndex(projects, "", arrival({ opened: { "local-2": hoursAgo(2) }, last_project_id: "local-2" })));
  assert.match(html, /<html lang="en">/);
  const text = visibleText(html).replace(/工作台|Molis Work 示例项目|另一份项目/g, "");
  assert.deepEqual(text.match(/\p{Script=Han}+/gu), null);
  assert.match(text, /New project/);
  assert.match(text, /My Workbench/);
});

test("the page never scrolls: the names scroll in their own place, beside a line that stays put", () => {
  const css = renderMolisWorkArrivalStylesheet();
  assert.match(css, /html:has\(> body\.arrival-page\), body\.arrival-page \{[^}]*overflow: hidden;/);
  assert.match(css, /\.credits, \.credits-line \{ min-width: 0; overflow: auto;/);
  assert.match(css, /\.credits \{ min-height: 0;/);
  assert.match(css, /\.credits-line \{ align-self: center;[^}]*height: 326px; max-height: 100%;/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
});

// P2-14: chooserAssistantHost wires showToast so Assistant notices on the chooser page never silently drop.
test("P2-14: chooserAssistantHost wires showToast for default, error, and failure-object notices", () => {
  const toasts: Array<{ text: unknown; options?: Record<string, unknown> }> = [];
  const { chooserAssistantHost } = browserModule("arrival/chooser", {
    t: { text: pageText("en") },
    window: { molisToast: (text: unknown, options?: Record<string, unknown>) => toasts.push({ text, options }) },
    molisWorkControlHeaders: () => ({}),
    molisWorkRequest: async () => ({}),
  }) as {
    chooserAssistantHost(
      ui: { interaction(): unknown; receipts(): unknown },
      route: (path: string) => string,
    ): { showToast?: (message: unknown, failed?: boolean) => void };
  };

  const host = chooserAssistantHost({ interaction: () => ({}), receipts: () => ({}) }, path => path);
  assert.equal(typeof host.showToast, "function", "chooserAssistantHost must define showToast");

  const offline = new Error("offline");
  host.showToast!("Draft kept");
  host.showToast!("Could not read draft", true);
  host.showToast!(offline);
  assert.equal(toasts.length, 3);
  assert.deepEqual(structuredClone(toasts.slice(0, 2)), [
    { text: "Draft kept", options: { tone: "default" } },
    { text: "Could not read draft", options: { tone: "error" } },
  ]);
  // Pillar 3 (P3-04): structured failure objects are forwarded untouched to window.molisToast so unified toast formatting keeps text_key and recovery hints.
  assert.equal(toasts[2]!.text, offline);
  assert.deepEqual(structuredClone(toasts[2]!.options), { tone: "error" });
});
