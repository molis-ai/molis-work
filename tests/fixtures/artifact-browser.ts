import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { DEMO_PROJECT_ID } from "@molis-ai/molis-work-app-local-host";
import { catalogFixtureBoard, openFixtureBoard } from "./demo-seed.js";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { openProjectVersionStores } from "@molis-ai/molis-work-app-local-host";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./local-web-core.js";
import { installProducers } from "./installed-producers.js";
import { pinnedArtifact } from "./artifacts.js";
import { keepLibraryVersion } from "./library-versions.js";
import { GoalProjectApplication } from "./goal-application.js";

const directory = mkdtempSync(join(tmpdir(), "molis-work-ar3-browser-"));
const home = join(directory, "home");
writeFileSync(join(directory, "result.txt"), "AR3 browser fixture: 原始结果内容，打开不会改变 Goal。\n");
await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
const databasePath = await catalogFixtureBoard(home);
const store = openFixtureBoard(home, databasePath);
const coordinator = new GoalProjectApplication(store), library = openProjectVersionStores(store);
coordinator.goals.commands.createGoal(DEMO_PROJECT_ID, {
  goal_id: "AR3-REFERENCE", title: "结果引用迁移验收（测试数据）", outcome: "点击结果文件，读取原始内容",
  why: "确认重组没有改变已有操作", business_logic: "打开文件不改变 Goal 状态",
  definition_state: "accepted", decomposition_state: "closed_leaf",
  acceptance_criteria: [{ criterion_id: "AR3-REF-C1", statement: "结果文件可以打开", decision_method: "inspection",
    pass_condition: "读到原始中文内容", required_evidence: ["artifact"] }],
}, { actor_id: "fixture-user", idempotency_key: "fixture-goal" });
for (const [key, locator] of [["file", "project://result.txt"], ["opaque", "artifact://opaque-reference-ar3"], ["external", "https://example.com/report"]]) {
  coordinator.goalInputs.register({ binding_id: `fixture-${key}`, project_id: DEMO_PROJECT_ID, goal_id: "AR3-REFERENCE", input_name: `结果引用 ${key}`,
    source_type: "reference", source_ref: locator, snapshot_digest: null, state: "confirmed", reason: "fixture", created_by: "fixture-user",
    created_at: new Date().toISOString() });
}
const producer = { plugin_id: "75b9e3e9-03f5-40c1-9b29-b9dbcbad7fb3", binding_signature: "fixture-signature" };
const artifact_type_id = "a62a1b3e-2c8c-4874-ba2f-9e1932865d15";
installProducers(store.db, { plugin_id: producer.plugin_id, artifact_types: [artifact_type_id] });
const ledger = createContextLedger(store.db, { authorize: () => true });
const scope = { kind: 'personal' as const, id: DEMO_PROJECT_ID };
for (const [artifact_id, version, title, key] of [
  ["架构迁移核对报告（测试数据）", 1, "原始结果：目标、证据和引用保持不变", "input"],
  ["架构迁移核对报告（测试数据）", 2, "第二版补充了包边界检查", "output"],
  ["导入检查记录（测试数据）", 1, "来源引用不可用时保留原始元数据"],
] as const) {
  // The 成果库 keeps the body in the Home the server reads (batch 111-3b).
  const { artifact } = await keepLibraryVersion(home, library.artifacts, { ...pinnedArtifact(title), project_id: DEMO_PROJECT_ID, artifact_id, version,
    actor_id: "fixture-user", artifact_type_id, schema_version: 1, producer,
    payload: { title, sections: ["公开 API", "精确版本引用", "现有功能核对"], synthetic: true },
    metadata: { source: "本地验收数据，不是真实项目结论" } });
  if (!key) continue;
  const type = key === "input" ? "goal.input" : "goal.output";
  ledger.commands.put({ actor_id: 'fixture-user', scope }, { key, type, cause: 'Explicit fixture relation',
    source: { module: 'plugins', plugin_id: '1bb0edb2-133e-4ec8-a8aa-f6461b1ba891', object_type: 'goal', id: 'AR3-REFERENCE', version: null, scope },
    target: { module: 'artifacts', id: artifact.version_uuid, version: null, scope } });
}
store.close();
const server = createMolisWorkWebServer({ databasePath, projectId: DEMO_PROJECT_ID, projectRoot: directory,
  homeDirectory: home, controlToken: "ar3-fixture-control-token-local-only-0123456789" });
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (typeof address === "object" && address) console.log(JSON.stringify({ url: `http://127.0.0.1:${address.port}/goals/AR3-REFERENCE`, directory }));
});
process.on("SIGINT", () => server.close(() => process.exit(0)));
