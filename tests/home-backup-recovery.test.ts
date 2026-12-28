import { managementGoals } from "./goal-management-caller.js";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { runLocalCli } from "@molis-ai/molis-work-app-local-host";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { cp, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { ArtifactsModule } from "@molis-ai/molis-work-module-artifacts";

import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import {
  createHomeSnapshot, createMolisWorkLocalHost, listRestoredOriginals, molisWorkHostProjectReference, restoreHomeSnapshot,
} from "@molis-ai/molis-work-app-local-host/testing";
import { pinnedArtifact, withBody } from "./fixtures/artifacts.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";
import { boardSnapshot } from "./fixtures/goal-application.js";

for (const copy of ["directory copy", "Home snapshot"] as const) test(`offline Home restore preserves Project, Goal history, and Artifact versions (${copy})`, async () => {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-home-recovery-"));
  const home = join(directory, "home");
  const backup = join(directory, "backup");
  try {
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    const project = await catalog.createProject({ display_name: "恢复演练项目", actor_id: "user" });
    catalog.close();
    const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
    const host = createMolisWorkLocalHost({ instanceId: "backup-source", homeDirectory: home, membersWithoutCatalog: "every shipped plugin" });
    try {
      await managementGoals(host.actionClient(reference), project.project_id).invoke(goalsActions.create, { idempotency_key: "backup-goal",
        goal_id: "retained-goal", title: "保留交接正文", outcome: "恢复后继续工作",
        why: "不能只恢复空壳", business_logic: "保留正文、关系、版本和历史", priority: 50,
      });
    } finally { await host.close(); }

    const source = new LocalProjectDatabase(project.database_path);
    const artifacts = new ArtifactsModule({ db: source.db, appendEvent: event => source.appendEvent(event), eventCursor: projectId => source.eventCursor(projectId) });
    const versions = new Map<number, string>();
    try {
      // The 成果库 keeps each body in the Home's asset store (batch 111-3b), so the backup has to carry it too.
      for (const version of [1, 2]) versions.set(version, (await keepLibraryVersion(home, artifacts, { ...pinnedArtifact(`第${version}版报告`, { kind: "item", id: "report" }, String(version)),
        project_id: project.project_id, artifact_id: "report", version, actor_id: "user",
        artifact_type_id: "example.report", schema_version: 1,
        producer: { plugin_id: "44ae035b-b4ac-4d0d-9e1f-54cb341b930f" },
        payload: { text: `第${version}版报告`, custom: [null, 7, "附件说明"] },
      })).artifact.version_uuid);
    } catch (error) { source.close(); throw error; }
    const before = boardSnapshot(source, project.project_id);
    source.close();

    if (copy === "directory copy") {
      await cp(home, backup, { recursive: true, errorOnExist: true, force: false });
      await rename(home, join(directory, "offline-original"));
      await cp(backup, home, { recursive: true, errorOnExist: true, force: false });
    } else {
      await createHomeSnapshot({ homeDirectory: home, destination: backup });
      await rename(join(home, "projects"), join(directory, "offline-projects"));
      await restoreHomeSnapshot({ homeDirectory: home, source: backup });
    }

    const restoredCatalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    try { assert.deepEqual(restoredCatalog.getProject(project.project_id), project); }
    finally { restoredCatalog.close(); }
    const restoredHost = createMolisWorkLocalHost({ instanceId: "backup-restored", homeDirectory: home, membersWithoutCatalog: "every shipped plugin" });
    try {
      const snapshot = await managementGoals(restoredHost.actionClient(reference), project.project_id).invoke(goalsActions.snapshot, {});
      assert.deepEqual(snapshot, before, "all Goal facts and event history survive, not only IDs");
      assert.equal(snapshot.goals.find(goal => goal.goal_id === "retained-goal")?.outcome, "恢复后继续工作");
    } finally { await restoredHost.close(); }
    const restored = new LocalProjectDatabase(project.database_path);
    try {
      const reader = new ArtifactsModule({ db: restored.db, appendEvent: event => restored.appendEvent(event), eventCursor: projectId => restored.eventCursor(projectId) });
      assert.deepEqual(reader.query.listArtifactVersions(project.project_id, "report").map(item => item.version).sort(), [1, 2]);
      for (const version of [1, 2]) assert.deepEqual(
        withBody(home, reader.query.getArtifactVersion(project.project_id, { version_uuid: versions.get(version)! }))?.payload,
        { text: `第${version}版报告`, custom: [null, 7, "附件说明"] },
      );
    } finally { restored.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});


test("an interrupted restore rolls back every swapped file and can be retried", async t => {
  const root = fs.realpathSync(await mkdtemp(join(tmpdir(), "restore-rollback-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const homeDirectory = join(root, "home"), source = join(root, "snapshot");
  fs.mkdirSync(homeDirectory);
  await createMolisWorkLocalHost({ homeDirectory, completeText: null }).close();
  const files = ["001-entry.txt", "002-entry.txt"].map(name => join(homeDirectory, name));
  const read = () => files.map(file => fs.readFileSync(file, "utf8"));
  for (const path of files) fs.writeFileSync(path, "saved");
  await createHomeSnapshot({ homeDirectory, destination: source });
  for (const path of files) fs.writeFileSync(path, "current");

  const move = fs.renameSync;
  let interrupted = false;
  const fault = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (!interrupted && to === files[1]) {
      interrupted = true;
      assert.equal(fs.readFileSync(files[0]!, "utf8"), "saved");
      throw Object.assign(new Error("restore write failed"), { code: "EIO" });
    }
    move(from, to);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(restoreHomeSnapshot({ homeDirectory, source }), { code: "EIO" });
  } finally {
    fault.mock.restore();
    syncBuiltinESMExports();
  }
  assert.ok(interrupted);
  assert.deepEqual(read(), ["current", "current"]);
  assert.deepEqual(await listRestoredOriginals({ homeDirectory }), []);
  await restoreHomeSnapshot({ homeDirectory, source });
  assert.deepEqual(read(), ["saved", "saved"]);
});

test("the command for removing the originals names this Home, including spaces and literal shell characters", async t => {
  const area = fs.realpathSync(await mkdtemp(join(tmpdir(), "home-originals-")));
  t.after(() => rm(area, { recursive: true, force: true }));
  const homeDirectory = join(area, "Team's $HOME"), source = join(area, "copy");
  fs.mkdirSync(homeDirectory);
  await createMolisWorkLocalHost({ homeDirectory, completeText: null }).close();
  await createHomeSnapshot({ homeDirectory, destination: source });
  const lines: string[] = [];
  t.mock.method(console, "log", (text: string) => lines.push(text));
  for (const args of [["restore", "--from", source], ["originals"]]) {
    lines.length = 0;
    assert.equal(await runLocalCli(["home", ...args, "--home", homeDirectory], {
      defaultSourceDirectory: () => homeDirectory, withCatalog: async () => assert.fail("unused"), runPlugin: async () => 0,
    }), 0);
    const [originals] = await listRestoredOriginals({ homeDirectory });
    assert.ok(originals);
    const command = lines.at(-1)!.split("\n").at(-1)!;
    // Read only the argument vector. Do not run the removal command.
    const argv = execFileSync("/bin/sh", ["-c", `set -- ${command}\nprintf '%s\\0' "$@"`], { encoding: "utf8" }).split("\0").slice(0, -1);
    assert.deepEqual(argv, ["molis-work", "home", "originals", "--remove", basename(originals.path), "--home", homeDirectory]);
    assert.ok(fs.existsSync(originals.path));
  }
});
