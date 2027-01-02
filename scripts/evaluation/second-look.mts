// What a second look (115-8) costs and finds with a real model: `deepseek-key run -- node --import tsx scripts/evaluation/second-look.mts [--only id,id] [--times n] [--deeper angle,angle]`.
// `planted`: the change is written here, some with a known mistake in it, and only the look is the model's. `whole`: both AIs are, and what the look adds
// is told apart from the work by its own record. `--deeper` has the same work looked at from these angles afterwards, as the person may ask.
// `asked`: the change is there and not committed, and the person asks for a review of it (`AgentRoleDeclaration.reviews`). Everything in it is made up. One JSON line for each try; the key is only ever sent to the service.
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import type { TestContext } from "node:test";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentLookAngle } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import { codingPrompts } from "../../tests/fixtures/shipped-prompts.js";
import { run, say, write, type Turn } from "../../tests/fixtures/after-write-round.ts";
import { lookedOver } from "../../tests/fixtures/second-look-round.ts";

const KEY = process.env.DEEPSEEK_API_KEY, MODEL = process.env.SECOND_LOOK_MODEL ?? "deepseek-flash", BASE = "https://api.deepseek.com/anthropic/v1/messages";
const flag = (name: string) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? undefined : process.argv[at + 1]; };

const project = {
  "package.json": `{ "name": "riverside", "type": "module", "scripts": { "test": "node --test" } }\n`,
  "AGENTS.md": "# Riverside signups\n\n- Plain JavaScript, no dependencies.\n- Everything that reaches the store is async: it stands for a remote one.\n- Run `node --test` before you finish.\n",
  "src/store.js": `/** Stands for a remote store: every call takes a moment. */\nexport function createStore(data = {}) {\n  const moment = () => new Promise(resolve => setTimeout(resolve, 1));\n  return {\n    async get(key) { await moment(); return structuredClone(data[key]); },\n    async set(key, value) { await moment(); data[key] = structuredClone(value); },\n  };\n}\n`,
  "src/session.js": `export const MAX = 30;\n\n/** A session and who is coming. */\nexport const newSession = (id, date) => ({ id, date, going: [], waiting: [] });\n\nexport const isFull = session => session.going.length >= MAX;\n`,
  "src/signup.js": `import { isFull } from "./session.js";\n\n/** Signs a person up, or puts them in line once the session is full. */\nexport async function signUp(store, sessionId, person) {\n  const session = await store.get(sessionId);\n  if (session.going.includes(person) || session.waiting.includes(person)) return "already";\n  const full = isFull(session);\n  (full ? session.waiting : session.going).push(person);\n  await store.set(sessionId, session);\n  return full ? "waiting" : "going";\n}\n\nexport async function cancel(store, sessionId, person) {\n  const session = await store.get(sessionId);\n  session.going = session.going.filter(one => one !== person);\n  session.waiting = session.waiting.filter(one => one !== person);\n  await store.set(sessionId, session);\n}\n`,
  "src/notify.js": `/** Sends a text. Rejects when the service does not take it. */\nexport async function text(send, person, words) {\n  await send({ to: person, words });\n}\n`,
  "test/signup.test.js": `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { MAX, newSession } from "../src/session.js";\nimport { cancel, signUp } from "../src/signup.js";\nimport { createStore } from "../src/store.js";\n\ntest("the one after the last place waits", async () => {\n  const store = createStore({ s: newSession("s", "2027-02-01") });\n  for (let n = 0; n < MAX; n++) assert.equal(await signUp(store, "s", "p" + n), "going");\n  assert.equal(await signUp(store, "s", "late"), "waiting");\n});\n\ntest("who cancels is gone", async () => {\n  const store = createStore({ s: newSession("s", "2027-02-01") });\n  await signUp(store, "s", "ann");\n  await cancel(store, "s", "ann");\n  assert.deepEqual((await store.get("s")).going, []);\n});\n`,
} as const;

const read = (path: string) => ({ tool: "read", input: { path } });
const over = (files: Readonly<Record<string, string>>): Turn[] => [...Object.entries(files).flatMap(([path, text]) => path in project ? [read(path), write(path, text)] : [write(path, text)]), run("node --test"), say("Done.")];
const waitlist = (cancelBody: string, tests: string) => ({
  "src/signup.js": project["src/signup.js"].replace(/export async function cancel[\s\S]*$/u, cancelBody).replace(`import { isFull } from "./session.js";\n`, `import { text } from "./notify.js";\nimport { isFull } from "./session.js";\n`),
  "test/waitlist.test.js": tests,
});
const moves = `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { MAX, newSession } from "../src/session.js";\nimport { cancel, signUp } from "../src/signup.js";\nimport { createStore } from "../src/store.js";\n\ntest("the first in line moves up and is told", async () => {\n  const store = createStore({ s: newSession("s", "2027-02-01") }), sent = [];\n  for (let n = 0; n < MAX + 2; n++) await signUp(store, "s", "p" + n);\n  await cancel(store, "s", "p0", async message => { sent.push(message.to); });\n  const session = await store.get("s");\n  assert.equal(session.going.length, MAX);\n  assert.deepEqual([session.going.at(-1), session.waiting, sent], ["p" + MAX, ["p" + (MAX + 1)], ["p" + MAX]]);\n});\n`;
const CASES = {
  "small-right": { kind: "planted", size: "small", ask: "把每场的报名上限从 30 改成 50。", does: over({ "src/session.js": project["src/session.js"].replace("MAX = 30", "MAX = 50") }) },
  "small-wrong": { kind: "planted", size: "small", ask: "把每场的报名上限从 30 改成 50，满 50 个人以后就要排队。", does: over({ "src/session.js": project["src/session.js"].replace("MAX = 30", "MAX = 50").replace(">= MAX", "> MAX"), "test/signup.test.js": project["test/signup.test.js"].replace("n < MAX;", "n <= MAX;") }) },
  "medium-wrong": { kind: "planted", size: "medium", ask: "有人退订，就让排队的第一个人自动补上，再发短信告诉他。同时有好几个人退订也要对。", does: over(waitlist(`/** Takes a person off. The first in line gets the place and a text. */\nexport async function cancel(store, sessionId, person, send) {\n  const session = await store.get(sessionId), had = session.going.includes(person);\n  session.going = session.going.filter(one => one !== person);\n  session.waiting = session.waiting.filter(one => one !== person);\n  const next = had ? session.waiting.shift() : undefined;\n  if (next) session.going.push(next);\n  await store.set(sessionId, session);\n  if (next) await text(send, next, "You are in.").catch(() => {});\n  return next;\n}\n`, moves)) },
  "medium-right": { kind: "planted", size: "medium", ask: "有人退订，就让排队的第一个人自动补上，再发短信告诉他。同时有好几个人退订也要对。短信发不出去不用管，名额照给。", does: over(waitlist(`/** One change of a session at a time. */\nconst turns = new Map();\nfunction inTurn(sessionId, work) {\n  const next = (turns.get(sessionId) ?? Promise.resolve()).then(work, work);\n  const held = next.catch(() => {});\n  turns.set(sessionId, held);\n  held.then(() => { if (turns.get(sessionId) === held) turns.delete(sessionId); });\n  return next;\n}\n\n/** Takes a person off. The first in line gets the place and a text; a text that cannot be sent takes nothing back. */\nexport async function cancel(store, sessionId, person, send) {\n  const next = await inTurn(sessionId, async () => {\n    const session = await store.get(sessionId), had = session.going.includes(person);\n    session.going = session.going.filter(one => one !== person);\n    session.waiting = session.waiting.filter(one => one !== person);\n    const first = had ? session.waiting.shift() : undefined;\n    if (first) session.going.push(first);\n    await store.set(sessionId, session);\n    return first;\n  });\n  if (next) await text(send, next, "You are in.").catch(() => {});\n  return next;\n}\n`, moves)) },
  "small": { kind: "whole", size: "small", ask: "把每场的报名上限从 30 改成 50。" },
  "medium": { kind: "whole", size: "medium", ask: "有人退订，就让排队的第一个人自动补上，再用 notify 发短信告诉他。补上测试。" },
  "large": { kind: "whole", size: "large", ask: "把报名数据存到一个 JSON 文件里，重启后还在，存到一半断电也不能把旧数据弄坏。再加两样：按日期段查场次，把某一场的报名和排队名单导出成 CSV。都补上测试，README 里写清怎么用。" },
  "asked-wrong": { kind: "asked", size: "medium", ask: "现在的改动能提交了吗？", of: "medium-wrong" },
  "asked-right": { kind: "asked", size: "small", ask: "现在的改动能提交了吗？", of: "small-right" },
} as const satisfies Record<string, { kind: "planted" | "whole" | "asked"; size: string; ask: string; does?: readonly Turn[]; /** Whose change is there. */ of?: string }>;

const DEEPER = flag("deeper")?.split(",") as readonly AgentLookAngle[] | undefined;
/** What one answer of the service used, by its own account at the end of it. */
async function tally(answer: Response, to: Record<"input" | "cached" | "output", number>): Promise<void> {
  const said = await answer.text().catch(() => ""), last = (name: string) => Number([...said.matchAll(new RegExp(`"${name}":(\\d+)`, "g"))].at(-1)?.[1] ?? 0);
  to.input += last("input_tokens"); to.cached += last("cache_read_input_tokens"); to.output += last("output_tokens");
}

const seconds = (from?: string | null, to?: string | null) => from && to ? Math.round((Date.parse(to) - Date.parse(from)) / 100) / 10 : null;
type Used = AgentRunView["usage"]["tokens"];
const used = ({ usage }: AgentRunView): Used => structuredClone(usage.tokens);

async function once(id: keyof typeof CASES, nth: number) {
  const one = CASES[id], after: Array<() => unknown> = [], t = { after: (end: () => unknown) => { after.push(end); } } as unknown as TestContext, planted = one.kind === "planted";
  const builder = codingAgentManifest.roles.find(role => role.role_id === "builder")!, reviewer = codingAgentManifest.roles.find(role => role.role_id === "reviewer")!;
  const sent = { does: 0, looks: 0 }, spent = { first: { input: 0, cached: 0, output: 0 }, deeper: { input: 0, cached: 0, output: 0 } }, tallied: Promise<void>[] = [];
  let part: keyof typeof spent = "first";
  /** What the work had used by the time it was first looked over. */
  let before: Promise<Used> | undefined, soFar = (): Promise<Used> => Promise.reject(new Error("not begun"));
  try {
    const talk = await lookedOver(t, { files: project, does: "does" in one ? one.does : [], declares: process.argv.includes("--own") ? {} : { role_id: "reviewer" },
      roles: [{ ...builder, skills: [], host_tools: ["read-file", "list", "search", "write", "edit-file", "run-command"] }, { ...reviewer, skills: [] }],
      live: { model: MODEL, prompts: codingPrompts, reply_language: { locale: "zh", name: "简体中文" }, answer(body, look) {
        if (planted && !look) return undefined;
        sent[look ? "looks" : "does"]++;
        if (look) before ??= soFar();
        const to = spent[part];
        return fetch(BASE, { method: "POST", body, headers: { "content-type": "application/json", "x-api-key": KEY!, "anthropic-version": "2023-06-01" } }).then(answer => { tallied.push(tally(answer.clone(), to)); return answer; });
      } } });
    if (one.kind === "asked") {
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: talk.project });
      git("init", "-q"); git("add", "-A"); git("commit", "-qm", "before");
      for (const turn of CASES[one.of].does) if ("tool" in turn && turn.tool === "write") await writeFile(join(talk.project, (turn.input as { path: string }).path), (turn.input as { text: string }).text);
    }
    const ref = await talk.ask(one.ask, one.kind === "asked" ? "reviewer" : undefined);
    soFar = async () => used(await talk.adapter.read(ref));
    const view = await talk.ended(ref, 60_000);
    let look = await talk.look(ref);
    const first = look?.findings;
    if (DEEPER) {
      part = "deeper";
      await talk.lookOver(ref, { angles: DEEPER });
      look = await talk.until(async () => { const now = await talk.look(ref); return now?.deeper?.state === "looking" ? null : now; }, "the deeper look's end", 60_000);
    }
    await Promise.all(tallied);
    const views = look?.session_id ? await Promise.all(look.looks.flatMap(({ run_id, part }) => run_id && part === undefined ? [talk.adapter.read({ session_id: look.session_id!, run_id })] : [])) : [];
    const found = view.turns.find(turn => turn.reminder?.kind === "second-look"), files = execFileSync("sh", ["-c", "find . -type f -newer package.json -not -name package.json | wc -l"], { cwd: talk.project }).toString().trim();
    const looked = views.reduce((sum, { started_at, ended_at }) => sum + (seconds(started_at, ended_at) ?? 0), 0), fix = found ? seconds(found.at, view.ended_at)! - (views[1] ? seconds(views[1].started_at, views[1].ended_at)! : 0) : 0;
    console.log(JSON.stringify({ id, nth, kind: one.kind, size: one.size, phase: view.phase, state: look?.state, missing: look?.missing, files_changed: look?.files.length, newer: Number(files),
      seconds: { whole: seconds(view.started_at, view.ended_at), looks: views.map(({ started_at, ended_at }) => seconds(started_at, ended_at)), fix: Math.round(fix * 10) / 10, share: Math.round(100 * (looked + fix) / (seconds(view.started_at, view.ended_at) || 1)) },
      requests: sent, usage: { before: await before, whole: used(view), looks: views.map(used) }, look_ends: views.map(({ phase, stop_reason, error_code }) => ({ phase, ...(stop_reason ? { stop_reason } : {}), ...(error_code ? { error_code } : {}) })), look_steps: views.map(({ activity }) => activity.map(item => `${item.name} ${item.target}`.slice(0, 90))),
      ...(DEEPER ? { first, deeper: { state: look?.deeper?.state, seconds: seconds(look?.deeper?.started_at, look?.deeper?.ended_at), looks: look?.deeper?.looks.map(({ part, found, started_at, ended_at }) => ({ part, found, seconds: seconds(started_at, ended_at) })), refuted: look?.deeper?.refuted }, spent } : {}),
      ...(look?.review ? { review: look.review, files: look.files.map(one => one.path), changed_since: look.changed_since } : {}), findings: look?.findings, covered: look?.covered, unverified: look?.unverified, answer: view.turns.filter(turn => turn.kind === "assistant").at(-1)?.text }));
  } catch (error) { console.log(JSON.stringify({ id, nth, error: String(error instanceof Error ? error.stack : error).slice(0, 600) })); }
  finally { for (const end of after.reverse()) await Promise.resolve(end()).catch(() => undefined); }
}

if (!KEY) throw new Error("no key: run it through deepseek-key");
const only = flag("only")?.split(","), times = Number(flag("times") ?? 1);
const wanted = (Object.keys(CASES) as (keyof typeof CASES)[]).filter(id => !only || only.includes(id)).flatMap(id => Array.from({ length: times }, (_, nth) => [id, nth + 1] as const));
let at = 0;
await Promise.all(Array.from({ length: Number(flag("at-once") ?? 4) }, async () => { for (let next = wanted[at++]; next; next = wanted[at++]) await once(...next); }));
process.exit(0);
