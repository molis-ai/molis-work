import type { HostActionDirectory, HostHomeParts, HostPluginReach, HostProjects } from "../project-host-ports.js";
import { projectActionLocaleReaders } from "../web-capabilities.js";
import { resolveActionLibraryWords } from "../action-words.js";
import { type ActionCallContext, type ActionView, type ExactActionReference, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { actionKey } from "./assistant-round-actions.js";
import { assistantErrors } from "./assistant-errors.js";
import type { AssistantStore } from "./assistant-store.js";

const metadataCaller = (reference: LocalHostProjectReference): ActionCallContext => ({
  actor_id: LOCAL_PERSON_ACTOR_ID, project_id: reference.project_id, audience: "agent", principal: { kind: "assistant" }, permissions: [],
});

type Metadata = Omit<ActionView, "availability">;
const matchesAction = (view: Metadata, action: ExactActionReference) =>
  view.capability_id === action.capability_id && view.provider.provider_id === action.provider_id;

function policyOf(view: Metadata, policies: ReturnType<AssistantStore["policies"]["read"]>, words: ReturnType<typeof resolveActionLibraryWords<Metadata>>) {
  const action = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
  const key = actionKey(action), reversible = Boolean(view.action.undo && view.operation === "command");
  return { ...action, ...policies.forAction(key), reversible,
    provider: words.providers.get(view) ?? view.provider.title, title: words.titles.get(view) ?? view.action.title,
    description: words.descriptions.get(view) ?? view.action.description,
    operation: view.operation, effect: view.action.effect, scope: view.action.scope };
}

/**
 * What the Assistant may use here. A plugin this project does not reach (taken out of it, BL-088) keeps its actions registered so a call
 * is refused as off here; they are not offered (S-72): the same judgement actions use (`projectPluginReach`).
 */
async function reachable(host: HostActionDirectory & HostHomeParts & HostPluginReach & HostProjects, reference: LocalHostProjectReference): Promise<(view: Metadata) => boolean> {
  const reaches = await host.projectPluginReach(reference.project_id);
  return view => !view.provider.plugin_id || reaches(view.provider.plugin_id) !== false;
}

export async function assistantActionPolicies(host: HostActionDirectory & HostHomeParts & HostPluginReach & HostProjects, store: AssistantStore, reference: LocalHostProjectReference) {
  const catalog = await host.inspectPreparedActionMetadata(metadataCaller(reference), reference);
  const listed = await reachable(host, reference);
  const visible = catalog.filter(listed);
  const words = resolveActionLibraryWords(visible, { host, projectReaders: await projectActionLocaleReaders(host, reference) });
  const policies = store.policies.read(LOCAL_PERSON_ACTOR_ID);
  return visible.map(view => policyOf(view, policies, words));
}

export async function assistantActionPolicyView(host: HostActionDirectory & HostHomeParts & HostPluginReach & HostProjects, store: AssistantStore, reference: LocalHostProjectReference,
  action: ExactActionReference) {
  const caller = metadataCaller(reference), matches = (view: Metadata) => matchesAction(view, action);
  const selected = (await host.inspectPreparedActionMetadata(caller, reference)).find(matches);
  // Read and switched the way it is listed: a plugin this project does not reach has none of its actions here.
  if (!selected || !(await reachable(host, reference))(selected)) return undefined;
  const assertCurrent = () => {
    const current = host.inspectActionMetadata(caller, reference).find(matches);
    if (!current || current.action !== selected.action || current.provider !== selected.provider) throw assistantErrors.conflict("Action or provider changed", { key: "workbench.assistant.error.action-changed" });
  };
  const words = resolveActionLibraryWords([selected], { host, projectReaders: await projectActionLocaleReaders(host, reference) });
  assertCurrent();
  return { ...policyOf(selected, store.policies.read(LOCAL_PERSON_ACTOR_ID), words), assertCurrent };
}

export async function changeAssistantActionPolicy(host: HostActionDirectory & HostHomeParts & HostPluginReach & HostProjects, store: AssistantStore, reference: LocalHostProjectReference,
  action: ExactActionReference, input: { expected: string; enabled?: boolean; confirm_always?: boolean }, control: { beforeEffect(): void | Promise<void>; assertCurrent(): void }) {
  const selected = await assistantActionPolicyView(host, store, reference, action);
  if (!selected) throw assistantErrors.not_found("Action missing from the directory", { key: "workbench.assistant.error.action-gone" });
  return writeAssistantActionPolicy(store, selected, input, control);
}

export async function writeAssistantActionPolicy(store: AssistantStore, selected: NonNullable<Awaited<ReturnType<typeof assistantActionPolicyView>>>,
  input: { expected: string; enabled?: boolean; confirm_always?: boolean }, control: { beforeEffect(): void | Promise<void>; assertCurrent(): void }) {
  if (input.confirm_always !== undefined && !selected.reversible) throw assistantErrors.invalid("Action confirmation policy is fixed", { key: "workbench.assistant.error.confirmation-fixed" });
  await control.beforeEffect();
  return store.policies.change(LOCAL_PERSON_ACTOR_ID, actionKey(selected), input, () => {
    control.assertCurrent(); selected.assertCurrent();
  });
}
