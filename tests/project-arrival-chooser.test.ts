import assert from "node:assert/strict";
import test from "node:test";
import { runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { renderMolisWorkProjectIndex, renderMolisWorkArrivalStylesheet } from "./workbench-renderer-fixture.js";

// The project chooser (specs/archive/project-arrival-flow): the directory on the desk, the brief on the sheet, one bar below.
// Server-rendered, so everything the first paint shows is here; what the brief reads arrives from the Host afterwards.

// Local time, so “yesterday” and “3 hours ago” read the same wherever the suite runs.
const NOW = "2026-10-01T10:00:00";
const hoursAgo = (n: number) => new Date(Date.parse(NOW) - n * 3_600_000).toISOString();
const projects = [
  { project_id: "local-1", display_name: "工作台", data_class: "user" as const },
  { project_id: "demo-1", display_name: "Molis Work 示例项目", data_class: "user" as const },
  { project_id: "local-2", display_name: "另一份项目", data_class: "user" as const },
];
const arrival = (extra: Partial<Parameters<typeof renderMolisWorkProjectIndex>[2] & object> = {}) =>
  ({ now: NOW, last_project_id: null, opened: {}, ...extra });

/** The row ids in the order the directory lists them. */
const rowIds = (html: string) => [...html.matchAll(/<[^>]* data-id="([^"]+)"[^>]*role="option"|role="option"[^>]* data-id="([^"]+)"/g)].map(match => match[1] ?? match[2]);
const rowOf = (html: string, id: string) => new RegExp(`<[^>]*\\bid="row-${id}"[^>]*>`).exec(html)?.[0] ?? "";
const visibleText = (html: string) => html.replace(/<span class="project-monogram"[^>]*>[^<]*<\/span>/g, "").replace(/<script[\s\S]*?<\/script>/g, "").replace(/<template[\s\S]*?<\/template>/g, "").replace(/<style[\s\S]*?<\/style>/g, "").replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ");

test("the chooser is the arrival frame: titlebar, stage, and the resident bar, on its own sheet", () => {
  const html = renderMolisWorkProjectIndex(projects, "", arrival());
  assert.match(html, /<body class="arrival-page immersive-workbench" data-arrival="chooser">/);
  assert.match(html, /<link rel="stylesheet" href="\/assets\/molis-work-arrival\.css">/);
  assert.match(html, /<header class="arrival-titlebar" data-region="titlebar" data-tauri-drag-region="deep">/);
  assert.match(html, /role="img" aria-label="Molis Work"/, "the wordmark");
  assert.match(html, /class="mw-caption"/, "the chooser carries the caption");
  assert.match(html, /href="\/settings\/kit"[^>]*>[\s\S]*?能力/);
  assert.match(html, /href="\/settings\/appearance"[^>]*>[\s\S]*?设置/);
  assert.match(html, /role="tab"[^>]*aria-controls="side-body-tasks"/);
  assert.match(html, /id="side-body-tasks"[^>]*role="tabpanel"/);
  assert.match(html, /<div class="workbench-bar arrival-bar" data-dock data-bar="chooser"/);
  assert.match(html, /data-act="new" aria-label="新建项目"/, "a phone shows only the icon, so the link carries its name");
  assert.match(html, /data-assistant-island|mw-composer__input/, "the bar's centre is the assistant");
  assert.match(html, /<main class="arrival-stage" id="stage"><div class="stage-split chooser" data-view="chooser"/);
  assert.match(html, /<section class="stage-sheet chooser-detail" id="chooser-detail" role="region" aria-label="项目简介" aria-live="polite" tabindex="0"/, "the sheet scrolls, so the keyboard can reach it");
  assert.doesNotMatch(html, /project-index-page|project-card|data-project-search-row|migration/);
  assert.match(html, /data-tauri-drag-region="deep"/, "D6-01: the same page in the desktop app and a browser; a browser ignores the drag region");
});

test("projects come first by when they were last opened, and the daily workspace stays pinned below them", () => {
  const html = renderMolisWorkProjectIndex(projects, "", arrival({ opened: { "local-2": hoursAgo(2), "local-1": hoursAgo(30) } }));
  assert.deepEqual(rowIds(html), ["local-2", "local-1", "demo-1", "personal"]);
  assert.ok(html.indexOf('<div class="chooser-dir__projects">') < html.indexOf('<div class="chooser-dir__daily">'));
  assert.match(html, /本地项目/);
  assert.doesNotMatch(html, /随时开始|项目 · 按最近打开/);
});

test("the project last opened is preselected, so Enter continues where the person was", () => {
  const picked = renderMolisWorkProjectIndex(projects, "", arrival({ opened: { "local-2": hoursAgo(2), "local-1": hoursAgo(30) }, last_project_id: "local-1" }));
  assert.match(picked, /data-selected="local-1"/);
  assert.match(rowOf(picked, "local-1"), /aria-selected="true"[^>]*tabindex="0"|tabindex="0"[^>]*aria-selected="true"/);
  assert.match(rowOf(picked, "local-2"), /aria-selected="false"/);
  assert.match(rowOf(picked, "local-2"), /tabindex="-1"/, "one tab stop in the list");
  assert.match(picked, /data-act="enter" href="\/projects\/local-1\/"/);
  assert.match(picked, /上次在 工作台 · 昨天/);
  // A last project that no longer exists falls back to the newest one, never to a dead link.
  const gone = renderMolisWorkProjectIndex(projects, "", arrival({ opened: { "local-2": hoursAgo(2) }, last_project_id: "deleted" }));
  assert.match(gone, /data-selected="local-2"/);
  assert.doesNotMatch(gone, /\/projects\/deleted/);
});

test("each row says how long ago it was opened", () => {
  const html = renderMolisWorkProjectIndex(projects, "", arrival({ opened: { "local-2": hoursAgo(2) } }));
  assert.match(rowOf(html, "local-2"), /data-opened-at="/);
  assert.match(html, /2 小时前/);
  assert.doesNotMatch(rowOf(html, "demo-1"), /data-demo/);
  assert.match(html, /还没打开过/);
});

test("a Home with no project opens on the personal space and offers the first project", () => {
  const html = renderMolisWorkProjectIndex([], "", arrival());
  assert.deepEqual(rowIds(html), ["personal"]);
  assert.match(html, /data-selected="personal"[^>]*data-projects="0"/);
  assert.match(html, /data-act="enter" href="\/projects\/personal\/"[\s\S]*?进入日常工作区/);
  assert.match(html, /欢迎来到 Molis Work/);
  assert.match(html, /<template data-tpl="nobody">[\s\S]*?从一个真实项目开始[\s\S]*?带入材料新建[\s\S]*?<\/template>/);
  // The empty project section keeps its name, its way to start one and a slot where projects will be.
  assert.match(html, /<div class="chooser-section" data-slot="directory-heading"><h2 class="mw-dir__heading">本地项目<\/h2><a class="chooser-section__new" href="\/onboarding\?mode=new-project">[\s\S]*?新建/);
  assert.match(html, /<p class="chooser-empty-slot" data-chooser-empty>还没有项目<\/p>/);
  assert.ok(html.indexOf('<div class="chooser-dir__projects">') < html.indexOf('<div class="chooser-dir__daily">'));
});

test("a project list that could not be read says so where the list would be, and the personal space still opens", () => {
  const html = renderMolisWorkProjectIndex([], "", arrival({ load_error: true }));
  assert.match(html, /class="mw-empty mw-empty--error chooser-error" role="alert"/);
  assert.match(html, /项目列表暂时读不到/);
  assert.deepEqual(rowIds(html), ["personal"]);
  assert.doesNotMatch(html, /项目 · 按最近打开/);
  // The sheet must not claim there are no projects: that is not known. The page is told, so it shows the personal space instead.
  assert.equal(JSON.parse(/<script type="application\/json" id="arrival-data">([\s\S]*?)<\/script>/.exec(html)![1]!).loadError, true);
  assert.equal(JSON.parse(/<script type="application\/json" id="arrival-data">([\s\S]*?)<\/script>/.exec(renderMolisWorkProjectIndex([], "", arrival()))![1]!).loadError, false);
});

test("what a person named a project is text, never markup", () => {
  const hostile = [{ project_id: "x1", display_name: `<img src=x onerror="alert(1)"> & "引号"`, data_class: "user" as const }];
  const html = renderMolisWorkProjectIndex(hostile, "", arrival());
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; &amp; &quot;引号&quot;/);
  const data = /<script type="application\/json" id="arrival-data">([\s\S]*?)<\/script>/.exec(html)![1]!;
  assert.doesNotMatch(data, /</, "a name cannot close the script");
  assert.deepEqual(JSON.parse(data).projects, ["x1"]);
});

test("the desktop app and the browser get the same chooser; no way on carries a desktop flag (D6-01)", () => {
  const page = renderMolisWorkProjectIndex(projects, "", arrival({ opened: { "local-1": hoursAgo(1) }, last_project_id: "local-1" }));
  assert.match(page, /<header class="arrival-titlebar" data-region="titlebar" data-tauri-drag-region="deep">/);
  assert.match(page, /<body class="arrival-page immersive-workbench" data-arrival="chooser">/);
  assert.match(page, /data-act="enter" href="\/projects\/local-1\/"/);
  assert.match(page, /data-act="new"[^>]*href="\/onboarding\?mode=new-project"/);
  assert.match(page, /data-href="\/projects\/local-2\/"/);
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
  assert.match(text, /Daily workspace/);
});

test("the bar's left block switches workspace instead of previewing the chosen project", () => {
  const html = renderMolisWorkProjectIndex(projects, "", arrival());
  const start = /<div class="bar-start">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
  assert.match(start, /<button type="button" class="mw-workspace-switcher" data-workspace-switcher data-personal-action="spaces" aria-label="切换工作空间"/);
  assert.match(start, /data-personal-status>本地工作空间</, "the kind is the account client's to keep current");
  assert.match(start, /data-workspace-sub>仅存本机 · 不同步</);
  assert.match(start, /data-workspace-icon[^>]*>[\s\S]*?icon-home/);
  assert.match(start, /icon-switch/, "the caret says it switches");
  assert.doesNotMatch(html, /mw-bar-context/, "the selected project is not repeated in the bar");
});

test("the daily workspace draws an inbox, not a person", () => {
  const html = renderMolisWorkProjectIndex(projects, "", arrival());
  assert.match(rowOf(html, "personal"), /data-mark="[^"]*icon-inbox/);
  assert.doesNotMatch(rowOf(html, "personal"), /icon-user/);
  assert.match(html, /id="row-personal"[\s\S]{0,400}?class="mw-dir-row__icon">[\s\S]*?icon-inbox/);
  assert.match(html, /id="row-local-1"[\s\S]{0,400}?class="mw-dir-row__icon">[\s\S]*?icon-folder/);
});

test("a team workspace offers only its projects, and says where one starts when it has none", () => {
  const empty = renderMolisWorkProjectIndex([], "", arrival({ space_kind: "team" }));
  assert.deepEqual(rowIds(empty), []);
  assert.match(empty, /data-selected=""[^>]*data-projects="0"/);
  assert.match(empty, /data-act="enter" aria-disabled="true"/);
  assert.doesNotMatch(empty, /row-personal/);
  assert.match(empty, /从一个真实项目开始/);
  assert.doesNotMatch(empty, /随时开始/, "no personal group is drawn for a team");
  assert.match(empty, /团队共享项目/);
  assert.doesNotMatch(empty, /本地项目/);
  assert.doesNotMatch(empty, /chooser-dir__daily/);
  const withProjects = renderMolisWorkProjectIndex(projects, "", arrival({ space_kind: "team", opened: { "local-2": hoursAgo(2) } }));
  assert.deepEqual(rowIds(withProjects), ["local-2", "local-1", "demo-1"]);
  assert.match(withProjects, /data-selected="local-2"/);
  assert.doesNotMatch(withProjects, /row-personal/);
});

test("the first paint already names the space kind the Host drew", () => {
  for (const [kind, title, sub, glyph] of [
    ["personal", "个人云空间", "云端同步 · 点击切换", "icon-cloud"],
    ["team", "团队工作空间", "团队协作 · 点击切换", "icon-globe"],
  ] as const) {
    const html = renderMolisWorkProjectIndex(projects, "", arrival({ space_kind: kind }));
    assert.match(html, new RegExp(`data-personal-status>${title}<`));
    assert.match(html, new RegExp(`data-workspace-sub>${sub}<`));
    assert.match(html, new RegExp(`data-workspace-icon[^>]*>[\\s\\S]*?${glyph}`));
  }
});

test("the sheet keeps the desk's frame fixed while the directory and the brief scroll inside it", () => {
  const css = renderMolisWorkArrivalStylesheet();
  assert.match(css, /html:has\(> body\.arrival-page\), body\.arrival-page \{[^}]*overflow: hidden;/);
  assert.match(css, /\.chooser-dir \{ flex: 1; min-height: 0; overflow: hidden; display: flex; flex-direction: column;/);
  assert.match(css, /\.chooser-dir__projects \{ flex: 1; min-height: 0; overflow: auto;/);
  assert.match(css, /\.chooser-dir__daily \{[^}]*border-top: 1px solid var\(--line\);/);
  assert.match(css, /\.stage-sheet \{[^}]*overflow: auto;/);
  assert.match(css, /\.arrival\[data-screen="chooser"\] \{ --side-w: clamp\(296px, 24vw, 344px\); \}/);
  assert.match(css, /@media \(min-width: 901px\) \{[\s\S]*?grid-template-columns: calc\(var\(--side-w\) - 14px - 8px\) minmax\(0, 1fr\) auto;/);
  // Stacked when narrow and tall; a phone on its side (narrow and short) keeps the two columns.
  assert.match(css, /@media \(max-width: 560px\), \(max-width: 760px\) and \(min-height: 521px\) \{\s*\.stage-split \{ grid-template-columns: minmax\(0, 1fr\); grid-template-rows: auto minmax\(0, 1fr\);/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
});
