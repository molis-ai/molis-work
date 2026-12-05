import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { connectorLocalActions, connectorManagementActions, connectorCliActions, connectorRecordActions, CONNECTOR_RECORDS_READ } from "@molis-ai/molis-work-app-local-host";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { HOST_SEARCH_PATH_ENV } from "@molis-ai/molis-work-service-runtime-host";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { useLocalCli, useLocalVercel } from "./fixtures/connector-local-cli.js";
import { MCP_FIXTURE } from "./fixtures/mcp-notes-server.js";

test("ASC-08 ASC-14 ASC-22: local setup shows the fixed plan, protects input and saves a callable tool at desktop and mobile sizes", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "empty", undefined, null); if (!browser) return;
  const { localHost, homeDirectory, origin, command, sessionId, evaluate, navigate, waitFor, click } = browser; assert.ok(localHost);
  const caller: ActionCallContext = { actor_id: "local-form-person", audience: "agent", principal: { kind: "assistant" }, project_id: null,
    permissions: ["connectors:management:read", "connectors:management:write", "mcp:external", "connections:use"] };
  await writeFile(join(homeDirectory, "local-form.mjs"), "if(process.env.SERVICE_KEY!=='fixture-local-page-secret')process.exit(1);\n" + MCP_FIXTURE);
  const input = { display_name: "本地笔记工具", source: { kind: "executable", executable: realpathSync(process.execPath) },
    args: ["local-form.mjs"], cwd: realpathSync(homeDirectory), environment_names: ["SERVICE_KEY"] };
  const prepared = await localHost.homeActionClient().invoke(caller, connectorLocalActions.prepare, input) as { url: string; authorization_id: string };
  const open = async () => {
    await navigate(() => command("Page.navigate", { url: origin + prepared.url }, sessionId));
    await waitFor("document.querySelector('[data-connector-local]') && document.querySelector('[data-setup-id]')?.dataset.connectorsBound === '1'");
  };
  await open();
  assert.equal(await evaluate("document.querySelector('[data-local-secret]').type"), "password");
  assert.match(await evaluate<string>("document.querySelector('[data-connector-local]').textContent"), /local-form.mjs/);
  assert.match(await evaluate<string>("document.querySelector('.settings-heading').textContent"), /本地 MCP/);
  await navigate(() => command("Page.navigate", { url: "about:blank" }, sessionId)); await open();
  const shots = reviewEvidenceUrl("assistant-service-connections/"); await mkdir(shots, { recursive: true });
  for (const theme of ["light", "dark"]) for (const width of [1440, 1024, 390]) {
    await evaluate(`localStorage.setItem("molis-work:theme", "${theme}"); dispatchEvent(new StorageEvent("storage", { key: "molis-work:theme", newValue: "${theme}" }))`);
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await command("Emulation.setDeviceMetricsOverride", { width, height: 960, deviceScaleFactor: 1, mobile: false }, sessionId);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, `local setup fits ${width}px`);
    await writeFile(new URL(`local-form-${width}${theme === "dark" ? "-dark" : ""}.png`, shots), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  }
  await click("[data-local-secret]"); await command("Input.insertText", { text: "fixture-local-page-secret" }, sessionId);
  await click("[data-connector-local] button[type=submit]");
  await waitFor("!document.querySelector('[data-connector-local]') && /连接已保存/.test(document.querySelector('[data-connector-feedback]')?.textContent || '')", 15_000);
  assert.equal(await evaluate("document.documentElement.outerHTML.includes('fixture-local-page-secret')"), false);
  const result = await localHost.homeActionClient().invoke(caller, connectorManagementActions.authorization, { authorization_id: prepared.authorization_id }) as { status: string; connection_id: string };
  assert.equal(result.status, "connected");
  const output = await localHost.homeActionClient().invoke(caller, { capability_id: `mcp.connector.${result.connection_id}.record_review_note`, version: 1,
    provider_id: `system.connectors#mcp:${result.connection_id}` }, { note: "from the actual protected form" });
  assert.match(JSON.stringify(output), /from the actual protected form/);
});


// D5-04: the person installs the official client; the page says what is missing in their words, checks again on request, and signs in.
test("ASC-07 ASC-14 ASC-19 ASC-22: the CLI page names what this computer is missing, checks again, and resumes the same real PTY login", { timeout: 180_000 }, async t => {
  const browser = await openGoalBrowser(t, "empty", undefined, null); if (!browser) return;
  const { localHost, homeDirectory, origin, command, sessionId, evaluate, navigate, waitFor, click } = browser; assert.ok(localHost);
  const vercel = useLocalVercel(t, homeDirectory), modules = join(homeDirectory, "person-modules"), hold = join(homeDirectory, "hold-pwsh"), broken = join(homeDirectory, "pwsh-broken"); await mkdir(modules);
  // While `hold` exists the client has not answered yet, so the page stays in its checking state long enough to review it. Exit 3 is
  // PowerShell's "no such module"; with `broken` it fails some other way.
  useLocalCli(t, homeDirectory, "pwsh", `while(fs.existsSync(${JSON.stringify(hold)}))await new Promise(resolve=>setTimeout(resolve,20));if(fs.existsSync(${JSON.stringify(broken)}))process.exit(1);if(!fs.existsSync(path.join(${JSON.stringify(modules)},'Microsoft.Graph.Authentication')))process.exit(3);process.stdout.write('2.41.2');`);
  const actions = localHost.homeActionClient();
  const caller: ActionCallContext = { actor_id: "cli-form-person", audience: "agent", principal: { kind: "assistant" }, project_id: null,
    permissions: ["connectors:management:read", "connectors:management:write", CONNECTOR_RECORDS_READ, "connections:use"] };
  const prepare = (input: { service_id: string; display_name: string }) => actions.invoke(caller, connectorCliActions.prepare, input) as Promise<{ url: string; authorization_id: string }>;
  const prepared = await prepare(vercel.input), graph = await prepare({ service_id: "outlook", display_name: "Outlook" });
  const state = () => actions.invoke(caller, connectorManagementActions.authorization, { authorization_id: prepared.authorization_id }) as Promise<{ status: string; connection_id: string }>;
  const open = async (url: string, language = "zh") => {
    await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=${language}&next=${encodeURIComponent(url)}` }, sessionId));
    await waitFor("document.querySelector('[data-setup-id]')?.dataset.connectorsBound === '1'");
  };
  const leave = () => navigate(() => command("Page.navigate", { url: "about:blank" }, sessionId));
  const shown = (cliState: string) => waitFor(`document.querySelector('[data-cli-state]')?.dataset.cliState === ${JSON.stringify(cliState)}`);
  const visible = () => evaluate<string>("[...document.querySelectorAll('[data-cli-state] > *')].filter(node => node.offsetParent !== null).map(node => node.innerText).join(' ')");
  // The check button of the state on screen, and how many are on screen at all.
  const checkOf = (cliState: string) => `[data-cli-when="${cliState}"] [data-cli-detect]`;
  const checksShown = () => evaluate<number>("[...document.querySelectorAll('[data-cli-detect]')].filter(node => node.offsetParent !== null).length");
  const shots = reviewEvidenceUrl("assistant-service-connections/"), save = shouldSaveReviewScreenshots(); if (save) await mkdir(shots, { recursive: true });
  // Each state fits a phone in light and dark, and is captured for review on request.
  const review = async (name: string, language: string) => {
    for (const theme of ["light", "dark"]) for (const width of [1024, 390]) {
      await evaluate(`localStorage.setItem("molis-work:theme", "${theme}"); dispatchEvent(new StorageEvent("storage", { key: "molis-work:theme", newValue: "${theme}" }))`);
      await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
      await command("Emulation.setDeviceMetricsOverride", { width, height: 960, deviceScaleFactor: 1, mobile: false }, sessionId);
      await evaluate("document.querySelector('[data-cli-state]').scrollIntoView({ block: 'center' })");
      assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, `CLI ${name} fits ${width}px`);
      // No box from the state up to the settings page is wider than it shows, and the state sits inside the screen: a one-line command
      // scrolls in its own box, and its copy button stays on screen.
      assert.equal(await evaluate("(() => { const view = document.querySelector('[data-cli-state]'), box = view.getBoundingClientRect(); if (box.left < 0 || box.right > innerWidth) return 'off screen'; for (let node = view; node && !node.matches('.settings-shell'); node = node.parentElement) if (node.scrollWidth > node.clientWidth) return node.className || node.tagName; return ''; })()"), "", `CLI ${name} has no sideways overflow at ${width}px`);
      if (name === "module") assert.equal(await evaluate("(() => { const box = document.querySelector('[data-cli-when=\"missing_module\"] [data-copy-code]').getBoundingClientRect(); return box.width > 0 && box.left >= 0 && box.right <= innerWidth; })()"), true, `the copy button is on screen at ${width}px`);
      if (save) await writeFile(new URL(`cli-${name}-${language}-${width}${theme === "dark" ? "-dark" : ""}.png`, shots), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
    }
  };

  // A computer without the clients: the Host's search path is pinned to a directory that has none.
  process.env[HOST_SEARCH_PATH_ENV] = join(homeDirectory, "empty-path");
  try {
    for (const language of ["zh", "en", "ja"]) {
      await open(prepared.url, language); await shown("missing_program");
      assert.match(await visible(), /vercel/); assert.equal(await evaluate("document.querySelector('[data-cli-login]').disabled"), true);
      assert.equal(await evaluate("!!document.querySelector('[data-cli-when=\"missing_program\"] a[href^=\"https://\"]')"), true, "the official installation page is one click away");
      assert.equal(await checksShown(), 1, "「装好了，再检查」 follows what is missing");
      await review("program", language);
      // A client that runs in PowerShell is called PowerShell, never by its program name.
      await open(graph.url, language); await shown("missing_program"); assert.match(await visible(), /PowerShell/); assert.doesNotMatch(await visible(), /pwsh/);
      assert.match(await evaluate<string>("document.querySelector('[data-protocol] > p').textContent"), /Microsoft|微软/, "PowerShell is Microsoft's, not the service's");
      assert.doesNotMatch(await evaluate<string>("document.querySelector('[data-cli-when=\"missing_program\"] a').textContent"), /pwsh/);
      await review("pwsh", language);
    }
    await open(prepared.url); await click(checkOf("missing_program"));
    await waitFor("document.querySelector('[data-cli-note]')?.hidden === false");
    assert.equal(await evaluate("document.querySelector('[data-protocol-result]').hidden"), true, "what the check found is said under its button, not further down the page");
    assert.equal(await evaluate("document.querySelector('[data-cli-state]').dataset.cliState"), "missing_program", "checking again before installing changes nothing");
    await review("program-recheck", "zh");
  } finally { delete process.env[HOST_SEARCH_PATH_ENV]; }

  for (const language of ["zh", "en", "ja"]) {
    // Showing the page runs nothing: what only the client can tell waits for the person's check.
    const ran = vercel.calls().length;
    await writeFile(hold, ""); await open(graph.url, language); await shown("unchecked");
    assert.equal(vercel.calls().length, ran, "showing the page runs no program");
    assert.equal(await evaluate("document.querySelector('[data-cli-login]').disabled"), true, "nothing to sign in with until the client answers");
    assert.equal(await checksShown(), 1); assert.equal(await evaluate(`document.querySelector(${JSON.stringify(checkOf("unchecked"))}).disabled`), false);
    assert.doesNotMatch(await visible(), /pwsh/);
    await review("unchecked", language);
    await click(checkOf("unchecked"));
    await waitFor("document.querySelector('[data-cli-state]').hasAttribute('data-cli-busy')");
    assert.equal(await evaluate("[...document.querySelectorAll('[data-cli-detect]')].every(button => button.disabled)"), true, "no second check while one runs");
    assert.equal(await evaluate("document.querySelector('[data-cli-checking]').offsetParent !== null"), true);
    await review("checking", language);
    await rm(hold); await shown("missing_module");
    assert.equal(await evaluate("document.querySelector('[data-cli-state]').hasAttribute('data-cli-busy')"), false);
    assert.equal(await evaluate("document.querySelector('[data-cli-module-command]').textContent"), "Install-Module Microsoft.Graph.Authentication -Scope CurrentUser");
    assert.equal(await evaluate("getComputedStyle(document.querySelector('[data-cli-module-command]')).whiteSpace"), "nowrap", "the command stays on one line");
    assert.equal(await checksShown(), 1); assert.equal(await evaluate(`document.querySelector(${JSON.stringify(checkOf("missing_module"))}).disabled`), false);
    await review("module", language);
    // A check that fails without saying the module is missing offers the check again, with no install command.
    await writeFile(broken, ""); await click(checkOf("missing_module")); await shown("check_failed"); await rm(broken);
    assert.equal(await evaluate("document.querySelector('[data-cli-module-command]').offsetParent === null"), true, "no install command for a failed check");
    assert.equal(await checksShown(), 1);
    assert.equal(await evaluate("document.querySelector('[data-protocol-result]').hidden"), true, "the failed check is said once, next to its retry");
    await review("check-failed", language);
  }
  await writeFile(join(modules, "Microsoft.Graph.Authentication"), "installed by the person");
  await click(checkOf("check_failed")); await shown("ready");
  assert.match(await visible(), /PowerShell.*2\.41\.2/s); assert.doesNotMatch(await visible(), /pwsh/);
  // The version stands apart from the sentence, and with none there is no mark left trailing.
  assert.equal(await evaluate("getComputedStyle(document.querySelector('[data-cli-version]'), '::before').content"), '"·"');
  assert.equal(await checksShown(), 0, "no 「check again」 once it is ready"); assert.equal(await evaluate("document.querySelector('[data-cli-login]').disabled"), false);

  for (const language of ["zh", "en", "ja"]) {
    // A plain client on PATH is ready without running it, so the page shows no version and no stray mark.
    const ran = vercel.calls().length;
    await open(prepared.url, language); await shown("ready");
    assert.equal(vercel.calls().length, ran, "showing a ready client runs nothing");
    assert.match(await visible(), /vercel/); assert.equal(await checksShown(), 0);
    assert.equal(await evaluate("getComputedStyle(document.querySelector('[data-cli-version]')).display"), "none", "no version without a check");
    await review("ready", language);
  }

  await open(prepared.url);
  await click("[data-cli-login]"); await waitFor("/Enter fixture login:/.test(document.querySelector('[data-cli-output]')?.textContent || '')");
  const job = await evaluate<string>("document.querySelector('[data-cli-job]').dataset.cliJob");
  await leave(); await open(prepared.url);
  await waitFor("/Enter fixture login:/.test(document.querySelector('[data-cli-output]')?.textContent || '')");
  assert.equal(await evaluate("document.querySelector('[data-cli-job]').dataset.cliJob"), job);
  assert.equal(await evaluate("document.querySelector('[data-cli-login]').disabled"), true);
  await click('[data-protocol-field="cli_input"]'); await command("Input.insertText", { text: "private-browser-cli-input" }, sessionId);
  await click("[data-cli-input]"); await waitFor(`!document.querySelector('[data-protocol-field="cli_input"]')?.value`);
  await leave();
  const completed = Date.now() + 10_000;
  while ((await state()).status !== "connected") { assert.ok(Date.now() < completed, "Host completes without the page"); await new Promise(resolve => setTimeout(resolve, 20)); }
  await open(prepared.url); assert.match(await evaluate<string>("document.querySelector('[data-connector-feedback]').textContent"), /连接已保存/);
  assert.equal(await evaluate("document.documentElement.outerHTML.includes('private-browser-cli-input')"), false);
  const result = await actions.invoke(caller, connectorRecordActions.read, { connection_id: (await state()).connection_id }); assert.match(JSON.stringify(result), /local-client-project/);
});
