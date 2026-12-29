import { changeMcpClientCredential } from "@molis-ai/molis-work-app-local-host/testing";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { pagesActions as pages } from "@molis-ai/molis-work-plugin-pages";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { REVIEW_EVIDENCE } from "./fixtures/review-evidence.js";
import { clientGrants } from "./fixtures/mcp-client-grants.js";
import { pageText } from "./fixtures/page-text.js";

const artifacts = `${REVIEW_EVIDENCE}/action-service/mcp-access`;
const row = (id: string) => `[data-grant-row*=${JSON.stringify(id)}]`;

test("MCP access UI turns a client on per space and single actions off and on, drives standard MCP calls, handles lost responses and keeps lifecycle failures visible", { timeout: 100_000 }, async t => {
  const b = await openGoalBrowser(t, "seeded", undefined, null); if (!b) return;
  const { evaluate, command, sessionId, waitFor, click, navigate, reloadPage, homeDirectory, projectId, localHost } = b;
  assert.ok(projectId && localHost);
  // This browser harness injects its token instead of persisting it. A stdio process reads the Home's same credential.
  await mkdir(join(homeDirectory, "config"), { recursive: true });
  await writeFile(join(homeDirectory, "config", "web-control-token"), `${b.controlToken}\n`, { mode: 0o600 });
  const ref = { project_id: projectId, storage_key: b.databasePath };
  const clients: Client[] = []; t.after(async () => { await Promise.all(clients.map(client => client.close())); });
  const connect = async (identity: string) => {
    changeMcpClientCredential(homeDirectory, `runtime:${identity}`, "connect");
    const client = new Client({ name: "browser-grant-test", version: "1" }); clients.push(client);
    const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", fileURLToPath(new URL("./fixtures/production-action-mcp-server.ts", import.meta.url)), homeDirectory, projectId, identity, b.databasePath, b.origin], stderr: "pipe" });
    let errors = ""; transport.stderr?.on("data", chunk => { errors += String(chunk); });
    try { await client.connect(transport); } catch (error) { throw new Error(`${String(error)}\n${errors}`); }
    return client;
  };
  // What a client may use is the second part of 外部 AI 工具, a settings category in the workbench: its address opens it there.
  const shown = (condition = "true") => waitFor(`!!document.querySelector('[data-work-surface=settings] [data-mcp-access]') && (${condition})`, 15_000);
  const visit = async (query = "") => { await navigate(() => command("Page.navigate", { url: `${b.origin}/settings/runtimes${query}` }, sessionId)); await shown(); };
  const search = async (q: string, filter = "") => {
    await evaluate(`document.querySelector('[data-mcp-access-search] [name=q]').value=${JSON.stringify(q)};document.querySelector('[data-mcp-access-search] [name=filter]').value=${JSON.stringify(filter)}`);
    await click('[data-mcp-access-search] button[type=submit]');
    await waitFor(`document.querySelector('[data-mcp-access]').getAttribute('aria-busy') === 'false'`);
  };
  const status = (id: string) => evaluate(`document.querySelector(${JSON.stringify(row(id))})?.querySelector('[data-status]')?.dataset.status`);
  const grant = async (id: string, enabled: boolean) => {
    await click(`${row(id)} [data-grant-enabled="${enabled}"]`);
    await waitFor(`document.querySelector('[data-mcp-access]').getAttribute('aria-busy') === 'false'`);
  };
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
  await visit();
  assert.match(await evaluate<string>("document.querySelector('[data-mcp-access]').innerText"), /选择一个客户端/);
  await click('.mcp-access-scope label:has([data-mcp-client]) [data-mw-select-trigger]');
  await click('.mcp-access-scope [data-value="custom"]');
  await click('[name=client_custom]');
  await command("Input.insertText", { text: "runtime:ui-alpha" }, sessionId);
  await click('.mcp-access-scope label:has([name=project]) [data-mw-select-trigger]');
  await click(`.mcp-access-scope [data-value="${projectId}"]`);
  await click('.mcp-access-scope button[type=submit]');
  await shown("document.querySelector('[data-mcp-access]').dataset.clientId === 'runtime:ui-alpha'");
  assert.equal(await evaluate("document.querySelector('[data-mcp-access]').dataset.clientId"), "runtime:ui-alpha");
  await search(pages.create.capability_id);
  assert.equal(await status(pages.create.capability_id), "ungranted");
  // POLISH-30: a search that matches nothing says so in two lines, a title over one sentence (the empty state the first step's
  // row does not replace), and the search still finds the capability afterwards.
  await search("no-capability-is-called-this");
  assert.deepEqual(await evaluate(`(() => { const empty = document.querySelector('[data-mcp-access] .settings-empty'), title = empty.querySelector('strong').getBoundingClientRect(), note = empty.querySelector('span').getBoundingClientRect();
    return [title.width > 0 && note.width > 0, note.top >= title.bottom - 0.5]; })()`), [true, true], "nothing matches: a title over a sentence on its own line");
  await search(pages.create.capability_id);
  assert.equal(await status(pages.create.capability_id), "ungranted");
  // The client's switch in this space is off: nothing of the space is its yet, and an action cannot be turned on alone.
  assert.match(await evaluate<string>(`document.querySelector(${JSON.stringify(row(pages.create.capability_id))}).innerText`), /请先开启此空间的开关/);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(row(pages.create.capability_id))}).querySelectorAll('button').length`), 0);
  assert.equal(await evaluate("document.querySelector('[data-mcp-client-switch]').dataset.mcpClientSwitch"), "on");
  // Changing the visible scope must never leave the old scope actionable.
  const held = async () => (await clientGrants(localHost, "runtime:ui-alpha")).map(({ capability, effect, scope }) => ({ capability, effect, scope }));
  const savedBeforeScopeChange = await held();
  for (const select of ['[data-mcp-client]', '[name=project]']) {
    await evaluate(`globalThis.scopeInput=document.querySelector(${JSON.stringify(select)});globalThis.previousScope=scopeInput.value;scopeInput.value=${select === '[data-mcp-client]' ? "'runtime:codex'" : "''"};scopeInput.dispatchEvent(new Event('change'))`);
    assert.equal(await evaluate("document.querySelector('[data-mcp-access-result]').hidden"), true);
    assert.equal(await evaluate("document.querySelector('[data-mcp-scope-pending]').hidden"), false);
    // Even a synthetic click against the stale hidden DOM cannot mutate its former scope.
    await evaluate("document.querySelector('[data-mcp-client-switch]').click()");
    assert.deepEqual(await held(), savedBeforeScopeChange);
    await evaluate("scopeInput.value=previousScope;scopeInput.dispatchEvent(new Event('change'))");
    assert.equal(await evaluate("document.querySelector('[data-mcp-access-result]').hidden"), false);
  }
  const alpha = await connect("ui-alpha"), beta = await connect("ui-beta");
  const createName = molisWorkActionToolName(pages.create);
  assert.equal((await alpha.listTools()).tools.some(tool => tool.name === createName), false);
  // Turned on, the client reads and makes ordinary changes in this space on its default (batch 113 BLIND-14).
  await click('[data-mcp-client-switch="on"]');
  await waitFor(`document.querySelector('[data-mcp-access]').getAttribute('aria-busy') === 'false'`);
  assert.equal(await evaluate("document.querySelector('[data-mcp-client-switch]').dataset.mcpClientSwitch"), "off");
  assert.equal(await status(pages.create.capability_id), "public");
  assert.deepEqual(await held(), [{ capability: "client:use", effect: "allow", scope: { kind: "partition", partitionId: projectId } }]);
  assert.equal((await alpha.listTools()).tools.some(tool => tool.name === createName), true);
  assert.equal((await beta.listTools()).tools.some(tool => tool.name === createName), false);
  const created = await alpha.callTool({ name: createName, arguments: { title: "通过实际授权界面写入的文档" } });
  assert.equal(created.isError, false, JSON.stringify(created));
  const workspace = await localHost.actionClient(ref).invoke({ actor_id: "browser-test", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...pages.list.action.permissions] }, pages.list, {});
  assert.ok(JSON.stringify(workspace).includes((created.structuredContent as any).document.id));
  await reloadPage();
  await shown(`!!document.querySelector(${JSON.stringify(row(pages.create.capability_id))})`);
  assert.equal(await status(pages.create.capability_id), "public");
  // The write reaches the real server, then its response is lost. UI must not claim success.
  await evaluate(`globalThis.originalFetch=globalThis.fetch;globalThis.fetch=async(...args)=>{const response=await originalFetch(...args);if(new URL(String(args[0]),location.origin).pathname==='/api/settings/mcp/actions'&&args[1]?.method==='POST'){globalThis.fetch=originalFetch;throw new TypeError('simulated response loss');}return response;}`);
  await grant(pages.create.capability_id, false);
  // The shared request helper sends the full URL and, for a write whose answer was lost, says it may or may not have happened.
  assert.match(await evaluate<string>("document.querySelector('[data-mcp-access-feedback]').textContent"), /无法确认操作是否完成/);
  assert.equal(await status(pages.create.capability_id), "public", "uncertain result must not optimistically repaint the grant");
  assert.equal((await alpha.callTool({ name: createName, arguments: { title: "撤销后拒绝写入" } })).isError, true);
  await click('[data-mcp-access-refresh]');
  await waitFor(`document.querySelector('[data-mcp-access]').getAttribute('aria-busy')==='false'`);
  assert.equal(await status(pages.create.capability_id), "disabled");

  // A previously unknown provider enters the same production registry, with no UI/Host whitelist.
  const id = `fixture.${randomUUID()}`; let online = true;
  const definition: ActionDefinition = { capability_id: id, operation: "command", action: {
    title: '研究服务 <script>unsafe()</script>', description: "按项目整理研究材料，能力由插件自行注册。", scope: "project", kind: "operation", effect: "local_write", audiences: ["mcp"], permissions: ["fixture:write"], subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "integer" },
  } };
  const stop = localHost.actionRegistry(ref).registerProvider({ provider: { provider_id: id, title: "研究服务", kind: "plugin" }, definitions: [definition],
    handlers: [{ capability_id: id, handle: () => 1, availability: () => online ? { available: true } : { available: false, code: "fixture.offline", reason: "服务未连接" } }] });
  t.after(() => stop());
  await search(id); assert.equal(await status(id), "public");
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(row(id))}).querySelector('script')`), null);
  online = false; await search(id); assert.equal(await status(id), "unavailable");
  assert.ok((await evaluate<string>(`document.querySelector(${JSON.stringify(row(id))}).innerText`)).includes(pageText("zh")("common.error.unavailable")),
    "a refusal that names no words reads as the shared sentence, never the owner's developer reason");
  online = true; await grant(id, false); assert.equal(await status(id), "disabled");
  await grant(id, true); assert.equal(await status(id), "enabled");
  await click(`${row(id)} summary`);
  // The row folds open on the shared clock; what it holds is read once it is shown.
  await waitFor(`document.querySelector(${JSON.stringify(row(id))}).querySelector('.mw-object-row__body').checkVisibility()`);
  assert.match(await evaluate<string>(`document.querySelector(${JSON.stringify(row(id))}).innerText`), /fixture:write/);
  stop(); await search(id);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(row(id))})`), null, "an action whose provider left is no longer listed");
  await search("no-such-capability");
  assert.match(await evaluate<string>("document.querySelector('[data-mcp-access-rows]').innerText"), /没有符合条件/);

  // A permission-free Home query of the system is every client's by default: listed as such, with nothing to turn on or off.
  await visit("?client=runtime:ui-alpha"); await search("functions.list");
  assert.equal(await status("functions.list"), "public");
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(row("functions.list"))}).querySelectorAll('button').length`), 0);
  assert.equal(await evaluate("document.querySelector('[data-mcp-client-switch]')"), null, "the Home-wide view has no switch");
  const queryName = molisWorkActionToolName({ capability_id: "functions.list" });
  assert.equal((await alpha.listTools()).tools.some(tool => tool.name === queryName), true);
  assert.equal((await beta.listTools()).tools.some(tool => tool.name === queryName), true);
  assert.equal((await alpha.callTool({ name: queryName, arguments: {} })).isError, false);

  // Capture the real access surface, after choosing a client and a useful provider filter.
  await visit(`?client=runtime:ui-alpha&project=${projectId}&q=pages`);
  await mkdir(artifacts, { recursive: true });
  for (const width of [1440, 390]) for (const theme of ["light", "dark"]) {
    await command("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 844 : 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
    await evaluate(`localStorage.setItem('molis-work:theme',${JSON.stringify(theme)});dispatchEvent(new StorageEvent('storage',{key:'molis-work:theme',newValue:${JSON.stringify(theme)}}));document.querySelector('.settings-content').scrollTop=0;window.scrollTo(0,0);document.activeElement?.blur();document.fonts.ready`);
    await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, `no horizontal overflow at ${width}/${theme}`);
    if (width === 390) {
      assert.equal(await evaluate("document.querySelector('[data-mcp-access-search] button[type=submit]').getBoundingClientRect().height"), 28, "a desktop split keeps the update action compact");
      try {
        await command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 }, sessionId);
        await waitFor("matchMedia('(pointer: coarse)').matches");
        assert.equal(await evaluate("Array.from(document.querySelectorAll('.mcp-access button')).filter(x=>x.getBoundingClientRect().height>0).every(x=>x.getBoundingClientRect().height>=44)"), true, "narrow-screen action controls must retain touch target size");
      } finally {
        await command("Emulation.setTouchEmulationEnabled", { enabled: false }, sessionId);
      }
    }
    const capture = await command<{ data: string }>("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, sessionId);
    await writeFile(`${artifacts}/access-${width}-${theme}.png`, Buffer.from(capture.data, "base64"));
  }
  await evaluate("document.querySelector('[name=project]').value='';document.querySelector('[name=project]').dispatchEvent(new Event('change'));document.querySelector('.settings-content').scrollTop=0");
  await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
  const pendingScopeCapture = await command<{ data: string }>("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, sessionId);
  await writeFile(`${artifacts}/access-390-pending-scope-dark.png`, Buffer.from(pendingScopeCapture.data, "base64"));
  await evaluate(`document.querySelector('[name=project]').value=${JSON.stringify(projectId)};document.querySelector('[name=project]').dispatchEvent(new Event('change'))`);
  // Keyboard operation of the disclosure remains available on narrow screens.
  await evaluate(`document.querySelector(${JSON.stringify(row(pages.create.capability_id))}).querySelector('summary').focus()`);
  assert.equal(await evaluate("document.activeElement.tagName"), "SUMMARY");
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", unmodifiedText: "\r", windowsVirtualKeyCode: 13 }, sessionId);
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, sessionId);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(row(pages.create.capability_id))}).querySelector('details').open`), true);
  const detail = await command<{ data: string }>("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, sessionId);
  await writeFile(`${artifacts}/access-390-detail-dark.png`, Buffer.from(detail.data, "base64"));
  await evaluate("document.cookie='molis_work_locale=en; Path=/'"); await reloadPage(); await shown(`!!document.querySelector(${JSON.stringify(row(pages.create.capability_id))})`);
  assert.match(await evaluate<string>("document.querySelector('.mcp-access-scope').innerText"), /Access scope/);
  assert.match(await evaluate<string>(`document.querySelector(${JSON.stringify(row(pages.create.capability_id))}).innerText`), /Access revoked/);
});
