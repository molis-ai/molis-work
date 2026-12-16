import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest, PluginOwnerFilesClient, PluginOwnerFilesDeclaration, PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import { currentPluginAction, currentPluginInvocation, inPluginInstance, pluginInvocationReadOnly, type PluginActionScope, type PluginInstance } from "./action-scope.js";

/** The executor supplies its existing lifetime and live installation grants. */
export interface PluginOwnerFilesGate extends PluginInstance {
  assertActive(): void;
  requireGrant(permission: string): void;
}

/**
 * Every primitive is synchronous; the Host port itself carries no authority. Inside the plugin's own action (or a job it started) the
 * action and its original caller decide. Outside every action and job (`start`, a route, a timer set up there) there is no caller to
 * ask, and the installation's current grants alone decide, as for every other service (`assertPluginActionCurrent`): a plugin whose
 * installation is stopped, disabled, uninstalled or without the grants can neither read nor write. Inside another instance's action,
 * or a scene, it is refused.
 */
export function createPluginOwnerFilesClient(manifest: PluginManifest, declaration: PluginOwnerFilesDeclaration,
  port: PluginOwnerFilesWriter, gate: PluginOwnerFilesGate, rootPath?: string): { client: PluginOwnerFilesClient } {
  const permissions = new Set(manifest.permissions.map(item => item.permission));
  const permit = (permission: string) => {
    gate.assertActive();
    for (const required of ["storage:private", permission]) {
      if (!permissions.has(required)) throw new ActionError("actions.forbidden", "Plugin does not declare file access", { text_key: "common.error.forbidden" });
      gate.requireGrant(required);
    }
  };
  const check = (scope: PluginActionScope | undefined, permission: string, write: boolean) => {
    if (!scope && currentPluginInvocation() === undefined) { permit(permission); return; }
    if (!scope || scope !== currentPluginAction() || !inPluginInstance(scope, gate)) {
      throw new ActionError("actions.forbidden", "File service requires the owning plugin or its original action", { text_key: "common.error.forbidden" });
    }
    if (write && pluginInvocationReadOnly(scope)) throw new ActionError("actions.forbidden", "A query cannot write files", { text_key: "common.error.forbidden" });
    if (!scope.definition.action.permissions.includes(permission) || !scope.caller.permissions.includes(permission)) {
      throw new ActionError("actions.forbidden", "Action or caller lacks file access", { text_key: "common.error.forbidden" });
    }
    // The caller's own end first, then the instance's: a stopped or revoked instance says so in its own words (SHF-IO-S05), and only then
    // does its activation's end (C-09) refuse a call that would otherwise pass.
    scope.caller.signal?.throwIfAborted();
    permit(permission);
    scope.signal?.throwIfAborted();
    requireSynchronous(scope.caller.assert_authority_current?.(), "Final file authority check must be synchronous");
  };
  const read = () => check(currentPluginAction(), declaration.read_permission, false);
  const runWriter = async <Result>(run: (writer: PluginOwnerFilesWriter) => Result | PromiseLike<Result>, authorize: () => void): Promise<Result> => {
    let active = true;
    const current = () => {
      if (!active) throw new ActionError("actions.expired", "File write scope has expired", { text_key: "common.error.conflict" });
      authorize();
    };
    const writer = Object.freeze<PluginOwnerFilesWriter>({
      stat(relative) { current(); return port.stat(relative); },
      read(relative) { current(); return port.read(relative); },
      list(relative) { current(); return port.list(relative); },
      mkdir(relative) { current(); port.mkdir(relative); },
      writeFile(relative, bytes, mode) { current(); port.writeFile(relative, bytes, mode); },
      replaceFileAtomic(relative, bytes) { current(); port.replaceFileAtomic(relative, bytes); },
      copyFile(source, target) { current(); port.copyFile(source, target); },
      removeTree(relative) { current(); port.removeTree(relative); },
      setAccess(relative, access) { current(); port.setAccess(relative, access); },
    });
    // A code package's callback answers across the ExtensionHost, so it may be async: the writer lives until it settles, and every
    // writer call checks the installation, grants, cancellation and that the original call is still running, so nothing is written after
    // any of them ends (C-09). Each call is its own effect: what the callback wrote before stays, as when a synchronous callback throws.
    try { authorize(); return await run(writer); }
    finally { active = false; }
  };
  return { client: Object.freeze<PluginOwnerFilesClient>({
    rootPath() { read(); if (!rootPath) throw new ActionError("actions.unavailable", "File service has no local root", { text_key: "common.error.unavailable" }); return rootPath; },
    stat(relative) { read(); return port.stat(relative); },
    read(relative) { read(); return port.read(relative); },
    list(relative) { read(); return port.list(relative); },
    async write<Result>(run: (writer: PluginOwnerFilesWriter) => Result | PromiseLike<Result>): Promise<Result> {
      const scope = currentPluginAction();
      const authorize = () => check(scope, declaration.write_permission, true);
      authorize();
      if (scope) { await scope.caller.beforeEffect(); authorize(); }
      return runWriter(run, authorize);
    },
  }) };
}
