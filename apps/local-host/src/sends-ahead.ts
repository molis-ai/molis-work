import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import { repositoryKey } from "@molis-ai/molis-work-contracts/platform/repository-key";
import type { AgentReviewWords, AgentSend } from "@molis-ai/molis-work-contracts/services/agent-host";
import { actionWords, repositoryFrom, type DispatchSends } from "@molis-ai/molis-work-service-agent-host";
import { chosenActionAccount } from "@molis-ai/molis-work-service-connectors";
import type { MolisWorkLocalHost } from "./project-host.js";
import { homePermissionServiceFor } from "./permission-host.js";
import { VCS_GIT_PREFIX } from "./plugin-vcs-arguments.js";
import { GIT, NO_HOOKS, spawnVcsProcess, vcsEnvironment } from "./plugin-vcs-process.js";

const READ_MS = 10_000;

/**
 * The one repository a folder's work is pushed to: what its branch pushes to, else its only remote, else `origin`. Git only reads its settings here and starts
 * no program of the repository's (S-53). None for a folder in no repository, one with no such remote, and a remote with several addresses.
 */
export async function folderRepository(directory: string): Promise<string | undefined> {
  const env = vcsEnvironment(process.env, { ceiling: "", configuration: NO_HOOKS });
  const read = async (...args: string[]) => {
    const done = await spawnVcsProcess({ program: GIT, argv: [...VCS_GIT_PREFIX, ...args], cwd: directory, env, timeout_ms: READ_MS, purpose: "probe" }).catch(() => undefined);
    return done?.exit_code === 0 ? done.stdout.split("\n").filter(Boolean) : [];
  };
  const [branch] = await read("symbolic-ref", "--short", "-q", "HEAD"), remotes = await read("remote");
  const [named] = [...branch ? await read("config", "--get", `branch.${branch}.pushRemote`) : [], ...await read("config", "--get", "remote.pushDefault"), ...branch ? await read("config", "--get", `branch.${branch}.remote`) : []];
  const remote = named ?? (remotes.length === 1 ? remotes[0] : "origin");
  if (!remote || !remotes.includes(remote)) return undefined;
  const [address, ...others] = await read("remote", "get-url", "--push", "--all", "--", remote);
  return address !== undefined && !others.length ? repositoryKey(address) : undefined;
}

/**
 * What the AI of a plugin could send out of a folder, each with the key its answer is kept under, and the person has not answered yet (decision 143 ⑤,
 * S-push-standing): the actions that say which repository they send to (`to_repository`), for the one this folder pushes to. Read from the project's own
 * directory and the person's connected accounts: neither the plugin nor a model names any of it, and nothing is let here.
 */
export async function sendsAhead({ localHost, homeDirectory }: { readonly localHost: Pick<MolisWorkLocalHost, "inspectActionMetadata">; readonly homeDirectory: string }, project: LocalHostProjectReference,
  plugin_id: string, directory: string): Promise<DispatchSends | undefined> {
  const repository = await folderRepository(directory);
  if (repository === undefined) return undefined;
  const { project_id } = project, permissions = homePermissionServiceFor(homeDirectory), scopeKey = permissionScopeKey({ kind: "partition", partitionId: project_id }), subjectKey = `plugin:${plugin_id}`;
  const caller: ActionCallContext = { actor_id: "agent:prologue", project_id, audience: "agent", principal: { kind: "plugin", plugin_uuid: plugin_id }, permissions: [], asks_person: true };
  const what: AgentReviewWords[] = [], sends: AgentSend[] = [];
  for (const view of localHost.inspectActionMetadata(caller, project)) {
    const { action, provider } = view, to = action.to_repository, { provider_id, capability_id } = actionReferenceOf(view);
    if (!to || !action.audiences.includes("agent")) continue;
    let object = repository;
    if (!("folder" in to)) {
      const account = repository.startsWith(`${to.host}/`) && action.account ? chosenActionAccount(homeDirectory, caller, action.account, provider, permissions, { provider_id, capability_id }) : undefined;
      if (account === undefined) continue;
      object = repositoryFrom(account, repository);
    }
    if (permissions.listGrantsSync({ scopeKey, subjectKey, capabilityPrefix: capability.actionOf(provider_id, capability_id, object) }).length) continue;
    what.push("folder" in to ? [{ owner: "workbench", key: "workbench.agent-review.send-push" }] : actionWords(view));
    sends.push({ plugin_id, provider_id, capability_id, object, place: repository });
  }
  return sends.length ? { place: repository, what, sends } : undefined;
}
