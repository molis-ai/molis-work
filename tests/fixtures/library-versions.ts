import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { ASSET_BLOBS_HOME_TABLES, openAssetBlobStore, registerHomeTables } from "@molis-ai/molis-work-storage";
import { artifactContentDigest, canonicalArtifactJson, libraryBodyOf, libraryVersionUuid, normalizeArtifactPayload } from "@molis-ai/molis-work-module-artifacts";
import type { ArtifactVersionResult, FixedVersionCommandApi, ArtifactVersionRecord, RegisterArtifactVersionInput } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { withBody } from "./artifacts.js";

// The asset store's table, as the Host's list registers it (`apps/local-host/src/home-stores.ts`), for the bodies below.
registerHomeTables(ASSET_BLOBS_HOME_TABLES);

/** Where a test keeps the 成果库's bodies: a Home directory (its asset store), or anything that puts an asset as the store does. */
export type LibraryBodyStore = string | { put(asset: Parameters<ReturnType<typeof openAssetBlobStore>["put"]>[0]): Promise<unknown> };

/** A 成果库 version as a test writes one: the registration without its content, and the body (`payload`) the 成果库 keeps for it. */
export type LibraryVersionInput = Omit<RegisterArtifactVersionInput, "content"> & { readonly payload: unknown };

/** The 成果库's commands, or anything that has them (an `ArtifactsModule`, a project's version stores). */
export type LibraryCommands = { readonly commands: Pick<FixedVersionCommandApi<ArtifactVersionRecord, RegisterArtifactVersionInput>, "registerVersion"> };

/**
 * The UUID a 成果库 version written by `keepLibraryVersion` gets when the input names none: the one the 成果库 works out from its line, number and
 * content, so the same content registered twice is the same version (a replay).
 */
export function libraryVersionUuidOf(input: Pick<LibraryVersionInput, "artifact_id" | "version" | "payload" | "version_uuid">): string {
  return input.version_uuid ?? libraryVersionUuid(input.artifact_id, input.version, artifactContentDigest(canonicalArtifactJson(normalizeArtifactPayload(input.payload))));
}

/**
 * Keeps one 成果库 version the way the 成果库 keeps the ones it holds itself (batch 111-3b): its body is put into the asset store first, owned by
 * the 成果库, then the row is registered as a reference to it. Every 成果 is a reference to its body; only a process item keeps inline content.
 */
export async function keepLibraryVersion(store: LibraryBodyStore, library: LibraryCommands, input: LibraryVersionInput,
  options?: { beforeCommit?: () => void }): Promise<ArtifactVersionResult> {
  const { payload, ...registration } = input;
  const version_uuid = libraryVersionUuidOf(input);
  const body = libraryBodyOf({ project_id: registration.project_id, version_uuid, artifact_id: registration.artifact_id }, payload);
  await (typeof store === "string" ? openAssetBlobStore(store) : store).put(body.asset);
  const register = library.commands.registerVersion as (value: RegisterArtifactVersionInput, more?: { beforeCommit?: () => void }) => ArtifactVersionResult;
  return register.call(library.commands, { ...registration, version_uuid, content: body.content }, options);
}

/** A throwaway Home for a test that keeps 成果库 bodies and has none of its own; removed when the test ends. */
export function libraryHome(t: Pick<TestContext, "after">, prefix = "molis-library-versions-"): string {
  const home = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

/**
 * A plugin platform a test runs without a Home has no reader for the bodies the 成果库 keeps (the Host's, behind `services.artifacts.content`). The
 * plugin's context gets one that asks the plugin's own `read` first, as the Host's `content` does, then reads the body from the Home store the test
 * kept it in (`keepLibraryVersion`). The plugin still reads a 成果's content through `content`, as it does in a Home.
 */
export function withLibraryBodies(context: PluginStartContext, home: string): PluginStartContext {
  const artifacts = context.services!.artifacts!;
  return { ...context, services: { ...context.services!, artifacts: { ...artifacts, async content(reference) {
    const record = artifacts.read(reference);
    return record && "origin" in record ? withBody(home, record).payload : record?.payload ?? null;
  } } } };
}
