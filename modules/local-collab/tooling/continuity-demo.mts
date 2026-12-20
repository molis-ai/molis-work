/** Isolated QA only. No personal Home, model, Connector or public network. */
import { mkdir, writeFile, realpath } from "node:fs/promises";
import { resolve, join, dirname, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { openServerDatabase, Identity, ServerEvents, ContinuityService, CONTINUITY_BASE_ACTIONS, startServer, memberClientId, createImDomain, type ActionFactory } from "@molis-ai/molis-work-module-local-collab";
import { documentGenerationRoleOf } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";

const { values, positionals } = parseArgs({ options: { port: { type: "string", default: "4189" } }, allowPositionals: true });
if (positionals.length !== 1) throw Error("Pass one explicit isolated QA directory and optionally --port 0");
const directory = resolve(positionals[0]!);
const port = Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error("Invalid QA port");

// Check the existing ancestor before making or writing anything. A symlink cannot turn /tmp into a real Home.
let ancestor = directory, actual: string;
while (true) {
  try { actual = await realpath(ancestor); break; }
  catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT") || ancestor === dirname(ancestor)) throw error;
    ancestor = dirname(ancestor);
  }
}
const scratchRoots = await Promise.all([tmpdir(), "/tmp"].map(path => realpath(path)));
if (!scratchRoots.some(root => {
  const path = relative(root, actual);
  return !isAbsolute(path) && path !== ".." && !path.startsWith("../") && (path !== "" || ancestor !== directory);
})) throw Error("QA requires a dedicated directory inside the system temporary directory");
await mkdir(directory, { recursive: true, mode: 0o700 });

// This QA process owns its scratch Home and file-backed keys; it must not ask the user's Keychain or use an ambient key.
process.env.MOLIS_WORK_HOME = directory;
process.env.MOLIS_WORK_SECRET_BACKEND = "file";
delete process.env.MOLIS_WORK_ENCRYPTION_KEY;
const { MolisWorkLocalHost, molisWorkHostProjectReference, PREINSTALLED_LIST } = await import("@molis-ai/molis-work-app-local-host");
const { libraryBodyOf } = await import("@molis-ai/molis-work-module-artifacts");
const { openAssetBlobStore } = await import("@molis-ai/molis-work-storage");
const { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } = await import("@molis-ai/molis-work-app-desktop");

// The QA project is a catalog project with every shipped project plugin added, so the Host reads its members from the catalog as the
// web server does (S-partition-isolation). Reopening the QA Home finds the same project. The server shares it as `continuity-qa`.
const sharedProjectId = "continuity-qa", projectTitle = "设备接续 · 隔离实操";
const project = await withMolisWorkProjectCatalog({ homeDirectory: directory }, async catalog => {
  const existing = catalog.listProjects().find(record => record.display_name === projectTitle);
  if (existing) return existing;
  const created = await catalog.createProject({ display_name: projectTitle, actor_id: "desktop" });
  for (const { manifest } of PREINSTALLED_LIST) catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: manifest.plugin_uuid, actor_id: "desktop" });
  return created;
});
const projectId = project.project_id;
const host = new MolisWorkLocalHost({ homeDirectory: directory, completeText: null });
host.configurePersonalPlanning(directory, host.ensureWebCatalog(directory, openMolisWorkProjectCatalog).withCatalog);
const ref = molisWorkHostProjectReference({ projectId, databasePath: project.database_path });
const projectClient = host.actionClient(ref);
const ownerCaller = await host.localPersonContext(ref);
const directoryActions = (await projectClient.discover(ownerCaller)).filter(view => view.availability.available);
function exactlyOne<T>(items: readonly T[], role: string): T {
  if (items.length !== 1) throw Error(`The demo requires one available ${role} (found ${items.length})`);
  return items[0]!;
}
const permitted = CONTINUITY_BASE_ACTIONS;
const memberPermissions = [...new Set(directoryActions.filter(view => permitted.some(action => action.capability_id === view.capability_id && action.provider_id === view.provider.provider_id)).flatMap(view => view.action.permissions))];
const guide = await host.withProject(ref, async ({ artifacts }) => {
  // Reopening the QA Home keeps the version already shared with its devices.
  const line = "handoff-guide", version = 2;
  const existing = artifacts.query.listArtifactVersions(projectId, line).find(record => record.version === version);
  if (existing) return { version_uuid: existing.version_uuid };
  // Document providers can live in a partition. Their declarations describe the artifact pinned into the demo project.
  const candidates = PREINSTALLED_LIST.filter(({ manifest }) => manifest.actions?.some(action => documentGenerationRoleOf(action.action) === "document.get")).flatMap(({ manifest }) =>
    manifest.artifacts.produces.flatMap(declaration => {
      const pin = declaration.pin;
      const action = pin && manifest.actions?.find(view => view.capability_id === pin.capability_id);
      const subjectKind = action?.action.subject_kinds[0];
      return subjectKind ? [{ producer: manifest, declaration, subjectKind }] : [];
    }));
  const { producer, declaration, subjectKind } = exactlyOne(candidates, "pinnable document type");
  const title = "跨设备接续 · 操作说明";
  const version_uuid = randomUUID();
  const body = libraryBodyOf({ project_id: projectId, artifact_id: line, version_uuid },
    "跨设备接续操作说明\n\n桌面整理固定成果 → 手机认证读取 → 桌面继续。\n\n这是隔离项目中的真实保存，不读取私人账号。");
  await openAssetBlobStore(directory).put(body.asset);
  const { artifact } = artifacts.commands.registerVersion({
    artifact_id: line, version, project_id: projectId, actor_id: "desktop",
    artifact_type_id: declaration.artifact_type_id, schema_version: declaration.schema_version,
    origin: { kind: "pinned", subject: { kind: subjectKind, id: line }, revision: "2" },
    title, media_type: "text/markdown",
    producer: { plugin_id: producer.plugin_uuid, binding_signature: producer.plugin_uuid },
    version_uuid, content: body.content,
    metadata: { title }, scope: "team_project", team_share_authorized: true,
  });
  return { version_uuid: artifact.version_uuid };
});
// The server calls with its shared id; the caller is in the local catalog project it shares.
const factory: ActionFactory = ({ memberId, validate, signal }) => {
  const client = host.actionClient(ref);
  return {
    caller: { actor_id: memberClientId(memberId), project_id: projectId, audience: "mcp", principal: { kind: "mcp_client", client_id: memberClientId(memberId) }, permissions: memberPermissions, allowed_actions: permitted, validate_authority: validate, signal },
    client: {
      discover: caller => client.discover(caller),
      invoke: (caller, action, input) => client.invoke(caller, action, input),
    },
  };
};
const storage = openServerDatabase(join(directory, "server")), identity = new Identity(storage.db), events = new ServerEvents(storage.db);
const continuity = new ContinuityService(storage.db, identity, events, factory);
const existingOwner = continuity.projectOwner(sharedProjectId);
const owner = existingOwner ?? identity.createMember("隔离实操 · 拥有者");
if (!existingOwner) {
  // Only the initial QA member may use this isolated project. Reopening must never undo a later revocation.
  await host.permissions!.service.patchToggle(ownerCaller, {
    scope: { kind: "partition", partitionId: projectId },
    subjectKey: subjectKeyOf({ kind: "mcp_client", clientId: memberClientId(owner.id) }),
    capability: capability.clientUse, enabled: true,
  });
}
continuity.registerProject({ id: sharedProjectId, title: projectTitle, item_ids: [], artifacts: [guide] }, owner.id);
await writeFile(join(directory, "connect.json"), JSON.stringify(identity.code("bootstrap", owner.id)), { mode: 0o600 });
let running: Awaited<ReturnType<typeof startServer>> | undefined;
let closing: Promise<void> | undefined;
const close = () => closing ??= (async () => { await running?.close(); storage.close(); await host.close(); })();
try {
  running = await startServer({ identity, continuity, events, im: createImDomain({ db: storage.db, identity, events }), port });
} catch (error) { await close(); throw error; }
process.stdout.write(`Molis Work QA: ${running.origin}/continuity\nPairing code in ${join(directory, "connect.json")}\n`);
const stop = () => { void close().then(() => process.exit(0), error => { process.stderr.write(String(error) + "\n"); process.exit(1); }); };
process.once("SIGINT", stop); process.once("SIGTERM", stop);
