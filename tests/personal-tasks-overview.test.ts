import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { OverviewReadResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { shippedPack } from "./fixtures/shipped-language-file.js";

class Part {
  textContent = "";
  children: Part[] = [];
  href?: string;
  onclick?: () => Promise<void>;
  constructor(readonly tag: string) {}
  setAttribute() {}
  append(...children: Part[]) { this.children.push(...children); }
  replaceChildren() { this.children = []; this.textContent = ""; }
  find(tag: string): Part[] {
    return this.tag === tag ? [this] : this.children.flatMap(child => child.find(tag));
  }
}

function openOverview(locale = "zh") {
  const body = new Part("div");
  const panel = Object.assign(new EventTarget(), { open: true, querySelector: () => body });
  const readers = new Set<{ frame(frame: ShellEventFrame): void }>();
  const bus = { readers, rendered: new Set(), start() {}, stop() {} };
  const streams = new Map([[JSON.stringify(["molis-work-events", null, "/api/events"]), bus]]);
  const texts = {
    "script[data-plugin-directory]": JSON.stringify([{ id: "p" }]),
    "#workbench-plugin-titles": JSON.stringify({ p: "手帳" }),
  };
  const reads: { cursor: string | null; answer: (page: OverviewReadResult) => void }[] = [];
  const errors: unknown[] = [];
  const request = (path: string, options: { body: { cursor: string | null; kinds: string[] } }) => {
    if (path === "/api/settings/project-plugins") return { projects: [{ project_id: "a", display_name: "Space" }] };
    assert.equal(path, "/api/runtime/overview/read");
    assert.equal(options.body.kinds.join(), "task");
    return new Promise<OverviewReadResult>(answer => reads.push({ cursor: options.body.cursor, answer }));
  };
  const realm = {
    window: { molisShellStreams: streams },
    document: {
      createElement: (tag: string) => new Part(tag),
      querySelector: (q: keyof typeof texts) => texts[q] ? { textContent: texts[q] } : null,
    },
    location: new URL("https://work.invalid"), URL, AbortController,
    molisWorkRequest: Object.assign(request, { show: (_: unknown, error: unknown) => errors.push(error) }),
  };
  const pack = shippedPack("apps/workbench/resources/locales/" + locale + ".json");
  browserModule("appearance-view", realm).installLanguageText(locale, [pack]);
  browserModule("shell/subscribe", realm);
  const { bindPersonalTasks } = browserModule("project-home-panels", realm);
  const stop = bindPersonalTasks({ querySelector: () => panel });
  const frame = (frame: ShellEventFrame) => { for (const reader of [...readers]) reader.frame(frame); };
  return { body, readers, reads, errors, frame, stop, panel, texts, words: pack.messages };
}

const updating = { items: [], next_cursor: null, updating: true };
const task = (title: string, partition_id = "a") => ({
  items: [{ kind: "task" as const, partition_id, plugin_id: "p", row_id: "one", install_id: "i", fields: { title } }],
  next_cursor: null,
});

test("the overview finishing while the first task page is in flight does not leave it refreshing", async () => {
  const view = openOverview();
  await setImmediate();
  view.frame({ kind: "platform", topic: "overview", partition_id: null, seq: 1 });
  view.reads[0]!.answer(updating);
  await setImmediate();
  assert.equal(view.reads.length, 2);
  view.reads[1]!.answer(task("案  A"));
  await setImmediate();
  assert.deepEqual(view.body.find("a").map(link => [link.textContent, link.href]), [["Space · 案  A", "/projects/a/?openPlugin=p&openItem=one"]]);
  assert.equal(view.body.find("h3")[0]?.textContent, "手帳");
  assert.equal(view.readers.size, 0);
  assert.deepEqual(view.errors, []);
  view.stop();
});

test("a delayed refresh cannot restore an older task page after a newer overview event", async () => {
  const view = openOverview();
  await setImmediate();
  view.reads[0]!.answer(updating);
  await setImmediate();
  view.frame({ kind: "reset", seq: 1 });
  await setImmediate();
  const held = view.reads[1]!;
  view.frame({ kind: "platform", topic: "overview", partition_id: null, seq: 2 });
  await setImmediate();
  const concurrent = view.reads[2];
  concurrent?.answer(task("latest"));
  await setImmediate();
  held.answer({ ...task("earlier"), updating: true });
  await setImmediate();
  assert.equal(view.reads.length, 3);
  if (!concurrent) view.reads[2]!.answer(task("latest"));
  await setImmediate();
  assert.deepEqual(view.body.find("a").map(link => link.textContent), ["Space · latest"]);
  assert.deepEqual(view.errors, []);
  assert.equal(view.readers.size, 0);
  view.stop();
});

test("a row from a project missing from the directory cannot imply that there are no tasks", async () => {
  for (const locale of ["zh", "en", "ja"]) {
    const view = openOverview(locale);
    await setImmediate();
    view.reads[0]!.answer(task("hidden", "new"));
    await setImmediate();
    assert.equal(view.body.find("p")[0]?.textContent, view.words["workbench.personal-tasks.incomplete"]);
    assert.equal(view.body.find("a").length, 0);
    assert.deepEqual(view.errors, []);
    view.stop();
  }
});

test("loading the next task page catches a concurrent update, and closing drops its pending result", async () => {
  const view = openOverview();
  await setImmediate();
  view.reads[0]!.answer({ ...task("page one"), next_cursor: "cursor" });
  await setImmediate();
  const more = view.body.find("button")[0]!;
  const load = more.onclick!();
  assert.equal(view.reads[1]!.cursor, "cursor");
  view.frame({ kind: "platform", topic: "overview", partition_id: null, seq: 1 });
  view.reads[1]!.answer(updating);
  await setImmediate();
  assert.equal(view.reads.length, 3);
  assert.equal(view.reads[2]!.cursor, null);
  view.panel.open = false;
  view.panel.dispatchEvent(new Event("toggle"));
  view.reads[2]!.answer(task("late"));
  await load;
  await setImmediate();
  assert.equal(view.body.children.length, 0);
  assert.equal(view.readers.size, 0);
  assert.deepEqual(view.errors, []);
  view.stop();
});

test("tasks use the current plugin heading on reopen and keep previous pages during pagination", async () => {
  const view = openOverview();
  await setImmediate();
  view.reads[0]!.answer({ ...task("first"), next_cursor: "next" });
  await setImmediate();
  const next = view.body.find("button")[0]!.onclick!();
  view.reads[1]!.answer(task("second"));
  await next;
  assert.deepEqual(view.body.find("a").map(link => link.textContent), ["Space · first", "Space · second"]);
  view.panel.open = false;
  view.panel.dispatchEvent(new Event("toggle"));
  view.texts["#workbench-plugin-titles"] = JSON.stringify({ p: "Planner" });
  view.panel.open = true;
  view.panel.dispatchEvent(new Event("toggle"));
  await setImmediate();
  view.reads[2]!.answer(task("reopened"));
  await setImmediate();
  assert.equal(view.body.find("h3")[0]?.textContent, "Planner");
  assert.deepEqual(view.errors, []);
  view.stop();
});

test("a completed empty page shows the empty state and releases the overview listener", async () => {
  const view = openOverview();
  await setImmediate();
  view.reads[0]!.answer({ items: [], next_cursor: null });
  await setImmediate();
  assert.equal(view.body.textContent, view.words["workbench.personal-tasks.empty"]);
  assert.equal(view.readers.size, 0);
  assert.deepEqual(view.errors, []);
  view.stop();
});
