import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { pluginRouteMatcher } from "@molis-ai/molis-work-plugin-runtime";
import { blobFromBytes } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, type ActionDefinition, type ActionHandlerBinding, type ActionProviderRegistration, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginOwnerFilesClient, PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SHELF_PREFERENCE_FIELDS, type ShelfAiPorts, type ShelfDeviceSettings, type ShelfMaterialPorts, type ShelfSettingsPatch } from "@molis-ai/molis-work-module-shelf/contract";
import { mergeShelfSettings, normalizeShelfSettings, openShelfService, type ShelfService } from "@molis-ai/molis-work-module-shelf";
import { createShelfActionHandlers, shelfManifest, shelfStorePorts, SHELF_ACTIONS, SHELF_OWNER_FILES, SHELF_PLUGIN_ID, type ShelfActionPorts, type ShelfPluginRouteHandler, type ShelfPluginRouteRequest } from "@molis-ai/molis-work-module-shelf/surface";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import { materialExtractors } from "@molis-ai/molis-work-contracts/services/materials";
import { shelfTestAi } from "./shelf-test-ai.js";

/**
 * This Home's Shelf files as plain files under the folder Shelf declares, for tests that drive the store itself or read what Shelf's
 * Runtime instance wrote. Shelf's actions use the Runtime's `services.ownerFiles`; what that client and its port refuse is
 * SHF-IO-S03 to S07 (tests/security-invariants-plugin-owner-files*.test.ts), not this. It keeps two of their rules, so a store change
 * that breaks them fails here too: a path stays inside the entries Shelf declares, and a writer answers only while its callback runs.
 */
/** Shelf's own folder in a Home, `<Home>/plugin-files/<Shelf's id>/` (S-64): where its catalog and copies are. */
export const testShelfRoot = (home: string): string => join(resolve(home), "plugin-files", SHELF_PLUGIN_ID);

export const hashBytes = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
export const SHELF_ACTION_PERMISSIONS = [...new Set(SHELF_ACTIONS.flatMap(definition => definition.action.permissions))];

export function openTestShelfFiles(home: string): PluginOwnerFilesClient {
  const root = testShelfRoot(home), entries = new Map(SHELF_OWNER_FILES.entries.map(entry => [entry.name, entry.kind]));
  const files = (open: () => boolean) => {
    const at = (relative: string, kind?: "file" | "directory") => {
      if (!open()) throw new ActionError("actions.expired", "文件写入作用域已结束", { text_key: "" });
      const parts = relative.split("/"), top = entries.get(parts[0]!);
      if (/[\\\u0000]/u.test(relative) || parts.some(part => !part || part === "." || part === "..") || !top
        || (top === "file" && parts.length > 1) || (parts.length === 1 && kind && top !== kind)) throw new Error(`不在 Shelf 的文件声明内：${relative}`);
      return join(root, relative);
    };
    const parent = (file: string) => mkdirSync(dirname(file), { recursive: true });
    return Object.freeze<PluginOwnerFilesWriter>({
      stat(relative) {
        const file = at(relative);
        if (!existsSync(file)) return null;
        const stat = statSync(file);
        return stat.isFile() ? { kind: "file", byte_length: stat.size } : { kind: "directory" };
      },
      read(relative) { const file = at(relative, "file"); return existsSync(file) ? readFileSync(file) : null; },
      open(relative) { const file = at(relative, "file"); return existsSync(file) ? blobFromBytes(readFileSync(file)) : null; },
      list(relative) {
        const directory = at(relative, "directory");
        return existsSync(directory) ? readdirSync(directory).sort()
          .map(name => ({ name, kind: statSync(join(directory, name)).isDirectory() ? "directory" as const : "file" as const })) : [];
      },
      mkdir(relative) { mkdirSync(at(relative, "directory"), { recursive: true }); },
      writeFile(relative, bytes, mode) {
        const file = at(relative, "file");
        if (mode === "create") parent(file);
        else statSync(file);
        writeFileSync(file, bytes, { flag: mode === "create" ? "wx" : "w" });
      },
      replaceFileAtomic(relative, bytes) {
        const file = at(relative, "file"), temporary = join(dirname(file), `.owner-file-${randomUUID()}.tmp`);
        parent(file);
        writeFileSync(temporary, bytes, { flag: "wx" });
        renameSync(temporary, file);
      },
      copyFile(source, target) { const from = at(source, "file"), to = at(target, "file"); parent(to); copyFileSync(from, to, constants.COPYFILE_EXCL); },
      removeTree(relative) {
        const file = at(relative);
        if (entries.get(relative) === "directory") throw new Error(`不能删除声明的顶层目录：${relative}`);
        rmSync(file, { recursive: true, force: true });
      },
      setAccess(relative, access) {
        const file = at(relative), directory = statSync(file).isDirectory();
        chmodSync(file, directory ? access === "readonly" ? 0o555 : 0o755 : access === "readonly" ? 0o444 : 0o644);
      },
    });
  };
  const reader = files(() => true);
  return Object.freeze<PluginOwnerFilesClient>({
    rootPath: () => root, stat: reader.stat, read: reader.read, open: reader.open, list: reader.list,
    // As the Runtime client's: the callback may be async, and its writer ends when it settles.
    async write<Result>(run: (files: PluginOwnerFilesWriter) => Result | PromiseLike<Result>): Promise<Result> {
      let open = true;
      try { return await run(files(() => open)); }
      finally { open = false; }
    },
  });
}

/** The names the platform's own extractor reads, as `part.ts` asks the Host for them. */
export const platformReads = (file_name: string): boolean =>
  materialExtractors([], { path: file_name }).some(reader => reader.plugin_uuid === null && reader.extractor !== "documents");

/** The Shelf of this Home over `openTestShelfFiles`, with the test's own material and AI ports. */
export function openTestShelfStore(home: string, materials: ShelfMaterialPorts = {}, ai?: ShelfAiPorts): ShelfService {
  const files = openTestShelfFiles(home);
  return openShelfService(files.rootPath(), files, { reads: platformReads, ...materials }, ai);
}

/** Browser boundary tests drive the plugin's own handlers over a fixture store; Host registration is covered by shelf-actions.test.ts. */
export function directShelfActions(ports: ShelfActionPorts, more: readonly ActionHandlerBinding[] = []): BoundActionClient {
  const handlers = [...createShelfActionHandlers(ports), ...more];
  return {
    discoverOne: async () => undefined, discover: async () => [],
    invoke: async <Input, Output>(definition: ActionDefinition<Input, Output>, input: Input) => {
      const handler = handlers.find(row => row.capability_id === definition.capability_id);
      if (!handler) throw new Error(`missing ${definition.capability_id}`);
      return await handler.handle({ actor_id: "test", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], beforeEffect: async () => {} }, input) as Output;
    },
  };
}

/** Current route shapes come from the same Manifest matcher as Runtime; a route with no handler here (the project half's) answers nothing. */
export class ShelfPluginRouteTable {
  private readonly match = pluginRouteMatcher(shelfManifest);
  constructor(private readonly handlers: Readonly<Record<string, ShelfPluginRouteHandler>>) {}
  async handle(request: ShelfPluginRouteRequest) {
    // A page addresses the platform part as `/api/platform/shelf/…`; the Host routes it inside as its own id (platform-part-routes.ts).
    const pathname = request.pathname.replace(/^\/api\/platform\/shelf(?=\/|$)/u, `/api/plugins/${SHELF_PLUGIN_ID}`);
    const match = this.match(request.method, pathname), handle = match && this.handlers[match.route_id];
    return match && handle ? handle({ params: match.params, request }) : null;
  }
}

/**
 * Shelf's Home actions over a store the test opens with its own material ports, registered with the kernel directly so the test
 * can withdraw the provider or revoke the call; the Home instance itself is covered by shelf-actions.test.ts. The terminal action
 * needs the Home instance's terminal service, so it is left out here.
 */
export function shelfStoreProvider(store: () => ShelfService, ai: ShelfAiPorts = shelfTestAi()): ActionProviderRegistration {
  const handlers = createShelfActionHandlers(shelfStorePorts(store, selection => ai.status(selection)));
  return { provider: { provider_id: SHELF_PLUGIN_ID, plugin_id: SHELF_PLUGIN_ID, title: "Shelf", kind: "plugin" },
    definitions: SHELF_ACTIONS.filter(definition => handlers.some(row => row.capability_id === definition.capability_id)),
    handlers };
}

/**
 * Seeds this device's Shelf settings the way the platform settings service does: each preference key the patch touches is written
 * whole through `store.preferences` (the one write path), with its receipt. A partial hotkey or panel-key patch is first merged with
 * Shelf's own `mergeShelfSettings`, so tests that rely on keeping the other slots still exercise that merge.
 * It skips the request checks of the settings handlers (`bindSettingsHandlers`: layer, expected revision, receipt replay); Shelf's own
 * value checks in `writeChange` still run. A test about what a save request refuses goes through `shelf.preferences.write`.
 */
export async function saveShelfSettings(store: ShelfService, patch: ShelfSettingsPatch): Promise<ShelfDeviceSettings> {
  const next = normalizeShelfSettings(mergeShelfSettings(store.settings(), patch));
  const touched = Object.entries(SHELF_PREFERENCE_FIELDS).filter(([, fields]) => fields.some(field => Object.hasOwn(patch, field)));
  await store.preferences.withWriteTransaction({ owner_id: SHELF_PLUGIN_ID, actor_id: "test", project_id: null }, transaction => {
    for (const [key, fields] of touched) {
      const value = fields.length === 1 ? next[fields[0]!] : Object.fromEntries(fields.map(field => [field, next[field]]));
      const set = JSON.parse(JSON.stringify(value ?? null)) as JsonValue;
      const request = { key, layer: "personal" as const, change: { set }, expected_revision: transaction.readCurrent(key).revision, request_id: randomUUID() };
      transaction.writeChange(request);
      const revision = transaction.readCurrent(key).revision;
      transaction.saveReceipt(request, { request, result: { values: [{ key, revision, state: "ok", source: "personal", value: set }] } });
    }
  });
  return store.settings();
}
