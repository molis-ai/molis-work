import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createWorkBriefPlugin, workBriefActions } from "@molis-ai/molis-work-plugin-work-brief";
import { createPresentationHandlers } from "../plugins/native/work-brief/dist/presentation.js";
import { BriefStore } from "../plugins/native/work-brief/dist/store.js";
import { ownerSyncFixture } from "./fixtures/plugin-sync-stores.js";
import { pageText } from "./fixtures/page-text.js";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";

test("the directory places the home brief among dated topics and marks attention on the current version", async t => {
  const home = await mkdtemp(join(tmpdir(), "work-brief-directory-"));
  const { client, manifest, close } = ownerSyncFixture(home, createWorkBriefPlugin());
  t.after(async () => { close(); await rm(home, { recursive: true, force: true }); });
  t.after(installTextForTest({ locale: "zh", packs: chinesePagePacks("work-brief") }));
  const handlers = createPresentationHandlers({ read: run => run(new BriefStore(client, "personal")),
    directory: () => { throw new Error("Listing briefs should not query their sources"); } });
  const id = manifest.plugin_uuid;
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...new Set(manifest.actions!.flatMap(action => action.action.permissions))] },
    plugins: [{
    id, actions: manifest.actions!.map(action => ({ ...action, provider: { kind: "plugin", title: "work-brief", provider_id: id }, availability: { available: true } })),
    invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!.handle({ ...caller, beforeEffect: async () => {} }, input),
  }],
  });
  await client.transaction(tx => {
    const store = new BriefStore(tx, "personal");
    const save = (brief_id: string, title: string, at: string) => {
      const brief = store.create({ brief_id, scope: title ? "topic" : "home", title }, at);
      store.append(brief, brief.revision, {
        sources: [], next: [], claims: [{ claim_id: "claim", text: "Review the release", cites: [], supplied_by: "owner" }],
        attention: brief_id === "new" ? [{ item_id: "check", subject: { kind: "risk", id: "r" }, owner_plugin_id: "", why: "Decide" }] : [],
      }, { kind: "person" }, at);
    };
    save("main", "", "2026-09-11T12:00:00Z");
    save("old", "Budget", "2026-09-10T12:00:00Z");
    save("new", "Launch", "2026-09-12T12:00:00Z");
  });
  assert.deepEqual(await boundActions.invoke(workBriefActions.directoryList, { limit: 10 }), { tools: { page: "directory", search: { key: "common.directory-list.search" },
      filters: [{ id: "state", label: { key: "common.directory-list.state" }, choices: [
        { value: "all", label: { key: "common.directory-list.all" } },
        { value: "waiting", label: { key: "common.directory-list.waiting" } },
      ] }] },
    sections: [{ rows: [
    { id: "new", title: "Launch", kind: "brief", state: "waiting" }, { id: "main", title: pageText("zh", "work-brief")("work-brief.presentation.home-title"), kind: "brief" }, { id: "old", title: "Budget", kind: "brief" },
  ] }], more: 0 });
});
