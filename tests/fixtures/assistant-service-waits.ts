import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { assistantServiceFor, PREINSTALLED_LIST, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { type Call, conversation, type Reply } from "./assistant-conversation.js";
import { oauthNetwork, type OAuthNetworkAnswer } from "./oauth-network.js";
import { toldNow } from "./told-now.js";

/** The plugin of a service, by one of its sources. */
export const servicePluginOf = (integration_id: string): string => PREINSTALLED_LIST.find(entry => entry.manifest.integrations?.some(one => one.integration_id === integration_id))!.plugin_uuid;
export const watchFor = (input: object): Call => ({ name: "change-reversible", input: { capability_id: "assistant.waits.watch", provider_id: "system.assistant.rules", input } });
/** Lets the step wait for what `watchFor` began, by the id it answered. */
export const waitsOn = (reason: string) => (said: string): Call => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.change-arrived", params: { change_id: [...said.matchAll(/change_id\\*":\s*\\*"([\w-]+)/gu)].at(-1)?.[1] ?? "none" } }], onFailure: "continue", reason } });
/** The name a judgment gave the thing that holds these words. */
export const keyOf = (said: string, words: string) => /(t\d+)/u.exec(said.slice(0, said.indexOf(words)).split("kind").at(-2) ?? "")?.[1];

/** A conversation with one service's plugin on, and that service answering as the test says. */
export async function serviceWaits(t: Parameters<typeof conversation>[0], plugin_id: string, answer: OAuthNetworkAnswer, script: Reply[], judge: (said: string) => Record<string, string> = () => { throw new Error("where it stands needs no model"); }) {
  const c = await conversation(t, script, undefined, { judge });
  await c.f.host.actionClient(c.project.reference).invoke(await c.f.host.localPersonContext(c.project.reference), partitionPluginActions.set, { changes: [{ plugin_id, enabled: true }] });
  oauthNetwork(t, answer);
  const { service, store } = assistantServiceFor({ localHost: c.f.host, homeDirectory: c.f.home } as never);
  return { ...c, service, store, /** As two minutes later: a service that is asked once a minute at most is asked again. */ async hear() {
      for (const { change_id } of store.changeWaits.all()) store.changeWaits.change(change_id, row => ({ ...row, ...((row.from?.cursor as { next_poll_at?: string } | null | undefined)?.next_poll_at ? { from: { ...row.from!, cursor: { ...row.from!.cursor as object, next_poll_at: "2026-01-01T00:00:00.000Z" } } } : {}) }));
      await service.changeWaits.hearServices();
    }, /** As if it had been quiet for two minutes. */ quiet: () => runningPartitionPlatformServices(c.f.home)!.timer.fire(new Date(Date.now() + 120_000)),
    sign: (serviceId: string, displayName = "Work") => withConnectorConnections(c.f.home, store => store.createToken({ serviceId, displayName, token: `fixture-token-${displayName}` })).connection_id,
    notices: () => toldNow(store.notices).flatMap(({ text }) => "key" in text ? [text.key] : []) };
}
