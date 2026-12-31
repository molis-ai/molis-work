import assert from "node:assert/strict";
import test from "node:test";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import type { IssuesPage, IssueSummary, Pending } from "../plugins/native/issues/src/browser/types.js";

// P1-69: a failed background refresh must keep state.pending draft rows (and loaded rows) visible and clickable,
// while surfacing a retryable error banner instead of replacing the whole <ol>.
type ShowCall = { target: FakeEl; error: unknown; fallback: string; actions?: { retry?: () => void; check_result?: () => void } };

class FakeEl {
  dataset: Record<string, string> = {};
  tagName: string;
  textContent = "";
  className = "";
  private _innerHTML = "";
  hidden = false;
  children: FakeEl[] = [];
  attrs = new Map<string, string>();
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(value: string) { this._innerHTML = value; this.children = []; }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  toggleAttribute(name: string, on: boolean) {
    if (on) this.setAttribute(name, ""); else this.removeAttribute(name);
    return on;
  }
  hasAttribute(name: string) { return this.attrs.has(name); }
  toggleAttribute(name: string, force = !this.hasAttribute(name)) {
    if (force) this.setAttribute(name, "");
    else this.removeAttribute(name);
    return force;
  }
  contains() { return false; }
  querySelector(_selector: string): FakeEl | null { return null; }
  closest(_selector: string): FakeEl | null { return null; }
  append(...nodes: FakeEl[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: FakeEl[]) { this.children = [...nodes]; this._innerHTML = ""; }
  focus() {}
}

const t = Object.assign((key: string) => `[${key}]`, { text: (key: string) => `[${key}]` });
const shows: ShowCall[] = [];
Object.assign(globalThis, {
  t,
  say: { text: (ref: { key: string }) => `[${ref.key}]` },
  document: { activeElement: null, createElement: (tag: string) => new FakeEl(tag) },
  // No press is ever under way here, so what is asked to be drawn is drawn at once.
  window: { addEventListener() {} },
  CSS: { escape: (value: string) => value },
  molisWorkRequest: {
    show(target: FakeEl, error: unknown, fallback: string, actions?: ShowCall["actions"]) {
      shows.push({ target, error, fallback, actions });
    },
  },
});

// The page head and the list's “more” are the platform's, with its own words.
installTextForTest({ locale: "zh", packs: [shippedPagePack("workbench", "zh")] });
const { installList } = await import("../plugins/native/issues/src/browser/list.js");
const { renderIssuesWorkbench } = await import("../plugins/native/issues/src/browser/workbench.js");

function makePage(api: IssuesPage["api"]) {
  const controller = new AbortController();
  const list = new FakeEl("ol");
  list.setAttribute("aria-busy", "true");
  const count = new FakeEl("span"), root = new FakeEl("div");
  root.querySelector = selector => selector === "[data-issue-count]" ? count : null;
  list.closest = selector => selector === "[data-issue-root]" ? root : null;
  const listError = new FakeEl("p");
  listError.hidden = true;
  const more = new FakeEl("button");
  more.hidden = true;
  const elements: Record<string, FakeEl> = { list, "list-error": listError, more };
  // The main page has a root but no side-panel search controls.
  const root = new FakeEl("div");
  root.append(listError, list, more);
  const page = {
    el: { root, list, desc: new FakeEl("textarea") },
    state: {
      rows: [] as IssueSummary[], next: null as string | null, pending: [] as Pending[],
      current: null, editing: false, saving: false, images: [], edits: [],
      fresh: null, dirtyRows: new Set<string>(), readEpoch: 0, reported: "",
      importing: 0, restoring: false, review: null, held: new Set<string>(),
    },
    host: { status() {} },
    scope: { alive: true, signal: controller.signal, assertCurrent() {} },
    mac: true,
    $: (key: string) => elements[key]!,
    api,
    remember() {},
    run: (work: () => Promise<unknown>) => { void work(); },
  } as unknown as IssuesPage;
  installList(page);
  return { page, list, listError, more, count };
}

test("P1-69 workbench declares a hidden list error banner alongside the list", () => {
  const root = Object.assign(new FakeEl("div"), { dataset: {} }) as unknown as HTMLElement;
  renderIssuesWorkbench(root, true);
  assert.ok(root.hasAttribute("data-issue-side"));
  renderIssuesWorkbench(root, false);
  assert.equal(root.hasAttribute("data-issue-side"), false);
  assert.match(root.innerHTML, /data-issue-list-error[^>]*\bhidden\b/);
  const listIndex = root.innerHTML.search(/\bdata-issue-list(?=[\s>])/);
  assert.ok(listIndex > root.innerHTML.indexOf("data-issue-list-error"));
});

test("P1-69 refreshList preserves pending drafts and saved rows on 500 and hides the banner after retry succeeds", async () => {
  shows.length = 0;
  let fail = true;
  const saved: IssueSummary = {
    id: "saved-1", title: "Saved title", type: "bug", description: "Saved description", image_count: 0, submitter_id: "owner",
    entered_via: "manual", created_at: "2026-12-19T10:00:00.000Z", updated_at: "2026-12-19T10:00:00.000Z",
    version: 1, context: { recorded_at: "2026-12-19T10:00:00.000Z", page: null, caller: { actor_id: "owner", audience: "user" } },
  };
  const draft: Pending = {
    id: "draft-1", text: "Unsaved draft words", images: [], page: null,
    state: "attention", kind: "failed", note: { text: { owner: "1af96624-4c5a-46a1-a53e-e5e5c6fdb973", key: "issues.capture.failed" } },
  };
  const { page, list, listError, more, count } = makePage(async () => {
    if (fail) throw Object.assign(new Error("Internal Server Error"), { status: 500, recovery: "retry" });
    return { items: [saved], next_cursor: null } as never;
  });

  // Blank initial failure keeps the centered error inside the list.
  await page.refreshList(page.scope.signal);
  assert.equal(list.hasAttribute("aria-busy"), false);
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0]?.className, "issues-empty");
  assert.equal(listError.hidden, true);
  assert.equal(more.hidden, true);
  assert.equal(shows.at(-1)?.target, list.children[0]);
  assert.equal(shows.at(-1)?.fallback, "[issues.list.read-failed]");

  // The person can start a capture and discard it before the first successful list read.
  page.state.pending = [draft];
  page.render();
  assert.ok(list.innerHTML.includes(draft.text));
  assert.equal(listError.hidden, false);
  assert.equal(shows.at(-1)?.target, listError);
  assert.equal(typeof shows.at(-1)?.actions?.retry, "function");
  page.state.pending = [];
  page.render();
  assert.equal(listError.hidden, true);
  assert.equal(list.children.length, 1);
  assert.equal(shows.at(-1)?.target, list.children[0]);
  assert.equal(typeof shows.at(-1)?.actions?.retry, "function");

  page.state.rows = [saved];
  page.render();
  assert.ok(list.innerHTML.includes(saved.title));
  assert.equal(listError.hidden, false);
  assert.equal(count.textContent, "", "a local save is not evidence of the total");

  // Background refresh failure with an unsaved draft and loaded row keeps both clickable rows and shows the retry banner.
  shows.length = 0;
  page.state.pending = [draft];
  page.state.rows = [saved];
  page.state.next = "cursor-2";
  await page.refreshList(page.scope.signal);
  assert.equal(list.hasAttribute("aria-busy"), false);
  assert.match(list.innerHTML, /data-issue-id="draft-1"[^>]*data-state="held"/);
  assert.match(list.innerHTML, /Unsaved draft words/);
  assert.match(list.innerHTML, /data-issue-id="saved-1"/);
  assert.equal(list.children.length, 0, "error line must not replace the rendered list rows");
  assert.equal(more.hidden, false, "pagination state stays intact on transient refresh failure");
  assert.equal(listError.hidden, false);
  assert.equal(shows.at(-1)?.target, listError);
  assert.equal(shows.at(-1)?.fallback, "[issues.list.read-failed]");
  assert.equal(typeof shows.at(-1)?.actions?.retry, "function");

  // Retry succeeds: banner clears and hides, refreshed rows render.
  fail = false;
  shows.at(-1)!.actions!.retry!();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(listError.hidden, true);
  assert.equal(listError.children.length, 0);
  assert.equal(count.textContent, "1");
  assert.equal(more.hidden, true);
  assert.match(list.innerHTML, /data-issue-id="draft-1"/);
  assert.match(list.innerHTML, /data-issue-id="saved-1"/);
});

test("a restored screenshot-only draft explains how to recover it, once, in its own row", () => {
  const { page, list } = makePage(async () => assert.fail("render does not make a request"));
  page.state.pending = [{
    id: "lost", text: "", images: [], page: null, restored: true, state: "attention",
    missingShots: true, note: "A previous capture was interrupted",
  }];
  page.render();
  const nextStep = t.text("issues.capture.unfinished-shots");
  assert.ok(list.innerHTML.indexOf(nextStep) < list.innerHTML.indexOf("A previous capture was interrupted"));
  assert.equal(list.innerHTML.split(nextStep).length, 2);
  assert.ok(list.innerHTML.includes("A previous capture was interrupted"));
});

test("Issues does not report a complete list from one changed row or an older page after a failed refresh", async () => {
  const row = (id: string) => ({ id, title: id, type: "bug", created_at: "2026-12-19T10:00:00.000Z" } as IssueSummary);
  const local = row("Local save"), earlier = row("Earlier"), newest = row("Added elsewhere");
  let offline = true;
  const { page, list, listError, count } = makePage(async path => {
    if (path.startsWith("list?id=")) return { items: [local], next_cursor: null } as never;
    if (path === "list?cursor=older") return { items: [earlier], next_cursor: null } as never;
    if (offline) throw Object.assign(new Error("Unavailable"), { status: 500, recovery: "retry" });
    return { items: [newest, local, earlier], next_cursor: null } as never;
  });
  await page.refreshList(page.scope.signal);
  page.state.rows = [local];
  await page.refreshList(page.scope.signal, new Set([local.id]));
  assert.equal(listError.hidden, false);
  assert.equal(count.textContent, "");
  page.state.next = "older";
  await page.loadMore();
  assert.ok(list.innerHTML.includes(earlier.title));
  assert.equal(listError.hidden, false);
  assert.equal(count.textContent, "");
  offline = false;
  await page.refreshList(page.scope.signal, new Set([local.id]));
  assert.ok(list.innerHTML.includes(newest.title));
  assert.equal(listError.hidden, true);
  assert.equal(count.textContent, "3");
});
