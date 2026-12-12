import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { artifactPreview } from "./artifact-preview.js";
import { codeBundle, PACKAGE_PLUGIN_ID } from "./code-package.js";
import { servicesCode } from "./code-package-services.js";
import { person } from "./home-sandbox.js";
import { testProjectReference, type TestHome } from "./test-home.js";

const permissions = ["storage:private", "artifact:write", "notes:read", "notes:write"];
const run = `
  const versions = services.fixedVersions;
  if (input.op === "available") return "fixedVersions" in services;
  if (input.op === "foreign") {
    const access = async read => {
      try { await read(); return "read"; } catch (error) { return error.code; }
    };
    return { got: versions.get(input.id), listed: versions.list("note", "one"), latest: [...versions.latest("note", ["one"])],
      open: await access(() => versions.open(input.id)), json: await access(() => versions.readJson(input.id, type)) };
  }
  if (input.op === "stream") {
    const hash = createHash("sha256");
    let pieces = 0;
    for await (const piece of versions.open(input.id).stream()) {
      hash.update(piece);
      pieces++;
    }
    return { pieces, hash: hash.digest("hex") };
  }
  const draft = { object_kind: "note", object_id: "one", title: "A note", artifact_type_id: type, schema_version: 1 };
  if (input.op === "forge") {
    return versions.fix({ ...draft, ...input.claim, content: { json: { text: "Private" } } });
  }
  const first = await versions.fix({ ...draft, content: { json: { text: "First" } } });
  const bytes = Uint8Array.from({ length: 300_013 }, (_, i) => i % 251);
  const binary = { ...draft, content: { bytes, media_type: "application/octet-stream" } };
  const second = await versions.fix(binary);
  const same = await versions.fix(binary);
  const id = second.version.version_uuid;
  const latest = versions.latest("note", ["missing", "one", "one"]);
  const handle = versions.open(id);
  return { first, second, same, json: await versions.readJson(first.version.version_uuid, type),
    got: versions.get(id).version_uuid, listed: versions.list("note", "one").map(v => v.version_uuid),
    latest: latest instanceof Map && [...latest], info: handle.info,
    hash: createHash("sha256").update(await handle.bytes()).digest("hex") };
`;

export function versionsBundle(pluginId = PACKAGE_PLUGIN_ID, produces = true) {
  return codeBundle(undefined, (files, manifest) => {
    const preview = artifactPreview(pluginId, pluginId === PACKAGE_PLUGIN_ID ? "example.note" : "other.note");
    const capability_id = pluginId + ".versions.run";
    const handlers: Record<string, string> = { [capability_id]: run };
    if (produces) handlers[preview.definition.capability_id] = 'return { media_type: "text/plain", text: "A note" };';
    files[PLUGIN_PACKAGE_FILES.entry] = servicesCode(handlers,
      `import { createHash } from "node:crypto"; const type = ${JSON.stringify(preview.type.artifact_type_id)};`);
    return { ...manifest, permissions: permissions.map(permission => ({ permission, reason: "Keep notes" })),
      databases: { partition: { version: 1, read_permission: "notes:read", write_permission: "notes:write",
        schema: "CREATE TABLE notes (id INTEGER PRIMARY KEY);" } },
      artifacts: { produces: produces ? [preview.type] : [], consumes: [] },
      actions: [...(produces ? [preview.definition] : []), { capability_id, operation: "command", action: {
        title: "Keep notes", description: "Keep and read a version", kind: "operation", scope: "project", effect: "local_write",
        audiences: ["user"], permissions, scheduling: "concurrent", subject_kinds: [],
        input_schema: { type: "object", properties: { op: { type: "string" }, id: { type: "string" },
          claim: { type: "object", properties: { owner: { type: "string" }, partition_id: { type: "string" }, version_uuid: { type: "string" } } } } },
      } }] };
  }, { pluginId });
}

export async function versionsAction(h: TestHome, projectId: string, pluginId = PACKAGE_PLUGIN_ID) {
  const client = h.host.actionClient(await testProjectReference(h.host, h.home)(projectId));
  return (op: string, input: object = {}) => client.invoke({ ...person(projectId), permissions },
    { capability_id: pluginId + ".versions.run", provider_id: pluginId }, { op, ...input });
}
