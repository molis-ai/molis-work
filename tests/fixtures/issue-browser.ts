import type { PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import type { TestContext } from "node:test";
import { pluginFrameBrowser } from "./plugin-frame-browser.js";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { Issue, IssueListResult } from "@molis-ai/molis-work-plugin-issues";
import type { openGoalBrowser } from "./goal-browser.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";

export type IssueBrowser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;
export const ISSUE_FRAME = `[data-side-body="plugin:${builtinPluginUuid("issues")}/capture"] iframe`;
/**
 * The capture window only while it is shown. In the personal space its frame can be mounted hidden beside the Issues page (batch 108), so a
 * test on the page reaches the page's own frame, and a test on the capture window the window once it opens.
 */
const SHOWN_ISSUE_FRAME = `[data-side-panel]:not([hidden]) [data-side-block="plugin:${builtinPluginUuid("issues")}/capture"]:not([hidden],[data-folded]) iframe`;
/**
 * Issues runs in each partition since batch 108; the chord and the Home's tab open the personal space's (R14). Its routes and its own page
 * are the personal space's.
 */
export const ISSUES_API = `/projects/${PERSONAL_SPACE_PROJECT_ID}/api/plugins/1af96624-4c5a-46a1-a53e-e5e5c6fdb973`;
export const ISSUES_PAGE = `/projects/${PERSONAL_SPACE_PROJECT_ID}/?openPlugin=${builtinPluginUuid("issues")}`;

/** The person has Issues in their personal space: the platform does not add it there on its own (V6). */
export async function personalIssues(b: Pick<IssueBrowser, "web">): Promise<void> {
  const { projects } = await b.web.get<{ projects: Array<{ project_id: string; plugins?: string[] }> }>("/api/settings/project-plugins");
  if (projects.find(project => project.project_id === PERSONAL_SPACE_PROJECT_ID)?.plugins?.includes(builtinPluginUuid("issues"))) return;
  await addProjectPlugin(b.web, PERSONAL_SPACE_PROJECT_ID, builtinPluginUuid("issues"));
}

/**
 * Counts, per side view, how often its frame was mounted, loaded and marked ready in each page this browser opens, so a focus that
 * never arrives says whether the capture frame was mounted twice or never became ready. Read by `composerFocused` only.
 */
const SIDE_FRAME_COUNTS = `(() => { if (window !== window.top) return; const counts = globalThis.__sideFrameCounts = {};
  const bump = (frame, what) => { const key = frame.closest('[data-side-body]')?.dataset.sideBody ?? frame.getAttribute('src'); (counts[key] ??= { mounted: 0, load: 0, ready: 0 })[what]++; };
  new MutationObserver(records => { for (const record of records) {
    if (record.type === 'attributes') { if (record.oldValue === null && record.target.matches?.('[data-side-frame]')) bump(record.target, 'ready'); continue; }
    for (const node of record.addedNodes) if (node.nodeType === 1) for (const frame of [node, ...node.querySelectorAll('[data-side-frame]')]) if (frame.matches('[data-side-frame]')) bump(frame, 'mounted');
  } }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-loaded'], attributeOldValue: true });
  document.addEventListener('load', event => { if (event.target.matches?.('[data-side-frame]')) bump(event.target, 'load'); }, true); })()`;

/** Real input in the opaque Issue view; a side panel retains its own trusted outer document. */
export async function issueView(t: TestContext, b: IssueBrowser, evidence = "issue-capture", { enablePersonal = true } = {}) {
  if (enablePersonal) await personalIssues(b);
  const child = await pluginFrameBrowser(t, b, builtinPluginUuid("issues"), SHOWN_ISSUE_FRAME);
  // Counted afresh in each page: from now in this one, and from the start in every page opened after.
  await b.command("Page.addScriptToEvaluateOnNewDocument", { source: SIDE_FRAME_COUNTS }, b.sessionId);
  await b.evaluate(SIDE_FRAME_COUNTS);
  const within = (body: string) => `(() => { const d = document, $ = q => d.querySelector(q); return (${body}); })()`;
  const ask = <T = unknown>(body: string) => child.evaluate<T>(within(body));
  const until = (body: string, timeout = 8000) => child.waitFor(within(body), timeout);
  const key = async (code: string, modifiers = 0, key = code.replace(/^Key/, "")) => {
    for (const type of ["rawKeyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent", { type, modifiers, code, key, windowsVirtualKeyCode: { Enter: 13, Escape: 27, KeyI: 73 }[code] ?? 0 }, b.sessionId);
  };
  const api = <T = unknown>(path: string, body?: unknown) => b.evaluate<T>(`(async () => { const response = await fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(body === undefined ? "GET" : "POST")},
    headers: globalThis.molisWorkControlHeaders(), ${body === undefined ? "" : `body: JSON.stringify(${JSON.stringify(body)})`} });
    const text = await response.text(); if (!response.ok) throw new Error(response.status + ' ' + text); return JSON.parse(text); })()`);
  return {
    within, ask, until, api, frame: child,
    /** ⌘⇧I: the summon chord. */
    chord: () => key("KeyI", 4 | 8),
    /** Enter in the focused field (user 2026-12-03: Enter records and saves, Shift+Enter breaks the line); `modifiers` 4 is ⌘. */
    send: (modifiers = 0) => key("Enter", modifiers),
    /** Shift+Enter typed for real (with its character), so the field's own line break happens if nothing takes the key. */
    newline: async () => {
      for (const type of ["keyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent", { type, modifiers: 8, code: "Enter", key: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r", unmodifiedText: "\r" } : {}) }, b.sessionId);
    },
    escape: () => key("Escape"),
    type: (text: string) => b.command("Input.insertText", { text }, b.sessionId),
    composerFocused: async () => {
      try { await until("d.hasFocus() && d.activeElement === $('[data-issue-composer] [name=description]')"); }
      catch (error) { throw new Error(JSON.stringify({ child: await ask("({focus:d.hasFocus(),active:d.activeElement?.outerHTML.slice(0,180),hidden:d.body.hidden})").catch(String),
        owner: await b.evaluate(`(()=>{const outer=document.querySelector(${JSON.stringify(ISSUE_FRAME)}),d=outer?.contentDocument;return{focus:d?.hasFocus(),active:d?.activeElement?.outerHTML.slice(0,180),top:document.activeElement?.outerHTML.slice(0,180),hidden:outer?.hidden,topFocus:document.hasFocus(),visibility:document.visibilityState,activation:{active:navigator.userActivation?.isActive,ever:navigator.userActivation?.hasBeenActive},frames:[...document.querySelectorAll('[data-side-frame]')].map(f=>({src:f.getAttribute('src'),loaded:'loaded' in f.dataset,hidden:!!f.closest('[hidden]'),focus:f.contentDocument?.hasFocus()})),counts:globalThis.__sideFrameCounts};})()`) }), {cause:error}); }
    },
    press: child.click,
    point: child.point,
    /** A real PNG on a synthetic clipboard, pasted where the keyboard is: what a pasted screenshot looks like to the page. */
    paste: (name = "shot.png", width = 640) => ask(`(async () => { const c = d.createElement('canvas'); c.width = ${width}; c.height = 360; const g = c.getContext('2d');
      g.fillStyle = '#e8e0d8'; g.fillRect(0, 0, c.width, 360); g.fillStyle = '#93604b'; g.fillRect(24, 24, c.width - 48, 48);
      const blob = await new Promise(r => c.toBlob(r, 'image/png')); const t = new DataTransfer(); t.items.add(new File([blob], ${JSON.stringify(name)}, { type: 'image/png' }));
      (d.activeElement || d.body).dispatchEvent(new ClipboardEvent('paste', { clipboardData: t, bubbles: true, cancelable: true })); return true; })()`),
    list: () => api<IssueListResult>(`${ISSUES_API}/list`),
    read: (id: string) => api<Issue>(`${ISSUES_API}/read?id=${encodeURIComponent(id)}`),
    /** The person's active Assistant works with their state, and the open notices: the Issue page names its captures itself (ISSUE-50), so a capture leaves none. */
    assistant: async () => {
      const ids = (await api<{ items: Array<{ work_id: string }> }>("/api/assistant/works")).items.map(work => work.work_id);
      const views = await Promise.all(ids.map(id => api<AssistantWorkView>(`/api/assistant/works/${id}`)));
      const { notifications } = await api<{ notifications: PersonNotifications }>("/api/attention");
      return { works: views, notices: notifications.items };
    },
    async shot(name: string) {
      const image = await b.command<{ data: string }>("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, b.sessionId);
      const directory = resolve(".impeccable/qa/review", evidence); await mkdir(directory, { recursive: true });
      await writeFile(resolve(directory, `${name}.png`), Buffer.from(image.data, "base64"));
    },
    viewport: (width: number, height = 900) => b.command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, b.sessionId),
    go: (path: string) => b.navigate(() => b.command("Page.navigate", { url: `${b.origin}${path}` }, b.sessionId)),
  };
}
