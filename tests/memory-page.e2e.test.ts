import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, type TestContext } from "node:test";
import { PROJECT_WORKSPACE_PROVIDER_ID, partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_PERMISSIONS, memoryActions, type MemoryBoard } from "@molis-ai/molis-work-contracts/services/memory";
import { MemoryService } from "@molis-ai/molis-work-service-memory";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { openCharacters } from "./fixtures/characters-store.js";
import { person } from "./fixtures/home-runtime.js";
import { pageText } from "./fixtures/page-text.js";
import { openTestHome } from "./fixtures/test-home.js";
import { readMemoryPrefs } from "./fixtures/memory-prefs.js";
import { openGlobalSearch } from "./fixtures/workbench-bar.js";

// The 「记忆」 page, the block beside it and 「设置 › 记忆」 as a person uses them (116-3): real page, real Home, no model.
const zh = pageText("zh"), say = (key: string, args?: Record<string, string>) => zh(`workbench.memory-page.${key}`, args as never);
const TALK = "system.assistant/conversation", NOTICES = `${TALK}/notices`;

/** Written by the page a moment after it is pressed. */
async function assertLater(holds: () => Promise<boolean>): Promise<void> { for (let tries = 0; tries < 50; tries++) { if (await holds()) return; await new Promise(resolve => setTimeout(resolve, 100)); } assert.ok(await holds()); }

let shared: Promise<{ dir: string; harness: ChromeHarness }> | undefined;
after(async () => { const one = await shared?.catch(() => undefined); if (one) try { await one.harness.close(); } finally { await rm(one.dir, { recursive: true, force: true }); } });

function refuseFirstTextEdit(t: TestContext) {
  const change = MemoryService.prototype.change, updates: string[] = [];
  t.mock.method(MemoryService.prototype, "change", async function(this: MemoryService, ...args: Parameters<MemoryService["change"]>) {
    if (args[1].action === "update" && args[1].text !== undefined) {
      assert.equal(typeof args[1].text, "string");
      updates.push(args[1].text);
      if (updates.length === 1) throw new Error("The store is not there");
    }
    return change.apply(this, args);
  });
  return updates;
}

async function opened(t: TestContext) {
  const executable = locateTestChrome(); assert.ok(executable, "Chrome is required for the memory page");
  shared ??= (async () => { const dir = await mkdtemp(join(tmpdir(), "memory-page-chrome-")); return { dir, harness: await ChromeHarness.start(dir, { executable }) }; })();
  const context = await (await shared).harness.context();
  t.after(() => context.close());
  const env = await openTestHome(t), project = await env.createProject("河岸放映会"), other = await env.createProject("纸船工作室"), page = await context.page();
  const own = bindActionClient(env.host.homeActionClient(), () => person(MEMORY_PERMISSIONS));
  const write = async (text: string, extra: object = {}) => (await own.invoke(memoryActions.write, { text, kind: "convention", spaces: [project.project_id], card_id: NOTICES, ...extra })).memory!;
  const stored = async () => (await own.invoke(memoryActions.list, {})).items;
  const at = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
  const press = async (key: string, code = key) => {
    const text = key === "Enter" ? "\r" : key.length === 1 ? key : undefined, windowsVirtualKeyCode = ({ Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38, Delete: 46 } as Record<string, number>)[key] ?? key.toUpperCase().charCodeAt(0);
    for (const type of ["keyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode, ...(text && type === "keyDown" ? { text } : {}) });
  };
  /** What it waited for did not come: what stood beside the page then says why, on a machine where this cannot be seen. */
  const until = (expression: string) => page.wait(expression, { timeoutMs: 20_000 }).catch(async (cause: unknown) => {
    throw new Error(`${String(cause)}\nBeside the page: ${await page.evaluate<string>("[...document.querySelectorAll('[data-side-memory], .mw-toast')].map(node => node.innerText).join(' | ')")}`, { cause });
  });
  const open = async () => { await page.viewport(1440, 1000); await page.command("Page.navigate", { url: `${env.origin}/projects/${project.project_id}/?openPlugin=memory` }); await until(`${at("[data-memory-page] h1")}?.textContent === "对话"`); };
  const row = (id: string) => `[data-memory-page] [data-memory-row="${id}"]`, beside = (act: string, arg?: string) => `[data-side-memory] [data-memory-act="${act}"]${arg === undefined ? "" : `[data-memory-arg="${arg}"]`}`;
  const show = async (id: string) => { await page.click(row(id) + " .memory-row__open"); await until(`${at('[data-side-memory] [data-memory-edit="text"]')} && ${at(beside("forget", id))}`); };
  const expand = async (name: string) => {
    const field = `[data-side-memory] [data-setting="${name}"]`;
    await until(`${at(field)}?.checkVisibility()`);
    if (!await page.evaluate(`${at(field)}.open`)) await page.click(field + " summary");
    await until(`${at(field)}?.open`);
  };
  return { env, page, project, other, own, write, stored, at, press, until, open, row, beside, show, expand };
}

test("Personal and project pages open from their menus in both spaces and stay out of the plugin picker, plugin search and new-tab list", { timeout: 120_000 }, async t => {
  const f = await opened(t), kept = await f.write("通知先写时间", { spaces: ["*"] });
  // New projects can start with plugins. Exercise the empty picker after removing those defaults.
  const actions = bindActionClient(f.env.host.actionClient(f.project.reference, false), () => person(["projects:settings"], f.project.project_id));
  const provider_id = PROJECT_WORKSPACE_PROVIDER_ID;
  const { plugins: defaults, revision } = await actions.invoke({ ...partitionPluginActions.get, provider_id }, {});
  if (defaults.length) {
    const empty = await actions.invoke({ ...partitionPluginActions.set, provider_id }, {
      changes: defaults.map(plugin_id => ({ plugin_id, enabled: false })), expected_revision: revision,
    });
    assert.deepEqual(empty.plugins, []);
  }
  const plugins = "[data-bar-menu=plugins]", memory = "#mw-account-menu [data-work-surface-open=memory]";
  for (const [space, width] of [[f.project.project_id, 1440], [PERSONAL_SPACE_PROJECT_ID, 390]] as const) {
    const path = `/projects/${space}/`;
    await f.page.viewport(width, 960);
    await f.page.command("Page.navigate", { url: f.env.origin + path });
    await f.until(`location.pathname === "${path}" && document.readyState === "complete" && ${f.at(memory)} && globalThis.molisWorkOpenPlugin`);
    await f.page.click(plugins);
    await f.until(`${f.at("[data-plugin-panel] [data-plugin-find]")}?.checkVisibility()`);
    if (space === f.project.project_id) {
      assert.equal(await f.page.evaluate(`${f.at("[data-plugin-panel-head]")}.hidden`), true, "no In use heading for an empty project");
      assert.ok(await f.page.evaluate(`${f.at("[data-global-menu] [data-work-surface-open=market]")}.checkVisibility()`));
    }
    const surfaces = ["memory", "sessions", "artifacts"];
    for (const id of surfaces) {
      assert.equal(await f.page.evaluate(`!!${f.at(`[data-plugin-panel] [data-plugin-tile=${id}]`)}`), false);
    }
    await f.page.click("[data-plugin-find]");
    await f.page.command("Input.insertText", { text: say("title") });
    await f.until(`${f.at("[data-plugin-panel]")}.hasAttribute("data-finding")`);
    for (const id of surfaces) {
      assert.equal(await f.page.evaluate(`!!${f.at(`[data-plugin-panel] [data-work-surface-open=${id}]`)}`), false);
    }
    await f.page.click(plugins);
    if (width === 1440) {
      await f.page.click("[data-titlebar-tabs] [data-tab-add]");
      await f.until(`${f.at("[data-workspace-open-menu] .tab-menu-find input")}?.checkVisibility()`);
      for (const id of surfaces) assert.equal(await f.page.evaluate(`!!${f.at(`[data-plus-open=${id}]`)}`), false);
      await f.press("Escape");
    }
    await f.page.click("[data-bar-you]");
    await f.page.click(memory);
    await f.until(`${f.at(f.row(kept.memory_id))}?.checkVisibility()`);
    assert.equal(await f.page.evaluate(`${f.at(f.row(kept.memory_id))}.textContent.includes("通知先写时间")`), true);
    if (width === 1440) {
      const tab = f.at(".tab-item[data-plugin=memory][aria-current]");
      assert.equal(await f.page.evaluate(`${tab}?.title`), say("title"), "the active tab keeps its name without a removed-plugin warning");
    }
    await f.page.click("[data-bar-menu=projects]");
    await f.page.click("[data-project-more]");
    const artifacts = "[data-project-panel] [data-work-surface-open=artifacts]";
    await f.until(`${f.at(artifacts)}?.checkVisibility()`);
    await f.page.click(artifacts);
    await f.until(`${f.at("[data-artifact-directory]")}?.checkVisibility() && ${f.at("[data-project-panel]")}.hidden`);
    assert.equal(await f.page.evaluate("location.pathname"), path);
    for (const id of ["sessions", "artifacts"]) {
      await f.page.evaluate(openGlobalSearch);
      await f.until(`${f.at("[data-global-search]")}?.checkVisibility()`);
      await f.page.command("Input.insertText", { text: zh(`workbench.${id}.navigation-name`) });
      const action = `[data-global-search-kind=action][data-global-search-id=${id}]`;
      await f.until(`${f.at(action)}?.checkVisibility()`);
      await f.page.click(action);
      await f.until(`${f.at(`[data-work-surface=${id}]`)}?.checkVisibility()`);
    }
  }
});

test("one memory is changed beside the page: its words where they stand, where it is used, how long; a refused save keeps the words and says why", { timeout: 120_000 }, async t => {
  const f = await opened(t), kept = await f.write("通知先写时间"), field = '[data-side-memory] [data-memory-edit="text"]';
  const people = openCharacters(f.env.home, LOCAL_PERSON_ACTOR_ID); t.after(() => people.close());
  const mina = people.service.create({ title: "米娜", instructions: "照她的口吻写。", host_tools: null }).character_id;
  await f.open(); await f.show(kept.memory_id);
  assert.ok(await f.page.evaluate(`${f.at(f.row(kept.memory_id))}.classList.contains("is-front")`), "its row in the list says it is the one open");
  const reword = async (text: string) => { await f.page.evaluate(`(() => { const node = ${f.at(field)}; node.focus(); getSelection().selectAllChildren(node); })()`); await f.page.command("Input.insertText", { text }); };
  // Escape puts the words back and sends nothing.
  await reword("写到一半"); await f.press("Escape");
  assert.equal(await f.page.evaluate(`${f.at(field)}.textContent`), "通知先写时间");
  const updates = refuseFirstTextEdit(t);
  await reword("通知先写时间和 <入口>"); await f.press("Enter");
  await f.until(`${f.at(f.beside("save-again"))}`);
  assert.deepEqual([await f.page.evaluate(`${f.at(field)}.textContent`), (await f.stored())[0]!.text], ["通知先写时间和 <入口>", "通知先写时间"]);
  await reword("通知先写日期和 <入口>"); await f.page.click(f.beside("save-again"));
  await f.until(`!${f.at(f.beside("save-again"))} && ${f.at(f.row(kept.memory_id))}?.textContent.includes("<入口>")`);
  assert.deepEqual(updates, ["通知先写时间和 <入口>", "通知先写日期和 <入口>"]);
  const [saved] = await f.stored();
  assert.deepEqual([saved!.text, saved!.source], ["通知先写日期和 <入口>", "manual"], "reworded by the person, it is theirs");
  assert.equal(await f.page.evaluate(`${f.at(f.beside("forget", kept.memory_id))}.checkVisibility()`), false);
  assert.equal(await f.page.evaluate('document.querySelector("[data-setting=scope] summary").textContent.includes("河岸放映会")'), true);
  await f.page.evaluate("document.querySelector('.side-panel-divider').focus()");
  await f.press("Home");
  await f.until("document.querySelector('[data-side-memory]').clientWidth < 210");
  assert.ok(await f.page.evaluate(`(() => {
    const card = document.querySelector("[data-setting=cards] summary");
    const value = card.querySelector("span").getBoundingClientRect();
    return value.top >= card.querySelector("svg").getBoundingClientRect().bottom && card.scrollWidth <= card.clientWidth;
  })()`), "at minimum width the card path has its own line below the label");
  await f.expand("scope");
  // Ticking another project makes it one more place, not a copy.
  await f.page.click(`[data-side-memory] [data-memory-tick="${f.other.project_id}"]`);
  await f.until(`${f.at(`[data-side-memory] [data-memory-tick="${f.other.project_id}"]`)}?.getAttribute("aria-pressed") === "true"`);
  for (let tries = 0; tries < 50 && (await f.stored())[0]!.spaces.length < 2; tries++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual((await f.stored()).map(one => [...one.spaces].sort()), [[f.project.project_id, f.other.project_id].sort()]);
  await f.page.click(f.beside("place", "everywhere"));
  for (let tries = 0; tries < 50 && (await f.stored())[0]!.spaces[0] !== "*"; tries++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual((await f.stored())[0]!.spaces, ["*"]);
  // For one of the person's own Characters only.
  await f.expand("role");
  assert.equal(await f.page.evaluate(`${f.at(f.beside("place", "everywhere"))}.checkVisibility()`), false);
  await f.page.click(f.beside("who", mina));
  await f.until(`${f.at(f.beside("who", mina))}?.getAttribute("aria-pressed") === "true"`);
  for (let tries = 0; tries < 50 && !(await f.stored())[0]!.character_id; tries++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual((await f.stored()).map(one => [one.character_id, one.character_title, one.spaces]), [[mina, "米娜", ["*"]]]);
  await f.expand("expiry");
  await f.page.click(f.beside("keep-for", "until")); await f.until(f.at("[data-side-memory] [data-memory-date]")!);
  // Typed by hand every date on the way is one too: it counts when the box is left.
  const expiry = async () => (await f.stored())[0]!.expires_at;
  await f.page.evaluate(`(() => { const box = ${f.at("[data-side-memory] [data-memory-date]")}; box.focus(); box.dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true })); box.value = "2098-01-01"; box.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  assert.equal(await expiry(), null);
  await f.page.evaluate(`(() => { const box = ${f.at("[data-side-memory] [data-memory-date]")}; box.value = "2099-03-01"; box.dispatchEvent(new Event("change", { bubbles: true })); box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); })()`);
  await f.until(`${f.at(f.row(kept.memory_id))}?.querySelector(".memory-row__tag")?.textContent.includes("3月1日")`);
  for (let tries = 0; tries < 50 && !await expiry(); tries++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await expiry(), new Date("2099-03-01T23:59:59").toISOString(), "to the end of that day where the person is");
  assert.deepEqual(updates, ["通知先写时间和 <入口>", "通知先写日期和 <入口>"], "changing the expiry does not submit the text again");
  // The block is put back by a reload with what it showed.
  await f.page.command("Page.reload");
  await f.until(`document.readyState === "complete" && ${f.at(field)}?.textContent === "通知先写日期和 <入口>"`);
  const previous = f.beside("go-back", String(kept.version));
  await f.until(`${f.at(previous)}?.closest("li").textContent.includes(${JSON.stringify(say("restore-no-expiry"))})`);
  assert.equal(await expiry(), new Date("2099-03-01T23:59:59").toISOString());
  await f.page.click(previous);
  await f.until(`${f.at(field)}?.textContent === "通知先写时间" && ${f.at(f.beside("keep-for", "always"))}?.getAttribute("aria-pressed") === "true"`);
  assert.equal(await expiry(), null);
});

test("memory scope, project names and retention choices fit the open panel without scrolling sideways", { timeout: 120_000 }, async t => {
  const f = await opened(t), kept = await f.write("展会安排先列日期");
  const other = await f.env.createProject("International exhibition delivery schedule and receipt checklist");
  const next = "/projects/" + f.project.project_id + "/?openPlugin=memory";
  await f.page.viewport(1024, 768);
  await f.page.command("Page.navigate", { url: f.env.origin + "/locale?lang=en&next=" + encodeURIComponent(next) });
  await f.until(`document.documentElement?.lang === "en" && ${f.at(f.row(kept.memory_id))}`);
  await f.show(kept.memory_id);
  await f.expand("scope");
  const project = `[data-side-memory] [data-memory-tick="${other.project_id}"]`;
  await f.until(`${f.at(project)}?.checkVisibility()`);
  const clipped = () => f.page.evaluate(`(() => {
    const panel = document.querySelector('[data-side-memory]'), bounds = panel.getBoundingClientRect();
    return Array.from(panel.querySelectorAll('summary, [data-memory-tick], .memory-places [data-memory-act=place], .memory-places p, [data-memory-act=keep-for], [data-memory-date], .memory-actions .mw-btn'))
      .filter(node => node.checkVisibility())
      .filter(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return [node.getBoundingClientRect(), ...range.getClientRects()].some(r => r.left < bounds.left - 1 || r.right > bounds.right + 1);
      }).map(node => node.textContent);
  })()`);
  assert.deepEqual(await clipped(), []);
  await f.page.click(project);
  await f.until(`${f.at(project)}?.getAttribute("aria-pressed") === "true"`);
  assert.deepEqual(await clipped(), []);
  await f.expand("expiry");
  await f.until(`${f.at(f.beside("keep-for", "until"))}?.checkVisibility()`);
  assert.deepEqual(await clipped(), []);
  await f.page.click(f.beside("keep-for", "until"));
  await f.until(`${f.at("[data-side-memory] [data-memory-date]")}?.checkVisibility()`);
  assert.deepEqual(await clipped(), []);
  await f.expand("manage");
  await f.until(`${f.at(f.beside("forget", kept.memory_id))}?.checkVisibility()`);
  assert.deepEqual(await clipped(), []);
  const saved = (await f.stored()).find(item => item.memory_id === kept.memory_id);
  assert.ok(saved?.spaces?.some(space => space === other.project_id));
});

test("personal search includes preferences used everywhere and in the personal space but no project-only memory", { timeout: 120_000 }, async t => {
  const f = await opened(t);
  const shared = await f.write("放映须知先列时间", { spaces: ["*"] });
  const own = await f.write("放映须知用短句", { spaces: [PERSONAL_SPACE_PROJECT_ID] });
  const local = await f.write("放映须知写明东门位置");
  await f.page.viewport(1440, 1000);
  await f.page.command("Page.navigate", { url: `${f.env.origin}/projects/${f.project.project_id}/` });
  await f.until(`(() => { const dialog = document.querySelector('[data-global-search-dialog]'); if (!dialog?.open) ${openGlobalSearch}; return dialog?.open; })()`);
  await f.page.evaluate("(() => { const input = document.querySelector('[data-global-search]'); input.value = '放映须知'; input.dispatchEvent(new Event('input', { bubbles: true })); })()");
  const hits = "Array.from(document.querySelectorAll('[data-global-search-kind=memory]'), hit => hit.dataset.globalSearchId)";
  await f.page.click("[data-global-search-scope-option=project]");
  await f.until(`${hits}.includes("${local.memory_id}")`);
  assert.deepEqual(await f.page.evaluate(hits), [local.memory_id]);
  await f.page.click("[data-global-search-scope-option=personal]");
  await f.until(`${hits}.includes("${own.memory_id}")`);
  assert.deepEqual(await f.page.evaluate(`${hits}.sort()`), [own.memory_id, shared.memory_id].sort());
});

test("the search finds a memory by its words and opens it beside whatever is in front; once forgotten it is not found", { timeout: 120_000 }, async t => {
  const f = await opened(t), kept = await f.write("河岸通知先写入口再写时间"), hits = '[data-global-search-kind="memory"]';
  await f.page.viewport(1440, 1000); await f.page.command("Page.navigate", { url: `${f.env.origin}/projects/${f.project.project_id}/` }); await f.until("document.querySelector('.mw-bar-circles')");
  const look = async () => {
    // The keys are pressed until the shell has its program: on a slow computer the bar is drawn before that.
    await f.until(`(() => { const dialog = document.querySelector('[data-global-search-dialog]'); if (!dialog) return false; if (!dialog.open) ${openGlobalSearch}; return dialog.open; })()`);
    await f.page.evaluate("(() => { const input = document.querySelector('[data-global-search]'); input.value = '先写入口'; input.dispatchEvent(new Event('input', { bubbles: true })); })()");
  };
  await look(); await f.until(`document.querySelectorAll('${hits}').length === 1`);
  assert.match(await f.page.evaluate<string>(`${f.at(hits)}.textContent`), /河岸通知先写入口再写时间/);
  await f.page.click(hits);
  await f.until(`!document.querySelector('[data-global-search-dialog]').open && ${f.at(f.beside("forget", kept.memory_id))}`);
  await f.expand("manage");
  await f.until(`!document.querySelector('[data-global-search-dialog]').open && ${f.at(f.beside("forget", kept.memory_id))}?.checkVisibility()`);
  assert.equal(await f.page.evaluate(`${f.at('[data-side-memory] [data-memory-edit="text"]')}.textContent`), "河岸通知先写入口再写时间");
  await f.own.invoke(memoryActions.forget, { memory_ids: [kept.memory_id] });
  await look(); await f.until("document.querySelector('[data-global-search-ask]')");
  assert.equal(await f.page.evaluate(`document.querySelectorAll('${hits}').length`), 0);
});

test("a long paste is saved whole, including what is added while the new card is being saved", { timeout: 120_000 }, async t => {
  const f = await opened(t), form = "[data-memory-add]", submit = form + ' [type="submit"]';
  const name = "月".repeat(80) + "🌕", keeps = "灯".repeat(200) + "✨", more = "，还有雨天安排";
  await f.open();
  await f.page.command("Page.bringToFront");
  // Use Chrome's editing commands in the isolated test browser. A script setting .value would bypass maxlength.
  const paste = async (field: string, text: string) => {
    await f.page.evaluate(`(() => {
      const source = document.createElement("textarea");
      source.value = ${JSON.stringify(text)};
      source.id = "copy-card-words";
      document.body.append(source);
      source.focus(); source.select();
    })()`);
    const key = async (letter: string, command: string) => {
      for (const type of ["rawKeyDown", "keyUp"]) await f.page.command("Input.dispatchKeyEvent", {
        type, key: letter, code: "Key" + letter.toUpperCase(), windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0),
        modifiers: 2, ...(type === "rawKeyDown" ? { commands: [command] } : {}),
      });
    };
    await key("c", "Copy");
    await f.page.evaluate(`(() => {
      document.getElementById("copy-card-words").remove();
      const field = ${f.at(field)};
      field.focus();
      if (field.isContentEditable) getSelection().selectAllChildren(field); else field.select();
      window.pasted = false;
      field.addEventListener("input", event => { window.pasted = event.isTrusted && event.inputType === "insertFromPaste"; }, { once: true });
    })()`);
    await key("v", "Paste");
    assert.deepEqual(await f.page.evaluate(`[window.pasted, ${f.at(field)}.value ?? ${f.at(field)}.textContent]`), [true, text]);
  };
  const cards = async () => (await f.env.web.get<MemoryBoard>("/api/memory/board")).categories.flatMap(group => group.cards);
  await f.page.click('[data-memory-page] [data-memory-act="add-card"]');
  const title = form + ' [name="name"]', guide = form + ' [name="keeps"]';
  await paste(title, name);
  await paste(guide, keeps);
  await f.page.evaluate(`(() => {
    const send = window.fetch;
    window.sentCards = [];
    window.fetch = async (input, init) => {
      if (!String(input?.url ?? input).endsWith("/api/memory/cards")) return send(input, init);
      const body = JSON.parse(init.body);
      window.sentCards.push([body.action, body.name, body.keeps]);
      const response = await send(input, init);
      if (body.action === "add-card") await new Promise(done => { window.finishCard = done; });
      return response;
    };
  })()`);
  await f.page.click(submit);
  await f.until("!!window.finishCard");
  await f.page.evaluate(`const titleField = ${f.at(title)}; titleField.focus(); titleField.setSelectionRange(titleField.value.length, titleField.value.length)`);
  await f.page.command("Input.insertText", { text: more });
  await f.page.evaluate("window.finishCard()");
  await f.until(`${f.at(submit)}?.textContent === ${JSON.stringify(zh("common.control.save"))}`);
  assert.deepEqual(await f.page.evaluate("[document.activeElement === titleField, titleField.value, titleField.selectionStart]"), [true, name + more, (name + more).length]);
  await f.page.click(submit);
  await f.until(`!${f.at(form)}`);
  assert.deepEqual(await f.page.evaluate("window.sentCards"), [["add-card", name, keeps], ["edit", name + more, keeps]]);
  const created = (await cards()).filter(card => card.name.startsWith(name));
  assert.deepEqual(created.map(card => [card.name, card.keeps]), [[name + more, keeps]]);
  const id = created[0]!.card_id, settings = `[data-memory-card="${id}"] [data-memory-act="card-settings"]`;
  const edit = '[data-side-memory] [data-memory-edit="keeps"]';
  await f.page.click(settings);
  await f.until(`${f.at(edit)}?.textContent === ${JSON.stringify(keeps)}`);
  await paste(edit, keeps + more);
  await f.press("Enter");
  await f.until(`${f.at(edit)}?.dataset.was === ${JSON.stringify(keeps + more)}`);
  await f.open();
  await f.page.click(settings);
  await f.until(`${f.at(edit)}?.textContent === ${JSON.stringify(keeps + more)}`);
  assert.equal((await cards()).find(card => card.card_id === id)?.keeps, keeps + more);
  // What is on any card can go along every time: it is a switch of the card, and the card says so.
  const every = '[data-side-memory] [data-memory-switch="card_always"]', says = `[data-memory-card="${id}"] [data-memory-card-always]`;
  assert.deepEqual(await f.page.evaluate(`[${f.at(every)}.checked, !!${f.at(says)}]`), [false, false]);
  await f.page.click(every); await f.until(f.at(says)!);
  assert.equal((await cards()).find(card => card.card_id === id)?.always, true);
  await f.page.click(every); await f.until(`!${f.at(says)}`);
  assert.equal((await cards()).find(card => card.card_id === id)?.always, false);
});

test("forgotten from the list it stays in place with a minute to take it back; the keyboard walks, marks and forgets", { timeout: 120_000 }, async t => {
  const f = await opened(t), first = await f.write("第一条"), second = await f.write("第二条"), third = await f.write("第三条");
  await f.open();
  const order = await f.page.evaluate<string[]>("[...document.querySelectorAll('[data-memory-page] [data-memory-row]')].map(node => node.dataset.memoryRow)");
  assert.deepEqual([...order].sort(), [first, second, third].map(one => one.memory_id).sort());
  await f.page.evaluate(`${f.at(f.row(order[0]!) + " .memory-row__open")}.focus()`);
  await f.press("ArrowDown"); await f.press("Delete");
  await f.until(`${f.at(f.row(order[1]!))}?.classList.contains("is-leaving")`);
  assert.deepEqual(await f.page.evaluate("[...document.querySelectorAll('[data-memory-page] [data-memory-row]')].map(node => node.dataset.memoryRow)"), order, "nothing moves up under the pointer");
  assert.equal(await f.page.evaluate("document.activeElement.closest('[data-memory-row]')?.dataset.memoryRow"), order[2], "the keyboard goes on to the next");
  assert.equal((await f.stored()).length, 2, "nobody reads it from the first moment");
  await f.page.click(f.row(order[1]!) + ' [data-memory-act="take-back"]');
  await f.until(`!${f.at(f.row(order[1]!))}?.classList.contains("is-leaving")`);
  assert.equal((await f.stored()).length, 3);
  // X marks two; the bar moves them to a place at once.
  await f.page.evaluate(`${f.at(f.row(order[0]!) + " .memory-row__open")}.focus()`);
  await f.press("x", "KeyX"); await f.press("ArrowDown"); await f.press("x", "KeyX");
  await f.until(`document.querySelectorAll('[data-memory-page] [data-memory-row][data-selected]').length === 2 && !${f.at(".memory-selection")}.hidden`);
  await f.page.click('.memory-selection [data-memory-arg="places"]'); await f.page.click('.memory-selection [data-memory-act="place"][data-memory-arg="everywhere"]');
  for (let tries = 0; tries < 50 && (await f.stored()).filter(one => one.spaces[0] === "*").length < 2; tries++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual((await f.stored()).filter(one => one.spaces[0] === "*").map(one => one.memory_id).sort(), order.slice(0, 2).sort());
  // The search box opens with /, finds as it is typed, and Escape leaves it.
  await f.page.evaluate(`${f.at(f.row(order[0]!) + " .memory-row__open")}.focus()`); await f.press("/", "Slash");
  await f.until(`document.activeElement?.matches("[data-memory-find]")`); await f.page.command("Input.insertText", { text: "第三" });
  await f.until("document.querySelectorAll('[data-memory-found] [data-memory-row]').length === 1"); await f.press("Escape");
  await f.until(`!${f.at("[data-memory-find]")} && ${f.at("[data-memory-page] h1")}.textContent === "对话"`);
});

test("what changes elsewhere is on the page; nothing the person wrote or can take back is lost when an answer fails or they move on", { timeout: 120_000 }, async t => {
  const f = await opened(t), first = await f.write("第一条"), second = await f.write("第二条"), field = '[data-side-memory] [data-memory-edit="text"]', side = f.at("[data-side-memory]");
  await f.open(); await f.show(first.memory_id);
  // Noted by a conversation while the page is open: the block shows it, and the list has it.
  const later = await f.write("刚记下的");
  await f.page.evaluate(`document.dispatchEvent(new CustomEvent("molis:side-open", { cancelable: true, detail: { tab: "memory", target: { view: "one", id: ${JSON.stringify(later.memory_id)} } } }))`);
  await f.until(`${f.at(field)}?.textContent === "刚记下的"`);
  await f.write("又一条"); await f.page.evaluate('document.dispatchEvent(new CustomEvent("molis-work:memory-changed", { detail: {} }))');
  await f.until(`${f.at("[data-memory-page]")}.textContent.includes("又一条")`);

  // Reworded, then another one is opened before the answer: refused, it is said, and the words are there again.
  await f.show(first.memory_id);
  const updates = refuseFirstTextEdit(t);
  await f.page.evaluate(`(() => { const node = ${f.at(field)}; node.focus(); getSelection().selectAllChildren(node); })()`); await f.page.command("Input.insertText", { text: "第一条，写长了" });
  await f.page.click(f.row(second.memory_id) + " .memory-row__open");
  await f.until(`${f.at(field)}?.textContent === "第二条" && document.querySelector('.mw-toast.is-visible.is-error')?.textContent`);
  const notice = await f.page.evaluate<string>("document.querySelector('.mw-toast.is-visible.is-error').textContent");
  await f.page.click(f.row(first.memory_id) + " .memory-row__open"); await f.until(`${f.at(f.beside("save-again"))} && ${f.at(field)}.textContent === "第一条，写长了"`);
  const why = await f.page.evaluate<string>(`${f.at(field + " + [role=alert]")}.textContent`);
  assert.ok(why.trim());
  assert.ok(notice.includes(say("not-saved", { why })), notice);
  await f.page.click(f.beside("save-again")); await f.until(`${f.at(f.row(first.memory_id))}?.textContent.includes("写长了")`);
  // What it said before is there to go back to.
  await f.until(`${side}.textContent.includes(${JSON.stringify(say("earlier"))})`); await f.page.click(f.beside("go-back")); await f.until(`${f.at(field)}?.textContent === "第一条"`);

  assert.deepEqual(updates, ["第一条，写长了", "第一条，写长了"]);
  // A card half written is still there after something else is pressed.
  await f.page.click('[data-memory-page] [data-memory-act="add-card"]'); await f.page.evaluate(`${f.at('[data-memory-add] [name="name"]')}.focus()`); await f.page.command("Input.insertText", { text: "排班" });
  await f.page.click(f.row(second.memory_id) + " .memory-row__open"); await f.until(`${f.at(field)}?.textContent === "第二条"`);
  assert.equal(await f.page.evaluate(`${f.at('[data-memory-add] [name="name"]')}?.value`), "排班");
  // Nor does another category take it, and coming back to the tab leaves what is being looked for.
  const { categories } = await f.env.web.get<{ categories: { category_id: string }[] }>("/api/memory/board"), elsewhere = categories.find(one => one.category_id !== TALK)!.category_id;
  const go = (view: string, intent?: string) => f.page.evaluate(`${f.at("[data-memory-page]")}.closest("[data-work-surface]").dispatchEvent(new CustomEvent("molis-work:select-item", { detail: ${JSON.stringify({ view, ...(intent ? { intent } : {}) })} }))`);
  await go(elsewhere); await f.until(`!${f.at("[data-memory-add]")} && !${f.at(f.row(first.memory_id))}`);
  await go(TALK); await f.until(`${f.at('[data-memory-add] [name="name"]')}?.value === "排班"`);
  await f.page.click('[data-memory-page] [data-memory-act="find"]'); await f.until(`document.activeElement?.matches("[data-memory-find]")`); await f.page.command("Input.insertText", { text: "第二" });
  await go(TALK, "restore");
  assert.equal(await f.page.evaluate(`${f.at("[data-memory-find]")}?.value`), "第二");
  await f.page.click('[data-memory-page] [data-memory-act="find-done"]'); await f.until(f.at(f.row(first.memory_id))!);

  // Taking a forgetting back failed: the way back stays.
  await f.expand("manage");
  await f.page.click(f.beside("forget", second.memory_id)); await f.until(`${f.at(f.row(second.memory_id))}?.classList.contains("is-leaving")`);
  await f.page.evaluate("window.__fetch = window.fetch; window.fetch = (...args) => String(args[0]?.url ?? args[0]).includes('/undo') ? Promise.reject(new TypeError('offline')) : window.__fetch(...args)");
  const back = f.row(second.memory_id) + ' [data-memory-act="take-back"]'; await f.page.click(back); await new Promise(resolve => setTimeout(resolve, 500));
  assert.ok(await f.page.evaluate(`!!${f.at(back)}`)); await f.page.evaluate("window.fetch = window.__fetch"); await f.page.click(back);
  await f.until(`!${f.at(f.row(second.memory_id))}?.classList.contains("is-leaving")`);
  assert.ok((await f.stored()).some(one => one.memory_id === second.memory_id));
});

test("116-5: however late the answers come, the person goes on from what they saved, and nothing is drawn over the field they are in", { timeout: 120_000 }, async t => {
  const f = await opened(t), first = await f.write("通知先写时间"), second = await f.write("第二条"), field = '[data-side-memory] [data-memory-edit="text"]', words = `${f.at(field)}?.textContent`;
  const text = async (id: string) => (await f.stored()).find(one => one.memory_id === id)!.text, kept = JSON.stringify(say("kept-on", { date: "" }).slice(0, 2));
  await f.open(); await f.show(first.memory_id);
  // Every reading of the memories waits until it is let go.
  await f.page.evaluate(`(() => { const ask = window.fetch; let go; window.__hold = () => { window.__gate = new Promise(resolve => { go = resolve; }); window.__late = []; }; window.__go = async () => { go(); await Promise.allSettled(window.__late); window.__gate = undefined; await new Promise(resolve => setTimeout(resolve, 50)); };
    window.fetch = (...args) => { const reads = (args[1]?.method ?? "GET") === "GET" && String(args[0]?.url ?? args[0]).includes("/api/memory/"); if (!window.__gate || !reads) return ask(...args); const answer = window.__gate.then(() => ask(...args)); window.__late.push(answer); return answer; }; })()`);
  const select = () => f.page.evaluate(`(() => { const node = ${f.at(field)}; node.focus(); getSelection().selectAllChildren(node); })()`);
  await f.page.evaluate("window.__hold()");
  await select(); await f.page.command("Input.insertText", { text: "通知先写时间和地点" }); await f.press("Enter");
  await assertLater(async () => await text(first.memory_id) === "通知先写时间和地点");
  await f.until("document.querySelector('.mw-toast.is-visible')");
  assert.equal(await f.page.evaluate(words), "通知先写时间和地点", "saved, it is what stands there");
  await f.page.evaluate(`(() => { const node = ${f.at(field)}; node.focus(); getSelection().selectAllChildren(node); getSelection().collapseToEnd(); })()`); await f.page.command("Input.insertText", { text: "，再写找谁问" }); await f.press("Enter");
  await assertLater(async () => await text(first.memory_id) === "通知先写时间和地点，再写找谁问");
  await f.page.evaluate("window.__go()");

  // Opened, all of it is marked to be written anew when the rest of what is known about it comes.
  await f.page.evaluate("window.__hold()"); await f.show(second.memory_id); await select();
  await f.page.evaluate("window.__go()");
  assert.equal(await f.page.evaluate("getSelection().toString()"), "第二条");
  await f.page.command("Input.insertText", { text: "换成这句" });
  assert.equal(await f.page.evaluate(words), "换成这句");
  await f.press("Escape");
  // Once they leave the field, what waited is there.
  await f.until(`${words} === "第二条" && ${f.at("[data-side-memory]")}.textContent.includes(${kept})`);
  assert.equal(await text(second.memory_id), "第二条");
});

test("words refused while the press that leads away is still down: the person is told once they are elsewhere, and only once", { timeout: 120_000 }, async t => {
  const f = await opened(t), first = await f.write("第一条"), second = await f.write("第二条"), field = '[data-side-memory] [data-memory-edit="text"]';
  await f.open(); await f.show(first.memory_id);
  const updates = refuseFirstTextEdit(t);
  await f.page.evaluate(`(() => { const node = ${f.at(field)}; node.focus(); getSelection().selectAllChildren(node); window.__told = []; const toast = window.molisToast; window.molisToast = (text, ...rest) => { if (rest[0]?.tone === "error") window.__told.push(text); return toast(text, ...rest); }; })()`);
  await f.page.command("Input.insertText", { text: "第一条，写长了" });
  const at = await f.page.evaluate<{ x: number; y: number }>(`(() => { const box = ${f.at(f.row(second.memory_id) + " .memory-row__open")}.getBoundingClientRect(); return { x: box.x + 20, y: box.y + box.height / 2 }; })()`);
  await f.page.command("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", clickCount: 1 });
  await f.until(f.at(f.beside("save-again"))!);
  const why = await f.page.evaluate<string>(`${f.at(field + " + [role=alert]")}.textContent`);
  assert.ok(why.trim());
  assert.deepEqual(await f.page.evaluate("window.__told"), [], "still there, it is said where the words are");
  await f.page.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", clickCount: 1 });
  await f.until(`${f.at(field)}?.textContent === "第二条" && window.__told.length === 1`);
  await f.page.click(f.row(first.memory_id) + " .memory-row__open"); await f.until(`${f.at(f.beside("save-again"))} && ${f.at(field)}.textContent === "第一条，写长了"`);
  await f.page.click(f.row(second.memory_id) + " .memory-row__open"); await f.until(`${f.at(field)}?.textContent === "第二条"`);
  assert.deepEqual(await f.page.evaluate("window.__told"), [say("not-saved", { why })]);
  await f.show(first.memory_id);
  await f.page.click(field); await f.page.command("Input.insertText", { text: "这次也不保存" });
  await f.page.click(f.beside("save-not"));
  await f.until(`${f.at(field)}?.textContent === "第一条"`);
  assert.equal((await f.stored()).find(one => one.memory_id === first.memory_id)!.text, "第一条");
  assert.deepEqual(updates, ["第一条，写长了"]);
});

test("a different memory text invalidates the erase preview before confirmation", { timeout: 120_000 }, async t => {
  const f = await opened(t), kept = await f.write("red green blue"), next = "red yellow green blue";
  await f.open(); await f.show(kept.memory_id);
  const pick = async () => {
    await f.expand("manage"); await f.page.click(f.beside("erase"));
    await f.page.click('.memory-pieces button[aria-label="green"]');
    await f.until(`${f.at(".memory-pieces")}.textContent.includes("••••")`);
  };
  await pick(); await f.page.click(f.beside("erase-not"));
  await f.until(`document.activeElement?.matches('[data-setting="manage"] summary') && document.activeElement.checkVisibility()`);
  await pick();
  await f.own.invoke(memoryActions.change, { memory_id: kept.memory_id, action: "update", text: next });
  await f.page.evaluate('document.dispatchEvent(new CustomEvent("molis-work:memory-changed"))');
  await f.until(`!${f.at(f.beside("erase-do"))} && ${f.at('[data-side-memory] [data-memory-edit="text"]')}?.textContent === ${JSON.stringify(next)}`);
  assert.equal((await f.stored())[0]!.text, next);
  await pick();
  assert.equal(await f.page.evaluate(`${f.at(".memory-pieces")}.textContent`), "red yellow •••• blue");
  await f.page.click(f.beside("erase-do"));
  await f.until(`${f.at('[data-side-memory] [data-memory-edit="text"]')}?.textContent === "red yellow •••• blue"`);
  assert.equal((await f.stored())[0]!.text, "red yellow •••• blue");
});

test("an erase receipt refreshes the list without reopening a closed memory block", { timeout: 120_000 }, async t => {
  const f = await opened(t), original = await f.write("red green blue");
  await f.open(); await f.show(original.memory_id);
  await f.expand("manage"); await f.page.click(f.beside("erase"));
  await f.page.click('.memory-pieces button[aria-label="green"]');
  // The Host still does the erase. Hold just its reply until the person has closed the block.
  await f.page.evaluate(`(() => {
    const send = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const result = await send(...args);
      if (new URL(args[0]?.url ?? args[0], location.href).pathname === "/api/memory/erase")
        await new Promise(resolve => { window.__releaseErase = resolve; });
      return result;
    };
  })()`);
  await f.page.click(f.beside("erase-do"));
  await f.until("!!window.__releaseErase");
  await f.page.click("[data-side-block=memory] [data-side-close]");
  const closed = `!${f.at("[data-side-memory]")}.checkVisibility()`;
  await f.until(closed);
  await f.page.evaluate("window.__releaseErase()");
  await f.until(`${f.at("[data-memory-page]")}?.textContent.includes("red •••• blue") && !${f.at(f.row(original.memory_id))}`);
  assert.equal(await f.page.evaluate(closed), true);
  assert.deepEqual((await f.stored()).map(item => item.text), ["red •••• blue"]);
});

test("some words erased are gone from every version, shown first as they will be", { timeout: 120_000 }, async t => {
  // The same digits stand in a longer number too: they go there as well, and the person sees that before agreeing.
  const f = await opened(t), kept = await f.write("露台侧门的密码是 2580，备用 25809"), after = "露台侧门的密码是 ••••，备用 ••••9";
  await f.open(); await f.show(kept.memory_id);
  await f.expand("manage"); await f.page.click(f.beside("erase")); await f.until(f.at(".memory-pieces button")!);
  assert.equal(await f.page.evaluate(`${f.at(f.beside("erase-do"))}.disabled`), true, "nothing picked, nothing to do");
  await f.page.evaluate("[...document.querySelectorAll('.memory-pieces button')].find(node => node.textContent === '2580').click()");
  const reads = (text: string) => f.until(`${f.at(".memory-pieces")}.textContent === ${JSON.stringify(text)}`), press = (shown: string) => f.page.evaluate(`[...document.querySelectorAll('.memory-pieces button')].find(node => node.textContent === ${JSON.stringify(shown)}).click()`);
  await reads(after);
  await press("••••9"); await reads("露台侧门的密码是 ••••，备用 ••••");
  await press("••••"); await reads("露台侧门的密码是 2580，备用 ••••");
  await f.page.click(f.beside("erase-not")); await f.expand("manage"); await f.page.click(f.beside("erase")); await f.until(f.at(".memory-pieces button")!);
  await press("2580"); await reads(after);
  assert.equal((await f.stored())[0]!.text, "露台侧门的密码是 2580，备用 25809", "picking changes nothing yet");
  await f.page.click(f.beside("erase-do")); await f.until(`${f.at('[data-side-memory] [data-memory-edit="text"]')}?.textContent === ${JSON.stringify(after)}`);
  const [left] = await f.stored();
  assert.equal(left!.text, after);
  assert.doesNotMatch(JSON.stringify(await f.own.invoke(memoryActions.history, { memory_id: left!.memory_id })), /2580/u);
});

test("the block opened before the page is the same reading: what one changes the other shows, and nothing narrowed is widened again", { timeout: 120_000 }, async t => {
  const f = await opened(t), kept = await f.write("通知先写时间", { spaces: ["*"] }), gone = await f.write("海报用蓝色");
  await f.page.viewport(1440, 1000); await f.page.command("Page.navigate", { url: `${f.env.origin}/projects/${f.project.project_id}/` });
  await f.until(`document.readyState === "complete" && ${f.at("[data-side-memory]")} && globalThis.molisWorkRequest`);
  const beside = (id: string) => f.page.evaluate(`document.dispatchEvent(new CustomEvent("molis:side-open", { cancelable: true, detail: { tab: "memory", target: { view: "one", id: ${JSON.stringify(id)} } } }))`);
  for (const end = Date.now() + 20_000; Date.now() < end && !await f.page.evaluate(`!!${f.at(f.beside("forget", kept.memory_id))}`);) { await beside(kept.memory_id); await new Promise(resolve => setTimeout(resolve, 200)); }
  await f.page.click(f.beside("all")); await f.until(`${f.at(f.row(kept.memory_id))} && ${f.at("[data-memory-page] h1")}?.textContent === "对话"`);
  // Narrowed on the page, the block shows it.
  await f.page.click(f.row(kept.memory_id) + " .memory-row__check"); await f.until(f.at('[data-memory-page] [data-memory-act="choose"][data-memory-arg="places"]')!);
  await f.page.click('[data-memory-page] [data-memory-act="choose"][data-memory-arg="places"]'); await f.page.click('[data-memory-places] [data-memory-arg="personal"], .memory-places [data-memory-arg="personal"]');
  await f.until(`${f.at(f.beside("place", "personal"))}?.getAttribute("aria-pressed") === "true"`);
  assert.deepEqual((await f.stored()).find(one => one.memory_id === kept.memory_id)!.spaces, [PERSONAL_SPACE_PROJECT_ID]);
  // Forgotten on the page, it is on its way out beside it too.
  await beside(gone.memory_id); await f.until(f.at(f.beside("forget", gone.memory_id))!);
  await f.page.click(f.row(gone.memory_id) + " .memory-row__check"); await f.page.click('[data-memory-page] [data-memory-act="forget-selected"]');
  await f.until(f.at(f.beside("take-back", gone.memory_id))!);
});

test("memory selection stays reachable beside the directory on a desktop", { timeout: 90_000 }, async t => {
  const f = await opened(t), a = await f.write("开始前确认日期"), b = await f.write("留一份纪要");
  await f.open();
  await f.page.viewport(1100, 900);
  await f.page.click("[data-directory-toggle]");
  await f.until("document.querySelector('[data-workspace]').dataset.directory === 'open'");
  for (const id of [a.memory_id, b.memory_id]) {
    const check = f.row(id) + " .memory-row__check";
    const box = await f.page.evaluate<{ left: number; right: number; start: number; end: number }>(`(() => {
      const node = ${f.at(check)}, rect = node.getBoundingClientRect(), area = node.closest(".memory-page").getBoundingClientRect();
      return { left: rect.left, right: rect.right, start: area.left, end: area.right };
    })()`);
    assert.ok(box.left >= box.start && box.right <= box.end, JSON.stringify(box));
    await f.page.click(check);
    await f.until(`${f.at(check)}.getAttribute('aria-checked') === 'true'`);
  }
  await f.until(`${f.at('[data-memory-page] [data-memory-act="forget-selected"]')}?.checkVisibility()`);
  await f.page.click("[data-memory-page] [data-selection-clear]");
  await f.until("!document.querySelector('[data-memory-page] .memory-row[data-selected]')");
});

test("several at once: what needs no change is no error, each forgotten row brings back its own, and taking a card back leaves who was on it", { timeout: 120_000 }, async t => {
  const f = await opened(t), a = await f.write("甲条", { spaces: ["*"] }), b = await f.write("乙条"), c = await f.write("丙条");
  const stored = async (id: string) => (await f.stored()).find(one => one.memory_id === id), pick = async (...ids: string[]) => { for (const id of ids) await f.page.click(f.row(id) + " .memory-row__check"); };
  const eventually = async (what: () => Promise<boolean>, why: string) => { for (const end = Date.now() + 15_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 100))) if (await what()) return; assert.fail(why); };
  await f.open(); await f.show(a.memory_id);
  const versions = async () => (await stored(a.memory_id))!.version, before = await versions();
  await f.expand("scope");
  await f.page.click(f.beside("place", "everywhere"));
  await pick(a.memory_id, b.memory_id, c.memory_id);
  await f.page.click('[data-memory-page] [data-memory-act="choose"][data-memory-arg="places"]'); await f.page.click('.memory-places [data-memory-arg="everywhere"]');
  await eventually(async () => (await f.stored()).every(one => one.spaces[0] === "*"), "the first was there already, and the others still went");
  assert.deepEqual([await versions(), await f.page.evaluate("document.querySelector('.mw-toast')?.textContent.includes(" + JSON.stringify(zh("workbench.memory.error.already-there")) + ") ?? false")], [before, false]);
  await f.page.click(".mw-toast .mw-toast__action");
  await eventually(async () => [await stored(b.memory_id), await stored(c.memory_id)].every(one => one!.spaces[0] === f.project.project_id) && (await stored(a.memory_id))!.spaces[0] === "*", "taken back in one press, each is used where it was before");

  const { categories } = await f.env.web.get<{ categories: { cards: { card_id: string }[] }[] }>("/api/memory/board"), card = categories[0]!.cards.find(one => one.card_id !== NOTICES)!.card_id;
  await f.own.invoke(memoryActions.changeCards, { action: "file", id: card, memory_ids: [b.memory_id] } as never);
  await f.open(); await pick(b.memory_id, c.memory_id);
  await f.page.click('[data-memory-page] [data-memory-act="choose"][data-memory-arg="cards"]'); await f.page.click(`[data-memory-page] [data-memory-act="put-on"][data-memory-arg="${card}"]`);
  await eventually(async () => (await stored(c.memory_id))!.cards.includes(card), "both are on it");
  await f.page.click(".mw-toast .mw-toast__action");
  await eventually(async () => !(await stored(c.memory_id))!.cards.includes(card), "taken back");
  assert.ok((await stored(b.memory_id))!.cards.includes(card), "it was on it before");

  await f.open(); await pick(b.memory_id, c.memory_id); await f.page.click('[data-memory-page] [data-memory-act="forget-selected"]');
  await f.until(`${f.at(f.row(b.memory_id) + ' [data-memory-act="take-back"]')} && ${f.at(f.row(c.memory_id) + ' [data-memory-act="take-back"]')}`);
  await f.page.click(f.row(b.memory_id) + ' [data-memory-act="take-back"]');
  await eventually(async () => !!await stored(b.memory_id), "its own row brings it back");
  assert.equal(await stored(c.memory_id), undefined, "and no other");
});

test("past its day a memory is offered nothing but another day", { timeout: 120_000 }, async t => {
  const f = await opened(t), at = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: at - 5_000 });
  const over = await f.write("这周先用旧模板", { expires_at: new Date(at - 1_000).toISOString() }).finally(() => t.mock.timers.reset());
  await f.open(); await f.page.click('[data-memory-page] [data-memory-act="open-away"]');
  assert.equal(await f.page.evaluate(`!!${f.at('[data-memory-page] [data-memory-act="put-back"]')}`), false);
  await f.page.click(f.row(over.memory_id) + " .memory-row__open"); await f.until(f.at(f.beside("forget", over.memory_id))!);
  assert.deepEqual(await f.page.evaluate(`["[data-memory-edit]", '[data-memory-act="place"][data-memory-arg="everywhere"]', '[data-memory-act="erase"]', '[data-memory-act="put-back"]', '[data-memory-act="keep-for"]'].map(one => !!document.querySelector("[data-side-memory] " + one))`), [false, false, false, false, true]);
  await f.expand("expiry");
  // Hold only the first response. The person can still use the rest of the block.
  await f.page.evaluate(`(() => {
    const send = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const result = await send(...args);
      if (!window.finishRenewal && new URL(args[0]?.url ?? args[0], location.href).pathname === "/api/memory/change")
        await new Promise(resolve => { window.finishRenewal = resolve; });
      return result;
    };
  })()`);
  await f.page.click(f.beside("keep-for", "always"));
  await f.until("!!window.finishRenewal");
  try {
    for (const mode of ["always", "until"]) assert.equal(await f.page.evaluate(`${f.at(f.beside("keep-for", mode))}.disabled`), true);
    assert.equal(await f.page.evaluate(`${f.at(f.beside("forget", over.memory_id))}.disabled`), false);
  } finally { await f.page.evaluate("window.finishRenewal()"); }
  // Past its day it is first given another one, then none: what counts is where that ends.
  let now = (await f.stored())[0]!;
  for (const end = Date.now() + 15_000; Date.now() < end && !(now.state === "active" && now.expires_at === null); now = (await f.stored())[0]!) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual([now.state, now.expires_at], ["active", null]);
  await f.until(`${f.at(f.beside("keep-for", "always"))}?.disabled === false`);
});

test("what an AI noted and nobody looked at for two weeks folds into one line, not the person's own nor one given every time, and is moved back from there", { timeout: 120_000 }, async t => {
  const f = await opened(t), take = async (name: string) => { if (!process.env.MOLIS_TURN_SHOTS) return; const { data } = await f.page.command<{ data: string }>("Page.captureScreenshot", { format: "png" }); await writeFile(join(process.env.MOLIS_TURN_SHOTS, name + ".png"), Buffer.from(data, "base64")); };
  await f.write("自己写的，不折叠");
  // The page reads which of them an AI noted from the board; here two of three are said to be, and made three weeks ago.
  const always = await f.write("动线上数据前先问我"), idle = await f.write("海报用横版");
  await f.own.invoke(memoryActions.change, { memory_id: always.memory_id, action: "always", always: true });
  const noted = JSON.stringify([always.memory_id, idle.memory_id]);
  await f.page.command("Page.enable");
  await f.page.command("Page.addScriptToEvaluateOnNewDocument", { source: `{ const real = window.fetch, ids = ${noted}, made = ${JSON.stringify(new Date().toISOString())};
    window.fetch = async (...asked) => {
      const answer = await real(...asked);
      if (!new URL(answer.url).pathname.endsWith("/api/memory/board")) return answer;
      const board = await answer.json();
      for (const row of board.rows) if (ids.includes(row.memory_id)) { row.source = "auto"; if (row.looked_at <= made) row.looked_at = new Date(Date.parse(row.looked_at) - 20 * 86400000).toISOString(); }
      return new Response(JSON.stringify(board), { status: answer.status, headers: { "content-type": "application/json" } });
    }; }` });
  await f.open();
  const card = `[data-memory-card="${NOTICES}"]`, fold = card + ' [data-memory-act="open-away"]', rows = `[...document.querySelectorAll(${JSON.stringify(card + " .memory-row__words")})].map(one => one.textContent).sort()`;
  await f.until(`${f.at(fold)}?.textContent.includes(${JSON.stringify(say("idle-n", { count: "1" }))})`);
  assert.deepEqual(await f.page.evaluate(rows), ["动线上数据前先问我", "自己写的，不折叠"].sort());
  await take("memory-idle-folded");
  await f.page.click(fold); await f.until(`${f.at(f.row(idle.memory_id))}?.checkVisibility()`);
  assert.equal(await f.page.evaluate(`${f.at(card)}.textContent.includes(${JSON.stringify(say("idle-hint"))})`), true);
  await take("memory-idle-open");
  const check = f.row(idle.memory_id) + ' [data-memory-act="select"]';
  for (const on of [true, false]) {
    await f.page.click(check);
    await f.until(`${f.at(check)}?.getAttribute("aria-checked") === "${on}" && ${f.at(f.row(idle.memory_id))}?.hasAttribute("data-selected") === ${on}`);
  }
  const before = (await f.stored()).find(one => one.memory_id === idle.memory_id)!.looked_at!;
  await f.page.click(f.row(idle.memory_id) + ' [data-memory-act="move-back"]');
  await f.until(`!${f.at(card + ' [data-memory-act="move-back"]')} && ${f.at(f.row(idle.memory_id))}?.checkVisibility()`);
  await assertLater(async () => (await f.stored()).find(one => one.memory_id === idle.memory_id)!.looked_at! > before);
  await f.show(always.memory_id);
  assert.equal(await f.page.evaluate(`${f.at('[data-side-memory] [data-memory-switch="always"]')}.checked`), true);
  await take("memory-always-side");
  await f.page.evaluate(`${f.at('[data-side-memory] [data-memory-switch="always"]')}.click()`);
  await assertLater(async () => !(await f.stored()).find(one => one.memory_id === always.memory_id)!.always);
});

test("what waits is asked one at a time, on a new card when none fits; what was tidied is listed with its way back", { timeout: 120_000 }, async t => {
  const f = await opened(t), service = memoryHostFor(f.env.host)!.service, assistant = (operation_id: string) => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: f.project.project_id, consumer: "assistant" as const, current_scene: "assistant" as const, operation_id });
  const short = await f.write("用短句"), meeting = await f.write("周一开会");
  const notice = "通知用短句，活动名写全称", move = "改为周二开会";
  const propose = (id: string, text: string, supersedes: string) => service.propose(assistant(id),
    { text, kind: "convention", basis: "inferred", why: "改过三次", from: "work", supersedes, card_id: NOTICES });
  await propose("one", notice, short.memory_id);
  await propose("move", move, meeting.memory_id);
  await service.propose(assistant("two"), { text: "志愿者先排入口", kind: "convention", basis: "inferred", why: "说过两次", from: "work", new_card: { beside: NOTICES, name: "排班", keeps: "怎么排志愿者。", open_when: "排志愿者时。" } });
  await f.open();
  const ask = "[data-memory-page] .memory-ask", side = "[data-side-memory] .memory-ask";
  const compare = (place: string, old: string, text: string) => f.until(`${f.at(place)}?.textContent.includes(${JSON.stringify(say("ask-replace", { old, text }))})`);
  const edit = (memory_id: string, text: string) => f.own.invoke(memoryActions.change, { action: "update", memory_id, text });
  await compare(ask, short.text, notice);
  assert.equal(await f.page.evaluate(`document.querySelectorAll(${JSON.stringify(ask)}).length`), 1);
  const keep = ask + ' [data-memory-act="keep"]', other = f.row(meeting.memory_id) + " .memory-row__check";
  await f.page.click(other);
  const tick = `[data-memory-places] [data-memory-tick="${f.other.project_id}"]`;
  await f.page.click('[data-memory-page] [data-memory-act="choose"][data-memory-arg="places"]');
  await f.page.click('[data-memory-places] [data-memory-arg="projects"]');
  await f.page.click(tick);
  await edit(short.memory_id, "记得附地址");
  await f.page.click(keep);
  await compare(ask, "记得附地址", notice);
  assert.equal(await f.page.evaluate(`${f.at(other)}.getAttribute("aria-checked")`), "true");
  assert.equal(await f.page.evaluate(`${f.at(tick)}?.getAttribute("aria-pressed")`), "true");
  assert.deepEqual((await f.stored()).find(row => row.memory_id === meeting.memory_id)!.spaces, [f.project.project_id]);
  await f.page.click(keep);
  await compare(ask, meeting.text, move);
  await f.page.click('[data-memory-act="tidied"]');
  await compare(side, meeting.text, move);
  await f.until(`!${f.at(ask)}`);
  await edit(meeting.memory_id, "周三开会");
  await f.page.click(f.beside("keep"));
  await compare(side, "周三开会", move);
  assert.equal((await f.stored()).find(row => row.memory_id === meeting.memory_id)!.text, "周三开会");
  await f.page.click(f.beside("keep"));
  await f.until(`${f.at(side)}?.textContent.includes("志愿者先排入口") && ${f.at(side)}.textContent.includes("排班")`);
  await f.page.click(f.beside("keep")); await f.until(`[...document.querySelectorAll('[data-memory-page] .memory-card h2')].some(node => node.textContent === "排班")`);
  assert.deepEqual((await f.stored()).map(one => one.text).sort(), [notice, move, "志愿者先排入口"].sort());
  // Put away by upkeep, one past its day is opened rather than reversed.
  const at = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: at - 5_000 });
  const over = await f.write("沿河步道封闭", { expires_at: new Date(at - 1_000).toISOString() }).finally(() => t.mock.timers.reset());
  await f.page.click(f.beside("tidy")); await f.until(`${f.at(f.beside("open", over.memory_id))}`);
  await f.page.click(f.beside("open", over.memory_id)); await f.until(`${f.at("[data-side-memory]")}.textContent.includes(${JSON.stringify(say("away-expired"))})`);
  await f.expand("expiry");
  await f.page.click(f.beside("keep-for", "always"));
  for (let tries = 0; tries < 80 && (await f.stored()).find(one => one.memory_id === over.memory_id)?.expires_at !== null; tries++) await new Promise(resolve => setTimeout(resolve, 100));
  await f.until(`!${f.at("[data-side-memory]")}.textContent.includes(${JSON.stringify(say("away-expired"))})`);
  assert.deepEqual((await f.stored()).filter(one => one.memory_id === over.memory_id).map(one => [one.state, one.expires_at]), [["active", null]]);
});

test("the Assistant's memory overview and both settings links fit a narrow page", { timeout: 90_000 }, async t => {
  const f = await opened(t);
  const old = await f.write("暂时不用的排版习惯", { spaces: [PERSONAL_SPACE_PROJECT_ID] });
  await f.own.invoke(memoryActions.change, { memory_id: old.memory_id, action: "disable" });
  await f.write("通知按日期排列", { spaces: ["*"] });
  await f.write("每场放映前留十分钟");
  const summary = "[data-assistant-memory-summary]", project = f.project.project_id;
  await f.page.viewport(1280, 920);
  await f.page.command("Page.navigate", { url: f.env.origin + "/settings/assistant?project=" + encodeURIComponent(project) });
  for (const words of [zh("workbench.settings-memory.personal-count", { count: 2 }), zh("workbench.settings-memory.project-count", { count: 1 })])
    await f.until(`${f.at(summary)}?.textContent.includes(${JSON.stringify(words)})`);
  for (const width of [1280, 390]) {
    await f.page.viewport(width, 920);
    const links = await f.page.evaluate(`(() => {
      const row = ${f.at(summary)}.closest("[data-slot=setting-row]");
      return Array.from(row.querySelectorAll("a"), link => {
        const box = link.getBoundingClientRect();
        return [link.textContent.trim(), link.pathname, box.width > 0 && box.left >= 0 && box.right <= innerWidth + 1 && link.scrollWidth <= link.clientWidth + 1];
      });
    })()`);
    assert.deepEqual(links, [
      [zh("workbench.settings-assistant.open-personal-memories"), "/settings/memory", true],
      [zh("workbench.settings-assistant.open-project-memories"), "/projects/" + project + "/settings/memory", true],
    ]);
  }
  await f.page.click('[data-assistant-memory] a[href^="/projects/"]');
  await f.until(f.at('[data-memory-settings][data-memory-scope="project"] [data-work-surface-link="memory"]'));
});

test("the settings hold the switches, who may use them, and taking them out or forgetting them all, asked where it is pressed", { timeout: 120_000 }, async t => {
  const f = await opened(t), downloads = await mkdtemp(join(tmpdir(), "memory-export-"));
  t.after(() => rm(downloads, { recursive: true, force: true }));
  await f.write("只在河岸"); await f.write("到处都用", { spaces: ["*"] }); await f.write("个人的", { spaces: [PERSONAL_SPACE_PROJECT_ID] });
  await f.page.viewport(1440, 1000); await f.page.command("Page.navigate", { url: `${f.env.origin}/settings/memory` });
  const pref = (key: string) => `[data-memory-pref="${key}"]`, prefs = async () => (await readMemoryPrefs(f.own, { scope: "personal" })).prefs;
  await f.until(`${f.at(pref("auto"))}?.disabled === false && ${f.at('[data-memory-reader="assistant"]')}`);
  const before = await f.page.evaluate<boolean>(`${f.at(pref("auto"))}.checked`);
  await f.page.evaluate(`${f.at(pref("auto"))}.click()`);
  for (let tries = 0; tries < 50 && (await prefs()).auto === before; tries++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual([(await prefs()).auto, (await prefs()).learn_from_work, (await prefs()).form], [!before, !before, true]);
  await f.until(`${f.at('[data-memory-reader="assistant"]')}?.disabled === false`);
  await f.page.evaluate(`(() => { const box = ${f.at('[data-memory-reader="assistant"]')}; box.focus(); box.click(); })()`);
  for (let tries = 0; tries < 50 && (await f.own.invoke(memoryActions.readers, { scope: "personal" })).assistant; tries++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal((await f.own.invoke(memoryActions.readers, { scope: "personal" })).assistant, false);
  await f.until(`${f.at('[data-memory-reader="assistant"]')}?.checked === false && document.activeElement?.matches('[data-memory-reader="assistant"]')`);

  await f.page.command("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
  await f.page.click("[data-memory-export]");
  const file = async () => { const { readdir } = await import("node:fs/promises"); return (await readdir(downloads)).find(name => name.endsWith(".json")); };
  for (let tries = 0; tries < 100 && !await file(); tries++) await new Promise(resolve => setTimeout(resolve, 100));
  const pack = JSON.parse(await readFile(join(downloads, (await file())!), "utf8")) as { entries: { text: string }[] };
  assert.deepEqual(pack.entries.map(one => one.text).sort(), ["个人的", "到处都用", "只在河岸"].sort());

  await f.page.click("[data-memory-forget]"); await f.until(`${f.at("[data-memory-forget-sure]")}.hidden === false`);
  assert.ok(await f.page.evaluate("document.activeElement.matches('[data-memory-forget-no]')"), "the way out has the keyboard, not the deletion");
  assert.equal(await f.page.evaluate("document.querySelector('dialog[open]') === null"), true);
  await f.page.click("[data-memory-forget-no]"); assert.equal((await f.stored()).length, 3);
  await f.page.click("[data-memory-forget]"); await f.page.click("[data-memory-forget-yes]");
  for (let tries = 0; tries < 100 && (await f.stored()).length; tries++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(await f.stored(), []);

  // The file is chosen with a button the keyboard reaches.
  assert.deepEqual(await f.page.evaluate(`(() => { const button = ${f.at("[data-memory-import-choose]")}, file = ${f.at("[data-memory-import]")}; let asked = 0; file.click = () => { asked += 1; }; button.focus(); const there = document.activeElement === button; button.click(); delete file.click; return [button.tagName, there, asked]; })()`), ["BUTTON", true, 1]);
  // What comes back says nothing about where it is used: the person does, in place.
  const packed = join(downloads, "back.json"); await writeFile(packed, JSON.stringify(pack));
  const bring = async (said: string) => {
    const { root } = await f.page.command<{ root: { nodeId: number } }>("DOM.getDocument", { depth: 0 }), { nodeId } = await f.page.command<{ nodeId: number }>("DOM.querySelector", { nodeId: root.nodeId, selector: "[data-memory-import]" });
    await f.page.command("DOM.setFileInputFiles", { files: [packed], nodeId });
    await f.until(`${f.at("[data-memory-import-to]")}.hidden === false`);
    await f.page.click('[data-memory-import-to] [data-memory-arg="projects"]'); await f.page.click(`[data-memory-import-to] [data-memory-tick="${f.other.project_id}"]`); await f.page.click("[data-memory-import-to] [data-memory-confirm]");
    await f.until(`document.querySelector(".mw-toast")?.textContent.includes(${JSON.stringify(said)})`);
  };
  const count = (key: string, n: number) => zh(`workbench.settings-memory.${key}`, { count: n } as never);
  await bring(count("imported-n", 3));
  assert.deepEqual((await f.stored()).map(one => one.spaces), Array(3).fill([f.other.project_id]));
  // The same file again brings nothing in, and says so.
  await bring(count("imported-skipped", 3));
  assert.equal((await f.stored()).length, 3);
});

test("a lesson goes into a new Skill's draft on its project's page, once, with no word of it in the address", { timeout: 120_000 }, async t => {
  const f = await opened(t), lesson = "导出的表格乱码时，换字体没有用；存成带 BOM 的 UTF-8 就好了", kept = await f.write(lesson, { kind: "experience" }), note = await f.write("通知先写时间");
  await f.open(); await f.show(note.memory_id);
  assert.equal(await f.page.evaluate(`!!${f.at(f.beside("to-skill"))}`), false, "only what tells how something is done");
  await f.show(kept.memory_id);
  await f.page.evaluate(`${f.at(f.beside("to-skill"))}.click()`);
  // The page is left meanwhile: nothing can be asked of it for a moment.
  await assertLater(() => f.page.evaluate(`${f.at('[data-au-field="intent"]')}?.value === ${JSON.stringify(lesson)}`).then(Boolean, () => false));
  assert.equal(await f.page.evaluate(`location.href.includes("draft_ref") || !!document.querySelector('[data-settings-search*="draft_ref"]')`), false, "opened again, the page does not ask for it twice");
});
