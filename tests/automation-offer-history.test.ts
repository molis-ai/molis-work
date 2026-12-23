import "./fixtures/host-provisions-source.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { changeOfferRecord, readOfferRecord } from "../apps/local-host/src/automation-recommender/index.ts";

test("later project suggestions cannot evict the first reminder or an undoable adoption", async t => {
  const home = await mkdtemp(join(tmpdir(), "offer-history-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, "config"));
  const subject = { actor: "person", project: "project", incarnation: "current" };
  const told = Array.from({ length: 501 }, (_, i) => i.toString(16).padStart(64, "0"));
  const adoptions = Array.from({ length: 21 }, () => ({ adoption_id: randomUUID(), at: new Date().toISOString(), undone: false,
    skills: [{ install_id: "demo", skill_id: "review", title: "Review", revision: 1, restore: "inherit" as const }] }));
  changeOfferRecord(home, subject, record => ({ next: { ...record, told, adoptions }, result: undefined }));
  const record = readOfferRecord(home, subject);
  assert.deepEqual(record.told, told);
  assert.deepEqual(record.adoptions, adoptions);
});
