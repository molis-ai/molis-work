import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { openCoding } from "./fixtures/coding-browser.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { asideReply } from "./fixtures/background-calls.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";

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

async function openSession(t: TestContext, answer: (response: ServerResponse) => void) {
  const endpoint = await writingModel(t, answer);
  const page = await openCoding(t, "", home => seedConfiguredModels(home, [{ provider_id: "fixture", model_id: "writer" }], endpoint));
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
  // Opening the round still brings its title, its messages and the like: start from a page that has settled.
  let seen = -1, still = 0;
  await until(async () => { const now = await page.evaluate<number>("reads.length"); still = now === seen ? still + 1 : 0; seen = now; return still >= 5 || undefined; });
  await page.evaluate("reads.length=0");
  for (let at = 1; at <= 12; at++) {
    reply!.write(delta(`第 ${at} 处改动写在 \`session.ts\`。`));
    await page.waitFor(`${turn}.textContent.includes('第 ${at} 处改动写在 session.ts。')`);
  }
  assert.deepEqual(await page.evaluate("reads.filter(path=>path.includes('/api/plugins/')&&path.includes('/sessions/'))"), [], "growing text reads nothing of the session");
  assert.equal(await page.evaluate(`firstParagraph.isConnected && firstParagraph===${turn}.querySelector('p')`), true, "a closed paragraph stays the same node");
  reply!.end(CLOSE);
  await ended(runId);
  await page.waitFor(`document.querySelector('[data-run="${runId}"] .coding-run-footer')?.dataset.state !== 'live' && !document.querySelector('[data-run="${runId}"]').hasAttribute('data-live')`);
  assert.equal(await page.evaluate(`${turn}.querySelectorAll('p').length`), 2, "the finished reply reads as it was written");
});

test("CUI-01: a stream that is cut while the Host does not answer is followed again, and nothing written meanwhile is lost", { timeout: 240_000 }, async t => {
  let reply: ServerResponse | undefined;
  const opened = await openSession(t, response => { reply = response; response.write(delta("开头。\n\n")); }); if (!opened) return;
  const { page, ask } = opened;
  // The stream runs through the workbench's own fetch: cut there, and the session's next read refused once.
  await page.owner.evaluate(`(()=>{window.cut=null;window.refuse=0;window.inFlight=0;window.sessionReads=0;const inner=window.fetch;window.fetch=async(input,init)=>{const url=String(input?.url||input);
    const isSessionRead=/\\/sessions\\/[^/?]+\\?window=/.test(url);
    if(isSessionRead){window.sessionReads++;if(refuse>0){refuse--;return new Response(JSON.stringify({error:'busy'}),{status:503,headers:{'content-type':'application/json'}});}window.inFlight++;}
    let answer;try{answer=await inner(input,init);}finally{if(isSessionRead)window.inFlight--;}
    if(!url.includes('plugin-run-stream'))return answer;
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
});
