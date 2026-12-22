import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import type { codingDraft, DraftPorts } from "../plugins/native/coding/src/browser/draft.js";
import { codingModule } from "./coding-piece.js";

// What a Coding page saves with the words typed into it, and what it takes over of the choices saved elsewhere. The shipped module
// runs here with the session's service as a list of saves the test answers.
function page() {
  const words = new Map<string, string>(), storage = { getItem: (key: string) => words.get(key) ?? null, setItem: (key: string, value: string) => words.set(key, value), removeItem: (key: string) => words.delete(key) };
  const context = vm.createContext({ structuredClone, sessionStorage: storage, localStorage: storage, document: { createElement: () => ({}), documentElement: {} } });
  const { codingDraft: mount } = vm.runInContext(codingModule("draft"), context) as { codingDraft: typeof codingDraft };
  const maps = { materials: new Map<string, unknown>(), character: new Map<string, unknown>(), character_skill_ids: new Map<string, unknown>() };
  const saves: { body: unknown; answer: PromiseWithResolvers<void> }[] = [];
  const held: unknown[] = [];
  const draft = mount({
    hold: async (_id, change) => { held.push(JSON.parse(JSON.stringify(change))); },
    lifetime: { timeout: () => 0, clearTimeout: () => {}, listen: () => {} }, input: { value: "" } as HTMLTextAreaElement, current: () => "s", key: id => id, onTheWay: () => undefined, premise: () => 0, confirmed: () => undefined,
    write: (_id, body) => { const answer = Promise.withResolvers<void>(); saves.push({ body: JSON.parse(JSON.stringify(body)), answer }); return answer.promise; },
    questions: new Map(), choices: [{ materials: maps.materials }, { character: maps.character, character_skill_ids: maps.character_skill_ids }],
  } satisfies DraftPorts);
  const saved = (materials: string[], character: string | null = null, character_skill_ids?: string[]) => ({ materials, character, character_skill_ids });
  draft.adoptChoices("s", saved(["one"], "writer", ["a"]), draft.choicesAsOf("s"));
  draft.claim("s", "");
  /** Saves `text` and answers the save it sends. */
  const save = async (text: string) => { const at = saves.length, done = draft.save("s", text); await t(); saves[at]!.answer.resolve(); await done; return saves[at]!.body; };
  return { draft, maps, saves, saved, save, held };
}
const t = () => new Promise(resolve => setImmediate(resolve));

test("words are saved alone; a choice changed here goes with the next save once, and one changed elsewhere is taken over", async () => {
  const { draft, maps, saved, save } = page();
  assert.deepEqual(await save("hello"), { draft: "hello" });
  maps.materials.set("s", ["one", "two"]);
  assert.deepEqual(await save("hello"), { draft: "hello", materials: ["one", "two"] });
  assert.deepEqual(await save("hello there"), { draft: "hello there" }, "the session has it: it is not sent again over a newer one");
  assert.equal(draft.adoptChoices("s", saved(["three"], "writer", ["a"]), draft.choicesAsOf("s")), true);
  assert.deepEqual(maps.materials.get("s"), ["three"]);
  assert.deepEqual(await save("hello again"), { draft: "hello again" });
});

test("a choice changed here and not saved yet is kept over one changed elsewhere, and a character goes with its skills", async () => {
  const { draft, maps, saved, save } = page();
  maps.character.set("s", "editor");
  draft.adoptChoices("s", saved(["two"], "writer", ["b"]), draft.choicesAsOf("s"));
  assert.deepEqual([maps.materials.get("s"), maps.character.get("s"), maps.character_skill_ids.get("s")], [["two"], "editor", ["a"]]);
  assert.deepEqual(await save("hello"), { draft: "hello", character: "editor", character_skill_ids: ["a"] });
});

test("a read that set out before a choice was saved does not take it back", async () => {
  const { draft, maps, saves, saved } = page();
  const before = draft.choicesAsOf("s");
  maps.materials.set("s", ["two"]);
  const first = draft.save("s", "hello"), second = draft.save("s", "hello there");
  await t();
  saves[0]!.answer.resolve();
  await first; await t();
  assert.deepEqual(saves[1]!.body, { draft: "hello there" }, "a save waiting its turn does not send again what the one before settled");
  assert.equal(draft.adoptChoices("s", saved(["one"], "writer", ["a"]), before), false, "it has to be read again");
  assert.deepEqual(maps.materials.get("s"), ["two"]);
  saves[1]!.answer.resolve();
  await second;
});

test("a displaced message is kept with the identity its send goes under, and a first read that shows that send lets it go", async () => {
  const { draft, held } = page(), box = draft.adapter("s").held!, text = "  第一段\n\n原样 ";
  draft.sending("s", "send-1");
  await box.keep({ id: "send-1", text });
  await box.keep({ id: "other", text: "更早的一条" });
  draft.identified("s", "input-1");
  await t();
  assert.deepEqual(held, [{ keep: { id: "send-1", text } }, { keep: { id: "other", text: "更早的一条" } }, { keep: { id: "send-1", text, input: "input-1" } }]);
  await box.keep({ id: "send-1", text });
  assert.deepEqual(held.at(-1), { keep: { id: "send-1", text, input: "input-1" } }, "whichever comes first, the words or their identity");
  // The page is loaded again.
  const next = page(), saved = [{ id: "other", text: "更早的一条" }, { id: "send-1", text, input: "input-1" }];
  const words = async () => JSON.parse(JSON.stringify(await next.draft.adapter("s").held!.read()));
  next.draft.claim("s", "", saved, () => false);
  assert.deepEqual(await words(), saved.map(({ id, text }) => ({ id, text })), "not shown by the session: offered, exactly as written");
  next.draft.claim("s", "", saved, input => input === "input-1");
  assert.deepEqual(await words(), [{ id: "other", text: "更早的一条" }]);
  await t();
  assert.deepEqual(next.held, [{ drop: "send-1" }]);
});
