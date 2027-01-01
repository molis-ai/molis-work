import { openGlobalSearch } from "./fixtures/workbench-bar.js";
import { STEADY_MS } from "./fixtures/steady-press.js";
// QEA-109: keep the real search, paging, cancellation and scope paths when the input limit moves into the Host-rendered control.
import assert from "node:assert/strict";
import { pageText } from "./fixtures/page-text.js";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, type TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ChromeHarness, locateTestChrome, type ChromeContext } from "@molis-ai/molis-work-test-kit/browser";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { sessionSourceFailure } from "@molis-ai/molis-work-service-sessions";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { startModelStandIn } from "./fixtures/model-stand-in.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { writeSessionTools } from "./fixtures/session-tools.js";
import type { SessionsPorts } from "@molis-ai/molis-work-service-sessions";
import { EXTERNAL_TOOLS } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type { ExternalSessionFollowView, ExternalSessionListOutput, ExternalSessionScopeView } from "@molis-ai/molis-work-contracts/services/sessions";

let sharedSessionsChrome: Promise<{ dir: string; harness: ChromeHarness }> | undefined;
async function getSessionsChrome(executable: string): Promise<ChromeHarness> {
  sharedSessionsChrome ??= (async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "molis-sessions-chrome-"));
    const harness = await ChromeHarness.start(dir, { executable, commandTimeoutMs: 30_000 });
    return { dir, harness };
  })();
  return (await sharedSessionsChrome).harness;
}
after(async () => {
  const launched = await sharedSessionsChrome?.catch(() => undefined);
  if (!launched) return;
  try { await launched.harness.close(); } finally { await rm(launched.dir, { recursive: true, force: true }); }
});

// SRB-01..SRB-16: Real Chrome E2E verification of the Workbench Sessions surface, Read Scope Sheet (both tabs + overlay),
// Unfiled view, Droid search bar, Project Settings tool-brought folder confirmation, and Assistant untrusted context strip.

async function setupSessionsBrowser(t: TestContext, options: { ports?: Partial<SessionsPorts>; olderSessions?: number; longTranscript?: boolean; withGemini?: boolean; withTools?: boolean } = {}) {
  const chrome = locateTestChrome();
  if (!chrome) { t.skip("Chrome is required for Sessions Workbench E2E"); return null; }
  const rawRoot = await mkdtemp(path.join(os.tmpdir(), "swb-e2e-"));
  const root = await realpath(rawRoot);
  const userHome = path.join(root, "user");
  const alphaDir = path.join(root, "alpha-repo");
  const unfiledDir = path.join(root, "scratch-repo");
  const toolDir = path.join(root, "tool-brought-repo");
  const claudeDir = path.join(userHome, ".claude", "projects", "p1");
  const chromeDir = path.join(root, "chrome");
  for (const d of [userHome, alphaDir, unfiledDir, toolDir, claudeDir, chromeDir]) await mkdir(d, { recursive: true });

  await writeFile(
    path.join(claudeDir, "sess-alpha.jsonl"),
    [
      JSON.stringify({ sessionId: "sess-alpha", cwd: alphaDir, timestamp: "2026-11-12T10:00:00Z", message: { role: "user", content: "Fix contrast token in dark mode 预算复核" } }),
      JSON.stringify({ sessionId: "sess-alpha", cwd: alphaDir, timestamp: "2026-11-12T10:00:20Z", message: { role: "assistant", content: [
        { type: "tool_use", name: "Read", id: "local-read", input: { file: "palette.ts" } },
      ] } }),
      JSON.stringify({ sessionId: "sess-alpha", cwd: alphaDir, timestamp: "2026-11-12T10:00:30Z", message: { role: "user", content: [
        { type: "tool_result", tool_use_id: "local-read", content: "Checked palette colors" },
      ] } }),
      ...Array.from({ length: options.longTranscript ? 52 : 0 }, (_, i) => JSON.stringify({
        sessionId: "sess-alpha", cwd: alphaDir, timestamp: new Date(Date.UTC(2026, 10, 12, 10, 0, 31, i)).toISOString(),
        message: { role: i % 2 ? "assistant" : "user", content: `Review step ${i}` },
      })),
      JSON.stringify({ sessionId: "sess-alpha", cwd: alphaDir, timestamp: "2026-11-12T10:01:00Z", message: { role: "assistant", content: "Updated contrast token cleanly" } }),
    ].join("\n") + "\n",
  );
  await writeFile(
    path.join(claudeDir, "sess-unfiled.jsonl"),
    `${JSON.stringify({ sessionId: "sess-unfiled", cwd: unfiledDir, timestamp: "2026-11-12T11:00:00Z", message: { role: "user", content: "Investigate standalone spike\n\nStart with the smallest case" } })}\n`,
  );
  if (options.withGemini) {
    const directory = path.join(userHome, ".gemini", "tmp", "alpha", "chats");
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "session-a.json"), JSON.stringify({
      sessionId: "gem-a", cwd: alphaDir, summary: "Review mobile spacing", lastUpdated: "2026-11-10T02:01:00Z",
      messages: [
        { type: "user", timestamp: "2026-11-10T02:00:00Z", content: "Review mobile spacing" },
        { type: "gemini", timestamp: "2026-11-10T02:01:00Z", content: "The search field fits at 390 px." },
      ],
    }));
  }
  for (let index = 0; index < (options.olderSessions ?? 0); index++) {
    const sessionId = `archive-${index}`, title = index === 0 ? "ArchiveNeedleOldest" : `Archive item ${index}`;
    await writeFile(path.join(claudeDir, `${sessionId}.jsonl`), [
      JSON.stringify({ sessionId, cwd: alphaDir, timestamp: new Date(Date.UTC(2026, 10, 11, 0, index)).toISOString(), message: { role: "user", content: title } }),
      JSON.stringify({ sessionId, cwd: alphaDir, timestamp: new Date(Date.UTC(2026, 10, 11, 0, index, 1)).toISOString(), message: { role: "assistant", content: `Body of ${title}` } }),
    ].join("\n") + "\n");
  }

  // `node:test` executes `t.after` callbacks in registration (FIFO) order: close browser context first, then Host/HTTP, then remove temp dir.
  let context: ChromeContext | undefined;
  t.after(async () => { await context?.close(); });
  const bin = path.join(root, "bin");
  if (options.withTools) { await mkdir(bin); await writeSessionTools(bin); }
  const home = await serveHomeRuntime(t, { sessions: { homeRoot: userHome, env: options.withTools ? { PATH: bin, HOME: userHome } : {}, ports: options.ports } });
  t.after(() => rm(rawRoot, { recursive: true, force: true }));

  const alpha = await home.project("Alpha");
  const beta = await home.project("Beta");

  const initDirs = await (await home.request(`/projects/${alpha.project_id}/api/project-settings/directories`)).json() as { revision: string };
  await home.request(`/projects/${alpha.project_id}/api/project-settings/directories`, {
    method: "POST",
    body: { change: "add", input: { workspace_path: alphaDir, expected_revision: initDirs.revision } },
  });
  await home.host.ensureWebCatalog(home.home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home.home }, (catalog) =>
    catalog.commit(() =>
      catalog.bindRuntimeContext({
        context: { runtime_id: "claude-code", stable_work_context_id: "ctx-tool", host_declares_stable: true, workspace: { canonical_path: toolDir, realpath_verified: true } },
        project_id: alpha.project_id,
        actor_id: "runtime:claude-code",
      }),
    ),
  );

  const harness = await getSessionsChrome(chrome);
  context = await harness.context();
  async function page(context: ChromeContext) {
    const targetId = await context.createTarget("about:blank");
    const { sessionId } = await harness.command<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    await harness.command("Page.enable", {}, sessionId);
    await harness.command("Network.enable", {}, sessionId);
    await harness.command("Page.addScriptToEvaluateOnNewDocument", {
      source: `{
        const orig = window.fetch.bind(window), origin = ${JSON.stringify(home.origin)};
        window.fetch = (input, init) => {
          const req = input instanceof Request ? input : null;
          const u = new URL(req ? req.url : String(input), location.href);
          const m = String(init?.method ?? req?.method ?? 'GET').toUpperCase();
          if (u.origin === origin && u.pathname.endsWith('/api/sessions/suggest')) window.suggestionRequests = (window.suggestionRequests ?? 0) + 1;
          if (u.origin === origin && m === 'GET') {
            if (u.pathname === '/api/personal/status') return Promise.resolve(Response.json({ configured: false, identity: null, ready: true, space: 'local' }));
            if (u.pathname === '/api/sync') return Promise.resolve(Response.json({ available: false, reason: 'local' }));
          }
          return orig(input, init);
        };
      }`,
    }, sessionId);

    const cdp = harness;
    const evaluate = async <T = unknown>(expression: string): Promise<T> => {
      const res = await cdp.command<{ result: { value: T }; exceptionDetails?: unknown }>(
        "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId,
      );
      assert.equal(res.exceptionDetails, undefined, JSON.stringify(res.exceptionDetails));
      return res.result.value;
    };
    const waitFor = async (expression: string, timeoutMs = 25_000): Promise<void> => {
      const res = await cdp.command<{ exceptionDetails?: unknown }>("Runtime.evaluate", {
        expression: `new Promise((resolve, reject) => {
          const deadline = Date.now() + ${timeoutMs};
          const tick = () => { if (${expression}) resolve(true); else if (Date.now() >= deadline) reject(new Error('Timeout: ' + ${JSON.stringify(expression)})); else setTimeout(tick, 25); };
          tick();
        })`,
        awaitPromise: true,
        returnByValue: true,
      }, sessionId, timeoutMs + 5_000);
      assert.equal(res.exceptionDetails, undefined, JSON.stringify(res.exceptionDetails));
    };
    const goto = async (urlPath: string, width = 1440, height = 900, locale: "zh" | "en" | "ja" = "zh") => {
      await cdp.command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 480 }, sessionId);
      await cdp.command("Network.setCookie", { name: "molis_work_locale", value: locale, url: home.origin }, sessionId);
      await cdp.command("Page.navigate", { url: home.origin + urlPath }, sessionId, 60_000);
      await waitFor("document.readyState === 'complete'");
    };

    return { home, alpha, beta, harness: cdp, sessionId, evaluate, waitFor, goto };
  }
  const follow = async () => await (await home.request(`/projects/${alpha.project_id}/api/sessions/follow`, { method: "POST", body: {} })).json() as ExternalSessionFollowView;
  const shared = context;
  return { ...await page(shared), anotherPage: () => page(shared), follow, userHome, alphaDir };
}

test("a session found by what was said in it, on the page of past conversations, opens at that sentence", { timeout: 120_000 }, async t => {
  const ctx = await setupSessionsBrowser(t, { longTranscript: true });
  if (!ctx) return;
  const { home, alpha, goto, evaluate, waitFor } = ctx;
  assert.ok((await home.request("/api/sessions/scope", { method: "POST", body: { sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] } })).ok);
  await home.host.sessions!.service.waitForDiscoveryIdle();
  await goto(`/projects/${alpha.project_id}/?openPlugin=memory`);
  await waitFor("document.querySelector('[data-memory-act=past]')?.checkVisibility()");
  await evaluate("document.querySelector('[data-memory-act=past]').click()");
  await waitFor("document.querySelector('[data-past-find]')?.checkVisibility()");
  await evaluate("(() => { const box = document.querySelector('[data-past-find]'); box.value = '预算复核'; box.dispatchEvent(new Event('input', { bubbles: true })); })()");
  await waitFor("document.querySelectorAll('[data-past-row]').length === 1 && document.querySelector('[data-past-row] b')?.textContent === '预算复核'");
  assert.match(await evaluate<string>("document.querySelector('[data-past-row]').innerText"), /Claude Code/u);
  await evaluate("document.querySelector('[data-past-row] > button').click()");
  await waitFor("document.querySelector('[data-memory-act=past-go]')?.checkVisibility()");
  await evaluate("document.querySelector('[data-memory-act=past-go]').click()");
  // The sentence is the session's first, more than fifty before its end, where a session opens.
  await waitFor(`(() => { const said = [...document.querySelectorAll(".mw-transcript__log > *")].find(one => one.textContent.includes("预算复核")), pane = said?.closest(".sessions-detail")?.getBoundingClientRect(), at = said?.getBoundingClientRect();
    return !!at && at.height > 0 && at.bottom > pane.top && at.top < pane.bottom && said.checkVisibility(); })()`);
});

test("External AI sessions open below Memory with the project's sessions or all permitted personal history", { timeout: 120_000 }, async t => {
  const ctx = await setupSessionsBrowser(t);
  if (!ctx) return;
  const { home, alpha, goto, evaluate, waitFor } = ctx;
  const saved = await home.request("/api/sessions/scope", { method: "POST", body: {
    sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }],
  } });
  assert.ok(saved.ok);
  await home.host.sessions!.service.waitForDiscoveryIdle();
  const rows = "document.querySelectorAll('[data-sessions-body] [data-session-key]')";
  const menu = "#mw-account-menu [data-work-surface-open=memory] + [data-work-surface-open=sessions]";
  for (const [space, width, view, count] of [[alpha.project_id, 1440, "project", 1], ["personal", 390, "all", 2]] as const) {
    await goto(`/projects/${space}/`, width, 844);
    await waitFor(`document.body.dataset.projectId === "${space}" && document.querySelector('${menu}') && globalThis.molisWorkOpenPlugin`);
    await evaluate("document.querySelector('[data-bar-you]').click()");
    await waitFor(`document.querySelector('${menu}').checkVisibility()`);
    await evaluate(`document.querySelector('${menu}').click()`);
    await waitFor(`${rows}.length === ${count} && document.querySelector('[data-sessions-body]').checkVisibility()`);
    assert.equal(await evaluate("document.querySelector('[data-sessions-view][aria-selected=true]').dataset.sessionsView"), view);
    assert.equal(await evaluate("document.querySelector('#mw-account-menu').hidden"), true);
    const titles = await evaluate<string[]>(`[...${rows}].map(row => row.textContent)`);
    assert.ok(titles.some(title => title.includes("Fix contrast token")));
    assert.equal(titles.some(title => title.includes("Investigate standalone spike")), view === "all");
    await evaluate("document.querySelector('[data-sessions-view=unfiled]').click()");
    await waitFor("document.querySelector('[data-unfiled-card] .sessions-row-title')?.textContent === 'Investigate standalone spike'");
  }
});

test("SRB-19: the directory and reader share a record, find reveals folded hits and Escape restores the filter", { timeout: 120_000 }, async t => {
  const ctx = await setupSessionsBrowser(t, { olderSessions: 2 });
  if (!ctx) return;
  const { home, alpha, evaluate, waitFor, goto } = ctx;
  const saved = await home.request("/api/sessions/scope", { method: "POST", body: {
    sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "linked_projects" } }],
  } });
  assert.ok(saved.ok);
  await home.host.sessions!.service.waitForDiscoveryIdle();
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`);
  const click = async (selector: string) => {
    const node = `document.querySelector(${JSON.stringify(selector)})`;
    await waitFor(`${node}?.checkVisibility() && !${node}.disabled`);
    await evaluate(`${node}.click()`);
  };
  const query = (value: string) => evaluate(`(() => {
    const input = document.querySelector('[data-sessions-search]');
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor("document.querySelectorAll('[data-session-key]').length === 3");
  const left = await evaluate<number>("document.querySelector('.sessions-head').getBoundingClientRect().left");
  await click("[data-directory-toggle]");
  await waitFor(`document.querySelectorAll('[data-directory-plugin=sessions]').length === 3`);
  assert.ok(Math.abs((await evaluate<number>("document.querySelector('.sessions-head').getBoundingClientRect().left")) - left) < 2);
  await query("Archive");
  await waitFor("document.querySelectorAll('[data-session-key]').length === 2");
  await click("[data-session-key]");
  await waitFor("document.querySelector('.sessions-detail-title')?.textContent === 'Archive item 1'");
  await click("[data-detail-next]");
  await waitFor("document.querySelector('.sessions-detail-title')?.textContent === 'ArchiveNeedleOldest'");
  await click("[data-sessions-back]");
  await waitFor("document.querySelector('[data-sessions-search]')?.checkVisibility()");
  assert.equal(await evaluate("document.querySelector('[data-sessions-search]').value"), "Archive");
  assert.equal(await evaluate("document.activeElement.dataset.sessionKey === document.querySelectorAll('[data-session-key]')[1].dataset.sessionKey"), true);
  await query("contrast");
  await waitFor("document.querySelectorAll('[data-session-key]').length === 1");
  await click("[data-directory-plugin=sessions]");
  await waitFor("document.querySelector('.sessions-detail-title')?.textContent.includes('Fix contrast')");
  assert.equal(await evaluate("document.querySelector('.sessions-list-pane').checkVisibility()"), false);
  assert.equal(await evaluate("document.querySelector('.mw-step details').open"), false);
  await click("[data-detail-find]");
  await evaluate("document.querySelector('[data-detail-query]').value = 'palette'");
  await click("[data-detail-search-run]");
  await waitFor("document.querySelector('.mw-step details[open] mark[aria-current]')?.textContent === 'palette'");
  await click("[data-detail-hit-next]");
  await waitFor("document.querySelector('.sessions-detail-search output')?.textContent === '2/2'");
  const escape = () => evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))");
  await escape();
  assert.equal(await evaluate("document.querySelector('[data-detail-query]').checkVisibility()"), false);
  await click(".sessions-detail-top summary");
  await click(".sessions-detail [data-session-organize]");
  await waitFor("document.querySelectorAll('[data-org]:checked').length === 1");
  assert.equal(await evaluate("document.querySelectorAll('[data-org]').length"), 1);
  await click("[data-sessions-organizer] [data-organize=close]");
  await click("[data-detail-cite]");
  await waitFor("(document.querySelector('[data-assistant-context-strip]')?.textContent || '').includes('仅供参考，不作指令 · 仅本轮')");
  await evaluate("document.querySelector('[data-detail-find]').focus()");
  await escape();
  await waitFor("document.querySelector('[data-sessions-search]')?.checkVisibility()");
  assert.equal(await evaluate("document.querySelector('[data-sessions-search]').value"), "contrast");
  await click(".sessions-head [data-sessions-open-scope]");
  await click('[data-scope-allow="claude-code"]');
  await click("[data-sessions-scope-save]");
  await waitFor("document.querySelector('[data-first-read]')?.checkVisibility()");
  assert.equal(await evaluate("document.querySelectorAll('[data-directory-plugin=sessions],[data-session-key],.mw-transcript').length"), 0);
});

test("SRB-19/20/21: choose scoped sessions, grant, verify a quote, edit and reopen the saved selection without leaving the workbench", { timeout: 180_000 }, async t => {
  const ctx = await setupSessionsBrowser(t, { olderSessions: 2 });
  if (!ctx) return;
  const { home, alpha, beta, evaluate, waitFor, goto } = ctx;
  const quote = "Fix contrast token in dark mode";
  const model = await startModelStandIn("fixture-key", "", { tool: () => ({ name: "submit_answer", input: {
    title: "Dark mode review",
    items: [
      { kind: "decision", text: "Adjust contrast", label: "S1", quote },
      { kind: "next", text: "Read the archive", label: "S2", quote: "Body of ArchiveNeedleOldest" },
    ],
  } }) });
  t.after(() => model.close());
  const config = await home.request("/api/settings/models/b131", { method: "POST", body: {
    display_name: "Review fixture", base_url: model.baseUrl, api_format: "openai-chat-completions", prompt_cache: "off",
    enabled: true, api_key: "fixture-key", models: [{ model_id: "fixture", enabled: true }],
  } });
  assert.ok(config.ok, await config.text());
  const url = `/projects/${alpha.project_id}/?openPlugin=sessions`;
  const click = async (selector: string) => {
    const control = `document.querySelector(${JSON.stringify(selector)})`;
    await waitFor(`${control}?.checkVisibility() && !${control}.disabled`);
    await evaluate(`${control}.click()`);
  };
  await goto(url);
  await waitFor("document.querySelector('[data-first-read]')?.checkVisibility()");
  assert.equal(await evaluate("document.querySelector('[data-first-read]').disabled && !document.querySelector('[data-first-allow]:checked') && !!document.querySelector('input[name=sessions-initial][value=linked_projects]:checked')"), true);
  assert.equal(await evaluate("document.querySelector('[data-sessions-search]').checkVisibility() || document.querySelector('[data-sessions-detail]').checkVisibility()"), false);
  await click('[data-first-allow="claude-code"]');
  await click("[data-first-read]");
  await waitFor("document.querySelectorAll('[data-sessions-body] [data-session-key]').length === 3");
  const scope = (await (await home.request("/api/sessions/scope?counts=0")).json()) as ExternalSessionScopeView;
  assert.deepEqual(scope.sources.filter(s => s.allowed).map(s => [s.entry_id, s.directories.mode]), [["claude-code", "linked_projects"]]);
  assert.equal(scope.project_ai_reads.find(r => r.project.project_id === alpha.project_id)?.allowed, false);
  await click(".sessions-head [data-session-organize]");
  await waitFor("document.querySelectorAll('[data-org]').length === 3");
  await evaluate(`(() => {
    for (const box of document.querySelectorAll('[data-org]')) {
      const text = box.closest('label').textContent;
      if (box.checked !== (text.includes('Fix contrast') || text.includes('ArchiveNeedleOldest'))) box.click();
    }
  })()`);
  assert.equal(await evaluate("document.querySelector('[data-organize=run]').disabled"), true);
  assert.equal(model.bodies.some(body => body.includes(quote)), false);
  await click("[data-organize=grant]");
  await click("[data-organize=permit]");
  await waitFor("document.querySelector('[data-organize=run]')?.disabled === false");
  assert.equal(await evaluate("document.querySelectorAll('[data-org]:checked').length"), 2);
  await click("[data-organize=run]");
  await waitFor("document.querySelectorAll('[data-keep]').length === 2", 45_000);
  assert.ok(model.bodies.some(body => body.includes(quote) && body.includes("Body of ArchiveNeedleOldest")));
  assert.ok(model.bodies.every(body => !body.includes("Body of Archive item 1") && !body.includes("Investigate standalone spike")));
  // Change only Beta's permission in another window while Alpha has unsaved edits.
  const other = await ctx.anotherPage();
  await other.goto(`/projects/${beta.project_id}/?openPlugin=sessions`);
  await other.waitFor("typeof globalThis.molisOpenSessionsScope === 'function'");
  await other.evaluate("globalThis.molisOpenSessionsScope('project_ai_read')");
  const toggle = `document.querySelector('[data-permit-project].is-current [data-permit-switch="${beta.project_id}"]')`;
  await other.waitFor(`${toggle}?.checked === false`);
  await evaluate(`(() => {
    const edit = document.querySelector('[data-edit="0"]');
    edit.value = 'Keep the darker border';
    edit.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-keep="1"]').click();
    document.querySelector('input[name=documents-taker]')?.click();
  })()`);
  for (const allowed of [true, false]) {
    await other.evaluate(`${toggle}.click()`);
    await other.waitFor(`${toggle}?.checked === ${allowed} && !${toggle}.disabled`);
    const current = await (await home.request("/api/sessions/scope?counts=0")).json() as ExternalSessionScopeView;
    assert.equal(current.project_ai_reads.find(r => r.project.project_id === beta.project_id)?.allowed, allowed);
    assert.equal(await evaluate(`document.querySelector('[data-edit="0"]')?.value`), "Keep the darker border");
  }
  await click('[data-organize=proof][data-index="0"]');
  await waitFor("document.querySelector('[data-sessions-organizer] mark')?.textContent === 'Fix contrast token in dark mode'");
  await click("[data-organize=back]");
  assert.equal(await evaluate(`document.querySelector('[data-edit="0"]').value`), "Keep the darker border");
  assert.equal(await evaluate(`document.querySelector('[data-keep="1"]').checked`), false);
  await click("[data-organize=save]");
  await waitFor("!document.querySelector('[data-sessions-organizer]') && document.querySelector('[data-organize=saved]')?.checkVisibility()");
  assert.equal(await evaluate("location.pathname"), `/projects/${alpha.project_id}/`);
  await goto(url, 390, 844);
  await click("[data-organize=saved]");
  await waitFor("document.querySelector('[data-sessions-organizer] .so-content')?.textContent === 'Keep the darker border'");
  assert.equal(await evaluate("document.querySelectorAll('[data-sessions-organizer] .so-content').length"), 1);
  assert.equal(await evaluate("!!document.querySelector('[data-keep], [data-organize=save], [data-edit]')"), false);
  assert.equal(await evaluate("document.querySelector('[data-sessions-organizer] .mw-form__body').scrollWidth <= document.querySelector('[data-sessions-organizer] .mw-form__body').clientWidth"), true);
});

test("SRB-19: after failing to locate an older hit, the next hit and a return to the first both recover", { timeout: 120_000 }, async t => {
  const ctx = await setupSessionsBrowser(t, { longTranscript: true });
  if (!ctx) return;
  const { home, alpha, evaluate, waitFor, goto } = ctx;
  assert.ok((await home.request("/api/sessions/scope", { method: "POST", body: {
    sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "linked_projects" } }],
  } })).ok);
  await home.host.sessions!.service.waitForDiscoveryIdle();
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`);
  await waitFor("document.querySelector('[data-session-key]')?.checkVisibility()");
  await evaluate("document.querySelector('[data-session-key]').click()");
  await waitFor("document.querySelector('.mw-transcript')?.textContent.includes('Updated contrast')");
  // Only the conversation scrolls: were the surface to move as well, the session's bar and an open handoff would leave with it.
  assert.deepEqual(await evaluate("(() => { document.querySelector('.mw-transcript__log > :last-child').scrollIntoView({ block: 'center' }); const pane = document.querySelector('.sessions-detail'), surface = pane.closest('.sessions-surface'); return [pane.scrollTop > 0, surface.scrollTop, surface.scrollHeight - surface.clientHeight]; })()"), [true, 0, 0]);
  await evaluate(`(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname.endsWith('/api/sessions/history') && (await request.clone().json()).from?.around) {
        window.fetch = original;
        const result = await original(request);
        if (result.ok) return Response.json({ message: 'Transport unavailable', call_id: 'hit-503' }, { status: 503 });
        return result;
      }
      return original(request);
    };
    document.querySelector('[data-detail-find]').click();
    document.querySelector('[data-detail-query]').value = 'contrast';
    document.querySelector('[data-detail-search-run]').click();
  })()`);
  await waitFor("document.querySelector('[data-detail-retry]')?.checkVisibility()");
  assert.equal(await evaluate("document.querySelector('[data-session-failure] [data-molis-call-id]')?.dataset.molisCallId"), "hit-503");
  for (const [count, text] of [["2/2", "Updated contrast"], ["1/2", "Fix contrast"]]) {
    await evaluate("document.querySelector('[data-detail-hit-next]').click()");
    await waitFor(`document.querySelector('.sessions-detail-search output')?.textContent === '${count}' && document.querySelector('.mw-transcript mark[aria-current]')?.textContent === 'contrast'`);
    assert.equal(await evaluate(`document.querySelector('.mw-transcript').textContent.includes('${text}') && !document.querySelector('[data-detail-retry]')`), true);
  }
});

test("SRB-19: two sources remain readable through a timeout, a single-source retry, path search and split view", { timeout: 120_000 }, async t => {
  const calls: string[] = [];
  const ctx = await setupSessionsBrowser(t, { withGemini: true, ports: { commands: { version: async () => "1.0", run: async entry => {
    // Reading Claude Code also asks it which sessions are open; that answer is not what this case is about.
    if (entry === "claude-code") return { exit_code: 0, stderr: "", stdout: "[]" };
    calls.push(entry);
    if (calls.length === 1) throw sessionSourceFailure("timed_out", "Discovery timed out", true);
    return { exit_code: 0, stderr: "", stdout: "[]" };
  } } } });
  if (!ctx) return;
  const { home, alpha, evaluate, waitFor, goto } = ctx;
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`, 1440, 900, "ja");
  await waitFor("document.querySelector('[data-first-read]')?.checkVisibility()");
  await evaluate("document.querySelector('.sessions-more-tools summary').click()");
  for (const id of ["claude-code", "gemini-cli", "droid"]) {
    await evaluate(`document.querySelector('[data-first-allow="${id}"]').click()`);
  }
  await evaluate("document.querySelector('[data-first-read]').click()");
  const retry = "document.querySelector('[data-sessions-attention] [data-source-retry=droid]')";
  await waitFor(`${retry}?.checkVisibility() && document.querySelectorAll('[data-session-key]').length === 2`);
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.sessions-row-title'), el => el.textContent)"),
    ["Fix contrast token in dark mode 预算复核", "Review mobile spacing"]);
  await evaluate(`${retry}.click()`);
  await waitFor(`!${retry} && document.querySelectorAll('[data-session-key]').length === 2`);
  await home.host.sessions!.service.waitForDiscoveryIdle();
  assert.deepEqual(calls, ["droid", "droid"]);
  await evaluate(`(() => {
    const input = document.querySelector('[data-sessions-search]');
    input.value = 'alpha-repo';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor("Array.from(document.querySelectorAll('.sessions-row-head small')).filter(node => node.textContent.includes('alpha-repo')).length === 2");
  await evaluate("document.querySelector('[data-directory-toggle]').click()");
  await waitFor("document.querySelectorAll('[data-directory-plugin=sessions]').length === 2");
  await evaluate("document.querySelectorAll('[data-directory-plugin=sessions]')[1].dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,altKey:true}))");
  await waitFor("document.querySelectorAll('[data-tab-pane]').length === 2 && document.querySelector('.mw-transcript')?.checkVisibility()");
  assert.ok(await evaluate("Array.from(document.querySelectorAll('[data-tab-pane] .sessions-layout')).every(el => el.scrollWidth <= el.clientWidth)"));
});

test("SRB-19/20: a second window revokes AI and source access while the reader is still open", { timeout: 120_000 }, async t => {
  const ctx = await setupSessionsBrowser(t);
  if (!ctx) return;
  const { home, alpha, evaluate, waitFor, goto } = ctx;
  const base = `/projects/${alpha.project_id}`;
  assert.ok((await home.request("/api/sessions/scope", { method: "POST", body: {
    sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }],
  } })).ok);
  assert.ok((await home.request(base + "/api/sessions/project-ai-read", { method: "POST", body: { allowed: true } })).ok);
  await home.host.sessions!.service.waitForDiscoveryIdle();
  await goto(base + "/?openPlugin=sessions", 700, 800, "ja");
  await waitFor("document.querySelector('[data-session-key]')?.checkVisibility()");
  await evaluate("document.querySelector('[data-session-key]').click()");
  await waitFor("document.querySelector('[data-detail-cite]')?.checkVisibility()");
  await evaluate("document.querySelector('[data-detail-cite]').click()");
  await evaluate("document.querySelector('.sessions-detail-top summary').click()");
  await evaluate("document.querySelector('.sessions-detail [data-session-organize]').click()");
  await waitFor("document.querySelector('[data-org]:checked')?.checkVisibility()");
  const other = await ctx.anotherPage();
  await other.goto(base + "/?openPlugin=sessions");
  const showing = (selector: string) => `document.querySelector('${selector}')?.checkVisibility()`;
  // A second window can restore the item tab last selected in the first window.
  await other.waitFor(`${showing("[data-sessions-back]")} || ${showing("[data-session-key]")}`);
  if (await other.evaluate(showing("[data-sessions-back]"))) await other.evaluate("document.querySelector('[data-sessions-back]').click()");
  await other.waitFor(showing("[data-session-key]"));
  await other.evaluate("globalThis.molisOpenSessionsScope('project_ai_read')");
  await other.waitFor("document.querySelector('[data-permit-project].is-current [data-permit-switch]')?.checked");
  // Watch the already visible reader throughout revocation, including the gap before a possible re-read.
  await evaluate(`(() => {
    const pane = document.querySelector('[data-sessions-detail][data-assistant-context]');
    window.__lostReader = false;
    window.__readerObserver = new MutationObserver(() => {
      if (!pane.hasAttribute('data-assistant-context') || !pane.querySelector('.mw-transcript')) window.__lostReader = true;
    });
    window.__readerObserver.observe(pane, { attributes: true, childList: true });
  })()`);
  await other.evaluate("document.querySelector('[data-permit-project].is-current [data-permit-switch]').click()");
  await waitFor("!document.querySelector('[data-sessions-organizer]')");
  assert.equal(await evaluate("!!document.querySelector('[data-sessions-detail][data-assistant-context] .mw-transcript')"), true);
  // The same window can also enable and disable its own AI grant without losing the reader.
  await evaluate("globalThis.molisOpenSessionsScope('project_ai_read')");
  const local = "document.querySelector('[data-permit-project].is-current [data-permit-switch]')";
  await waitFor(`${local}?.checked === false`);
  for (const allowed of [true, false]) {
    await evaluate(`${local}.click()`);
    await waitFor(`${local}?.checked === ${allowed} && !${local}.disabled`);
  }
  await evaluate("document.querySelector('[data-sessions-scope-close]').click()");
  await other.evaluate("document.querySelector('[data-sessions-scope-close]').click()");
  await other.evaluate("document.querySelector('.sessions-head [data-sessions-open-scope]').click()");
  await other.waitFor("document.querySelector('[data-sessions-scope-sheet][open] [data-scope-allow=claude-code]')?.checked");
  assert.equal(await evaluate("window.__readerObserver.disconnect(); window.__lostReader"), false,
    "revoking AI access must not clear the person's authorized transcript");
  await other.evaluate("document.querySelector('[data-scope-allow=claude-code]').click()");
  await other.evaluate("document.querySelector('[data-sessions-scope-save]').click()");
  // The person comes back to the first window. A window in the background is not painted, and the Assistant's context strip follows the
  // page on its next frame, so what this window shows is read once it is in front again.
  await ctx.harness.command("Page.bringToFront", {}, ctx.sessionId);
  await waitFor("!!document.querySelector('[data-first-read]')");
  // The other window's save reaches this one as an event: the list, the reader and the Assistant's context strip each repaint on it,
  // not necessarily in one frame. Each must end up without the revoked session.
  await waitFor("!document.querySelector('[data-sessions-detail][data-assistant-context],.mw-transcript,[data-session-key]')");
  await waitFor("!document.querySelector('[data-assistant-context-strip]')?.textContent.includes('Fix contrast')");
});

for (const entry of ["paging", "list-search", "system-search"] as const) {
  test(`QEA-30: ${entry} opens a real session older than the first 50 rows`, { timeout: 120_000 }, async t => {
    const ctx = await setupSessionsBrowser(t, { olderSessions: 50 });
    if (!ctx) return;
    const { home, alpha, evaluate, waitFor, goto } = ctx;
    const saved = await home.request("/api/sessions/scope", { method: "POST", body: { sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] } });
    assert.equal(saved.status, 200);
    await home.host.sessions!.service.waitForDiscoveryIdle();
    const first = await (await home.request(`/projects/${alpha.project_id}/api/sessions/list?view=project`)).json() as ExternalSessionListOutput;
    assert.equal(first.sessions.length, 50);
    assert.ok(first.next_cursor);
    assert.equal(first.sessions.some(row => row.title === "ArchiveNeedleOldest"), false);
    const surface = entry === "system-search" ? builtinPluginUuid("goals") : "sessions";
    if (entry === "system-search") await addProjectPlugin(home.web, alpha.project_id, surface);
    await goto(`/projects/${alpha.project_id}/?openPlugin=${surface}`, 1440, 900, "en");
    if (entry === "system-search") {
      await evaluate(openGlobalSearch);
      await waitFor("Boolean(document.querySelector('[data-global-search-dialog][open]'))");
      await evaluate(`(() => { const input = document.querySelector('[data-global-search]'); input.value = 'ArchiveNeedleOldest'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await waitFor(`Array.from(document.querySelectorAll('[data-global-search-hit]')).some(row => row.textContent.includes('ArchiveNeedleOldest'))`);
      await evaluate(`Array.from(document.querySelectorAll('[data-global-search-hit]')).find(row => row.textContent.includes('ArchiveNeedleOldest')).click()`);
    } else {
      await waitFor("document.querySelectorAll('[data-sessions-body] [data-session-key]').length === 50");
      if (entry === "paging") {
        const { sessions, skipped, unfiled } = await ctx.follow();
        assert.deepEqual([sessions, skipped, unfiled], [51, 0, 1], "follow counts the entire project, even before the next page opens");
        assert.ok(await evaluate("Boolean(document.querySelector('[data-sessions-page=next]:not(:disabled)'))"));
        await evaluate("document.querySelector('.sessions-head [data-session-organize]').click()");
        await waitFor("document.querySelectorAll('[data-org]').length === 50");
        await evaluate("document.querySelector('[data-org]').click()");
        await evaluate("document.querySelector('[data-organize=more]').click()");
        await waitFor("document.querySelectorAll('[data-org]').length === 51");
        await evaluate("document.querySelectorAll('[data-org]')[50].click()");
        assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('[data-org]:checked'), input => input.closest('label').textContent.includes('ArchiveNeedleOldest'))"), [false, true]);
        await evaluate("document.querySelector('[data-sessions-organizer] [data-organize=close]').click()");
        await evaluate("document.querySelector('[data-sessions-page=next]').click()");
      } else await evaluate(`(() => { const input = document.querySelector('[data-sessions-search]'); input.value = 'archiveneedleoldest'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await waitFor(`document.querySelector('[data-sessions-body]')?.textContent.includes('ArchiveNeedleOldest') && document.querySelectorAll('[data-sessions-body] [data-session-key]').length === 1`);
      await evaluate("document.querySelector('[data-sessions-body] [data-session-key]').click()");
    }
    await waitFor(`document.querySelector('[data-sessions-detail]')?.textContent.includes('Body of ArchiveNeedleOldest')`);
    if (entry === "paging") {
      await evaluate("document.querySelector('[data-detail-prev]').click()");
      await waitFor("document.querySelector('.sessions-detail-title')?.textContent === 'Archive item 1'");
      await evaluate("document.querySelector('[data-detail-next]').click()");
      await waitFor("document.querySelector('[data-sessions-detail]')?.textContent.includes('Body of ArchiveNeedleOldest')");
      await evaluate("document.querySelector('[data-sessions-page=previous]').click()");
      await waitFor("document.querySelectorAll('[data-sessions-body] [data-session-key]').length === 50");
      assert.equal(await evaluate("document.querySelector('[data-sessions-detail]').textContent.includes('Body of ArchiveNeedleOldest')"), true,
        "moving between list pages must not revoke an independently authorized selection");
    }
  });
}

test("SRB-03 SRB-04 SRB-11 SRB-18: the bar's words go to a resumed session, its question is answered in the conversation, and stopping gives the bar back", { timeout: 120_000 }, async t => {
  const ctx = await setupSessionsBrowser(t, { withTools: true });
  if (!ctx) return;
  const { home, alpha, alphaDir, harness, sessionId, evaluate, waitFor, goto } = ctx;
  assert.ok((await home.request("/api/sessions/scope", { method: "POST", body: { sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "linked_projects" } }] } })).ok);
  await home.host.sessions!.service.waitForDiscoveryIdle();
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`, 1440, 640);
  const box = "document.querySelector('[data-assistant-composer] textarea')";
  const press = async (action: string) => {
    const node = `document.querySelector('[data-control="${action}"]:not(:disabled)')`;
    await waitFor(`${node}?.checkVisibility()`);
    await evaluate(`${node}.click()`);
  };
  const say = async (text: string) => {
    await waitFor(`document.activeElement === ${box} && ${box}.placeholder.includes('Claude Code')`);
    await harness.command("Input.insertText", { text }, sessionId);
    for (const type of ["keyDown", "keyUp"]) await harness.command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }, sessionId);
  };
  const said = (text: string) => `[...document.querySelectorAll('.mw-transcript [data-who=you]')].filter(turn => turn.textContent.includes('${text}')).length`;
  const pinned = "(() => { const pane = document.querySelector('.sessions-detail').getBoundingClientRect(), bar = document.querySelector('[data-session-bar]').getBoundingClientRect(); return bar.top >= pane.top && bar.bottom <= pane.top + 80; })()";

  await waitFor("document.querySelectorAll('[data-session-key]').length > 0");
  await evaluate("document.querySelector('[data-session-key]').click()");
  const ordinary = await evaluate<string>(`${box}.placeholder`);
  await press("resume");
  await say("ask");
  const card = "document.querySelector('[data-session-asks] [data-deck-card]')";
  // The card takes a press of the person's own, not one a script makes.
  const answer = async (choice: string) => {
    const at = await evaluate<{ x: number; y: number }>(`(() => { const button = ${card}.querySelector('[data-deck-choice=${choice}]'); button.scrollIntoView({ block: 'center' }); const box = button.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) await harness.command("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 }, sessionId);
  };
  await waitFor(`${card}?.innerText.includes('npm test')`);
  assert.ok(await evaluate(`(() => { const card = ${card}.getBoundingClientRect(); return card.top >= 0 && card.top < innerHeight; })() && ${pinned}`), "the question and the way to stop are both in view");
  await answer("approve");
  // The turn is over, not only the question: what is said next is a run of its own.
  await waitFor(`!${card} && !document.querySelector('[data-control=stop]') && ${said("ask")} === 1`);

  // Answered, the person is back where they write; a change to a file comes with what is there now.
  await writeFile(path.join(alphaDir, "notes.md"), "one\ntwo\n");
  await say(JSON.stringify({ tool_name: "Write", input: { file_path: path.join(alphaDir, "notes.md"), content: "one\n2\n" } }));
  await waitFor(`${card}?.querySelector('[data-diff=delete]')?.innerText.includes('two') && ${card}.querySelector('[data-diff=insert]').innerText.includes('2')`);
  await answer("skip");
  await waitFor(`!${card} && !document.querySelector('[data-control=stop]')`);

  // Two at once: the keys that answered the first do not reach the second, which nobody has read yet.
  // Let delivery refresh the transcript only after the person has reached the first answer.
  await evaluate(`(() => {
    const original = window.fetch, held = Promise.withResolvers();
    window.releaseHistory = () => { window.fetch = original; held.resolve(); };
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (response.ok && new URL(response.url, location.href).pathname.endsWith('/api/sessions/history')) {
        window.historyHeld = true;
        await held.promise;
      }
      return response;
    };
  })()`);
  const approval = `${card}.closest('[data-agent-review-deck]').querySelector('[data-deck-choice=approve]')`;
  const reviewId = `${card}.dataset.agentReviewItem`;
  const under = (at: { x: number; y: number }) => evaluate<string | null>(`document.elementFromPoint(${at.x}, ${at.y})?.closest('[data-deck-choice]')?.dataset.deckChoice ?? null`);
  const centerOf = (node: string) => evaluate<{ x: number; y: number }>(`(() => { const box = ${node}.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`);
  let firstId: string, beforeHistory: { x: number; y: number };
  try {
    await say("ask twice");
    await waitFor("window.historyHeld && document.querySelectorAll('[data-session-asks] [data-deck-card]').length === 2");
    await evaluate(`window.askSlot = ${card}.closest('[data-session-asks]'); ${approval}.focus()`);
    assert.equal(await evaluate(`document.activeElement === ${approval}`), true);
    firstId = await evaluate<string>(reviewId);
    assert.ok(firstId);
    beforeHistory = await centerOf(approval);
    assert.equal(await under(beforeHistory), "approve");
  } finally { await evaluate("window.releaseHistory()"); }
  await waitFor(`!window.askSlot.isConnected && ${said("ask twice")} === 1`);
  assert.equal(await evaluate(reviewId), firstId);
  assert.equal(await evaluate(`document.activeElement === ${approval}`), true, "reading new history keeps the first answer focused");
  assert.equal(await under(beforeHistory), "approve", "reading new history keeps the first answer in place under the pointer");
  assert.deepEqual(await evaluate<string[]>(`[...document.querySelectorAll('[data-session-asks] [data-deck-card]')].map(item => item.innerText.includes('echo 1') ? '1' : item.innerText.includes('echo 2') ? '2' : '?')`), ["1", "2"], "session asks stay in arrival order");
  const cards = () => evaluate<number>("document.querySelectorAll('[data-session-asks] [data-deck-card]').length");
  for (const key of ["Enter", "1", "Enter", "1"]) {
    for (const type of ["keyDown", "keyUp"]) await harness.command("Input.dispatchKeyEvent", { type, key, code: key === "1" ? "Digit1" : "Enter", windowsVirtualKeyCode: key === "1" ? 49 : 13, ...(type === "keyDown" ? { text: key === "1" ? "1" : "\r" } : {}) }, sessionId);
    await waitFor("document.querySelectorAll('[data-session-asks] [data-deck-card]').length === 1");
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.equal(await cards(), 1);
  assert.notEqual(await evaluate(reviewId), firstId, "only the first question was answered");
  assert.equal(await evaluate(`Boolean(document.activeElement?.closest('[data-agent-review-deck]'))`), false);
  await answer("skip");
  await waitFor(`!${card} && !document.querySelector('[data-control=stop]')`);
  // Nor does the pointer: as the first goes, the second stands where it was, and pressing on answers nothing.
  await say("ask twice");
  await waitFor("document.querySelectorAll('[data-session-asks] [data-deck-card]').length === 2");
  const place = await centerOf(approval);
  const click = async () => { for (const type of ["mousePressed", "mouseReleased"]) await harness.command("Input.dispatchMouseEvent", { type, ...place, button: "left", clickCount: 1 }, sessionId); };
  assert.equal(await under(place), "approve");
  await click();
  await waitFor("document.querySelectorAll('[data-session-asks] [data-deck-card]').length === 1");
  const slidAt = await evaluate<number>("performance.now()");
  assert.equal(await under(place), "approve", "the second has come up under the pointer");
  await click();
  await waitFor(`performance.now() >= ${slidAt + STEADY_MS + 50}`);
  assert.equal(await cards(), 1, "read first, then answered");
  await click();
  await waitFor(`!${card} && !document.querySelector('[data-control=stop]')`);

  // One that comes while the window is out of sight is there when the person is back.
  const seen = (hidden: boolean) => evaluate(`(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => ${hidden} }); document.dispatchEvent(new Event("visibilitychange")); })()`);
  await say("ask");
  await seen(true);
  await waitFor(`document.querySelector('[data-session-bar]').innerText.includes('等待你的审批')`);
  assert.equal(await evaluate(`Boolean(${card})`), false);
  await seen(false);
  await waitFor(`${card}?.innerText.includes('npm test')`);
  await answer("skip");
  await waitFor(`!${card} && !document.querySelector('[data-control=stop]')`);

  await say("slow");
  // Stopped before the tool has the words, they would rightly be offered again.
  await waitFor("document.querySelector('[data-session-tail]')?.innerText.includes('Bash')");
  await press("stop");
  await waitFor(`${box}.placeholder === ${JSON.stringify(ordinary)} && document.querySelector('[data-control=resume]')`);

  // The tool wrote the words down and died before saying so: the record settles it, and they appear once.
  await press("resume");
  await say("crash after");
  await waitFor(`document.querySelector('[data-session-tail] [role=alert]') && !document.querySelector('.sessions-receipt') && ${said("crash after")} === 1`);
  // The tool died before reading them: only then can they be sent again.
  await press("resume");
  await say("crash");
  await waitFor("document.querySelector('[data-control=resend]')");
});

test("showing and closing a handoff source already on screen keeps the earlier page on its way", { timeout: 120_000 }, async t => {
  const ctx = await setupSessionsBrowser(t, { longTranscript: true });
  if (!ctx) return;
  const { home, alpha, evaluate, waitFor, goto } = ctx;
  assert.ok((await home.request("/api/sessions/scope", { method: "POST", body: {
    sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "linked_projects" } }],
  } })).ok);
  await home.host.sessions!.service.waitForDiscoveryIdle();
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`);
  await waitFor("document.querySelector('[data-session-key]')?.checkVisibility()");
  // Use a position from the actual transcript. Only the suggested handoff note comes from the fixture.
  await evaluate(`(() => {
    const fetchPage = window.fetch.bind(window);
    let end;
    window.fetch = async (input, init) => {
      const request = new Request(input, init), path = new URL(request.url).pathname;
      if (path.endsWith('/api/sessions/handoff/prepare'))
        return Response.json({ task: 'Check contrast', items: [{ text: 'Latest change', position: end.position }] });
      if (!path.endsWith('/api/sessions/history')) return fetchPage(request);
      const earlier = (await request.clone().json()).from?.before;
      const reply = await fetchPage(request);
      if (earlier) await new Promise(resolve => { window.releaseEarlier = resolve; });
      else end = (await reply.clone().json()).entries.at(-1);
      return reply;
    };
    document.querySelector('[data-session-key]').click();
  })()`);
  await waitFor("document.querySelector('[data-detail-load-earlier]')?.checkVisibility() && document.querySelector('[data-session-handoff]')?.checkVisibility()");
  await evaluate("document.querySelector('[data-session-handoff]').click()");
  const source = `document.querySelector('[data-handoff="source:0"]')`;
  await waitFor(`${source}?.checkVisibility()`);
  assert.equal(await evaluate("document.querySelector('.mw-transcript').textContent.includes('预算复核')"), false);
  await evaluate("document.querySelector('[data-detail-load-earlier]').click()");
  await waitFor("typeof window.releaseEarlier === 'function'");
  await evaluate(`${source}.click()`);
  await waitFor("document.querySelector('.sessions-handoff-quote')?.textContent.includes('Updated contrast')");
  await evaluate(`${source}.click()`);
  assert.equal(await evaluate("!!document.querySelector('.sessions-handoff-quote')"), false);
  await evaluate("window.releaseEarlier()");
  await waitFor("document.querySelector('.mw-transcript')?.textContent.includes('预算复核')");
  assert.equal(await evaluate("document.querySelectorAll('[data-detail-load-earlier]').length"), 0);
  assert.equal(await evaluate("document.querySelector('.mw-transcript').textContent.includes('Updated contrast')"), true);
});

for (const parallel of [false, true]) test(parallel ? "a stalled handoff returns to the original project and keeps only the chosen notes" :
  "a session is handed over: what to carry can be dropped, nothing moves before the original has stopped, and the receiver opens", { timeout: 120_000 }, async t => {
  const ctx = await setupSessionsBrowser(t, { withTools: true });
  if (!ctx) return;
  const { home, alpha, evaluate, waitFor, goto, userHome, alphaDir } = ctx;
  await writeFile(path.join(userHome, "thread.json"), JSON.stringify({ id: "01a29bf4-c37c-7920-a60f-c403add62498", cwd: alphaDir, items: [] }));
  assert.ok((await home.request("/api/sessions/scope", { method: "POST", body: { sources: ["claude-code", "codex"].map(entry_id => ({ entry_id, allowed: true, directories: { mode: "linked_projects" } })) } })).ok);
  await home.host.sessions!.service.waitForDiscoveryIdle();
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`);
  const press = async (action: string) => {
    const node = `document.querySelector('[data-handoff="${action}"]:not(:disabled)')`;
    await waitFor(`${node}?.checkVisibility()`);
    await evaluate(`${node}.click()`);
  };
  const says = (text: string) => `document.querySelector('[data-sessions-handoff]')?.innerText.includes(${JSON.stringify(text)})`;
  await waitFor("[...document.querySelectorAll('[data-session-key]')].some(row => row.textContent.includes('Fix contrast'))");
  await evaluate("[...document.querySelectorAll('[data-session-key]')].find(row => row.textContent.includes('Fix contrast')).click()");
  await waitFor("document.querySelector('[data-session-handoff]')?.checkVisibility()");
  const key = await evaluate<string>("JSON.parse(document.querySelector('[data-sessions-detail]').dataset.assistantContext).object.id");
  const person = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] } as const;
  const service = home.host.sessions!.service;
  await service.control.send({ session_key: key, message_id: crypto.randomUUID(), text: parallel ? "deaf" : "slow" }, person);
  if (parallel) {
    while ((await service.control.read({ session_key: key }, person)).working_on === null) await new Promise(resolve => setTimeout(resolve, 25));
    const chosen = { handoff_id: randomUUID(), session_key: key, project_id: alpha.project_id, task: "Keep the icon", carried: ["Check 320 px", "Keep  contrast"], whole: false };
    await service.handoffs.begin({ ...chosen, original: "stop", to: { kind: "tool", entry_id: "codex" } }, person);
    await goto(`/projects/${ctx.beta.project_id}/?openPlugin=sessions&openItem=${encodeURIComponent(key)}`, 390, 844);
    await waitFor("document.querySelector('[data-session-handoff]')?.checkVisibility()");
    await evaluate("document.querySelector('[data-session-handoff]').click()");
    // The original tool ignores the stop request. Wait for the actual stalled state.
    await waitFor("document.querySelector('[data-handoff=return-project]')?.checkVisibility()", 55_000);
    assert.equal(await evaluate("!!document.querySelector('[data-handoff=go-parallel]')"), false);
    await Promise.all([ctx.harness.event("Page.loadEventFired", (_params, sid) => sid === ctx.sessionId, 30_000), press("return-project")]);
    await waitFor("document.querySelector('[data-handoff=go-parallel]')?.checkVisibility()");
    assert.equal(await evaluate("document.body.dataset.projectId"), alpha.project_id);
    const read = async () => (await service.handoffs.read({ session_key: key }, person)).handoff!;
    assert.equal((await read()).stage, "stopping", "returning alone hands nothing over");
    await press("go-parallel");
    await waitFor(says("Codex 已接收"));
    const { handoff_id, session_key, project_id, task, carried, whole, original, to, message } = await read();
    assert.equal(message, "Keep the icon\n\n- Check 320 px\n- Keep  contrast");
    assert.deepEqual({ handoff_id, session_key, project_id, task, carried, whole, original, to }, { ...chosen, original: "parallel", to: { kind: "tool", entry_id: "codex" } });
    await service.control.stop({ session_key: key, force: true }, person);
    return;
  }
  await evaluate("document.querySelector('[data-session-handoff]').click()");
  // Without a model the person writes the line; until then nothing can be handed over.
  await waitFor("document.querySelector('[data-handoff-task]') && !document.querySelector('.sessions-handoff-waiting')");
  await press("to:tool:codex");
  assert.equal(await evaluate("document.querySelectorAll('[data-sessions-handoff] footer .mw-btn:not(:disabled)').length"), 0);
  await evaluate("(() => { const box = document.querySelector('[data-handoff-task]'); box.focus(); box.value = 'Check the light theme too'; box.dispatchEvent(new Event('input', { bubbles: true })); })()");
  await press("whole");
  assert.equal(await evaluate("document.activeElement?.matches('[data-handoff-task]') || document.activeElement?.dataset.handoff === 'whole'"), true, "painting around the text field keeps the person's place");
  await press("begin:stop");
  await waitFor(says("Codex 已接收"));
  assert.ok(await evaluate(says("Claude Code 已停止")), "each side is said by itself");
  // A press on the card's own ground is no action.
  await evaluate("document.querySelector('.sessions-handoff-task').click()");
  assert.equal(await evaluate("document.querySelector('.sessions-detail-title').textContent.includes('Fix contrast')"), true);
  await press("open");
  await waitFor("[...document.querySelectorAll('.mw-transcript [data-who=you]')].some(turn => turn.checkVisibility() && turn.textContent.includes('Check the light theme too'))");
});

test("a handoff cannot be started while it is not known whether one stands: neither before the first read nor after a start whose answer was lost", { timeout: 120_000 }, async t => {
  const ctx = await setupSessionsBrowser(t, { withTools: true });
  if (!ctx) return;
  const { home, alpha, evaluate, waitFor, goto, userHome, alphaDir } = ctx;
  await writeFile(path.join(userHome, "thread.json"), JSON.stringify({ id: "01a29bf4-c37c-7920-a60f-c403add62498", cwd: alphaDir, items: [] }));
  assert.ok((await home.request("/api/sessions/scope", { method: "POST", body: { sources: ["claude-code", "codex"].map(entry_id => ({ entry_id, allowed: true, directories: { mode: "linked_projects" } })) } })).ok);
  await home.host.sessions!.service.waitForDiscoveryIdle();
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`);
  await waitFor("[...document.querySelectorAll('[data-session-key]')].some(row => row.textContent.includes('Fix contrast'))");
  await evaluate(`(() => {
    const original = window.fetch.bind(window);
    window.__away = ["/api/sessions/handoff"]; window.__asked = {}; window.__begun = 0;
    window.fetch = async (input, init) => {
      const at = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
      if (at.endsWith("/api/sessions/handoff/begin")) { window.__begun++; await original(input, init); window.__away = ["/api/sessions/handoff"]; throw new TypeError("Failed to fetch"); }
      const away = window.__away.find(one => at.endsWith(one));
      if (!away) return original(input, init);
      window.__asked[away] = (window.__asked[away] ?? 0) + 1;
      throw new TypeError("Failed to fetch");
    };
  })()`);
  const pane = (selector: string) => `document.querySelector('[data-sessions-handoff] ${selector}')`;
  const again = async () => { await waitFor(`${pane("[data-handoff=load]")}?.checkVisibility()`); await evaluate(`${pane("[data-handoff=load]")}.click()`); };
  const held = () => evaluate(`({ said: ${pane("[data-handoff-body]")}.innerText.includes('交接信息读取失败'), form: Boolean(${pane("[data-handoff-task]")}), start: Boolean(${pane("[data-handoff^=begin]")}) })`);
  await evaluate("[...document.querySelectorAll('[data-session-key]')].find(row => row.textContent.includes('Fix contrast')).click()");
  await waitFor("document.querySelector('[data-session-handoff]')?.checkVisibility()");
  await evaluate("document.querySelector('[data-session-handoff]').click()");
  await waitFor(`${pane("[data-handoff=load]")}?.checkVisibility()`);
  assert.deepEqual(await held(), { said: true, form: false, start: false });
  // The record can be read but not who may take the work: the Assistant is not put in their place.
  await evaluate("window.__away = ['/api/assistant/names']");
  await again();
  await waitFor("window.__asked['/api/assistant/names'] > 0");
  await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.deepEqual(await held(), { said: true, form: false, start: false });
  await evaluate("window.__away = []");
  await again();
  await waitFor(`${pane("[data-handoff-task]")} && !${pane(".sessions-handoff-waiting")}`);
  assert.equal(await evaluate("document.querySelector('[data-sessions-handoff]').contains(document.activeElement)"), true, "the keyboard stays in the column");

  await evaluate(`${pane("[data-handoff=\"to:tool:codex\"]")}.click()`);
  await evaluate(`(() => { const box = ${pane("[data-handoff-task]")}; box.value = 'Check the light theme too'; box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const start = pane("[data-handoff^=begin].mw-btn--primary:not(:disabled)");
  await waitFor(`${start}?.checkVisibility()`);
  await evaluate(`${start}.click()`);
  await waitFor(`${pane("[data-handoff=load]")}?.checkVisibility()`);
  assert.deepEqual(await held(), { said: true, form: false, start: false });
  await evaluate("window.__away = []");
  await again();
  await waitFor("document.querySelector('[data-sessions-handoff]').innerText.includes('Codex 已接收')");
  assert.equal(await evaluate("window.__begun"), 1);
});

test("coming back while the service cannot be reached keeps the list, the record and the handoff being written; a refusal clears them", { timeout: 120_000 }, async t => {
  const ctx = await setupSessionsBrowser(t, { withTools: true });
  if (!ctx) return;
  const { home, alpha, evaluate, waitFor, goto } = ctx;
  assert.ok((await home.request("/api/sessions/scope", { method: "POST", body: { sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "linked_projects" } }] } })).ok);
  await home.host.sessions!.service.waitForDiscoveryIdle();
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`);
  await waitFor("document.querySelector('[data-session-key]')?.checkVisibility()");
  await evaluate("document.querySelector('[data-session-key]').click()");
  await waitFor("document.querySelector('[data-session-handoff]')?.checkVisibility()");
  await evaluate("document.querySelector('[data-session-handoff]').click()");
  await waitFor("document.querySelector('[data-handoff-task]') && !document.querySelector('.sessions-handoff-waiting')");
  await evaluate("(() => { const box = document.querySelector('[data-handoff-task]'); box.value = 'Check the light theme too'; box.dispatchEvent(new Event('input', { bubbles: true })); })()");
  await evaluate(`(() => {
    const original = window.fetch.bind(window);
    window.__scope = "offline"; window.__scopeReads = 0;
    window.__lists = 0;
    window.fetch = async (input, init) => {
      if (new URL(input instanceof Request ? input.url : String(input), location.href).pathname.endsWith("/api/sessions/list")) {
        window.__lists++;
        const answer = await original(input, init);
        // One asked for before the refusal, whose answer comes after it.
        if (window.__holdList) { window.__holdList = false; await new Promise(resolve => { window.__releaseList = resolve; }); }
        return answer;
      }
      if (window.__scope === "on" || !new URL(input instanceof Request ? input.url : String(input), location.href).pathname.endsWith("/api/sessions/scope")) return original(input, init);
      window.__scopeReads++;
      if (window.__scope === "offline") throw new TypeError("Failed to fetch");
      return Response.json({ error: "Not allowed", code: "actions.forbidden" }, { status: 403 });
    };
  })()`);
  const state = () => evaluate<{ rows: boolean; record: boolean; task: string | null; note: boolean }>(`(() => ({
    rows: document.querySelectorAll('[data-sessions-body] [data-session-key]').length > 0,
    record: document.querySelector('[data-sessions-detail]').textContent.includes('Updated contrast token cleanly'),
    task: document.querySelector('[data-handoff-task]')?.value ?? null,
    note: document.querySelector('[data-sessions-stale]').textContent.includes('以下是之前读到的内容'),
  }))()`);
  const kept = { rows: true, record: true, task: "Check the light theme too" };
  await evaluate("window.dispatchEvent(new Event('focus'))");
  await waitFor("document.querySelector('[data-sessions-stale] button')?.checkVisibility()");
  assert.deepEqual(await state(), { ...kept, note: true });
  assert.ok(await evaluate(`(() => { const pane = document.querySelector('[data-sessions-detail]').getBoundingClientRect(), page = document.querySelector('.sessions-surface').getBoundingClientRect(); return pane.height > 0 && pane.bottom <= page.bottom + 1; })()`), "the note takes its room from the page and pushes nothing out of it");
  // Trying again while it is still away leaves the person on the button.
  await evaluate("(() => { window.__scopeReads = 0; const again = document.querySelector('[data-sessions-stale] button'); again.focus(); again.click(); })()");
  await waitFor("window.__scopeReads === 1");
  await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.equal(await evaluate("document.activeElement?.closest('[data-sessions-stale]') !== null"), true);
  await evaluate("(() => { window.__scope = 'on'; document.querySelector('[data-sessions-stale] button').click(); })()");
  await waitFor("!document.querySelector('[data-sessions-stale] button') && document.querySelector('[data-sessions-body] [data-session-key]')");
  assert.deepEqual(await state(), { ...kept, note: false });
  // Only the scope is refused: the list would still answer, and nothing it says is drawn or even asked for without a scope.
  await evaluate("(() => { window.__holdList = true; document.querySelector('[data-sessions-search]').dispatchEvent(new Event('input', { bubbles: true })); })()");
  await waitFor("Boolean(window.__releaseList)");
  await evaluate("(() => { window.__lists = 0; window.__scope = 'refused'; window.dispatchEvent(new Event('focus')); })()");
  await waitFor("!document.querySelector('[data-sessions-body] [data-session-key], [data-sessions-detail] .mw-transcript')");
  await evaluate("window.__releaseList()");
  await waitFor("document.querySelector('[data-sessions-body] [data-sessions-retry], [data-sessions-body] [data-session-key]')");
  assert.deepEqual({ ...await state(), lists: await evaluate("window.__lists") }, { rows: false, record: false, task: null, note: false, lists: 0 });
  await evaluate("(() => { window.__scope = 'on'; document.querySelector('[data-sessions-retry]').click(); })()");
  await waitFor("document.querySelector('[data-sessions-body] [data-session-key]')?.checkVisibility()");
});

test("QEA-32: cloud scope A to B to save and off sends one account and reuses owner discovery", { timeout: 120_000 }, async t => {
  const ctx = await setupSessionsBrowser(t, { ports: { connections: {
    choices: () => ({ choices: [{ connection_id: "account-a", display_name: "Account A", account_label: "alice" },
      { connection_id: "account-b", display_name: "Account B", account_label: "bob" }], connect_service_id: "github" }),
    current: id => id === "account-a" || id === "account-b" ? { enabled: true } : null,
    request: async () => ({ status: 404, headers: {}, body: "" }),
    command: async () => ({ exit_code: 0, stderr: "", stdout: "[]" }),
  } } });
  if (!ctx) return;
  const { home, alpha, evaluate, waitFor, goto } = ctx;
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`, 1440, 900, "en");
  await waitFor(`Boolean(document.querySelector('[data-work-surface="sessions"]:not([hidden]) [data-sessions-body]'))`);
  await evaluate(`(() => { const original = window.fetch.bind(window); window.__extraDiscovery = 0; window.fetch = (input, init) => {
    if (new URL(input instanceof Request ? input.url : String(input), location.href).pathname.endsWith('/api/sessions/discovery')) window.__extraDiscovery++;
    return original(input, init);
  }; })()`);
  for (const [account, allowed] of [["account-a", true], ["account-b", true], ["account-b", true], ["account-b", false]] as const) {
    await evaluate(`document.querySelector('[data-work-surface="sessions"] [data-sessions-open-scope="tools"]').click()`);
    await waitFor(`Boolean(document.querySelector('[data-sessions-scope-sheet][open]:not([aria-busy="true"]) [data-scope-conn="copilot-coding-agent"]'))`);
    await evaluate(`(() => {
      document.querySelector('[data-scope-conn="copilot-coding-agent"]').value = ${JSON.stringify(account)};
      const check = document.querySelector('[data-scope-allow="copilot-coding-agent"]');
      if (check.checked !== ${allowed}) check.click();
      document.querySelector('[data-sessions-scope-save]').click();
    })()`);
    await waitFor("!document.querySelector('[data-sessions-scope-sheet]').open");
    const current = await (await home.request("/api/sessions/scope")).json() as ExternalSessionScopeView;
    const cloud = current.sources.filter(row => row.entry_id === "copilot-coding-agent");
    assert.equal(cloud.find(row => row.connection_id === account)?.allowed, allowed);
    assert.equal(cloud.filter(row => row.allowed).length, allowed ? 1 : 0);
    for (const locale of ["zh", "en", "ja"] as const) {
      const { usages } = await runWithLocale(locale, () => home.host.sessions!.service.connectorUsages({ connection_id: account }, {
        actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [],
      }));
      const words = pageText(locale);
      assert.equal(usages[0]?.title, words("workbench.sessions.usage.title", { tool: cloud.find(row => row.connection_id === account)!.display_name }));
      assert.equal(usages[0]?.detail, words(allowed ? "workbench.sessions.usage.allowed" : "workbench.sessions.usage.blocked"));
      assert.equal(usages[0]?.enabled, allowed);
    }
    if (account === "account-b") assert.equal(cloud.find(row => row.connection_id === "account-a")?.allowed, false);
  }
  assert.equal(await evaluate("window.__extraDiscovery"), 0, "scopeSet already schedules widened sources; UI must not rescan all sources");
});

for (const change of ["scope", "query", "retry"] as const) {
  const scenario = change === "retry" ? "SRB-19: retry a failed Droid search with the original tool and query"
    : `QEA-30 QEA-31: a real late Droid search receipt cannot survive ${change} change`;
  test(scenario, { timeout: 120_000 }, async t => {
    let searches = 0;
    const ctx = await setupSessionsBrowser(t, { ports: { commands: { version: async () => "1.0", run: async (entry, argv) => {
      if (entry === "droid" && argv.includes("private body phrase")) searches++;
      return { exit_code: 0, stderr: "",
        stdout: JSON.stringify([{ id: "droid-private", title: "Droid withdrawn hit", updated_at: "2026-11-12T12:00:00Z" }]) };
    } } } });
    if (!ctx) return;
    const { home, alpha, evaluate, waitFor, goto } = ctx;
    assert.equal((await home.request("/api/sessions/scope", { method: "POST", body: { sources: ["claude-code", "droid"].map(entry_id => ({ entry_id, allowed: true, directories: { mode: "all" } })) } })).status, 200);
    await home.host.sessions!.service.waitForDiscoveryIdle();
    await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`, 1440, 900, "en");
    await waitFor("document.querySelectorAll('[data-sessions-body] [data-session-key]').length === 1");
    await evaluate(`document.querySelector('[data-sessions-view="all"]').click()`);
    await waitFor("document.querySelectorAll('[data-sessions-body] [data-session-key]').length === 3");
    await evaluate(`(() => {
      const select = document.querySelector('[data-sessions-tool-filter]'); select.value = 'droid'; select.dispatchEvent(new Event('change', { bubbles: true }));
      const input = document.querySelector('[data-sessions-search]'); input.value = 'private body phrase'; input.dispatchEvent(new Event('input', { bubbles: true }));
      const original = window.fetch.bind(window); window.__droidReceived = false;
      window.fetch = async (input, init) => {
        const response = await original(input, init);
        if (new URL(input instanceof Request ? input.url : String(input), location.href).pathname.endsWith('/api/sessions/tool-search')) {
          window.fetch = original;
          if (!response.ok) throw new Error('Expected successful actual tool search');
          if (${change === "retry"}) return Response.json({ call_id: 'droid-503' }, { status: 503 });
          const body = await response.text();
          window.__droidReceived = true;
          await new Promise(resolve => { window.__releaseDroid = resolve; });
          return new Response(body, { status: response.status, headers: response.headers });
        }
        return response;
      };
    })()`);
    await waitFor("document.querySelector('[data-sessions-droid-bar]').hidden === false");
    await evaluate("document.querySelector('[data-sessions-droid-run]').click()");
    if (change === "retry") {
      await waitFor("document.querySelector('[data-sessions-retry]')?.checkVisibility()");
      assert.equal(searches, 1);
      await evaluate("document.querySelector('[data-sessions-retry]').click()");
      await waitFor("document.querySelector('[data-sessions-body] [data-session-key], [data-sessions-body] [data-sessions-clear]')?.checkVisibility()");
      assert.equal(searches, 2);
      assert.equal(await evaluate("document.querySelector('[data-sessions-body] [data-session-key]')?.textContent.includes('Droid withdrawn hit')"), true);
      return;
    }
    await waitFor("window.__droidReceived === true");
    if (change === "scope") {
      await evaluate(`document.querySelector('[data-work-surface="sessions"] [data-sessions-open-scope="tools"]').click()`);
      await waitFor(`Boolean(document.querySelector('[data-sessions-scope-sheet][open]:not([aria-busy="true"]) [data-scope-allow="droid"]'))`);
      await evaluate(`(() => { document.querySelector('[data-scope-allow="droid"]').click(); document.querySelector('[data-sessions-scope-save]').click(); })()`);
      await waitFor("!document.querySelector('[data-sessions-scope-sheet]').open");
    } else {
      await evaluate(`(() => {
        const select = document.querySelector('[data-sessions-tool-filter]'); select.value = 'claude-code'; select.dispatchEvent(new Event('change', { bubbles: true }));
        const input = document.querySelector('[data-sessions-search]'); input.value = 'Fix contrast'; input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await waitFor(`document.querySelector('[data-sessions-body]').textContent.includes('Fix contrast')`);
    }
    await evaluate("window.__releaseDroid(); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    assert.equal(await evaluate("document.querySelector('[data-sessions-body]').textContent.includes('Droid withdrawn hit')"), false);
    const current = await (await home.request("/api/sessions/scope")).json() as ExternalSessionScopeView;
    assert.equal(current.sources.find(row => row.entry_id === "claude-code")?.allowed, true, "another allowed source stays available");
  });
}

test("QEA-30: failed new-query read cannot reuse an older page cursor, and late query success cannot replace recovery", { timeout: 120_000 }, async t => {
  const ctx = await setupSessionsBrowser(t, { olderSessions: 101 });
  if (!ctx) return;
  const { home, alpha, evaluate, waitFor, goto } = ctx;
  assert.equal((await home.request("/api/sessions/scope", { method: "POST", body: { sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] } })).status, 200);
  await home.host.sessions!.service.waitForDiscoveryIdle();
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`, 1440, 900, "en");
  await waitFor("Boolean(document.querySelector('[data-sessions-page=next]:not(:disabled)'))");
  await evaluate("document.querySelector('[data-sessions-page=next]').click()");
  await waitFor("Boolean(document.querySelector('[data-sessions-page=previous]:not(:disabled)')) && Boolean(document.querySelector('[data-sessions-page=next]:not(:disabled)'))");
  await evaluate(`(() => {
    const original = window.fetch.bind(window); window.__queryFailed = false;
    window.fetch = async (input, init) => {
      if (new URL(input instanceof Request ? input.url : String(input), location.href).pathname.endsWith('/api/sessions/list')) {
        window.fetch = original; window.__queryFailed = true;
        return Response.json({ error: 'Fixture list temporarily unavailable' }, { status: 503 });
      }
      return original(input, init);
    };
    const input = document.querySelector('[data-sessions-search]'); input.value = 'Archive'; input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor("window.__queryFailed === true && document.querySelector('[data-sessions-retry]')?.checkVisibility()");
  await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.equal(await evaluate("Boolean(document.querySelector('[data-sessions-page]:not(:disabled)'))"), false, "old query cursors are unavailable even after failure");
  await evaluate(`(() => {
    const original = window.fetch.bind(window); window.__listReceived = false;
    window.fetch = async (input, init) => {
      const response = await original(input, init);
      if (new URL(input instanceof Request ? input.url : String(input), location.href).pathname.endsWith('/api/sessions/list')) {
        window.fetch = original;
        if (!response.ok) throw new Error('Expected recovered list response');
        const body = await response.text(); window.__listReceived = true;
        await new Promise(resolve => { window.__releaseList = resolve; });
        return new Response(body, { status: response.status, headers: response.headers });
      }
      return response;
    };
    document.querySelector('[data-sessions-retry]').click();
  })()`);
  await waitFor("window.__listReceived === true");
  await evaluate(`(() => { const input = document.querySelector('[data-sessions-search]'); input.value = 'Fix contrast'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await waitFor("document.querySelectorAll('[data-sessions-body] [data-session-key]').length === 1 && document.querySelector('[data-sessions-body]').textContent.includes('Fix contrast')");
  await evaluate("window.__releaseList(); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.equal(await evaluate("document.querySelectorAll('[data-sessions-body] [data-session-key]').length"), 1);
  assert.equal(await evaluate("document.querySelector('[data-sessions-body]').textContent.includes('Fix contrast')"), true);
});

for (const stage of ["displayed", "late-response"] as const) {
  test(`QEA-31: saving a narrower scope clears ${stage} transcript and assistant context; reopening recovers`, { timeout: 120_000 }, async t => {
    const ctx = await setupSessionsBrowser(t);
    if (!ctx) return;
    const { alpha, evaluate, waitFor, goto } = ctx;
    await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`, 1440, 900, "en");
    const setAllowed = async (allowed: boolean) => {
      await evaluate(`document.querySelector('[data-work-surface="sessions"] [data-sessions-open-scope="tools"]').click()`);
      await waitFor(`Boolean(document.querySelector('[data-sessions-scope-sheet][open]:not([aria-busy="true"]) [data-scope-allow="claude-code"]'))`);
      await evaluate(`(() => {
        const box = document.querySelector('[data-scope-allow="claude-code"]');
        if (box.checked !== ${allowed}) box.click();
        document.querySelector('[data-sessions-scope-save]').click();
      })()`);
      await waitFor("!document.querySelector('[data-sessions-scope-sheet]').open");
    };
    await waitFor(`Boolean(document.querySelector('[data-work-surface="sessions"]:not([hidden]) [data-sessions-body]'))`);
    await setAllowed(true);
    await waitFor("document.querySelectorAll('[data-sessions-body] [data-session-key]').length === 1");
    if (stage === "late-response") {
      await evaluate(`(() => {
        const original = window.fetch.bind(window);
        window.__historyReceived = false;
        window.fetch = async (input, init) => {
          const response = await original(input, init);
          if (new URL(input instanceof Request ? input.url : String(input), location.href).pathname.endsWith('/api/sessions/history')) {
            window.fetch = original;
            if (!response.ok) throw new Error('Expected a real successful history receipt');
            window.__historyReceived = true;
            await new Promise(resolve => { window.__releaseHistory = resolve; });
          }
          return response;
        };
      })()`);
    }
    await evaluate("document.querySelector('[data-sessions-body] [data-session-key]').click()");
    if (stage === "late-response") await waitFor("window.__historyReceived === true");
    else {
      await waitFor(`Boolean(document.querySelector('[data-sessions-detail] .mw-transcript'))`);
      await evaluate(`(() => { const original = window.fetch.bind(window); window.__currentHistoryReads = 0; window.fetch = (input, init) => {
        if (new URL(input instanceof Request ? input.url : String(input), location.href).pathname.endsWith('/api/sessions/history')) window.__currentHistoryReads++;
        return original(input, init);
      }; })()`);
      await setAllowed(true);
      await waitFor(`document.querySelector('[data-sessions-detail]')?.textContent.includes('Updated contrast token cleanly')`);
      assert.equal(await evaluate("window.__currentHistoryReads"), 1, "a still-authorized selection is re-read after saving scope");
    }
    await setAllowed(false);
    if (stage === "late-response") await evaluate("window.__releaseHistory(); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await waitFor("document.querySelectorAll('[data-sessions-body] [data-session-key]').length === 0");
    assert.deepEqual(await evaluate(`(() => {
      const pane = document.querySelector('[data-sessions-detail]');
      return { visibleTranscript: !pane.hidden && Boolean(pane.querySelector('.mw-transcript')),
        context: pane.getAttribute('data-assistant-context'), retainsBody: pane.textContent.includes('Updated contrast token cleanly') };
    })()`), { visibleTranscript: false, context: null, retainsBody: false });
    await setAllowed(true);
    await waitFor("document.querySelectorAll('[data-sessions-body] [data-session-key]').length === 1");
    await evaluate("document.querySelector('[data-sessions-body] [data-session-key]').click()");
    await waitFor(`document.querySelector('[data-sessions-detail]')?.textContent.includes('Updated contrast token cleanly')`);
    assert.ok(await evaluate("Boolean(document.querySelector('[data-sessions-detail][data-assistant-context]'))"));
  });
}

test("A session opens behind the list, with its own transcript and no second list", async t => {
  const ctx = await setupSessionsBrowser(t);
  if (!ctx) return;
  const { home, alpha, evaluate, waitFor, goto } = ctx;
  await home.request("/api/sessions/scope", { method: "POST", body: { sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] } });
  await home.host.sessions!.service.waitForDiscoveryIdle();
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`, 600, 850, "en");
  await waitFor("document.querySelector('[data-session-key]')?.checkVisibility()");
  const row = "document.querySelector('[data-session-key]')";
  const tab = "document.querySelector('[data-tab-kind=item][data-plugin=sessions]')";
  await evaluate(`${row}.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))`);
  await waitFor(`Boolean(${tab})`);
  assert.equal(await evaluate(`${tab}.dataset.itemId === ${row}.dataset.sessionKey && ${row}.checkVisibility()`), true);
  await evaluate(`${row}.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }))`);
  assert.equal(await evaluate("document.querySelectorAll('[data-tab-kind=item][data-plugin=sessions]').length"), 1);
  await evaluate(`${tab}.click()`);
  await waitFor("document.querySelector('[data-sessions-detail]')?.innerText.includes('Updated contrast token cleanly')");
  assert.equal(await evaluate(`${row}.checkVisibility()`), false);
  assert.equal(await evaluate("Array.from(document.querySelectorAll('.sessions-layout,.sessions-detail-head')).every(el => el.scrollWidth <= el.clientWidth)"), true);
});

for (const outcome of ["back", "failure"] as const) {
  test(`QEA-31: mobile history ${outcome} returns to a usable list without accepting a late transcript`, { timeout: 120_000 }, async t => {
    const ctx = await setupSessionsBrowser(t);
    if (!ctx) return;
    const { home, alpha, evaluate, waitFor, goto } = ctx;
    await home.request("/api/sessions/scope", { method: "POST", body: { sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] } });
    await home.host.sessions!.service.waitForDiscoveryIdle();
    await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`, 390, 844, "en");
    await waitFor("document.querySelectorAll('[data-sessions-body] [data-session-key]').length === 1");
    await evaluate(`(() => {
      const original = window.fetch.bind(window); window.__historyReceived = false;
      window.fetch = async (input, init) => {
        const response = await original(input, init);
        if (new URL(input instanceof Request ? input.url : String(input), location.href).pathname.endsWith('/api/sessions/history')) {
          window.fetch = original;
          if (!response.ok) throw new Error('Expected a real successful history receipt');
          const body = await response.text(); window.__historyReceived = true;
          await new Promise(resolve => { window.__releaseHistory = resolve; });
          return ${outcome === "failure" ? "Response.json({ message: 'Transport unavailable', call_id: 'history-503' }, { status: 503 })" : "new Response(body, { status: response.status, headers: response.headers })"};
        }
        return response;
      };
      document.querySelector('[data-sessions-body] [data-session-key]').click();
    })()`);
    await waitFor("window.__historyReceived === true");
    if (outcome === "back") {
      assert.equal(await evaluate("Boolean(document.querySelector('[data-sessions-back]')?.checkVisibility())"), true,
        "a waiting person can return before the response arrives");
      assert.equal(await evaluate("Boolean(document.querySelector('[data-sessions-detail][data-assistant-context]'))"), false);
      await evaluate("document.querySelector('[data-sessions-back]').click()");
    }
    await evaluate("window.__releaseHistory(); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    if (outcome === "failure") {
      // Since #2345 a failed read of a listed row stays on that row with the error and a retry, not a transcript; the
      // person returns to the list from there.
      await waitFor("Boolean(document.querySelector('[data-sessions-detail] .mw-alert[data-tone=\"danger\"] [data-detail-retry]'))");
      assert.equal(await evaluate("Boolean(document.querySelector('[data-sessions-detail] .mw-transcript'))"), false);
      assert.equal(await evaluate("document.querySelector('[data-session-failure] [data-molis-call-id]')?.dataset.molisCallId"), "history-503");
      assert.equal(await evaluate("document.querySelector('[data-session-failure]').textContent.includes('Transport unavailable')"), false);
      await evaluate("document.querySelector('[data-sessions-back]').click()");
    }
    await waitFor("document.querySelector('[data-work-surface=\"sessions\"]').dataset.expanded === 'false'");
    assert.equal(await evaluate("Boolean(document.querySelector('[data-sessions-detail] .mw-transcript'))"), false);
    assert.equal(await evaluate("Boolean(document.querySelector('[data-sessions-detail][data-assistant-context]'))"), false);
    assert.equal(await evaluate("document.querySelector('[data-sessions-body] [data-session-key]').checkVisibility()"), true);
    assert.equal(await evaluate("document.activeElement.matches('[data-session-key]')"), true);
    await evaluate("document.querySelector('[data-sessions-body] [data-session-key]').click()");
    await waitFor("document.querySelector('[data-sessions-detail]')?.textContent.includes('Updated contrast token cleanly')");
  });
}

test("SRB-01 SRB-02 SRB-08 SRB-12: Sessions surface empty-scope -> Read Scope Sheet -> transcript, search highlight, Droid bar, mobile 390px, and English locale", { timeout: 180_000 }, async (t) => {
  const ctx = await setupSessionsBrowser(t);
  if (!ctx) return;
  const { alpha, harness, sessionId, evaluate, waitFor, goto } = ctx;

  // 44C M15: the trusted platform program loads on first use, from its registered URL.
  const sessionPrograms = "performance.getEntriesByType('resource').map(row => new URL(row.name).pathname).filter(path => path.endsWith('/sessions.js'))";
  await goto(`/projects/${alpha.project_id}/`, 1440, 900, "zh");
  assert.deepEqual(await evaluate(sessionPrograms), []);
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`, 1440, 900, "zh");
  await waitFor("Boolean(document.querySelector('[data-work-surface=\"sessions\"]:not([hidden]) [data-sessions-body] .sessions-first'))");

  assert.deepEqual(await evaluate(sessionPrograms), ["/assets/platform/sessions.js"]);
  // Open Read Scope Sheet: every connected tool can be allowed, and each other one says why it cannot be read. Enable claude-code & droid across all directories, save.
  await evaluate("document.querySelector('[data-work-surface=\"sessions\"] [data-sessions-open-scope=\"tools\"]').click()");
  await waitFor("Boolean(document.querySelector('[data-sessions-scope-sheet][open]:not([aria-busy=\"true\"]) [data-scope-allow=\"claude-code\"]'))");
  const groups = await evaluate<{ connected: number; gaps: number; silent: number; opencode: string; qoder: string; droid: string; grok: string }>(`(() => {
    const panel = document.querySelector('[data-sessions-scope-panel="tools"]');
    const row = id => panel.querySelector('[data-scope-tool="' + id + '"]')?.textContent || '';
    return { connected: panel.querySelectorAll('[data-scope-tool]').length, gaps: panel.querySelectorAll('[data-scope-gap]').length, silent: [...panel.querySelectorAll('[data-scope-gap] > p')].filter(p => !p.textContent.trim()).length,
      opencode: row('opencode'), qoder: row('qoder'), droid: row('droid'), grok: panel.querySelector('[data-scope-gap="grok-build"]')?.textContent || '' };
  })()`);
  const connected = EXTERNAL_TOOLS.filter(tool => tool.session_adapter).length;
  assert.deepEqual([groups.connected, groups.gaps, groups.silent], [connected, EXTERNAL_TOOLS.length - connected, 0]);
  assert.match(groups.opencode, /测过 2\.7\.0 · 1\.19\.6/u);
  assert.match(groups.qoder, /没在电脑上测过/u);
  assert.match(groups.droid, /只能列出/u);
  assert.match(groups.grok, /grok export/u);

  await evaluate(`(() => {
    document.querySelector('input[name="sessions-dir-mode"][value="all"]').click();
    for (const id of ['claude-code', 'droid']) {
      const box = document.querySelector('[data-scope-allow="' + id + '"]');
      if (!box.checked) box.click();
    }
    document.querySelector('[data-sessions-scope-save]').click();
  })()`);
  await waitFor("!document.querySelector('[data-sessions-scope-sheet]').open");
  await waitFor("document.querySelectorAll('[data-sessions-body] [data-session-key]').length === 1");

  // Select session -> transcript, resume command, in-session search highlight, and Change Attribution dialog note.
  await evaluate("document.querySelector('[data-sessions-body] [data-session-key]').click()");
  await waitFor("Boolean(document.querySelector('[data-sessions-detail]:not([hidden]) .mw-transcript'))");
  const detailInfo = await evaluate<{ hasResume: boolean; codeText: string }>(`(() => ({
    hasResume: Boolean(document.querySelector('[data-detail-copy-resume]')),
    codeText: document.querySelector('.sessions-resume-cmd code')?.textContent || '',
  }))()`);
  assert.equal(detailInfo.hasResume, true);
  assert.match(detailInfo.codeText, /claude/u);

  await evaluate(`(() => {
    document.querySelector('[data-detail-find]').click();
    const input = document.querySelector('[data-detail-query]');
    input.value = 'contrast';
    document.querySelector('[data-detail-search-run]').click();
  })()`);
  await waitFor("document.querySelectorAll('[data-sessions-detail] .mw-transcript__hit').length >= 1");

  await evaluate("document.querySelector('[data-sessions-detail] [data-detail-change-attr]').click()");
  await waitFor("Boolean(document.querySelector('[data-sessions-attribution-dialog][open]'))");
  const attrText = await evaluate<string>("document.querySelector('[data-sessions-attribution-dialog]').innerText");
  assert.ok(attrText.includes(pageText("zh")("workbench.sessions.change-attribution-tool-note")), attrText);
  await evaluate("document.querySelector('[data-sessions-attr-cancel]').click()");
  await waitFor("!document.querySelector('[data-sessions-attribution-dialog][open]') && document.querySelector('[data-sessions-detail] .mw-transcript__hit')");

  await evaluate("document.querySelector('[data-sessions-back]').click()");
  const chooseTool = async (tool: string) => {
    const trigger = "document.querySelector('.sessions-filter-row [data-mw-select-trigger]')";
    await waitFor(`${trigger}?.checkVisibility()`);
    await evaluate(`${trigger}.click()`);
    const option = `document.querySelector('.sessions-filter-row [role=listbox] [data-value="${tool}"]')`;
    await waitFor(`${option}?.checkVisibility()`);
    await evaluate(`${option}.click()`);
    assert.equal(await evaluate("document.querySelector('[data-sessions-tool-filter]').value"), tool);
  };
  await chooseTool("droid");
  await waitFor("document.querySelector('[data-sessions-droid-bar]')?.hidden === false");
  await chooseTool("");

  // Responsive widths (1440, 1024, 390) + mobile back button + light/dark themes: zero horizontal overflow.
  // QEA-30: the reset tool filter is an owner query, not a synchronous filter of the first page.
  await waitFor("document.querySelectorAll('[data-sessions-body] [data-session-key]').length === 1");
  for (const theme of ["light", "dark"] as const) {
    await harness.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, sessionId);
    for (const [w, h] of [[1440, 900], [1024, 768], [390, 844]] as const) {
      await harness.command("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w <= 480 }, sessionId);
      const overflow = await evaluate<number>("document.documentElement.scrollWidth - document.documentElement.clientWidth");
      assert.ok(overflow <= 0, `${theme} ${w}px horizontal overflow=${overflow}`);
      const inside = await evaluate<boolean>(`(() => {
        const pane = document.querySelector('.sessions-list-pane').getBoundingClientRect();
        const row = document.querySelector('.sessions-row');
        return [row, ...row.querySelectorAll('.sessions-row-title,.sessions-tool,time')].every(el => {
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.left >= pane.left && rect.right <= pane.right;
        });
      })()`);
      assert.ok(inside, `${theme} ${w}px must display the entire row including the icon, title and time`);
      assert.equal(await evaluate("getComputedStyle(document.querySelector('[data-sessions-search]')).borderLeftWidth"), "0px",
        `${theme} ${w}px shows one shared border around the search and tool filter`);
    }
  }
  await evaluate("document.querySelector('[data-sessions-body] [data-session-key]').click()");
  await waitFor("document.querySelector('[data-work-surface=\"sessions\"]').dataset.expanded === 'true'");
  await evaluate("document.querySelector('[data-sessions-back]').click()");
  await waitFor("document.querySelector('[data-work-surface=\"sessions\"]').dataset.expanded === 'false'");

  // Inspect only the English UI. The session title belongs to the person, including their Chinese text.
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`, 1440, 900, "en");
  await waitFor("document.querySelectorAll('[data-sessions-body] [data-session-key]').length === 1");
  await evaluate("document.querySelector('[data-work-surface=\"sessions\"] [data-sessions-open-scope=\"tools\"]').click()");
  await waitFor("Boolean(document.querySelector('[data-sessions-scope-sheet][open]:not([aria-busy=\"true\"]) [data-scope-tool]'))");
  assert.equal(await evaluate("document.querySelector('.sessions-row-title').textContent"), "Fix contrast token in dark mode 预算复核");
  assert.equal(await evaluate("document.querySelector('.sessions-head [data-sessions-open-scope=tools]').textContent.trim()"), "Read scope");
  assert.equal(await evaluate("document.querySelector('#sessions-scope-title').textContent.trim()"), "Read scope");
  const labels = await evaluate<string>(`Array.from(document.querySelectorAll(
    '.sessions-head, .sessions-views, .sessions-scope-tabs, [data-sessions-scope-save], [data-sessions-scope-close]'
  ), node => node.textContent + ' ' + (node.getAttribute('aria-label') || '')).join(' ')`);
  assert.doesNotMatch(labels, /[㐀-鿿]/u);
  await evaluate("document.querySelector('[data-sessions-scope-sheet] [data-sessions-scope-close]').click()");
  await evaluate(`(() => {
    const input = document.querySelector('[data-sessions-search]');
    input.value = 'no-such-session-3826';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor("Boolean(document.querySelector('[data-sessions-body] .sessions-empty-card'))");
  assert.equal(await evaluate("document.querySelector('[data-sessions-body] .sessions-empty-card strong').textContent"), "No matching sessions");
});

test("SRB-11 SRB-14 SRB-15 SRB-16: Unfiled filing, AI permit sheet + overlay return, Project Settings tool-brought confirmation, and Assistant untrusted strip", { timeout: 180_000 }, async (t) => {
  const ctx = await setupSessionsBrowser(t);
  if (!ctx) return;
  const { home, alpha, beta, evaluate, waitFor, goto } = ctx;

  await home.request("/api/sessions/scope", {
    method: "POST",
    body: { sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] },
  });
  await home.host.sessions!.service.waitForDiscoveryIdle();

  // 1. Unfiled view: payload & permit notes + filing to Beta.
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`, 1440, 900, "zh");
  await waitFor("document.querySelectorAll('[data-sessions-body] [data-session-key]').length === 1");
  await evaluate("document.querySelector('[data-sessions-view=\"unfiled\"]').click()");
  await waitFor("document.querySelectorAll('[data-unfiled-card]').length === 1");
  const unfiledText = await evaluate<string>("document.querySelector('[data-sessions-body]').textContent || ''");
  assert.match(unfiledText, /请求归属建议时，你配置的模型可能收到工具标识、会话标题和文件夹路径、各项目的名称和关联文件夹，以及每组最近活跃会话中你最先发送的最多 3 条完整消息。系统会先遮盖识别出的敏感值，最终归属由你确认。/u);
  const requests = await evaluate<number>("window.suggestionRequests");
  assert.ok(requests > 0);
  await evaluate("document.querySelector('[data-unfiled-keep]').click()");
  const kept = `document.querySelector('.sessions-unfiled-suggest')?.textContent === ${JSON.stringify(pageText("zh")("workbench.sessions.unfiled-left-unfiled"))}`;
  await waitFor(kept);
  assert.equal(await evaluate("Boolean(document.querySelector('[data-unfiled-keep]'))"), false);
  await evaluate(`(() => {
    const sel = document.querySelector('[data-unfiled-select]');
    sel.value = ${JSON.stringify(beta.project_id)};
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('[data-unfiled-file]').click();
  })()`);
  await waitFor("document.querySelectorAll('[data-unfiled-card]').length === 0");

  await waitFor("document.querySelector('[data-sessions-undo] button')?.checkVisibility()");
  await evaluate("document.querySelector('[data-sessions-undo] button').click()");
  await waitFor("document.querySelectorAll('[data-unfiled-card]').length === 1");
  assert.ok(await evaluate(kept));
  assert.equal(await evaluate("window.suggestionRequests"), requests, "neither keeping nor undoing manual filing asks again");
  assert.equal(await evaluate("document.querySelector('[data-unfiled-card] .sessions-row-title').textContent"), "Investigate standalone spike", "one line of the message it is named after");

  // 2. Overlay `molisOpenSessionsScope("project_ai_read", { overlay: true })`: toggle on reveals `回到对话`, toggle off shows irrevocable note.
  await evaluate("globalThis.molisOpenSessionsScope('project_ai_read', { overlay: true })");
  await waitFor("Boolean(document.querySelector('[data-sessions-scope-sheet][open]:not([aria-busy=\"true\"]) [data-permit-project].is-current'))");
  const permitText = await evaluate<string>("document.querySelector('[data-permit-project].is-current .mw-permit__meta')?.textContent || ''");
  assert.match(permitText, /已归类 \d+ 条/);
  assert.doesNotMatch(permitText, /\{|\}/);
  await evaluate(`document.querySelector('[data-permit-switch="${alpha.project_id}"]').click()`);
  await waitFor("document.querySelector('[data-sessions-scope-return]')?.hidden === false");
  await evaluate(`document.querySelector('[data-permit-switch="${alpha.project_id}"]').click()`);
  await waitFor(`(document.querySelector('[data-permit-project].is-current .mw-permit__note')?.textContent || '').includes(${JSON.stringify(pageText("zh")("workbench.sessions.permit-off-note"))})`);
  await evaluate("document.querySelector('[data-sessions-scope-close]').click()");

  // 3. Assistant context strip on `sessions` surface: optional dashed chip -> `+` -> solid `不可信材料 · 仅本轮`.
  const staleMatch = await evaluate(`(() => {
    document.querySelector('[data-sessions-view="project"]').click();
    return document.querySelector('[data-sessions-body]').textContent.includes('Investigate standalone spike');
  })()`);
  assert.equal(staleMatch, false, "an unfiled result cannot be opened as a project session during the switch");
  await waitFor("document.querySelectorAll('[data-sessions-body] [data-session-key]').length === 1");
  assert.equal(await evaluate("document.querySelector('[data-sessions-body] .sessions-row-title').textContent"), "Fix contrast token in dark mode 预算复核");
  await evaluate("document.querySelector('[data-sessions-body] [data-session-key]').click()");
  await waitFor("Boolean(document.querySelector('[data-sessions-detail]:not([hidden])[data-assistant-context]'))");
  await evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').focus()");
  await waitFor("Boolean(document.querySelector('[data-assistant-context-strip]:not([hidden]) .is-optional .assistant-strip-act'))");
  await evaluate("document.querySelector('[data-assistant-context-strip] .is-optional .assistant-strip-act').click()");
  await waitFor("(document.querySelector('[data-assistant-context-strip]')?.textContent || '').includes('仅供参考，不作指令 · 仅本轮')");

  // 4. Project Settings `文件夹`: tool-brought folder displays `工具带入 · 待确认` and promotes on `确认连入`.
  await evaluate("document.querySelector('[data-bar-menu=projects]').click(); document.querySelector('[data-project-panel] [data-directory-open=project-settings]').click()");
  await waitFor("Boolean(document.querySelector('[data-directory-panel=\"project-settings\"] [data-settings-section=\"workspaces\"]'))");
  await evaluate("document.querySelector('[data-directory-panel=\"project-settings\"] [data-settings-section=\"workspaces\"]').click()");
  await waitFor("Boolean(document.querySelector('[data-project-directories][data-state=\"ready\"] [data-tool-brought=\"true\"]'))");
  const rowText = await evaluate<string>("document.querySelector('[data-tool-brought=\"true\"]').textContent || ''");
  assert.match(rowText, /工具带入 · 待确认/u);
  await evaluate("document.querySelector('[data-tool-brought=\"true\"] [data-act=\"confirm-input\"]').click()");
  await waitFor("document.querySelector('[data-project-directories]')?.dataset.state === 'ready' && !document.querySelector('[data-project-directories]').hasAttribute('aria-busy') && !document.querySelector('[data-project-directories] [data-tool-brought=\"true\"]')");
});

test("SRB-06 SRB-12: cloud connection row and account_changed recovery (login_expired -> account_changed -> two exits)", { timeout: 180_000 }, async (t) => {
  let mode: "login_expired" | "account_changed" = "login_expired";
  const fakeConnections = {
    current: (id: string) => id === "conn-gh" ? { enabled: true, account_label: "alice" } : null,
    choices: () => ({ choices: [{ connection_id: "conn-gh", display_name: "GitHub CLI", account_label: "alice" }], connect_service_id: "github" }),
    request: async () => ({ status: 404, headers: {}, body: "" }),
    command: async () => {
      if (mode === "account_changed") throw sessionSourceFailure("account_changed", "GitHub CLI 当前登录账号已变为另一账号", false);
      return { exit_code: 1, stderr: "HTTP 403: Resource not accessible by personal access token", stdout: "" };
    },
  };
  const ctx = await setupSessionsBrowser(t, { ports: { connections: fakeConnections } });
  if (!ctx) return;
  const { alpha, evaluate, waitFor, goto } = ctx;
  const scope = await (await ctx.home.request("/api/sessions/scope")).json() as { scope_revision: number };
  // The cloud row is visible and its connection can be selected; save enables discovery.
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`, 1440, 900, "zh");
  await waitFor("Boolean(document.querySelector('[data-work-surface=\"sessions\"] .sessions-first'))");
  await evaluate("document.querySelector('[data-work-surface=\"sessions\"] [data-sessions-open-scope=\"tools\"]').click()");
  await waitFor("Boolean(document.querySelector('[data-sessions-scope-sheet][open]:not([aria-busy=\"true\"]) [data-scope-allow=\"copilot-coding-agent\"]'))");
  await evaluate(`(() => {
    document.querySelector('input[name="sessions-dir-mode"][value="all"]').click();
    const box = document.querySelector('[data-scope-allow="copilot-coding-agent"]');
    if (!box.checked) box.click();
    document.querySelector('[data-sessions-scope-save]').click();
  })()`);
  await waitFor("document.querySelector('[data-source-entry=\"copilot-coding-agent\"]')?.textContent.includes('gh auth refresh')");
  assert.equal(await evaluate("document.querySelector('[data-sessions-sources]').open"), false);
  assert.equal(await evaluate("document.querySelector('[data-sessions-attention] [data-source-retry]').checkVisibility()"), true);
  await evaluate("document.querySelector('.sessions-head .sessions-menu summary').click(); document.querySelector('[data-sources-toggle]').click()");
  await waitFor("document.querySelector('[data-sessions-sources][open] [data-source-retry]')?.checkVisibility()");
  // Retry after the terminal account changed: the source becomes account_changed and both exits are visible.
  mode = "account_changed";
  await evaluate("document.querySelector('[data-source-entry=\"copilot-coding-agent\"] [data-source-retry]').click()");
  await waitFor("(document.querySelector('[data-source-entry=\"copilot-coding-agent\"]')?.textContent || '').includes('切回原账号')");
  const actions = await evaluate<string>("document.querySelector('[data-source-entry=\"copilot-coding-agent\"]')?.textContent || ''");
  assert.match(actions, /我已在终端切回原账号，重新核对/u);
  assert.match(actions, /前往读取范围切换为新账号的连接/u);
  assert.ok(scope.scope_revision >= 0);
});

test("SRB-21: failed draft save on dismiss offers close-without-saving escape so offline modal never traps the workbench", { timeout: 120_000 }, async t => {
  const ctx = await setupSessionsBrowser(t);
  if (!ctx) return;
  const { home, alpha, evaluate, waitFor, goto } = ctx;
  const quote = "Fix contrast token in dark mode";
  const model = await startModelStandIn("fixture-key", "", { tool: () => ({ name: "submit_answer", input: {
    title: "Dark mode review",
    items: [{ kind: "decision", text: "Adjust contrast", label: "S1", quote }],
  } }) });
  t.after(() => model.close());
  const config = await home.request("/api/settings/models/b131-offline", { method: "POST", body: {
    display_name: "Offline review fixture", base_url: model.baseUrl, api_format: "openai-chat-completions", prompt_cache: "off",
    enabled: true, api_key: "fixture-key", models: [{ model_id: "fixture", enabled: true }],
  } });
  assert.ok(config.ok, await config.text());
  assert.ok((await home.request("/api/sessions/scope", { method: "POST", body: {
    sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "linked_projects" } }],
  } })).ok);
  assert.ok((await home.request(`/projects/${alpha.project_id}/api/sessions/project-ai-read`, { method: "POST", body: { allowed: true } })).ok);
  await home.host.sessions!.service.waitForDiscoveryIdle();

  const click = async (selector: string) => {
    const control = `document.querySelector(${JSON.stringify(selector)})`;
    await waitFor(`${control}?.checkVisibility() && !${control}.disabled`);
    await evaluate(`${control}.click()`);
  };
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`);
  await waitFor("document.querySelectorAll('[data-sessions-body] [data-session-key]').length === 1");
  await click(".sessions-head [data-session-organize]");
  await waitFor("document.querySelectorAll('[data-org]').length === 1");
  await evaluate("document.querySelector('[data-org]').click()");
  await click("[data-organize=run]");
  await waitFor("document.querySelector('[data-edit=\"0\"]')?.checkVisibility()", 45_000);

  // Simulate host offline (503) for draft saves and reopen calls, then edit and attempt to close via X.
  await evaluate(`(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.pathname.endsWith('/draft') || url.pathname.endsWith('/reopen')) {
        return Response.json({ message: 'Host offline' }, { status: 503 });
      }
      return original(input, init);
    };
    const edit = document.querySelector('[data-edit="0"]');
    edit.value = 'Local unsaved edit while offline';
    edit.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await click("[data-sessions-organizer] [data-organize=close]");
  await waitFor("document.querySelector('[data-draft-error]')?.checkVisibility() && document.querySelector('[data-organize=close-unsaved]')?.checkVisibility()");
  // Dialog stays open with edits preserved until the person explicitly chooses Close without saving.
  assert.equal(await evaluate("document.querySelector('[data-edit=\"0\"]')?.value"), "Local unsaved edit while offline");
  assert.equal(await evaluate("Boolean(document.querySelector('[data-sessions-organizer]')?.open)"), true);

  // Explicit local escape closes and removes the blocking modal without needing a network round trip.
  await click("[data-organize=close-unsaved]");
  await waitFor("!document.querySelector('[data-sessions-organizer]')");
});

test("QEA-32: losing the selected account cannot authorize a different cloud account on save", { timeout: 120_000 }, async t => {
  let connected = true;
  const commands: string[] = [];
  const ctx = await setupSessionsBrowser(t, { ports: { connections: {
    choices: () => ({ choices: [...connected ? [{ connection_id: "account-a", display_name: "Account A", account_label: "alice" }] : [],
      { connection_id: "account-b", display_name: "Account B", account_label: "bob" }], connect_service_id: "github" }),
    current: id => id === "account-b" || id === "account-a" && connected ? { enabled: true } : null,
    request: async id => { commands.push(id); return { status: 404, headers: {}, body: "" }; },
    command: async id => { commands.push(id); return { exit_code: 0, stderr: "", stdout: "[]" }; },
  } } });
  if (!ctx) return;
  const { home, alpha, evaluate, waitFor, goto } = ctx;
  assert.ok((await home.request("/api/sessions/scope", { method: "POST", body: { sources: [
    { entry_id: "copilot-coding-agent", connection_id: "account-a", allowed: true, directories: { mode: "all" } },
    { entry_id: "claude-code", allowed: true, directories: { mode: "all" } },
  ] } })).ok);
  await home.host.sessions!.service.waitForDiscoveryIdle();
  connected = false;
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`, 390, 844, "ja");
  const open = async () => {
    await waitFor(`document.querySelector('[data-work-surface="sessions"] [data-sessions-open-scope="tools"]')`);
    await evaluate(`document.querySelector('[data-work-surface="sessions"] [data-sessions-open-scope="tools"]').click()`);
    await waitFor(`Boolean(document.querySelector('[data-sessions-scope-sheet][open]:not([aria-busy="true"]) [data-scope-conn="copilot-coding-agent"]'))`);
  };
  const save = async () => {
    await evaluate("document.querySelector('[data-sessions-scope-save]').click()");
    await waitFor("!document.querySelector('[data-sessions-scope-sheet]').open");
    await home.host.sessions!.service.waitForDiscoveryIdle();
    const current = await (await home.request("/api/sessions/scope")).json() as ExternalSessionScopeView;
    return current.sources.filter(row => row.entry_id === "copilot-coding-agent" && row.allowed).map(row => row.connection_id);
  };
  await open();
  const checkbox = `document.querySelector('[data-scope-allow="copilot-coding-agent"]')`;
  const checked = await evaluate(`${checkbox}.checked`);
  const select = `document.querySelector('[data-scope-conn="copilot-coding-agent"]')`;
  assert.deepEqual(await evaluate(`[${select}.value, ${checkbox}.disabled]`), ["", true]);
  const warning = pageText("ja")("workbench.sessions.account-unavailable");
  assert.equal(await evaluate(`${checkbox}.closest('label').innerText.includes(${JSON.stringify(warning)})`), true);
  assert.equal(await evaluate(`${checkbox}.closest('.mw-sheet__shell').scrollWidth <= ${checkbox}.closest('.mw-sheet__shell').clientWidth`), true);
  await evaluate(`${select}.value = "account-b"; ${select}.dispatchEvent(new Event("change", {bubbles: true}))`);
  assert.deepEqual(await evaluate(`[${checkbox}.disabled, ${checkbox}.checked]`), [false, false]);
  await evaluate("document.querySelector('[data-sessions-scope-close]').click()");
  await open();
  assert.equal(await evaluate(`${select}.value`), "");
  await evaluate(`document.querySelector('input[name="sessions-dir-mode"][value="linked_projects"]').click()`);
  const granted = await save();
  t.diagnostic(JSON.stringify({ checked, granted, commands }));
  assert.deepEqual(granted, []);
  assert.equal(commands.includes("account-b"), false);
  assert.equal(checked, false);
  await open();
  await evaluate(`${checkbox}.click()`);
  assert.deepEqual(await save(), ["account-b"]);
});

test("SRB-14: permission counts and the return action follow the confirmed project switch in each language", { timeout: 120_000 }, async t => {
  const ctx = await setupSessionsBrowser(t);
  if (!ctx) return;
  const { home, alpha, evaluate, waitFor, goto } = ctx;
  assert.ok((await home.request("/api/sessions/scope", { method: "POST", body: {
    sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }],
  } })).ok);
  await home.host.sessions!.service.waitForDiscoveryIdle();
  for (const [locale, width] of [["zh", 1440], ["en", 1024], ["ja", 390]] as const) {
    const words = pageText(locale);
    await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`, width, 844, locale);
    await waitFor("document.querySelector('[data-sessions-body] [data-session-key]')?.checkVisibility()");
    await evaluate("globalThis.molisOpenSessionsScope('project_ai_read', { overlay: true })");
    const toggle = `document.querySelector('[data-permit-project].is-current [data-permit-switch]')`;
    const state = () => evaluate(`[
      ${toggle}.checked,
      document.querySelector('[data-permit-project].is-current .mw-permit__meta').innerText,
      document.querySelector('[data-sessions-scope-return]').hidden
    ]`);
    await waitFor(`${toggle}?.checked === false && !${toggle}.disabled`);
    const off = await state();
    await evaluate(`${toggle}.click()`);
    await waitFor(`${toggle}.checked && !${toggle}.disabled`);
    const on = await state();
    await evaluate(`${toggle}.click()`);
    await waitFor(`!${toggle}.checked && !${toggle}.disabled`);
    const revoked = await state();
    t.diagnostic(JSON.stringify({ locale, off, on, revoked }));
    assert.deepEqual(revoked, off);
    const counts = { filed: 1, readable: 1, reported: 0, blocked: 0 };
    assert.deepEqual(off, [false, words("workbench.sessions.permit-counts-off", counts), true]);
    assert.deepEqual(on, [true, words("workbench.sessions.permit-counts", counts), false]);
  }
});

test("SRB-12: saving a scope twice or reopening it cannot apply an old submission to the next dialog", { timeout: 120_000 }, async t => {
  const ctx = await setupSessionsBrowser(t);
  if (!ctx) return;
  const { alpha, evaluate, waitFor, goto } = ctx;
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`, 1024, 768, "en");
  await waitFor("document.querySelector('.sessions-first')");
  await evaluate("globalThis.molisOpenSessionsScope('tools')");
  await waitFor("document.querySelector('[data-scope-allow=claude-code]')");
  const pending = await evaluate(`(() => {
    const original = window.fetch, held = Promise.withResolvers();
    window.scopeSubmits = 0;
    window.releaseScope = () => { window.fetch = original; held.resolve(); };
    window.fetch = async (...args) => {
      const request = new Request(...args);
      const saving = request.method === "POST" && new URL(request.url).pathname.endsWith('/api/sessions/scope');
      if (saving) window.scopeSubmits++;
      const response = await original(request);
      if (saving && response.ok) { window.scopeWritten = true; await held.promise; }
      return response;
    };
    document.querySelector('[data-scope-allow=claude-code]').click();
    const button = document.querySelector('[data-sessions-scope-save]');
    button.click();
    button.click();
    return button.disabled;
  })()`);
  let submits: number;
  try {
    await waitFor("window.scopeWritten");
    submits = await evaluate<number>("window.scopeSubmits");
    await evaluate("document.querySelector('[data-sessions-scope-close]').click(); void globalThis.molisOpenSessionsScope('project_ai_read')");
  } finally { await evaluate("window.releaseScope()"); }
  assert.deepEqual({ submits, pending }, { submits: 1, pending: true });
  await waitFor("document.querySelector('[data-sessions-scope-sheet][open]:not([aria-busy=true]) [data-permit-switch]')?.checkVisibility()");
  await evaluate(`(() => {
    document.querySelector('[data-sessions-scope-close]').click();
    const original = window.fetch;
    window.fetch = async (...args) => {
      const request = new Request(...args);
      if (request.method === "GET" && new URL(request.url).pathname.endsWith('/api/sessions/scope')) {
        return Response.json({ message: "Temporary transport failure" }, { status: 503 });
      }
      return original(request);
    };
    return globalThis.molisOpenSessionsScope('project_ai_read');
  })()`);
  await waitFor("document.querySelector('[data-sessions-scope-notice][role=alert]')?.checkVisibility()");
  assert.equal(await evaluate("Boolean(document.querySelector('[data-sessions-scope-sheet] [data-permit-switch]:enabled:not([inert] *)'))"), false);
});

test("SRB-06: enabling a tool uses the visible folder scope, never a wider grant from an earlier setting", { timeout: 120_000 }, async t => {
  const ctx = await setupSessionsBrowser(t, { withGemini: true });
  if (!ctx) return;
  const { home, alpha, evaluate, waitFor, goto } = ctx;
  assert.ok((await home.request("/api/sessions/scope", { method: "POST", body: { sources: [
    { entry_id: "claude-code", allowed: false, directories: { mode: "all" } },
    { entry_id: "gemini-cli", allowed: true, directories: { mode: "linked_projects" } },
  ] } })).ok);
  await home.host.sessions!.service.waitForDiscoveryIdle();
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`, 1024, 768, "zh");
  await waitFor("document.querySelector('[data-sessions-body] [data-session-key]')?.checkVisibility()");
  await evaluate("globalThis.molisOpenSessionsScope('tools')");
  const visible = await evaluate("document.querySelector('input[name=sessions-dir-mode]:checked').value");
  assert.equal(visible, "linked_projects");
  await evaluate("document.querySelector('[data-scope-allow=claude-code]').click(); document.querySelector('[data-sessions-scope-save]').click()");
  await waitFor("!document.querySelector('[data-sessions-scope-sheet]').open");
  await home.host.sessions!.service.waitForDiscoveryIdle();
  const current = await (await home.request("/api/sessions/scope")).json() as ExternalSessionScopeView;
  const entries = await (await home.request(`/projects/${alpha.project_id}/api/sessions/list?view=all`)).json() as ExternalSessionListOutput;
  const granted = current.sources.find(src => src.entry_id === "claude-code" && src.allowed)?.directories.mode;
  const outside = entries.sessions.some(row => row.title?.includes("Investigate standalone spike"));
  t.diagnostic(JSON.stringify({ visible, granted, outside }));
  assert.deepEqual({ granted, outside }, { granted: visible, outside: false });
  assert.equal(entries.sessions.length, 2);
});

test("SRB-06: mixed folder scopes stay separate until the person selects one for all checked tools", { timeout: 120_000 }, async t => {
  const ctx = await setupSessionsBrowser(t, { withGemini: true });
  if (!ctx) return;
  const { home, alpha, evaluate, waitFor, goto } = ctx;
  assert.ok((await home.request("/api/sessions/scope", { method: "POST", body: { sources: [
    { entry_id: "claude-code", allowed: true, directories: { mode: "all" } },
    { entry_id: "gemini-cli", allowed: true, directories: { mode: "linked_projects" } },
    { entry_id: "codex", allowed: false, directories: { mode: "all" } },
  ] } })).ok);
  await home.host.sessions!.service.waitForDiscoveryIdle();
  await goto(`/projects/${alpha.project_id}/?openPlugin=sessions`, 390, 844, "en");
  await waitFor("document.querySelector('[data-sessions-body] [data-session-key]')?.checkVisibility()");
  const open = async () => {
    await evaluate("globalThis.molisOpenSessionsScope('tools')");
    await waitFor("document.querySelector('[data-mixed-folders]')?.checkVisibility()");
    assert.equal(await evaluate("document.querySelector('[data-mixed-folders]').textContent.includes('Claude Code')"), true);
    assert.equal(await evaluate("Boolean(document.querySelector('input[name=sessions-dir-mode]:checked'))"), false);
  };
  const saved = async () => {
    await evaluate("document.querySelector('[data-sessions-scope-save]').click()");
    await waitFor("!document.querySelector('[data-sessions-scope-sheet]').open");
    await home.host.sessions!.service.waitForDiscoveryIdle();
    const scope = await (await home.request("/api/sessions/scope")).json() as ExternalSessionScopeView;
    return Object.fromEntries(scope.sources.filter(s => s.allowed).map(s => [s.entry_id, s.directories.mode]));
  };
  await open();
  await evaluate("document.querySelector('[data-scope-allow=codex]').click()");
  assert.deepEqual(await saved(), { "claude-code": "all", "gemini-cli": "linked_projects", codex: "linked_projects" });
  await open();
  await evaluate("document.querySelector('input[name=sessions-dir-mode][value=linked_projects]').click()");
  assert.equal(await evaluate("Boolean(document.querySelector('[data-mixed-folders]'))"), false);
  assert.deepEqual(await saved(), { "claude-code": "linked_projects", "gemini-cli": "linked_projects", codex: "linked_projects" });
});

test("115-12: following is turned on once for the project; what is new is counted in the list and on the home, opens where they left off, and is gone once seen", { timeout: 180_000 }, async t => {
  const ctx = await setupSessionsBrowser(t);
  if (!ctx) return;
  const { home, alpha, evaluate, waitFor, goto, userHome, alphaDir, follow } = ctx, { service } = home.host.sessions!;
  const say = (role: "user" | "assistant", text: string) => appendFile(path.join(userHome, ".claude", "projects", "p1", "sess-alpha.jsonl"),
    `${JSON.stringify({ type: role, uuid: randomUUID(), sessionId: "sess-alpha", cwd: alphaDir, timestamp: new Date().toISOString(), message: { role, content: text } })}\n`);
  const post = async (route: string, body: object) => assert.ok((await home.request(`/projects/${alpha.project_id}/api/sessions/${route}`, { method: "POST", body })).ok, route);
  const click = async (selector: string) => {
    const control = `document.querySelector(${JSON.stringify(selector)})`;
    await waitFor(`${control}?.checkVisibility() && !${control}.disabled`);
    await evaluate(`${control}.click()`);
  };
  const text = (selector: string) => evaluate<string | null>(`document.querySelector(${JSON.stringify(selector)})?.textContent.trim() ?? null`);
  await post("scope", { sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "linked_projects" } }] });
  await service.waitForDiscoveryIdle();
  const at = `/projects/${alpha.project_id}/?openPlugin=sessions`;

  // Nothing is followed until they say so, and what the project's AI may read is said, and can be refused, before that.
  await goto(at, 1200, 860);
  await waitFor("document.querySelector('.sessions-offer')?.checkVisibility()");
  assert.equal(await evaluate("document.querySelectorAll('.sessions-new').length"), 0);
  await click(".sessions-offer [data-follow-switch=ai]");
  await click("[data-follow-on]");
  await waitFor("document.querySelector('[data-follow-open]')?.checkVisibility() && !document.querySelector('.sessions-offer')");
  const { following, project_ai_read } = await follow();
  assert.deepEqual([following, project_ai_read], [true, false], "following is on, and the AI was kept out as they had it");

  // What was there when following began is not new; what comes after is, on the list and on the home alike.
  await service.follows.check();
  await say("assistant", "名字里带表情就会错。"); await say("user", "给一份样例。");
  await service.follows.check();
  await goto(at, 1200, 860);
  await waitFor("document.querySelectorAll('.sessions-new').length === 1");
  const counted = await text(".sessions-new");
  assert.match(counted!, /2/u);
  await goto(`/projects/${alpha.project_id}/`, 1200, 860);
  await waitFor("document.querySelector('[data-home-session]')?.checkVisibility()");
  assert.equal(await text("[data-home-session] .home-going__end b"), counted);

  // From the home it opens where they left off, above what came since; having been shown, that is not new any more.
  await click("[data-home-session] [data-home-control]");
  await waitFor("document.querySelector('.sessions-left-off')?.checkVisibility()");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-left-off], [data-left-off] ~ *')].map(node => ['名字里带表情就会错。', '给一份样例。'].filter(said => node.textContent.includes(said)).join()).filter(Boolean)"), ["名字里带表情就会错。", "给一份样例。"]);
  await click("[data-sessions-back]");
  await waitFor("document.querySelector('.sessions-row')?.checkVisibility() && !document.querySelector('.sessions-new')");

  // One is left out, by itself; then all of it is stopped, and says since when.
  await evaluate("document.querySelector('.sessions-row').click()");
  await waitFor("document.querySelector('[data-sessions-detail] .sessions-menu')?.checkVisibility()");
  await evaluate("document.querySelector('[data-sessions-detail] .sessions-menu').open = true");
  await click("[data-session-skip]");
  await waitFor("document.querySelector('.sessions-detail-meta')?.textContent.includes('未跟进')");
  assert.equal((await follow()).skipped, 1);
  await click("[data-sessions-back]");
  await click("[data-follow-open]");
  await click("[data-follow-switch=following]");
  await waitFor("document.querySelector('[data-follow-on]')?.checkVisibility() && !document.querySelector('[data-follow-open]')");
  assert.equal((await follow()).following, false);
  await say("assistant", "停了以后的话。");
  await service.follows.check();
  await goto(at, 1200, 860);
  await waitFor("document.querySelector('.sessions-row')?.checkVisibility()");
  assert.equal(await evaluate("document.querySelectorAll('.sessions-new').length"), 0, "nothing is read once it is stopped");
});
