import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { memoryServiceHome } from "./fixtures/memory-service-home.js";

// MR-11 (specs/memory-redesign): a service provider's key is refused wherever a request could carry it, and nothing of the
// request is stored. Put together here, so that this file holds no key shape itself.
const KEYS = { OpenAI: ["sk-proj-", "abcdefghijklmnopqrstu12345"].join(""), DeepSeek: ["sk-", "a1b2".repeat(8)].join("") };
const person = (operation_id: string): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui", person: true, purpose: "management", operation_id });

for (const [provider, KEY] of Object.entries(KEYS)) test(`a provider's key is refused in a memory, an edit, a suggestion and its reason, and nothing of it is stored (${provider})`, async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] }), service = await f.open(), project = { kind: "convention" } as const;
  const kept = (await service.write(person("kept"), { ...project, text: "Deploys wait for the smoke test" })).memory!;
  const waiting = await service.propose(person("waiting"), { ...project, text: "Releases need two reviews", basis: "explicit", why: "Said twice this week", from: "work" });
  const stored = async () => ({ memories: await f.raw().list(), suggestions: await f.raw().candidates.list(),
    notes: f.ledger().candidates(LOCAL_PERSON_ACTOR_ID), changes: f.ledger().changes(LOCAL_PERSON_ACTOR_ID, 100) }), before = await stored();

  assert.equal((await service.write(person("write"), { ...project, text: `The key is ${KEY}` })).outcome, "refused");
  assert.equal((await service.write(person("task"), { ...project, text: "Deploys use the shared key", applies: { task: `calling with ${KEY}` } })).outcome, "refused");
  const assistant: MemoryCaller = { ...person("said"), consumer: "assistant", person: false, current_scene: "assistant" };
  assert.equal((await service.write(assistant, { ...project, text: "Use the key", said: `Use the key ${KEY}` }, { originals: [`Use the key ${KEY}`] })).outcome, "refused");
  const refused = { code: "MEMORY_NOT_ACCEPTED" };
  await assert.rejects(service.change(person("edit"), { action: "update", memory_id: kept.memory_id, text: `Deploys use ${KEY}` }), refused);
  await assert.rejects(service.propose(person("suggest"), { ...project, text: `Deploys use ${KEY}`, basis: "explicit", why: "Said today", from: "work" }), refused);
  await assert.rejects(service.propose(person("reason"), { ...project, text: "Deploys use the shared key", basis: "explicit", why: `They pasted ${KEY}`, from: "work" }), refused);
  await assert.rejects(service.accept(person("accept"), waiting.candidate_id, { text: `Releases use ${KEY}` }), refused);

  assert.deepEqual(await stored(), before);
  await f.close();
  for (const file of await readdir(f.home, { recursive: true, withFileTypes: true })) if (file.isFile())
    assert.ok(!(await readFile(join(file.parentPath, file.name))).includes(KEY), `${file.name} holds the key`);
});
