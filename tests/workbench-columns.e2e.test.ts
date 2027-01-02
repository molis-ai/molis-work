import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { seedBoard } from "./fixtures/goal-application.js";
import { BUILDER_PLUGIN_ID, builtinPluginUuid, SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { enablePersonalPlugin, openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { openConversation } from "./fixtures/coding-conversation.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { selectMatter } from "./fixtures/workbench-bar.js";

const chrome = sharedGoalChrome();
type Browser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;
const directory = "[data-directory-toggle]";
const side = '[data-side-tools] [data-side-tool="plugin:system.shelf/side"]';
const settle = `new Promise(done => requestAnimationFrame(() => Promise.allSettled(document.getAnimations()
  .filter(a => a.timeline === document.timeline && a.effect?.getTiming().iterations !== Infinity)
  .map(a => a.finished)).then(() => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))))`;

async function capture(b: Browser, name: string) {
  if (!shouldSaveReviewScreenshots()) return;
  const folder = reviewEvidenceUrl("workbench-columns/");
  await mkdir(folder, { recursive: true });
  const shot = await b.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, b.sessionId);
  await writeFile(new URL(`${name}.png`, folder), Buffer.from(shot.data, "base64"));
}

async function show(b: Browser, id: string) {
  const url = new URL(`/projects/${b.projectId}/`, b.origin);
  url.searchParams.set("openPlugin", id);
  // The file reader opens an item. An unavailable file also has to keep its heading in place.
  if (id === "materials") url.searchParams.set("openItem", "unavailable:example.md");
  await b.navigate(() => b.command("Page.navigate", { url: url.href }, b.sessionId));
  await b.waitFor(
    `document.querySelector('[data-work-surface="${id}"]')?.checkVisibility() && document.querySelector('[data-work-line-slot]')`,
  );
}

type Edges = { left: number; right: number; overflow: number };
const measure = (selector: string) => `(() => {
  const node = [...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.checkVisibility() && el.getBoundingClientRect().width);
  if (!node) throw new Error("Missing visible column " + ${JSON.stringify(selector)});
  const style = getComputedStyle(node), box = node.getBoundingClientRect();
  // Chrome counts a text field's own padding in clientLeft and leaves it out of clientWidth.
  const field = node instanceof HTMLInputElement, start = field ? parseFloat(style.borderLeftWidth) : node.clientLeft;
  const room = field ? node.offsetWidth - start - parseFloat(style.borderRightWidth) : node.clientWidth;
  return {left: box.left + start + parseFloat(style.paddingLeft),
    right: box.left + start + room - parseFloat(style.paddingRight),
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth};
})()`;

function checkColumn(page: string, box: Edges, left: number, right: number) {
  assert.ok(
    Math.abs(box.left - left) <= 1 && Math.abs(box.right - right) <= 1,
    `${page} occupies ${box.left}–${box.right}, expected ${left}–${right}`,
  );
  assert.ok(box.overflow <= 1, `${page} overflows horizontally by ${box.overflow}`);
}

type Page = { evaluate<T>(expression: string): Promise<T> };

/**
 * Reads a plugin's frame and the page inside it as they are at one moment. They are two documents: when a side opens or the window
 * changes, the frame stays where it was until its page is ready, then moves, and the page learns its new width a little later. Two
 * reads on either side of that disagree by what the frame moved (240px for the directory). The document list case below checks every
 * frame the page draws on the way. A frame that never fills its pane, or a page that never gets its width, fails here; where the page
 * stands is still for the caller to check.
 */
async function readFrame<T>(b: Page, page: Page, id: string, read: string): Promise<{ parent: Edges; child: T }> {
  const frame = `iframe[data-plugin-frame="${id}"]`;
  const edges = () => b.evaluate<Edges & { fills: boolean }>(`(() => {
    const node = [...document.querySelectorAll(${JSON.stringify(frame)})].find(el => el.checkVisibility() && el.getBoundingClientRect().width);
    const box = ${measure(frame)}, pane = node.offsetParent.getBoundingClientRect();
    return { ...box, fills: Math.abs(box.left - pane.left) < 1 && Math.abs(box.right - pane.right) < 1 };
  })()`);
  const deadline = Date.now() + 5_000;
  let parent = await edges();
  for (;;) {
    const { inner, child } = await page.evaluate<{ inner: number; child: T }>(`({ inner: innerWidth, child: ${read} })`);
    const now = await edges();
    const still = now.left === parent.left && now.right === parent.right;
    if (still && now.fills && Math.abs(now.right - now.left - inner) < 1) return { parent, child };
    assert.ok(Date.now() < deadline, `the page is ${inner} wide in a frame at ${now.left}–${now.right}${now.fills ? "" : ", which does not fill its pane"}`);
    parent = now;
  }
}

const sides = (b: Page) => b.evaluate<{ directory: boolean; side: boolean }>(`({
  directory: document.querySelector('[data-workspace]').dataset.directory === 'open',
  side: document.body.dataset.sideOpen === 'true' })`);

/** The workbench remembers what stands open, so a page whose check stopped halfway would fail the pages after it too. */
async function closeSides(b: Browser) {
  await b.setViewport(1800, 990);
  await b.evaluate(settle);
  const open = await sides(b);
  if (open.directory) await b.click(directory);
  if (open.side) await b.click(side);
  await b.evaluate(settle);
  assert.deepEqual(await sides(b), { directory: false, side: false });
}

async function checkSides(
  b: Page & { click(selector: string): Promise<void> },
  check: () => Promise<void>,
) {
  const seen = new Set<string>();
  let before = await sides(b);
  for (const control of [null, directory, side, directory, side]) {
    if (control) await b.click(control);
    await b.evaluate(settle);
    const now = await sides(b);
    assert.deepEqual(now, {
      directory: before.directory !== (control === directory),
      side: before.side !== (control === side),
    }, `after pressing ${control ?? "nothing"}`);
    before = now;
    seen.add(JSON.stringify(now));
    await check();
  }
  assert.equal(seen.size, 4, "the page was checked with both sides closed, each open, and both open together");
}

async function moveDivider(b: Browser, selector: string, key: string) {
  await b.evaluate(`document.querySelector('${selector}').focus()`);
  await b.command("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code: key }, b.sessionId);
  await b.command("Input.dispatchKeyEvent", { type: "keyUp", key, code: key }, b.sessionId);
  await b.evaluate(settle);
}

// The default follows the visible tools. Make the panel wide enough to exercise contact with the column.
async function widenSide(b: Browser) {
  const width = () => b.evaluate<number>("document.querySelector('[data-side-panel]').getBoundingClientRect().width");
  let current = await width();
  assert.ok(current > 0, "the right panel must be open");
  while (current < 300) {
    await moveDivider(b, ".side-panel-divider", "ArrowLeft");
    const next = await width();
    assert.ok(next > current, "the right divider must widen the panel");
    current = next;
  }
}

test("the memory column stays at the window axis throughout side motion, yields only on contact and returns", {
  timeout: 120_000,
}, async (t) => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome });
  if (!b) return;
  await b.setViewport(1800, 990);
  await show(b, "memory");
  await b.waitFor("document.querySelector('.memory-card h2')?.checkVisibility()");
  const aligned = async (left = 560, right = 1240) => {
    await b.evaluate(settle);
    for (const target of [".memory-head", ".memory-card"]) {
      checkColumn(target, await b.evaluate<Edges>(measure(target)), left, right);
    }
  };
  await aligned();
  await capture(b, "memory-closed");
  await b.click(directory);
  await aligned();
  await capture(b, "memory-directory");
  const start = () => b.evaluate<number>("document.querySelector('[data-plugin-stage]').getBoundingClientRect().left");
  const original = await start();
  await moveDivider(b, "[data-tree-resizer]", "ArrowRight");
  assert.ok((await start()) > original);
  await aligned();
  await moveDivider(b, "[data-tree-resizer]", "ArrowLeft");
  await b.evaluate(`document.documentElement.removeAttribute("data-craft-still");
    window.samples = [];
    requestAnimationFrame(function sample(){
      const r = document.querySelector(".memory-head").getBoundingClientRect();
      window.samples.push([r.left, r.right]);
      if (!window.done) requestAnimationFrame(sample);
    })`);
  await b.click(side);
  await b.waitFor("document.body.dataset.sideOpen === 'true'");
  await aligned();
  const samples = await b.evaluate<number[][]>("window.done = true; window.samples");
  assert.ok(
    samples.length > 1 && samples.every(([l, r]) => Math.abs(l! - 560) <= 1 && Math.abs(r! - 1240) <= 1),
    JSON.stringify(samples),
  );
  // Shelf is a side-only page. Its listing must stay within its own panel.
  const shelf = await pluginFrameBrowser(
    t,
    b,
    SHELF_PLUGIN_ID,
    '[data-side-body="plugin:system.shelf/side"] > iframe[data-side-frame]',
  );
  const listing = '[data-shelf="directory"]';
  await shelf.waitFor(`document.querySelector('${listing}')?.checkVisibility()`);
  const checkShelf = async () => {
    const bounds = await shelf.evaluate<Edges>(measure(listing));
    const width = await shelf.evaluate<number>("innerWidth");
    assert.ok(bounds.left >= 0 && bounds.right <= width && bounds.right > bounds.left && bounds.overflow <= 1);
    assert.ok(Math.abs(bounds.left + bounds.right - width) <= 2, "the side listing stays centered in the panel");
  };
  await checkShelf();
  await capture(b, "memory-both");
  await b.click(directory);
  await aligned();
  await capture(b, "memory-side");
  // The right divider's keyboard movement must consume blank space first.
  const edge = () => b.evaluate<number>("document.querySelector('[data-plugin-stage]').getBoundingClientRect().right");
  const before = await edge();
  await moveDivider(b, ".side-panel-divider", "ArrowLeft");
  assert.ok((await edge()) < before);
  await checkShelf();
  await aligned();
  await b.setViewport(1200, 860);
  await b.evaluate(settle);
  await widenSide(b);
  const right = await edge();
  assert.ok(right < 940 && right > 704);
  await aligned(right - 692, right - 12);
  await capture(b, "memory-narrow");
  await b.click(directory);
  await b.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'open'");
  const left = await start();
  assert.ok(right - left < 680);
  await aligned(left + 12, right - 12);
  await b.click(directory);
  await aligned(right - 692, right - 12);
  await b.setViewport(1800, 990);
  await aligned();
  await b.click(side);
  await aligned();
  await b.setViewport(957, 850);
  await b.evaluate(settle);
  const input = await b.evaluate<Edges>(measure("[data-work-line-slot]"));
  await aligned(input.left, input.right);
  await b.setViewport(390, 844, true);
  await aligned(11, 379);
  await capture(b, "memory-phone");
  await b.click(directory);
  await b.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'over'");
  await aligned(11, 379);
  await b.command(
    "Input.dispatchKeyEvent",
    { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
    b.sessionId,
  );
  await b.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'closed'");
  await aligned(11, 379);
});

test("workbench columns in platform pages keep their axis with and without the directory and side tools", {
  timeout: 180_000,
}, async (t) => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome });
  if (!b) return;
  await b.setViewport(1800, 990);
  const name = "Prepare the studio";
  const { item } = await b.web.post<{ item: { item_id: string } }>(
    `/projects/${b.projectId}/api/mainline/items/create`,
    { name },
  );
  for (const [id, target] of Object.entries({
    home: ".mw-first-page__column",
    sessions: ".sessions-axis",
    artifacts: "[data-artifact-directory]",
    materials: ".materials-stage-head",
    market: ".plugin-market-body",
    matters: ".mt-head",
    "work-item": ".mt-face",
  })) {
    await t.test(id, async (sub) => {
      sub.after(() => closeSides(b));
      if (id === "matters") {
        await show(b, "home");
        await b.click("[data-bar-menu=projects]");
        await b.click("[data-mainline-all]");
      } else if (id === "work-item") {
        await show(b, "home");
        await selectMatter(b, item.item_id, name);
      } else await show(b, id);
      await b.waitFor(`document.querySelector('${target}')?.checkVisibility()`);
      if (id === "work-item") {
        // A lightweight matter opens inline. The title pins its preview without moving the line.
        await b.waitFor(`document.querySelector('.mt-face [data-mt-ask="${item.item_id}"]')?.checkVisibility()`);
        await b.click(`.mt-face [data-stop=now] [data-mt-refs="${item.item_id}"]`);
        await b.waitFor("document.querySelector('#mt-contents[open][data-pinned] [data-ref-close]')?.checkVisibility()");
        await b.evaluate(settle);
        checkColumn("item with contents", await b.evaluate<Edges>(measure(target)), 560, 1240);
        await b.click("#mt-contents [data-ref-close]");
        await b.waitFor("!document.querySelector('#mt-contents[open]')");
      }
      await checkSides(b, async () => {
        const box = await b.evaluate<Edges>(measure(target));
        // The market may fill the remaining margin with its secondary column.
        checkColumn(
          id,
          box,
          // The home is a page of things side by side, wider than a column that is only read, on the same axis.
          id === "home" ? 460 : 560,
          id === "home" ? 1340 : id === "market"
            ? Math.min(
                1520,
                await b.evaluate<number>(
                  "document.querySelector('[data-plugin-stage]').getBoundingClientRect().right - 8",
                ),
              )
            : 1240,
        );
      });
      if (id === "matters") {
        await b.click("[data-mt-jot]");
        checkColumn("new matter", await b.evaluate<Edges>(measure('[data-mt-name="jot"]')), 560, 1240);
        await b.click("[data-mt-cancel-jot]");
        await b.click("[data-mt-face=all]");
        const row = `[data-mt-item="${item.item_id}"]`;
        await b.waitFor(`document.querySelector('${row}')?.checkVisibility()`);
        await b.setViewport(390, 844, true);
        try {
          await b.evaluate(settle);
          const fits = await b.evaluate<boolean>(`(() => {
            const item = document.querySelector('${row}');
            const list = item.closest(".mt-scroll"), area = list.getBoundingClientRect();
            const bounds = item.getBoundingClientRect();
            return list.scrollWidth === list.clientWidth && bounds.left >= area.left && bounds.right <= area.right;
          })()`);
          assert.ok(fits, "the whole row and its actions fit without horizontal scrolling");
          await b.click(row + " [data-mt-open]");
          await b.waitFor(`document.querySelector('${row} [data-mt-open]')?.getAttribute('aria-expanded') === 'true'`);
        } finally {
          await b.setViewport(1800, 990);
        }
      }
    });
  }
});

test("workbench columns in the project chooser, a published reference and an event page", {
  timeout: 150_000,
}, async (t) => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, {
    chrome,
    projectPlugins: ["pages", "todo"],
  });
  if (!b) return;
  await b.setViewport(1800, 990);
  await t.test("project chooser", async () => {
    await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/" }, b.sessionId));
    await b.waitFor("document.querySelector('.chooser')?.checkVisibility()");
    for (const open of [false, true, false]) {
      if (open !== (await b.evaluate("document.body.dataset.sideOpen === 'true'")))
        await b.click("[data-side-tool=tasks]");
      await b.waitFor(`(document.body.dataset.sideOpen === 'true') === ${open}`);
      await b.evaluate(settle);
      checkColumn("chooser", await b.evaluate<Edges>(measure(".chooser")), 420, 1380);
      if (open) {
        await b.setViewport(1440, 990);
        await b.evaluate(settle);
        const right = await b.evaluate<number>("document.querySelector('.arrival-stage').getBoundingClientRect().right - 22");
        assert.ok(right < 1200, "the tool now touches the centered project list");
        checkColumn("chooser beside a tool", await b.evaluate<Edges>(measure(".chooser")), right - 960, right);
        await b.setViewport(1800, 990);
        await b.evaluate(settle);
        checkColumn("restored chooser", await b.evaluate<Edges>(measure(".chooser")), 420, 1380);
      }
    }
  });
  await t.test("artifact version", async (sub) => {
    sub.after(() => closeSides(b));
    const prefix = "/projects/" + b.projectId;
    const { version_uuid } = await b.web.post<{ version_uuid: string }>(prefix + "/api/artifacts/import", {
      source: "file", filename: "brief.md", content: "Prepare the studio.",
    });
    const url = new URL(prefix + "/", b.origin);
    url.searchParams.set("openPlugin", "artifacts");
    url.searchParams.set("openItem", "/artifacts/versions/" + version_uuid);
    await b.navigate(() => b.command("Page.navigate", { url: url.href }, b.sessionId));
    await b.waitFor("document.querySelector('[data-artifact-detail] .artifact-detail-content')?.checkVisibility()");
    await checkSides(b, async () => {
      checkColumn("version", await b.evaluate<Edges>(measure("[data-artifact-detail] .artifact-detail")), 420, 1380);
    });
  });
  await t.test("published reference", async (sub) => {
    sub.after(() => closeSides(b));
    const pages = builtinPluginUuid("pages");
    await enablePersonalPlugin(b.web, pages);
    const { document: guide } = await b.web.post<{ document: { id: string } }>(
      `/projects/personal/api/plugins/${pages}/pages`,
      { title: "Checklist", markdown: "Test the microphones." },
    );
    await b.web.post("/projects/personal/api/publishing/publish", {
      subject: { kind: "pages_document", id: guide.id },
      to_partition_ids: [b.projectId],
    });
    await show(b, "home");
    await b.click(directory);
    await b.waitFor("document.querySelector('[data-directory-reference]')?.checkVisibility()");
    await b.click("[data-directory-reference]");
    await b.waitFor("document.querySelector('[data-reference-text]')?.checkVisibility()");
    await checkSides(b, async () => {
      checkColumn("reference", await b.evaluate<Edges>(measure(".publish-page__body > article")), 560, 1240);
    });
  });
  await t.test("event page", async (sub) => {
    sub.after(() => closeSides(b));
    const store = openTodoStore(b.homeDirectory, undefined, b.projectId!);
    const title = "Check the sound";
    let id: string;
    try {
      id = store.create({ title }, { actor: "user", actorId: "test" }).item.id;
    } finally {
      store.close();
    }
    await show(b, "home");
    // Exercise the host entry for a standalone event (an event with its own destination would open that plugin).
    const detail = { owner: "event", id: JSON.stringify(["todo_item", id]), title };
    await b.evaluate(
      `document.dispatchEvent(new CustomEvent("molis-work:system-view-open", { detail: ${JSON.stringify(detail)}, cancelable: true }))`,
    );
    await b.waitFor("document.querySelector('.work-event-page-sheet')?.checkVisibility()");
    await checkSides(b, async () => {
      checkColumn("event", await b.evaluate<Edges>(measure(".work-event-page-sheet")), 372, 1428);
    });
  });
});

test("workbench columns in a split use each pane's own middle, including after resizing", {
  timeout: 90_000,
}, async (t) => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, {
    chrome,
    projectPlugins: ["pages", "todo"],
  });
  if (!b) return;
  await b.setViewport(1920, 960);
  const ids = ["todo", "pages"].map(builtinPluginUuid);
  await show(b, "home");
  for (const id of ids) {
    await b.click('[data-bar-menu="plugins"]');
    await b.click(`[data-bar-panel="plugins"] [data-plugin-id="${id}"]`);
    await b.waitFor(`document.querySelector('[data-tab-panes] [data-work-surface="${id}"]')?.checkVisibility()`);
  }
  await b.click("[data-layout-open]");
  await b.click('[data-layout-split="right"]');
  await b.waitFor("document.querySelectorAll('[data-tab-pane]').length === 2");
  const frames = await Promise.all(ids.map((id) => pluginFrameBrowser(t, b, id)));
  for (const frame of frames) await frame.waitFor("document.querySelector('.plugin-stage-list')?.checkVisibility()");
  await checkSides(b, async () => {
    for (const [i, frame] of frames.entries()) {
      const { parent, child } = await readFrame<Edges>(b, frame, ids[i]!, measure(".plugin-stage-list"));
      const width = parent.right - parent.left;
      const inset = Math.max(12, (width - 680) / 2);
      checkColumn("split", child, inset, width - inset);
    }
  });
});

test("a document list stays at the window center on every frame of directory and side panel changes", {
  timeout: 120_000,
}, async (t) => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, {
    chrome,
    projectPlugins: ["pages"],
  });
  if (!b) return;
  await b.setViewport(1800, 990);
  const id = builtinPluginUuid("pages");
  await show(b, id);
  const doc = await pluginFrameBrowser(t, b, id);
  await doc.clientReady();
  await doc.waitFor("document.querySelector('.plugin-stage-list')?.checkVisibility()");
  await b.evaluate("document.documentElement.removeAttribute('data-craft-still'); true");
  await b.evaluate(settle);
  const stage = () => b.evaluate<Edges>(measure("[data-plugin-stage]"));
  for (const control of [directory, side, side, directory]) {
    const before = await stage();
    // The edge opposite the control stays still. This also measures frames between the click and the next host message.
    const origin = control === directory ? `${before.right} - innerWidth` : String(before.left);
    await doc.evaluate(`window.offsets = [];
      window.sampleFrame = requestAnimationFrame(function sample(){
        const box = ${measure(".plugin-stage-list")};
        window.offsets.push(${origin} + (box.left + box.right) / 2 - 900);
        window.sampleFrame = requestAnimationFrame(sample);
      }); true`);
    await b.click(control);
    await b.evaluate(settle);
    const after = await stage();
    const edge = control === directory ? "left" : "right";
    assert.notEqual(after[edge], before[edge], control);
    await doc.waitFor(`innerWidth === ${after.right - after.left}`);
    await doc.evaluate("new Promise(done => requestAnimationFrame(() => done(true)))");
    const offsets = await doc.evaluate<number[]>("cancelAnimationFrame(window.sampleFrame); window.offsets");
    assert.ok(
      offsets.length > 1 && offsets.every((dx) => Math.abs(dx) <= 1),
      `${control} offsets ${offsets.join(", ")}`,
    );
  }
  await b.setViewport(1200, 860);
  for (const control of [side, directory, directory, side]) {
    await b.click(control);
    await b.evaluate(settle);
    const { left, right } = await stage();
    await doc.waitFor(`innerWidth === ${right - left}`);
    const start = Math.max(left + 12, Math.min(260, right - 692));
    checkColumn(
      "narrow document list",
      await doc.evaluate<Edges>(measure(".plugin-stage-list")),
      start - left,
      Math.min(start + 680, right - 12) - left,
    );
  }
});

test("a to-do's follow-up panel and the workbench tools use the margins before moving the list", {
  timeout: 120_000,
}, async (t) => {
  const b = await openGoalBrowser(
    t,
    "user",
    undefined,
    async () => JSON.stringify({ subject: "Booking", letter: "Please confirm." }),
    undefined,
    undefined,
    { chrome, projectPlugins: ["todo"] },
  );
  if (!b) return;
  const store = openTodoStore(b.homeDirectory, undefined, b.projectId!);
  try {
    store.create(
      {
        title: "Confirm the booking",
        waiting: {
          who: "Venue",
          what: "Booking",
          follow_up_on: null,
          since: "2026-10-27",
          contact: { channel: "email", address: "venue@example.com" },
        },
      },
      { actor: "user", actorId: "test" },
    );
  } finally {
    store.close();
  }
  await b.setViewport(1800, 990);
  const id = builtinPluginUuid("todo");
  await show(b, id);
  const todo = await pluginFrameBrowser(t, b, id);
  await todo.waitFor("document.querySelector('[data-todo-nudge]')?.checkVisibility()");
  await todo.click("[data-todo-nudge]");
  await todo.waitFor("document.querySelector('[data-todo-side]')?.checkVisibility()");
  await checkSides(b, async () => {
    const { parent, child: [panel, list] } = await readFrame<[Edges, Edges]>(
      b, todo, id, `[${measure("[data-todo-side]")}, ${measure("[data-todo-rows]")}]`,
    );
    // The list leaves 12px of padding and a 4px gap before the panel.
    const right = Math.min(1240 - parent.left, panel.left - 16);
    checkColumn("waiting", list, right - 680, right);
  });
  await todo.click("[data-todo-side-close]");
  checkColumn("waiting after closing", await todo.evaluate<Edges>(measure("[data-todo-rows]")), 560, 1240);
});

test("Coding keeps the response on the input axis when the turn index appears", { timeout: 180_000 }, async (t) => {
  const { page, frame, start } = await openConversation(t, () => cogniaModelResponse("The release is ready."));
  await page.viewport(1800, 990);
  const reply = "[data-coding-turns] [data-run] .coding-turn[data-kind=assistant]";
  for (const task of ["Summarize the release.", "Confirm the date."]) {
    const ref = await start(task);
    await frame.waitFor(
      `document.querySelector('[data-coding-turns] [data-run="${ref.run_id}"]:not([data-live]) .coding-turn[data-kind=assistant]')?.checkVisibility()`,
      60_000,
    );
  }
  await frame.waitFor("document.querySelector('.mw-turn-index')?.checkVisibility()");
  await checkSides(page, async () => {
    const { parent, child } = await readFrame<Edges>(page, frame, builtinPluginUuid("coding"), measure(reply));
    checkColumn("Coding reply", child, 560 - parent.left, 1240 - parent.left);
  });
});

test("standalone empty pages keep their icon, words and action on the window axis", { timeout: 120_000 }, async (t) => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, {
    chrome,
    projectPlugins: ["diff", "goals"],
  });
  if (!b) return;
  for (const [name, select, empty, action] of [
    ["diff", "", "[data-companion-content] > .mw-empty", ""],
    ["goals", "[data-board-view-tab=canvas]", ".goal-canvas-empty", ""],
    ["artifacts", "", "[data-artifact-list-empty]", ""],
  ] as const) {
    await t.test(name, async (sub) => {
      sub.after(() => closeSides(b));
      await b.setViewport(1513, 946);
      const id = name === "artifacts" ? name : builtinPluginUuid(name);
      await show(b, id);
      const frame = name === "artifacts" ? null : await pluginFrameBrowser(sub, b, id);
      await frame?.clientReady();
      if (select && frame) await frame.click(select);
      const doc = frame ?? b;
      await doc.waitFor(`document.querySelector('${empty} ${action || "p"}')?.checkVisibility()`);
      if (name === "diff") {
        // The single materials action stays in the wide header, outside the centered invitation.
        assert.ok(await doc.evaluate(`(() => {
          const buttons = document.querySelectorAll('[data-companion-open=materials]');
          return buttons.length === 1 && buttons[0].closest('header') && buttons[0].checkVisibility();
        })()`));
      }
      const parts = [".mw-empty__mark", ":is(strong,h2)", "p", ...(action ? [action] : [])];
      const check = async (width: number) => {
        // A full-width block can be centered while all its words still sit on the left.
        const read = `${JSON.stringify(parts)}.map(selector => {
          const node = document.querySelector('${empty}').querySelector(selector);
          const range = document.createRange();
          range.selectNodeContents(node);
          const rect = node.matches('strong,h2,p') ? range.getBoundingClientRect() : node.getBoundingClientRect();
          return [rect.left, rect.right];
        })`;
        const { offset, edges } = frame
          ? await readFrame<[number, number][]>(b, frame, id, read).then(({ parent, child }) => ({ offset: parent.left, edges: child }))
          : { offset: 0, edges: await b.evaluate<[number, number][]>(read) };
        for (const [i, [left, right]] of edges.entries()) {
          const center = offset + (left + right) / 2;
          assert.ok(right > left && Math.abs(center - width / 2) <= 1, `${name} ${parts[i]} at ${center} in ${width}`);
        }
      };
      await checkSides(b, () => check(1513));
      await b.setViewport(390, 844, true);
      await b.evaluate(settle);
      await check(390);
    });
  }
});

// Each entry measures the visible content, in the plugin's own document.
// Multi-column tools use their full pane instead of the input's measure.
const editors: Record<string, [string, string, number | "46rem"]> = {
  dataset: ["[data-dataset-new]", ".dataset-workspace", 1152],
  ppt: ["[data-ppt-new]", ".ppt-workspace", 1152],
  form: ["[data-form-new]", ".form-workspace", 760],
  jelly: ["[data-jelly-mode=list]", ".jelly-listing .jelly-main", 760],
  images: ["[data-images-new]", ".images-workspace-body", 760],
  lingguang: ["[data-lingguang-capture]", ".lingguang-editor", "46rem"],
  pages: ["[data-pages-new]", ".pages-editor-host", "46rem"],
  workflows: ["[data-wf=new]", ".wf-page", 680],
};
const views: Record<string, string> = {
  coding: ".coding-home__column",
  issues: ".issues-home",
  risk: ".rk",
  schedule: ".sch-main",
  "work-brief": ".wb",
  goals: ".goal-stage-list,.goal-collection-empty",
  diff: "[data-companion-list]",
  git: "[data-git-quiet], [data-git-browser]",
  jelly: ".jelly-body",
  studio: "[data-agent-studio]",
};

test("shipped plugin columns stay on the window axis when either or both sides open", {
  timeout: 300_000,
}, async (t) => {
  const b = await openGoalBrowser(t, "seeded", undefined, null, undefined, undefined, {
    chrome,
    projectPlugins: ["work-brief"],
  });
  if (!b) return;
  await b.setViewport(1800, 990);
  const pages = PAGE_REGISTRATIONS.map(
    (page) => [page.package_name.replace("@molis-ai/molis-work-plugin-", ""), page.manifest.plugin_uuid] as const,
  );
  for (const [name, id] of [...pages, ["studio", BUILDER_PLUGIN_ID] as const]) {
    await t.test(name, async (sub) => {
      sub.after(() => closeSides(b));
      await show(b, id);
      const frame = await pluginFrameBrowser(sub, b, id);
      await frame.clientReady();
      const selector = views[name] ?? ".plugin-stage-list";
      const wide = name === "goals" || name === "diff", edge = name === "goals" ? 24 : 20;
      await frame.waitFor(
        `[...document.querySelectorAll(${JSON.stringify(selector)})].some(el => el.checkVisibility())`,
      );
      const bounds = async (target: string) => {
        const { parent, child } = await readFrame<Edges>(b, frame, id, measure(target));
        return { parent, box: { ...child, left: parent.left + child.left, right: parent.left + child.right } };
      };
      await checkSides(b, async () => {
        const { parent, box } = await bounds(selector);
        if (name === "jelly" || name === "studio") {
          checkColumn(name, box, parent.left, parent.right);
        } else if (wide) {
          // The Goals list keeps the document width, the review sheet the wide one.
          const width = name === "goals" ? 736 : 1152, left = Math.min(900 - width / 2, parent.right - 20 - width);
          checkColumn(name, box, left, left + width);
        } else checkColumn(name, box, 560, 1240);
      });
      if (wide) {
        // A docked tool can make the pane narrower than the compact-row breakpoint.
        await b.setViewport(1024, 900);
        await b.click(side);
        await b.evaluate(settle);
        await widenSide(b);
        await frame.waitFor("innerWidth <= 760");
        const { box, parent } = await bounds(selector);
        checkColumn(name + " compact", box, parent.left + edge, parent.right - edge);
        await b.click(side);
        await b.evaluate(settle);
      }
      await b.setViewport(390, 844, true);
      try {
        await b.evaluate(settle);
        const { box, parent } = await bounds(selector);
        if (wide) checkColumn(name + " phone", box, parent.left + edge, parent.right - edge);
        assert.ok(box.left >= parent.left - 1 && box.right <= parent.right + 1 && box.right > box.left, name);
        assert.ok(
          box.overflow <= 1 && Math.abs(box.left + box.right - 390) <= 2,
          `${name} on phone: ${JSON.stringify(box)}`,
        );
      } finally {
        await b.setViewport(1800, 990);
      }

      const editor = editors[name];
      if (!editor) return;
      await b.evaluate(settle);
      const [create, target, size] = editor;
      const width =
        size === "46rem"
          ? await frame.evaluate<number>("46 * parseFloat(getComputedStyle(document.documentElement).fontSize)")
          : size;
      await frame.click(create);
      await frame.waitFor(`document.querySelector('${target}')?.checkVisibility()`);
      if (name === "workflows") {
        await frame.waitFor("document.activeElement?.matches('[data-wf-query]')");
        await frame.frameCommand("Input.insertText", { text: "AI" });
        await frame.waitFor("document.querySelector('[data-wf=choose-own][data-own=ai]')?.checkVisibility()");
        await frame.click("[data-wf=choose-own][data-own=ai]");
        await frame.waitFor("document.querySelector('[data-wf=step-menu]')?.checkVisibility()");
      }
      if (name === "pages") await frame.waitFor("document.querySelector('[data-pages-editor] .ProseMirror > p')?.checkVisibility()");
      await checkSides(b, async () => {
        const { parent, box } = await bounds(target);
        const left = Math.min(900 - width / 2, parent.right - width - 20);
        checkColumn(name + " editor", box, left, left + width);
        if (name === "pages") {
          const title = await bounds(".pages-title");
          const paragraph = await bounds("[data-pages-editor] .ProseMirror > p");
          assert.ok(Math.abs(title.box.left + title.box.right - 1800) <= 2, "the title text stays centered");
          checkColumn("document paragraph", paragraph.box, title.box.left, title.box.right);
        }
      });
      if (name === "workflows") {
        await b.setViewport(1200, 860);
        await b.click(side);
        await b.evaluate(settle);
        await widenSide(b);
        await frame.waitFor("innerWidth > 800 && innerWidth < 900");
        const inside = await frame.evaluate<boolean>(`(() => {
          const area = document.querySelector('.wf-space');
          const button = area.querySelector('[data-wf=step-menu]').getBoundingClientRect();
          return button.right <= area.getBoundingClientRect().right && area.scrollWidth <= area.clientWidth;
        })()`);
        assert.ok(inside, "the menu must be inside the scroll area before clicking");
        await frame.click("[data-wf=step-menu]");
        await frame.waitFor("document.querySelector('[data-wf=step-menu][data-open]') && document.querySelector(':popover-open')");
        await b.click(side);
        await b.setViewport(1800, 990);
      }
    });
  }
});
