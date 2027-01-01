import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import type { AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { openCoding } from "./fixtures/coding-browser.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { asideReply } from "./fixtures/background-calls.js";
import { pageText } from "./fixtures/page-text.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";

// specs/conversation-execution-ui CUI-01, CUI-05: the conversation grows over the platform's stream, and a long one is read back without a jump.

const event = (type: string, value: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`;
const OPEN = event("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } })
  + event("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
const delta = (text: string) => event("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
const CLOSE = event("content_block_stop", { index: 0 }) + event("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } }) + event("message_stop", {});

/** How many rounds a refresh and one page back carry (Coding's session-window-sizes.ts). */
const SESSION_WINDOW = 6, SESSION_PAGE = 10;

type RunRead = Pick<AgentRunView, "ref" | "phase" | "frozen" | "usage"> & { turns: { turn_id: string; kind: string; text: string }[] };

/** A model on this machine whose reply `answer` writes piece by piece. */
async function writingModel(t: TestContext, answer: (response: ServerResponse) => void): Promise<string> {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    response.writeHead(200, { "content-type": "text/event-stream" });
    const aside = asideReply(Buffer.concat(chunks).toString("utf8"));
    if (aside) { response.end(OPEN + delta(aside) + CLOSE); return; }
    response.write(OPEN);
    answer(response);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/messages`;
}

async function openSession(t: TestContext, answer: (response: ServerResponse) => void, ownHost = false) {
  const endpoint = await writingModel(t, answer);
  const page = await openCoding(t, "", home => seedConfiguredModels(home, [{ provider_id: "fixture", model_id: "writer" }], endpoint), ownHost);
  if (!page) return null;
  const id = await page.start(), project = `/projects/${page.projectId}`, session = `${project}/api/plugins/${codingManifest.plugin_uuid}/sessions/${id}`;
  const { directories } = await page.web.get<{ directories: { default: boolean; workspace_id: string }[] }>(project + "/api/project-settings/directories");
  const workspace_id = directories.find(item => item.default)!.workspace_id;
  const ask = async (task: string) => (await page.web.post<{ run: { ref: AgentRunRef } }>(session + "/runs", { task, intent: "discuss", workspace_id, provider_id: "fixture", model_id: "writer" })).run.ref.run_id;
  const ended = (runId: string) => until(async () => (await page.web.get<{ runs: AgentRunView[] }>(session + "?window=2")).runs.find(run => run.ref.run_id === runId && run.phase === "completed"));
  return { page, ask, ended, session };
}

test("CUI-01: a reply grows on the page over the stream, with no request for its text", { timeout: 240_000 }, async t => {
  let reply: ServerResponse | undefined;
  const opened = await openSession(t, response => { reply = response; response.write(delta("第一段说明原因。\n\n")); }); if (!opened) return;
  const { page, ask, ended } = opened, runId = await ask("说明登录为什么失败");
  const turn = `document.querySelector('[data-run="${runId}"] .coding-turn[data-kind=assistant]')`;
  await page.comeBack();
  await page.waitFor(`${turn}?.textContent.includes('第一段说明原因')`);
  await page.evaluate(`(()=>{window.firstParagraph=${turn}.querySelector('p');window.reads=[];const inner=window.fetch;window.fetch=(input,init)=>{reads.push(String(input?.url||input));return inner(input,init);};})()`);
  // Opening the round still brings its title, its messages and the like: start from a page that has settled, over a second with nothing read.
  let seen = -1, still = 0;
  await until(async () => { const now = await page.evaluate<number>("reads.length"); still = now === seen ? still + 1 : 0; seen = now; return still >= 60 || undefined; });
  await page.evaluate("reads.length=0");
  for (let at = 1; at <= 12; at++) {
    reply!.write(delta(`第 ${at} 处改动写在 \`session.ts\`。`));
    await page.waitFor(`${turn}.textContent.includes('第 ${at} 处改动写在 session.ts。')`);
  }
  assert.deepEqual(await page.evaluate("reads.filter(path=>path.includes('/api/plugins/')&&path.includes('/sessions/'))"), [], "growing text reads nothing of the session");
  assert.equal(await page.evaluate(`firstParagraph.isConnected && firstParagraph===${turn}.querySelector('p')`), true, "a closed paragraph stays the same node");
  reply!.end(CLOSE);
  await ended(runId);
  await page.waitFor(`document.querySelector('[data-run="${runId}"] ')?.hasAttribute('data-live')===false`);
  assert.equal(await page.evaluate(`${turn}.querySelectorAll('p').length`), 2, "the finished reply reads as it was written");
});

test("CUI-01: a stream that is cut while the Host does not answer is followed again, and nothing written meanwhile is lost", { timeout: 240_000 }, async t => {
  let reply: ServerResponse | undefined;
  const opened = await openSession(t, response => { reply = response; response.write(delta("开头。\n\n")); }); if (!opened) return;
  const { page, ask } = opened;
  // The stream comes on the window's one connection, through the workbench's own fetch: cut there, and the session's next read refused once.
  await page.owner.evaluate(`(()=>{window.cut=null;window.refuse=0;window.inFlight=0;window.sessionReads=0;const inner=window.fetch;window.fetch=async(input,init)=>{const url=String(input?.url||input);
    const isSessionRead=/\\/sessions\\/[^/?]+\\?window=/.test(url);
    if(isSessionRead){window.sessionReads++;if(refuse>0){refuse--;return new Response(JSON.stringify({error:'busy'}),{status:503,headers:{'content-type':'application/json'}});}window.inFlight++;}
    let answer;try{answer=await inner(input,init);}finally{if(isSessionRead)window.inFlight--;}
    if(!url.includes('plugin-streams')||!answer.headers.get('content-type')?.startsWith('text/event-stream'))return answer;
    const reader=answer.body.getReader();let out;const body=new ReadableStream({start(c){out=c;(async()=>{for(;;){const part=await reader.read();if(part.done){c.close();return;}c.enqueue(part.value);}})().catch(()=>{});}});
    cut=()=>{out.close();reader.cancel().catch(()=>{});};return new Response(body,{status:answer.status,headers:answer.headers});};})()`);
  const runId = await ask("说明登录为什么失败"), turn = `document.querySelector('[data-run="${runId}"] .coding-turn[data-kind=assistant]')`;
  await page.comeBack();
  await page.waitFor(`${turn}?.textContent.includes('开头')`);
  // Wait for the stream to open and for any readCurrent/readAgain triggered by starting the round to finish,
  // otherwise an already-in-flight read can reopen the stream before the post-cut retry read runs.
  let seen = -1, still = 0;
  await until(async () => {
    const state = await page.owner.evaluate<{ ready: boolean; count: number }>(`({ ready: Boolean(cut) && inFlight === 0, count: sessionReads })`);
    still = state.ready && state.count === seen ? still + 1 : 0;
    seen = state.count;
    return still >= 20 || undefined;
  });
  await page.owner.evaluate("refuse=1;cut()");
  reply!.write(delta("断开以后写的一句。"));
  await page.waitFor(`${turn}.textContent.includes('断开以后写的一句')`, 30_000);
  assert.equal(await page.owner.evaluate("refuse"), 0, "the read after the cut was the one refused");
  reply!.end(CLOSE);
});

test("CUI-05: scrolling back through 200 rounds keeps what is being read in place", { timeout: 240_000 }, async t => {
  const opened = await openSession(t, response => { response.end(delta("好的。") + CLOSE); }); if (!opened) return;
  const { page, ask, ended, session } = opened;
  await ended(await ask("第一问"));
  // One real round, repeated with replies of very different heights: a line, some prose, a tall block of code; some were sent with a
  // picture, which is read back only after the round is drawn.
  const read = await page.web.get<{ runs: RunRead[] } & Record<string, unknown>>(session + "?window=6"), real = read.runs[0]!, code = (index: number) => Array.from({ length: 60 + index % 7 * 10 }, (_, line) => `const value${line} = ${line};`).join("\n");
  const replies = ["好的。", `${"这一段写得长一些，以便在窄列里换行。".repeat(40)}\n\n`.repeat(3)];
  const rounds = Array.from({ length: 200 }, (_, index) => ({ ...real, ref: { ...real.ref, run_id: `round-${index}` }, fingerprint: `f${index}`,
    ...(index % 4 === 1 ? { frozen: { ...real.frozen, image_materials: [{ material_id: "shot", title: "shot.png", media_type: "image/png" }] } } : {}),
    turns: real.turns.map(turn => ({ ...turn, turn_id: `${turn.turn_id}-${index}`, text: turn.kind === "assistant" ? `第 ${index + 1} 轮。\n\n${index % 3 === 2 ? "```\n" + code(index) + "\n```" : replies[index % 3]}` : turn.text })) }));
  const light = (round: { ref: AgentRunRef; phase: AgentRunView["phase"]; frozen: unknown; usage: AgentRunView["usage"] }) => ({ light: true, ref: round.ref, phase: round.phase, task: "", frozen: round.frozen, usage: round.usage, command_outputs: [] });
  const pages = [];
  for (let end = rounds.length - SESSION_WINDOW; end > 0; end -= SESSION_PAGE) pages.push({ method: "GET", path: `/runs?before=${end}&`, body: { runs: rounds.slice(Math.max(0, end - SESSION_PAGE), end), runs_offset: Math.max(0, end - SESSION_PAGE), run_count: rounds.length, subagents: [], round_plans: [] } });
  await page.evaluate(`fakes.push(...${JSON.stringify([...pages, { method: "GET", path: `?window=${SESSION_WINDOW}`, body: { ...read, runs: rounds.slice(-SESSION_WINDOW), runs_offset: rounds.length - SESSION_WINDOW, run_count: rounds.length, earlier: rounds.slice(0, -SESSION_WINDOW).map(light), earlier_fingerprint: "e" } }])})`);
  const picture = { images: [{ material_id: "shot", media_type: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" }] };
  await page.evaluate(`(()=>{const inner=window.fetch;window.fetch=(input,init)=>String(input?.url||input).endsWith('/images')?new Promise(done=>setTimeout(()=>done(new Response(${JSON.stringify(JSON.stringify(picture))},{headers:{'content-type':'application/json'}})),200)):inner(input,init);})()`);
  await page.comeBack();
  await page.waitFor("[...document.querySelectorAll('[data-coding-turns] > [data-run]')].at(-1)?.textContent.includes('第 200 轮')");
  await page.evaluate(`document.querySelector('[data-run="${real.ref.run_id}"]').remove()`);
  const index = 'nav[aria-label="对话目录"]';
  const marks = `document.querySelectorAll('${index} button')`;
  await page.waitFor(`${marks}.length === ${SESSION_WINDOW} && ${marks}[0].checkVisibility()`);
  assert.equal(await page.evaluate(`${marks}[0].getAttribute('aria-label')`), "第 195 轮", "the first loaded turn keeps its number in the session");
  await page.evaluate(`${marks}[0].focus({ preventScroll: true })`);
  await page.evaluate(`void (async()=>{
    const turns=document.querySelector('[data-coding-turns]'),frame=()=>new Promise(resolve=>requestAnimationFrame(()=>resolve())),shown=()=>[...turns.querySelectorAll(':scope > [data-run]')];
    turns.dispatchEvent(new WheelEvent('wheel',{deltaY:-10}));
    let worst=0;
    while(turns.scrollTop>0||turns.querySelector('[data-coding-earlier]')){
      const line=turns.getBoundingClientRect(),held=shown().find(node=>node.getBoundingClientRect().bottom>line.top+line.height/2);
      const before=held.getBoundingClientRect().bottom,from=turns.scrollTop;
      turns.scrollTop=from-600;
      const moved=from-turns.scrollTop;
      await frame();await frame();
      // What was held moves by exactly what was scrolled, whatever was drawn or measured above it meanwhile.
      worst=Math.max(worst,Math.abs(held.getBoundingClientRect().bottom-before-moved));
    }
    window.walked={worst,rounds:shown().length};
  })()`);
  await page.waitFor("Boolean(window.walked)", 120_000);
  const walked = await page.evaluate<{ worst: number; rounds: number }>("walked");
  assert.equal(walked.rounds, 200, "every round was read back");
  assert.ok(walked.worst <= 1, `nothing jumps while scrolling back: ${JSON.stringify(walked)}`);
  assert.equal(await page.evaluate(`document.activeElement === ${marks}[194]`), true, "prepending earlier turns keeps keyboard focus on the same answer");
  assert.equal(await page.evaluate("document.activeElement.getAttribute('aria-label')"), "第 195 轮");
  // In a tall viewport the second answer has already started a short way down the page.
  await page.setViewport(1440, 1200);
  const turns = "document.querySelector('[data-coding-turns]')";
  const current = `document.querySelector('${index} [aria-current="location"]')`;
  await page.evaluate(`${turns}.scrollTop = 0`);
  await page.waitFor(`${turns}.scrollTop === 0 && ${current} === ${marks}[0]`);
  await page.evaluate(`${marks}[3].click()`);
  await page.waitFor(`document.activeElement === document.querySelector('[data-run="round-3"]') && ${current} === ${marks}[3]`);
  await page.evaluate(`${turns}.scrollTop = 0`);
  await page.waitFor(`${current} === ${marks}[0]`);
  // Hold the next session's first read. Its predecessor may still be painted but cannot be previewed or entered.
  const sessions = `/projects/${page.projectId}/api/plugins/${codingManifest.plugin_uuid}/sessions`;
  const next = (await page.web.post<{ session: { session_id: string } }>(sessions, { title: "下一段对话" })).session.session_id;
  await page.evaluate(`(() => {
    fakes.length = 0;
    const original = window.fetch;
    window.fetch = (input, init) => {
      if (!String(input?.url || input).includes(${JSON.stringify("/sessions/" + next + "?window=")})) return original(input, init);
      window.fetch = original;
      return new Promise(resolve => { window.releaseNextRead = () => resolve(original(input, init)); });
    };
  })()`);
  await page.openItem(next);
  await page.waitFor("Boolean(window.releaseNextRead)");
  try {
    assert.equal(await page.evaluate(`${marks}.length`), 0, "the previous session's marks go away before the new read returns");
  } finally {
    await page.evaluate("window.releaseNextRead()");
  }
  await until(async () => (await page.current()) === next || undefined);
  await page.waitFor("!document.querySelector('[data-coding-turns] > [data-run]')");
  assert.equal(await page.evaluate(`${marks}.length`), 0, "an empty session has no turn index");
});

const ONE_PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test("the screenshots a round took show under its reply: three, the rest behind one press, each larger when pressed, and one that is gone says so", { timeout: 240_000 }, async t => {
  const opened = await openSession(t, response => { response.end(delta("页面都打开了。") + CLOSE); }, true); if (!opened) return;
  const { page, ask, ended } = opened, runId = await ask("打开这几个页面给我看"), done = await ended(runId);
  assert.ok(page.localHost);
  // The round is real, and so is the way to its pictures; only the browser that would have taken them is not there.
  const adapter = ensureSystemAgentService(page.localHost, page.homeDirectory).agentHost.adapter("prologue"), read = adapter.read.bind(adapter), asked: string[] = [];
  const pictures = [1, 2, 3, 4, 5].map(n => ({ picture_id: `p${n}`, call_id: `c${n}`, media_type: "image/png", ...(n === 2 ? {} : { site: "https://shop.example" }), at: "2026-12-24T00:00:00.000Z" }));
  t.mock.method(adapter, "read", async (ref: AgentRunRef) => ({ ...await read(ref), ...(ref.run_id === runId ? { pictures } : {}) }));
  adapter.readPicture = async (ref, id) => {
    assert.deepEqual(ref, { session_id: done.ref.session_id, run_id: runId });
    asked.push(id);
    if (id === "p5") throw new Error("gone");
    return { media_type: "image/png", bytes: new Uint8Array(Buffer.from(ONE_PIXEL, "base64")) };
  };
  await page.comeBack();
  const row = `document.querySelector('[data-run="${runId}"] > [data-taken-pictures]')`, thumbs = `[...${row}.querySelectorAll('img')]`, buttons = `[...${row}.querySelectorAll('li:not([hidden])>button')]`;
  await page.waitFor(`${row} && ${thumbs}.length===3 && ${thumbs}.every(img=>img.naturalWidth>0)`, 30_000);
  assert.deepEqual(asked.toSorted(), ["p1", "p2", "p3"], "what is folded away is not read");
  assert.equal(await page.evaluate(`${row}.previousElementSibling.dataset.kind`), "assistant", "right under the reply");
  assert.deepEqual(await page.evaluate(`${buttons}.map(button=>button.title||button.textContent)`), ["第 1 张截图 · shop.example", "第 2 张截图", "第 3 张截图 · shop.example", "查看其余 2 张"]);
  assert.equal(await page.evaluate(`(()=>{const box=${row}.getBoundingClientRect();return ${buttons}.every(button=>{const at=button.getBoundingClientRect();return at.left>=box.left-1&&at.right<=box.right+1;});})()`), true, "inside the reading column");
  await page.evaluate(`${buttons}.at(-1).click()`);
  await page.waitFor(`${thumbs}.length===4 && ${row}.textContent.includes('无法读取 第 5 张截图 · shop.example')`, 15_000);
  assert.equal(await page.evaluate(`${buttons}.length`), 5, "nothing is left to unfold");
  assert.equal(await page.evaluate(`document.activeElement===${buttons}[3]`), true, "the keyboard goes on at the first one that came");
  // Drawn again, the row stays as it was: unfolded, and nothing read twice.
  await page.afterAStateRead();
  assert.deepEqual([await page.evaluate(`${buttons}.length`), asked.toSorted()], [5, ["p1", "p2", "p3", "p4", "p5"]]);
  await page.evaluate(`${buttons}[0].click()`);
  await page.waitFor(`document.querySelector('dialog.mw-picture[open] img')?.src===${thumbs}[0].src`, 15_000);
});

/** A sign-up page drawn at a width, as a screenshot of it would come: `full` marks the session nobody may pick, `cut` lets the button run off the screen. */
const signup = (width: number, height: number, full: boolean, cut: boolean) => `(()=>{const c=document.createElement("canvas");c.width=${width};c.height=${height};const g=c.getContext("2d"),w=${width},phone=w<700,m=phone?24:96;
  g.fillStyle="#fff";g.fillRect(0,0,w,${height});const top=phone?230:300,sky=g.createLinearGradient(0,0,0,top);sky.addColorStop(0,"#1c3056");sky.addColorStop(1,"#3b5a86");g.fillStyle=sky;g.fillRect(0,0,w,top);
  g.fillStyle="#fff";g.font="600 "+(phone?30:52)+"px sans-serif";g.fillText("河岸放映会",m,top-(phone?70:96));g.font=(phone?16:24)+"px sans-serif";g.fillText("周六 · 选一个场次",m,top-(phone?36:48));
  ["14:00","17:30","20:00"].forEach((time,i)=>{const y=top+(phone?28:56)+i*(phone?92:104);g.strokeStyle="#d5dae2";g.lineWidth=2;g.strokeRect(m,y,w-m*2,phone?72:80);const off=i===0&&${full};g.fillStyle=off?"#a7adb8":"#16181d";g.font="600 "+(phone?20:26)+"px sans-serif";g.fillText(time,m+20,y+(phone?44:50));g.fillText(off?"已满":"剩 "+(i*7+4),w-m-(phone?70:100),y+(phone?44:50));});
  const y=${height}-(phone?120:140),x=${cut}?w-90:m;g.fillStyle="#1f6f4a";g.fillRect(x,y,phone?w-m*2:260,phone?56:64);g.fillStyle="#fff";g.font="600 "+(phone?20:24)+"px sans-serif";g.fillText("报名",x+30,y+(phone?36:41));return c.toDataURL("image/png").split(",")[1];})()`;

test("the page a round checked stands at the end of it as it looks now, at each width; one that changed shows before and after in the same place", { timeout: 240_000 }, async t => {
  const opened = await openSession(t, response => { response.end(delta("改好了：满员的场次点不了，手机上「报名」也回到屏幕里。") + CLOSE); }, true); if (!opened) return;
  const { page, ask, ended } = opened, runId = await ask("满员的场次别让人再选，手机上也要看得清"); await ended(runId);
  assert.ok(page.localHost);
  const adapter = ensureSystemAgentService(page.localHost, page.homeDirectory).agentHost.adapter("prologue"), read = adapter.read.bind(adapter), asked: string[] = [];
  const drawn: Record<string, string> = {};
  for (const [id, width, height, full, cut] of [["d1", 1280, 800, false, false], ["d2", 1280, 800, true, false], ["m1", 780, 1688, true, true], ["m2", 780, 1688, true, false]] as const) drawn[id] = await page.evaluate(signup(width, height, full, cut));
  const picture = (id: string, width?: number, page = "signup") => ({ picture_id: id, call_id: "look-" + id, media_type: "image/png", site: "http://localhost:4310", at: "2026-12-30T00:00:00.000Z",
    ...(width ? { view: { width, ...(width === 390 ? { phone: true as const } : {}), page } } : {}) });
  // Two looks at the desktop with a change of the files between them, then two at the phone with none; and one picture at the person's own width.
  const pictures = [picture("d1", 1280), picture("d2", 1280), picture("m1", 390), picture("m2", 390), picture("own")];
  const steps = ["d1", "d2", "m1", "m2"].map((id, index) => ({ call_id: "look-" + id, name: "surface-observe", target: "", state: "completed" as const, summary: "", at: null, sequence: 10 + index * 10 }));
  const edit = { call_id: "edit", name: "edit", activity_kind: "file-change" as const, target: "src/signup.tsx", state: "completed" as const, summary: "", at: null, sequence: 14 };
  let changes = [{ turn: 1, sequence: 15, at: null, files: [{ path: "src/signup.tsx", byte_length: 1, digest: "x", checkpoint_id: "c", file_number: 1 }] }];
  t.mock.method(adapter, "read", async (ref: AgentRunRef) => {
    const view = await read(ref);
    return ref.run_id !== runId ? view : { ...view, pictures, activity: [...view.activity, steps[0]!, edit, ...steps.slice(1)], turn_changes: changes };
  });
  adapter.readPicture = async (_ref, id) => { asked.push(id); return { media_type: "image/png", bytes: new Uint8Array(Buffer.from(drawn[id] ?? ONE_PIXEL, "base64")) }; };
  const keep = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    await mkdir(reviewEvidenceUrl(), { recursive: true });
    await writeFile(reviewEvidenceUrl(name + ".png"), Buffer.from((await page.owner.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, page.owner.sessionId)).data, "base64"));
  };
  await page.comeBack();
  const views = `document.querySelector('[data-run="${runId}"] > [data-taken-views]')`, shots = `[...${views}.querySelectorAll('figure')]`, loaded = `${shots}.every(one=>one.querySelector('img')?.naturalWidth>0)`;
  await page.waitFor(`${views} && ${shots}.length===2 && ${loaded}`, 30_000);
  assert.deepEqual(await page.evaluate(`${shots}.map(one=>one.querySelector('figcaption').innerText.split(/\\s*\\n\\s*/u).join(" "))`), ["桌面端 1280 查看了 2 次", "手机 390 查看了 2 次"]);
  assert.deepEqual(asked.toSorted(), ["d2", "m2", "own"], "only what shows is read");
  assert.equal(await page.evaluate(`${views}.nextElementSibling.matches('[data-taken-pictures]') && ${views}.nextElementSibling.querySelectorAll('li:not([hidden])').length`), 1, "a picture at another width stays a thumbnail");
  await keep("coding-page-views");
  await page.evaluate(`${shots}[0].querySelector('button').click()`);
  await page.waitFor(`${views}.querySelector('[data-views-close]') && ${shots}.length===2 && ${loaded}`, 15_000);
  assert.deepEqual(await page.evaluate(`[${views}.querySelector('.mw-views__head b').textContent,...${shots}.map(one=>one.querySelector('figcaption').innerText.trim())]`), ["桌面端 1280", "修改前", "修改后"]);
  assert.equal(await page.evaluate(`document.activeElement===${views}.querySelector('[data-views-close]')`), true);
  await keep("coding-page-compare");
  await page.afterAStateRead();
  assert.equal(await page.evaluate(`!!${views}.querySelector('[data-views-close]')`), true, "drawn again, it stays open");
  await page.evaluate(`${views}.querySelector('[data-views-close]').click()`);
  await page.waitFor(`${shots}.length===2 && !${views}.querySelector('[data-views-close]')`, 15_000);
  assert.equal(await page.evaluate(`document.activeElement===${shots}[0].querySelector('button')`), true, "the keyboard is back where it was");
  // Escape folds it as well.
  await page.evaluate(`${shots}[0].querySelector('button').click()`);
  await page.waitFor(`document.activeElement===${views}.querySelector('[data-views-close]')`, 15_000);
  await page.evaluate("void document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))");
  assert.equal(await page.evaluate(`${shots}.length===2 && document.activeElement===${shots}[0].querySelector('button')`), true);
  // Nothing changed between the two looks at the phone, so there is no before and after to show: it opens larger.
  await page.evaluate(`${shots}[1].querySelector('button').click()`);
  await page.waitFor(`document.querySelector('dialog.mw-picture[open] img')?.src===${shots}[1].querySelector('img').src`, 15_000);
  assert.equal(asked.length, new Set(asked).size, "each picture is read once");
  // Another page at the same width has a name of its own.
  drawn.s1 = drawn.d2!; pictures.push(picture("s1", 1280, "settings"));
  await page.comeBack();
  await page.waitFor(`${views} && ${shots}.length===3`, 30_000);
  const zh = pageText("zh");
  const desktop = zh("common.pictures.desktop", { width: 1280 }), phone = zh("common.pictures.phone", { width: 390 });
  assert.deepEqual(await page.evaluate(`${shots}.map(one=>one.querySelector('b').textContent)`), [
    zh("common.pictures.of-page", { view: desktop, n: 1 }),
    zh("common.pictures.of-page", { view: phone, n: 1 }),
    zh("common.pictures.of-page", { view: desktop, n: 2 }),
  ]);
  // With no thumbnail after them, what stands next is below the words under a page, never over them: the files it changed, and the way to branch off where there are none.
  pictures.splice(pictures.findIndex(one => one.picture_id === "own"), 1);
  for (const [files, next] of [[changes, "coding-reading--after"], [[], "coding-fork-line"]] as const) {
    changes = [...files];
    await page.comeBack();
    // Told to read again, the page still shows the round as it was: measured only once what is to stand next does.
    const below = `(()=>{let next=${views};do next=next?.nextElementSibling;while(next&&!next.getBoundingClientRect().height);return next;})()`;
    await page.waitFor(`${below}?.matches('.${next}') && ${loaded}`, 30_000);
    const room = await page.evaluate<number>(`${below}.getBoundingClientRect().top-Math.max(...${shots}.map(one=>one.querySelector('figcaption').getBoundingClientRect().bottom))`);
    assert.ok(room >= 0, `${next} stands ${room}px under the words`);
  }
});
