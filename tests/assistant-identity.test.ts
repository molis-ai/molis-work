import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  ASSISTANT_COLORS, ASSISTANT_IDENTITY_SETTING, ASSISTANT_PICTURE_BYTES, ASSISTANT_PICTURE_SETTING, ASSISTANT_SHAPES, DEFAULT_ASSISTANT_IDENTITY, faceOfName, isAssistantIdentity,
  type AssistantIdentity,
} from "@molis-ai/molis-work-contracts/services/assistant-identity";
import { AssistantStore, assistantIdentity, assistantIdentityReplica, assistantPicture } from "@molis-ai/molis-work-app-local-host/testing";
import { openTestHome } from "./fixtures/test-home.js";
import { CATEGORY_COLOR_IDS } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installTextForTest, t } from "@molis-ai/molis-work-plugin-sdk/ui";

const ACTOR = "web-user", SPACE = "space-1";
const met: AssistantIdentity = { name: "阿笺", face: { shape: "pot", color: "green" }, picture: null, manner: "gentle", call: "林禾", met_on: "2026-12-31" };
/** The first bytes of a PNG are enough of one here. */
const png = Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), Buffer.alloc(40, 7)]);
const picture = { sha256: createHash("sha256").update(png).digest("hex"), png: png.toString("base64") };

function opened() {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  const write = (key: string, value: unknown, actor = ACTOR) => store.preferences.transaction({ actor_id: actor, project_id: null } as never,
    tx => tx.writeChange({ key, layer: "personal", change: { set: value as never } }));
  return { db, store, write };
}

test("117-6 nobody has named it until the person does, and a name is kept exactly as it was typed", () => {
  const { store, write } = opened();
  assert.deepEqual(store.preferences.identity(ACTOR), DEFAULT_ASSISTANT_IDENTITY);
  for (const name of ["阿笺", "R2-D2", "{assistant}", "<b>Ada</b>", "🫖 茶", "名".repeat(40), "🫖".repeat(40)]) {
    write(ASSISTANT_IDENTITY_SETTING, { ...met, name });
    assert.equal(store.preferences.identity(ACTOR).name, name);
  }
  assert.deepEqual(store.preferences.identity("somebody-else"), DEFAULT_ASSISTANT_IDENTITY, "each person's is their own");
});

test("117-6 what is not a name, a shape or a picture is refused and leaves the last one", () => {
  const { store, write } = opened();
  write(ASSISTANT_IDENTITY_SETTING, met);
  for (const wrong of [{ ...met, name: " 阿笺" }, { ...met, name: "名".repeat(41) }, { ...met, name: "两\n行" }, { ...met, call: 3 }, { ...met, manner: "rude" }, { ...met, met_on: "today" },
    { ...met, face: { shape: "cat", color: "green" } }, { ...met, face: { shape: "pot", color: "pink" } }, { ...met, face: null, picture: picture.sha256 }, { ...met, more: 1 }])
    assert.throws(() => write(ASSISTANT_IDENTITY_SETTING, wrong), { code: "assistant.setting_invalid" });
  assert.deepEqual(store.preferences.identity(ACTOR), met);
  for (const wrong of [{ ...picture, sha256: "0".repeat(64) }, { ...picture, png: Buffer.from("<svg/>").toString("base64") },
    (() => { const big = Buffer.concat([png, Buffer.alloc(ASSISTANT_PICTURE_BYTES)]); return { sha256: createHash("sha256").update(big).digest("hex"), png: big.toString("base64") }; })()])
    assert.throws(() => write(ASSISTANT_PICTURE_SETTING, wrong), { code: "assistant.setting_invalid" });
  write(ASSISTANT_PICTURE_SETTING, picture);
  assert.deepEqual(store.preferences.picture(ACTOR), picture);
});

test("117-6 the same name always gives the same look, in colours the skin has", () => {
  assert.deepEqual(faceOfName("阿笺"), faceOfName("阿笺"));
  assert.deepEqual(ASSISTANT_COLORS.filter(color => !CATEGORY_COLOR_IDS.includes(color)), []);
  const seen = Array.from({ length: 400 }, (_, index) => faceOfName("name " + index));
  assert.equal(new Set(seen.map(face => face.shape)).size, ASSISTANT_SHAPES.length);
  assert.equal(new Set(seen.map(face => face.color)).size, ASSISTANT_COLORS.length);
  assert.ok(isAssistantIdentity({ ...met, face: faceOfName("") }));
});

test("117-6 the name, the look and the picture follow the person to another device, and nothing else of the Assistant's does", () => {
  const here = opened(), there = opened(), replica = (db: DatabaseSync, changed?: () => void) => assistantIdentityReplica(db as never, SPACE, () => {}, changed);
  here.store.setSetting(ACTOR, "budgets", "{}");
  here.write(ASSISTANT_IDENTITY_SETTING, met);
  here.write(ASSISTANT_PICTURE_SETTING, picture);
  here.write(ASSISTANT_IDENTITY_SETTING, { ...met, name: "别人的" }, "somebody-else");
  const keys = () => (here.db.prepare("SELECT DISTINCT key FROM personal_assistant_identity_replica_changes ORDER BY key").all() as { key: string }[]).map(row => row.key);
  assert.deepEqual(keys(), ["identity", "picture"]);
  const out = replica(here.db), into = replica(there.db);
  for (let revision = 1, next = out.next(); next; next = out.next(), revision++) {
    assert.ok(revision < 5, "two records, sent once each");
    out.acknowledge(next.key, next.operationId, revision);
    into.receive({ key: next.key, operationId: next.operationId, revision, value: next.value } as never);
  }
  assert.deepEqual(there.store.preferences.identity(ACTOR), met);
  assert.deepEqual(there.store.preferences.picture(ACTOR), picture);
});

const PACK = { owner: "workbench", locale: "en", messages: { "workbench.sample.ask": "Ask {assistant} about {thing}", "workbench.sample.none": "An AI tool" } };
test("117-6 the platform fills its name in any sentence that has a place for it, and nobody passes it", async context => {
  const named = (name?: string) => {
    const off = installTextForTest({ packs: [PACK], locale: "en", ...(name === undefined ? {} : { assistantName: () => name }) } as never);
    try { return [t.text("workbench.sample.ask", { thing: "tea" }), t("workbench.sample.ask", { thing: "tea", assistant: "someone else" }), t.text("workbench.sample.none")]; }
    finally { off(); }
  };
  assert.deepEqual(named("Juno"), ["Ask Juno about tea", "Ask Juno about tea", "An AI tool"]);
  assert.equal(named("{thing}")[0], "Ask {thing} about tea", "a name is never read again as a slot");
  assert.equal(named("<b>")[1], "Ask &lt;b&gt; about tea");
  assert.equal(named()[0], "Ask Assistant about tea");
  context.diagnostic("one place fills it: withAssistantName");
});

// Last: a Home installs the pages' own words for the rest of the process.
test("117-6 the pages of a Home say the name it has now, and serve only the picture chosen now", async t => {
  const { host, home, origin } = await openTestHome(t), { preferences } = host.assistantStore!();
  // The Host hears of a change once it is committed.
  const heard = () => new Promise(resolve => setImmediate(resolve));
  assert.equal(assistantIdentity(home).name, "");
  preferences.saveIdentity(ACTOR, met); await heard();
  assert.deepEqual(assistantIdentity(home), met);
  const page = async () => (await fetch(origin + "/settings/names", { headers: { accept: "text/html" } })).text();
  assert.ok((await page()).includes("阿笺"), "what the Host draws says it too");
  // The record came from another device before the picture it names did.
  preferences.saveIdentity(ACTOR, { ...met, picture: picture.sha256 }); await heard();
  assert.deepEqual(assistantIdentity(home), met, "its shape stands until the picture is here");
  preferences.transaction({ actor_id: ACTOR, project_id: null } as never, tx => tx.writeChange({ key: ASSISTANT_PICTURE_SETTING, layer: "personal", change: { set: picture as never } }));
  preferences.saveIdentity(ACTOR, { ...met, name: "小舟", picture: picture.sha256 }); await heard();
  assert.equal(assistantIdentity(home).name, "小舟");
  assert.deepEqual(assistantPicture(home, picture.sha256), png);
  assert.equal(assistantPicture(home, "0".repeat(64)), null);
  preferences.saveIdentity(ACTOR, met); await heard();
  assert.equal(assistantPicture(home, picture.sha256), null, "taken off, it is no longer served");
});
