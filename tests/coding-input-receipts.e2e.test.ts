import assert from "node:assert/strict";
import test from "node:test";
import { createServer, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { reviewEvidenceUrl } from "./fixtures/review-evidence.js";
import { withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { asideReply } from "./fixtures/ending-review.js";
import { CODING_COMPOSER, CODING_COMPOSER_STATUS, CODING_READONLY_READY, CODING_SEND, CODING_SEND_READY, CODING_STOP, CODING_TAKEN, codingDeliver, CODING_MODEL, CODING_MODELS_LISTED, codingSetting } from "./fixtures/coding-composer.js";

const sse = (type: string, value: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`;
const start = sse("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } })
  + sse("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
const reply = (text: string) => start + sse("content_block_delta", { index: 0, delta: { type: "text_delta", text } }) + sse("content_block_stop", { index: 0 })
  + sse("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } }) + sse("message_stop", {});
/** One reply that is only an ask-user call. */
const asks = (input: object) => sse("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } })
  + sse("content_block_start", { index: 0, content_block: { type: "tool_use", id: "call-ask", name: "ask-user", input: {} } })
  + sse("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } }) + sse("content_block_stop", { index: 0 })
  + sse("message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 10 } }) + sse("message_stop", {});

// specs/ai-input-receipts §4.1, §4.2, §7, D3 (stage 1d): on the real Coding page, a round under way offers the three send modes,
// a supplement shows as sending, the same words sent again after a lost answer go under the same key, and Esc in the composer no longer stops the round.
test("RC-10/RC-11/RC-13/RC-16/RCPT-332: Coding sends a supplement with its mode, sends a lost supplement again under the same key, Esc does not stop the round, and the tray opens a receipt", { timeout: 180_000 }, async t => {
  const { withMolisWorkProjectCatalog } = await import("@molis-ai/molis-work-app-desktop");
  const { runWithMolisWorkHome, resetSecretStoreCache } = await import("@molis-ai/molis-work-storage");
  const prior = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  t.after(() => { if (prior === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = prior; resetSecretStoreCache(); });
  const bodies: Array<{ messages?: unknown }> = [], held: ServerResponse[] = [], later: ServerResponse[] = [], continued: ServerResponse[] = [];
  // Hold both the interrupted reply and its replacement until the page has acknowledged the interrupt.
  const model = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString("utf8");
    // A round that changed nothing has its ending reviewed (D1②): answered "nothing found" without spending a scripted turn.
    const review = asideReply(raw);
    if (review) { res.writeHead(200, { "content-type": "text/event-stream" }); res.end(reply(review)); return; }
    bodies.push(JSON.parse(raw));
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (bodies.length === 1) { res.write(start + sse("content_block_delta", { index: 0, delta: { type: "text_delta", text: "正在看登录流程，" } })); held.push(res); return; }
    if (bodies.length === 2) { continued.push(res); return; }
    // The second round's first call waits until the test lets it answer, so a supplement can be taken back meanwhile.
    if (raw.includes("第二轮再看一遍登录") && !later.length) { later.push(res); return; }
    res.end(reply("好的，改按新接口做。"));
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  t.after(async () => { for (const res of [...held, ...later, ...continued]) res.destroy(); model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); });
  const address = model.address(); assert.ok(address && typeof address !== "string");
  const prepareHome = async (homeDirectory: string) => {
    await runWithMolisWorkHome(homeDirectory, () => withMolisWorkProjectCatalog({ homeDirectory }, catalog => {
      const connection = withConnectorConnections(homeDirectory, store => { const created = store.createToken({ serviceId: "model-api", displayName: "local-only", token: "fixture-local-model-key" }); store.assertTarget(created.connection_id, "model-api", `http://127.0.0.1:${address.port}`); return created; });
      catalog.models.upsert({ credential_ref: connection.credential_ref!, provider_id: "local-only", display_name: "本机", base_url: `http://127.0.0.1:${address.port}`, api_format: "anthropic-messages",
        models: [{ model_id: "fixture-plain", enabled: true }] });
    }));
  };
  const b = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { prepareHome }); if (!b) return;
  const child = await pluginFrameBrowser(t, b, "coding");
  const {click, evaluate, waitFor} = child;
  const { command, sessionId, homeDirectory } = b;

  const workspace = join(homeDirectory, "coding-receipts-fixture");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "login.txt"), "login uses the old endpoint\n");
  const fill = (selector: string, value: string, page: Pick<typeof child, "evaluate"> = child) => page.evaluate(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});node.value=${JSON.stringify(value)};node.dispatchEvent(new Event('input',{bubbles:true}));node.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  // The box and its controls are the workbench bar's (one input): set in the top document.
  const barFill = (selector: string, value: string) => b.evaluate(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});node.value=${JSON.stringify(value)};node.dispatchEvent(new Event('input',{bubbles:true}));node.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  const shot = async (name: string) => {
    const evidence = reviewEvidenceUrl("ai-input-receipts/"); await mkdir(evidence, { recursive: true });
    await writeFile(new URL(name, evidence), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  };
  await command("Emulation.setDeviceMetricsOverride", { width: 1360, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await b.navigate(() => command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/` }, sessionId));
  await b.click(".navigator-project-settings");
  await b.waitFor("!!document.querySelector('[data-directory-panel=project-settings] [data-settings-section=workspaces]')");
  await b.click("[data-directory-panel=project-settings] [data-settings-section=workspaces]");
  await b.waitFor("!!document.querySelector('[data-directories-add]') && document.querySelector('[data-project-directories]')?.dataset.state==='ready'", 20_000);
  await fill("[data-directories-add] [name=path]", workspace, b);
  await b.click("[data-directories-add] [type=submit]");
  await b.waitFor("document.querySelector('[data-directories-list]').textContent.includes('coding-receipts-fixture')");
  await b.click("[data-directories-list] [data-directory-row]:has([title$='/coding-receipts-fixture']) [data-act=set-default]");
  await b.waitFor("document.querySelector('[data-directories-default] [data-text=default]')?.title.endsWith('/coding-receipts-fixture')");
  const coding = "[data-coding-workbench]";
  await b.click(`[data-plugin-strip] [data-plugin-id="coding"]`);
  await b.waitFor(`document.querySelector('[data-work-surface="coding"]')?.getBoundingClientRect().width > 100`);
  await click(`${coding} [data-coding-new]`);
  await b.waitFor(`${CODING_TAKEN} && !document.querySelector('${CODING_COMPOSER} .mw-composer__input').disabled`);
  await child.waitFor(CODING_MODELS_LISTED);
  await child.evaluate(codingSetting(CODING_MODEL, JSON.stringify(["local-only", "fixture-plain"])));
  await barFill(`${CODING_COMPOSER} [data-composer-control=intent]`, "discuss");
  await b.waitFor(CODING_READONLY_READY);
  assert.equal(await b.evaluate<boolean>(`!document.querySelector('${CODING_COMPOSER} [data-compose-menu-toggle]')`), true, "no send modes before a round runs");
  await barFill(`${CODING_COMPOSER} .mw-composer__input`, "登录流程哪里用了旧接口？");
  await b.waitFor(CODING_SEND_READY);
  await b.click(`${CODING_COMPOSER} [data-composer-send]`);
  // The round shows as running before the call that started it has returned (its receipt is still checked); the button reads
  // 「正在提交…」 until then, and the stop button is held with it (BL-410).
  await b.waitFor(`!!document.querySelector('${CODING_COMPOSER} [data-compose-menu-toggle]') && !!document.querySelector('${CODING_STOP}') && !document.querySelector('${CODING_STOP}').disabled`, 45_000);
  assert.equal(await b.evaluate<string>(`document.querySelector('${CODING_COMPOSER} [data-composer-send]').textContent.trim()`), "补充", "while a round runs, send adds to it");
  assert.equal(await b.evaluate<boolean>(`(() => { const stop = document.querySelector('${CODING_COMPOSER} [data-composer-stop]').getBoundingClientRect(), send = document.querySelector('${CODING_COMPOSER} [data-composer-send]').getBoundingClientRect(); return Math.abs((stop.top + stop.bottom) - (send.top + send.bottom)) < 8; })()`), true, "the modes fit on the composer's row: stopping stays beside them");

  // D3: Esc in the composer no longer stops the round; stopping takes the button.
  await b.evaluate(`document.querySelector('${CODING_COMPOSER} .mw-composer__input').focus()`);
  for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(await b.evaluate<boolean>(`!!document.querySelector('${CODING_STOP}')`), true, "Esc leaves the round running");
  assert.equal(await evaluate<boolean>(`!document.querySelector('${coding} [data-coding-status]').textContent.includes('停止')`), true);

  // RC-18: words for the next round wait in the session; nothing shows them while this round runs.
  await b.evaluate(codingDeliver("after-run"));
  await barFill(`${CODING_COMPOSER} .mw-composer__input`, "下一轮顺便看注册接口");
  await b.click(`${CODING_COMPOSER} [data-composer-send]`);
  await waitFor(`document.querySelector('${coding} [data-coding-status]').textContent.includes('已存好，下一轮开始时带上')`, 15_000);
  assert.equal(await evaluate<boolean>(`!document.querySelector('${coding} .mw-tray')?.textContent.includes('下一轮顺便看注册接口')`), true, "the queue is read only while no round is live");


  // The modes are the composer's ▾ beside send; each choice says what it does, and interrupting says what it costs.
  await b.click(`${CODING_COMPOSER} [data-compose-menu-toggle]`);
  await b.waitFor(`!!document.querySelector('${CODING_COMPOSER} [data-compose-menu]:not([hidden]) [data-composer-delivery]')`);
  assert.deepEqual(await b.evaluate<string[]>(`[...document.querySelectorAll('${CODING_COMPOSER} [data-composer-delivery]')].map(item => item.querySelector('[id$=-label]').textContent.trim())`),
    ["补充", "打断并改向", "下一轮再做"]);
  await shot("coding-send-modes.png");
  await b.click(`${CODING_COMPOSER} [data-composer-delivery="interrupt"]`);
  assert.equal(await b.evaluate<string>(`document.querySelector('${CODING_SEND}').textContent.trim()`), "打断并改向", "send says the mode it sends in");

  // The first answer is lost on the way: the bubble says so and sends the same supplement again.
  // The input id the runtime gave the supplement is kept from its answer: the model is never shown it, so the fixture hands it over.
  await evaluate(`(() => { window.__steers = []; window.__steerIds = []; let failed = false; const original = window.fetch; window.fetch = async (...args) => {
    const body = args[1] && typeof args[1].body === 'string' ? args[1].body : '';
    if (!body.includes('"kind":"steer"')) return original(...args);
    window.__steers.push(JSON.parse(body)); if (!failed) { failed = true; throw new TypeError('Failed to fetch'); }
    const response = await original(...args);
    const answer = await response.clone().json().catch(() => null), receipt = answer?.receipt ?? answer?.data?.receipt;
    if (receipt?.input_id) window.__steerIds.push(receipt.input_id);
    return response; }; })()`);
  await barFill(`${CODING_COMPOSER} .mw-composer__input`, "别看旧接口了，改用 /v2/login");
  await b.click(`${CODING_COMPOSER} [data-composer-send]`);
  const lost = `${coding} .coding-turn.is-sending[data-lost="1"]`;
  await waitFor(`Boolean(document.querySelector(${JSON.stringify(lost)}))`);
  assert.match(await evaluate<string>(`document.querySelector(${JSON.stringify(lost)}).textContent`), /别看旧接口了.*没确认送到 · 再按发送，同一条不会重复/su);
  assert.equal(await b.evaluate<string>(`document.querySelector('${CODING_COMPOSER} .mw-composer__input').value`), "别看旧接口了，改用 /v2/login", "the words stay in the composer");
  assert.equal(await b.evaluate<string>(`document.querySelector('${CODING_SEND}').textContent.trim()`), "打断并改向", "and so does the mode");
  assert.ok((await b.evaluate<string>(`document.querySelector('${CODING_COMPOSER_STATUS}').textContent`)).includes("没确认送到：连接断了，或回复读不出。"), "the composer says the answer was lost");
  await shot("coding-send-lost.png");
  await b.click(`${CODING_COMPOSER} [data-composer-send]`);
  try { await waitFor(`document.querySelector('${coding} [data-coding-status]').textContent.includes('正在写的回复已丢掉')`, 15_000); }
  catch (error) { throw new Error(JSON.stringify(await evaluate(`({status:document.querySelector('${coding} [data-coding-status]').textContent,steers:window.__steers})`)), {cause:error}); }
  const steers = await evaluate<Array<{ key: string; mode: string; text: string }>>("window.__steers");
  assert.equal(steers.length, 2);
  assert.equal(steers[1]!.key, steers[0]!.key, "the retry is the same supplement");
  assert.deepEqual([steers[1]!.mode, steers[1]!.text], ["interrupt", "别看旧接口了，改用 /v2/login"]);
  assert.match(steers[0]!.key, /^send\./);
  assert.equal(await b.evaluate<boolean>(`!document.querySelector('${CODING_SEND}').textContent.includes('打断')`), true, "the mode goes back to the default after each send");

  // Interrupting dropped the reply under way; the round goes on with the person's words, and its record shows them with a receipt.
  for (let i = 0; i < 600 && bodies.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.match(JSON.stringify(bodies[1]?.messages ?? ""), /v2\/login/u);
  // The reply that read the supplement asks the person about it (ask-user `about`), so the round's ledger keeps it open.
  const [steerId] = await evaluate<string[]>("window.__steerIds");
  assert.ok(steerId, "the supplement's answer (receipt.input_id) names its input");
  assert.equal(continued.length, 1); continued[0]!.end(asks({ why: "确认改用新接口。", about: steerId, questions: [{ prompt: "旧接口要一起删掉吗？", options: [{ label: "删掉" }, { label: "先留着" }] }] }));
  await waitFor(`[...document.querySelectorAll('${coding} .coding-turn[data-kind=user]')].some(node => node.textContent.includes('/v2/login') && node.querySelector('.mw-receipt')) && !document.querySelector('${coding} .coding-turn.is-sending')`, 20_000);
  // RC-16: the page marks the reply it showed being written as dropped; the runtime's record does not (a Prologue need).
  assert.equal(await evaluate<boolean>(`[...document.querySelectorAll('${coding} .coding-turn.is-dropped')].some(node => node.textContent.includes('正在看登录流程') && node.textContent.includes('这段回复已丢掉（你打断了它）'))`), true);
  await shot("coding-send-receipt.png");

  // RCPT-332: while the question about it waits, the supplement is in the tray; pressing it opens its receipt and moves focus there.
  const tray = `${coding} .mw-tray`, asking = `${tray} ul[aria-label="为它问的问题还没回答"]`;
  await waitFor(`[...(document.querySelector(${JSON.stringify(asking)})?.children ?? [])].some(item => item.textContent.startsWith('别看旧接口了'))`, 20_000);
  const login = `[...document.querySelectorAll('${coding} .coding-turn[data-kind=user]')].find(node => node.textContent.includes('/v2/login')).querySelector('.mw-receipt')`;
  assert.equal(await evaluate<boolean>(`${login}.open`), false, "the receipt starts closed");
  const trayOpen = (open: boolean) => waitFor(`document.querySelector(${JSON.stringify(tray)})?.open === ${open}`, 10_000);
  await trayOpen(false);
  await click(`${tray} summary`);
  await trayOpen(true);
  await click(`${asking} li button.mw-btn--link`);
  await waitFor(`${login}.open && document.activeElement === ${login}.querySelector('summary')`, 10_000);
  // Closed again, so the tray is as the round left it for the steps below.
  await click(`${tray} summary`);
  await trayOpen(false);
  // Answered, the question no longer holds the supplement open and the round goes on.
  const card = `${coding} [data-coding-question][data-ix-question]`;
  await click(`${card} [data-ix-field="q0"] [data-ix-option="0"]`);
  await click(`${card} [data-ix-action="answer"]`);
  await waitFor(`!document.querySelector(${JSON.stringify(card)}) && !document.querySelector(${JSON.stringify(asking)})`, 20_000);
  await waitFor(`[...document.querySelectorAll('${coding} .coding-turn')].some(node => node.dataset.kind !== 'user' && node.textContent.includes('好的，改按新接口做。'))`, 20_000);
  await b.waitFor(`!document.querySelector('${CODING_COMPOSER} [data-composer-stop]')`, 20_000);

  // RC-18, D38: once the round ends, what waits for the next one is in the shared tray at the end of the conversation,
  // with what the round's ledger leaves open (RCPT-331); the old strip is gone.
  const waiting = `${tray} ul[aria-label="排着，下一轮开始时带上"]`;
  const listed = (list: string) => evaluate<string[]>(`[...(document.querySelector(${JSON.stringify(list)})?.children ?? [])].map(item => item.textContent)`);
  await waitFor(`document.querySelector(${JSON.stringify(waiting)})?.children.length === 1`, 20_000);
  assert.equal(await evaluate<boolean>(`!document.querySelector('${coding} .coding-queued-inputs')`), true, "D38 one list only");
  assert.match(await evaluate<string>(`document.querySelector('${tray} summary').textContent`), /^\d+ 条还没处理完$/u);
  assert.equal(await evaluate<boolean>(`(() => { let next = document.querySelector(${JSON.stringify(tray)}).nextElementSibling; while (next) { if (next.matches('.coding-turn')) return false; next = next.nextElementSibling; } return true; })()`), true, "after every turn of the round");
  await click(`${tray} summary`);
  assert.deepEqual(await listed(waiting), ["下一轮顺便看注册接口撤回"]);
  // A supplement the round read, its question answered, is not open: the ledger holds nothing more for it.
  assert.equal(await evaluate<boolean>(`[...document.querySelectorAll('${tray} li')].some(node => node.textContent.startsWith('别看旧接口了'))`), false, "RCPT-331 only what the ledger leaves open");
  await shot("coding-queued-inputs.png");

  // RCPT-324: a correction to what the model already read is the person's words, sent naming it; after the round it waits for the next.
  const receiptOf = (text: string) => `[...document.querySelectorAll('${coding} .coding-turn[data-kind=user]')].find(node => node.textContent.includes(${JSON.stringify(text)}))?.querySelector('.mw-receipt')`;
  const press = (text: string, label: string) => evaluate(`(() => { const receipt = ${receiptOf(text)}; receipt.open = true; [...receipt.querySelectorAll('button')].find(node => node.textContent === ${JSON.stringify(label)}).click(); })()`);
  await press("/v2/login", "更正…");
  const form = `${receiptOf("/v2/login")}.querySelector('form')`;
  await evaluate(`[...${form}.querySelectorAll('button')].find(node => node.textContent === '补充一句：').click()`);
  assert.equal(await evaluate<boolean>(`${form}.querySelector('textarea') === document.activeElement`), true, "the words box has focus");
  await evaluate(`(() => { const area = ${form}.querySelector('textarea'); area.value += '登录失败时提示要说清原因'; })()`);
  await evaluate(`${form}.requestSubmit()`);
  await waitFor(`document.querySelector(${JSON.stringify(waiting)})?.children.length === 2 && !${form}`, 20_000);
  assert.equal(await evaluate<boolean>(`!${form}`), true, "sent: the form closes");
  assert.match((await listed(waiting)).join(" "), /补充一句：登录失败时/u);
  // RCPT-332: one waiting in the session is taken back from the tray before the next round starts.
  await evaluate(`[...document.querySelector(${JSON.stringify(waiting)}).children].find(item => item.textContent.startsWith('下一轮顺便看注册接口')).querySelector('button:last-child').click()`);
  await waitFor(`document.querySelector(${JSON.stringify(waiting)})?.children.length === 1`, 20_000);

  // RCPT-325, RCPT-324: the next round carries the correction, and the original's receipt says what it was changed to; a
  // supplement this round has not put in the context yet is taken back from its receipt and never reaches the model.
  const asked = bodies.length;
  await barFill(`${CODING_COMPOSER} .mw-composer__input`, "第二轮再看一遍登录");
  await b.click(`${CODING_COMPOSER} [data-composer-send]`);
  for (let i = 0; i < 600 && bodies.length <= asked; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.match(JSON.stringify(bodies[asked]?.messages ?? ""), /登录失败时提示要说清原因/u, "the correction went with the next round");
  assert.equal(JSON.stringify(bodies.slice(asked)).includes("下一轮顺便看注册接口"), false, "RCPT-332 the one taken back from the tray did not");
  // #2035: the receipt puts the quoted text (common.punctuation.quoted) straight after 你改为.
  await waitFor(`${receiptOf("/v2/login")}?.querySelector('.mw-receipt__link')?.textContent === '你改为「补充一句：登录失败时提示…」'`, 20_000);
  await b.waitFor(`!!document.querySelector('${CODING_COMPOSER} [data-composer-stop]')`, 15_000);
  await barFill(`${CODING_COMPOSER} .mw-composer__input`, "顺便把日志也看一遍");
  await b.click(`${CODING_COMPOSER} [data-composer-send]`);
  await waitFor(`[...(${receiptOf("顺便把日志也看一遍")}?.querySelectorAll('button') ?? [])].some(node => node.textContent === '撤回')`, 15_000);
  await press("顺便把日志也看一遍", "撤回");
  await waitFor(`${receiptOf("顺便把日志也看一遍")}?.dataset.state === 'withdrawn'`, 15_000);
  later[0]!.end(reply("好的。"));
  await b.waitFor(`!document.querySelector('${CODING_COMPOSER} [data-composer-stop]')`, 20_000);
  assert.ok(bodies.every(body => !JSON.stringify(body).includes("顺便把日志也看一遍")), "RCPT-324 what was taken back never reached the model");
});
