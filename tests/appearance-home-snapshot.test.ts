import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createHomeSnapshot, createMolisWorkLocalHost, homeStores, restoreHomeSnapshot, type HomeSnapshotManifest } from "@molis-ai/molis-work-app-local-host/testing";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { APPEARANCE_READ_PERMISSION, APPEARANCE_WRITE_PERMISSION, appearanceSelectionActions as actions } from "@molis-ai/molis-work-contracts/platform/ui";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { createAppearanceOwner, UI_LOCALE_RELATIVE_PATH } from "@molis-ai/molis-work-service-appearance";
import { smallSnapshotHome } from "./fixtures/home-snapshot-small.js";

const caller: ActionCallContext = { actor_id: "appearance-person", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" },
  permissions: [APPEARANCE_READ_PERMISSION, APPEARANCE_WRITE_PERMISSION] };
const isLocale = (value: unknown): value is "zh" | "en" => value === "zh" || value === "en";

function openAppearance(home: string) {
  const unexpectedFailure = (error: unknown) => { throw error; };
  const owner = createAppearanceOwner(home, { locale: { defaultLocale: "zh", isSupported: isLocale,
    readFailed: (_, error) => unexpectedFailure(error), writeFailed: (_, error) => unexpectedFailure(error), writeSucceeded() {} },
  listenerFailed: unexpectedFailure });
  const dispatcher = new ActionService(), unregister = dispatcher.registerProvider(owner.provider());
  return { owner, client: bindActionClient(dispatcher, () => caller), close: () => { owner.close(); unregister(); } };
}

test("FSS-14 FSS-27 FSS-71 a Home snapshot and restore carry the appearance choice in home.db and the language beside it", { timeout: 60_000 }, async t => {
  const { home, snapshot } = await smallSnapshotHome(t);
  const host = createMolisWorkLocalHost({ homeDirectory: home, completeText: null });
  await host.close();
  const chosen = { skin: { id: "folio", revision: 1 }, font: { policy: "follow-skin" }, mono: null } as const;
  const initial = openAppearance(home);
  t.after(initial.close);
  initial.owner.locale.remember("en");
  await initial.client.invoke(actions.apply, { choice: { kind: "selection", selection: chosen } });
  initial.close();

  assert.equal(homeStores().get("interface"), undefined, "the choice lives in home.db, not in a file of its own");
  assert.equal(homeStores().get(UI_LOCALE_RELATIVE_PATH)?.owner, "horizontal/appearance");
  assert.equal((await createHomeSnapshot({ homeDirectory: home, destination: snapshot })).status, "created");
  const manifest: HomeSnapshotManifest = JSON.parse(await readFile(join(snapshot, "manifest.json"), "utf8"));
  const entry = manifest.entries.find(item => item.path === UI_LOCALE_RELATIVE_PATH);
  assert.ok(entry?.kind === "file");
  assert.deepEqual(await readFile(join(snapshot, "data", entry.path)), await readFile(join(home, UI_LOCALE_RELATIVE_PATH)));

  const newer = openAppearance(home);
  t.after(newer.close);
  newer.owner.locale.remember("zh");
  await newer.client.invoke(actions.apply, { choice: { kind: "restore" } });
  newer.close();

  assert.equal((await restoreHomeSnapshot({ homeDirectory: home, source: snapshot })).status, "restored");
  const restored = openAppearance(home);
  t.after(restored.close);
  assert.equal(restored.owner.locale.read(), "en");
  assert.deepEqual((await restored.client.invoke(actions.get, {})).selection, chosen);
});
