/** A conversation that waits for a to-do in words, and what the person does about that through the page's own requests (120-4). Only the model's replies are written. */
import type { TestContext } from "node:test";
import { runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import type { AssistantWaitView, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { type Call, conversation, type Reply } from "./assistant-conversation.js";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";

export const TODO = builtinPluginUuid("todo");
export const watch = (waits_for: string): Call => ({ name: "change-reversible", input: { capability_id: "assistant.waits.watch", provider_id: "system.assistant.rules", input: { waits_for, kind: "todo_item" } } });
export const waits = (reason: string, more: object = {}) => (said: string): Call => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.change-arrived", params: { change_id: [...said.matchAll(/change_id\\*":\s*\\*"([\w-]+)/gu)].at(-1)?.[1] ?? "none" } }], onFailure: "block", reason, ...more } });

export async function world(t: TestContext, script: Reply[], judge: NonNullable<NonNullable<Parameters<typeof conversation>[3]>["judge"]> = () => ({ w1: "none" })) {
  const c = await conversation(t, script, undefined, { plugins: [TODO], judge }), { f, project } = c;
  const shown = async (): Promise<AssistantWaitView[]> => (await c.read()).waits ?? [];
  const change = (wait_id: string, body: object) => f.web.post<AssistantWorkView>(`${c.at}/works/${c.id()}/waits/${wait_id}`, body);
  const add = async (title: string) => (await f.host.actionClient(project.reference).invoke(await f.host.localPersonContext(project.reference), { capability_id: "todo.items.create", provider_id: TODO }, { title }) as { item: { id: string } }).item.id;
  return { ...c, shown, change, add, quiet: () => runningPartitionPlatformServices(f.home)!.timer.fire(new Date(Date.now() + 120_000)) };
}
