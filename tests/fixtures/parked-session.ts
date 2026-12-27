import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { ensureSystemAgentService, existingPartitionPluginHost, homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { codingToolResponse } from "./coding-sdk-runtime.js";
import { finishStep } from "./external-checks.js";
import { recordingTextModel } from "./recording-text-model.js";
import { openTestHome } from "./test-home.js";

/**
 * A Coding session in the product's own Home whose first round started a command and parked on it: `waits` reads the session's wait back,
 * `finish` lets the command end, `requests` are the model requests of the session's rounds, `offered` the tools each was given, and `afterwards` answers for the round it goes on in, which else finishes the step and says so; `others` answers what does not park.
 */
export async function parkedSession(t: TestContext, afterwards?: () => Promise<string>, others: (messages: string, tools: readonly string[]) => string | Response | Promise<string> = () => "Goes on by itself") {
  const home = await realpath(await mkdtemp(join(tmpdir(), "coding-goes-on-"))), folder = join(home, "repository"), gate = join(folder, "gate");
  const requests: string[] = [], offered: (readonly string[])[] = [];
  await recordingTextModel(t, home, async body => {
    const messages = JSON.stringify(body.messages);
    const tools = (body.tools as { name: string }[] | undefined ?? []).map(({ name }) => name);
    if (!tools.length) return "Goes on by itself";
    if (!messages.includes("PARK_ON_COMMAND")) return others(messages, tools);
    requests.push(messages); offered.push(tools);
    // A wait hangs on a step this round holds (SDK): the round takes one up before it parks.
    if (requests.length === 1) return codingToolResponse("board-open", { id: "controlled-command", title: "Run the controlled command", onFailure: "block-for-human" });
    if (requests.length === 2) return codingToolResponse("start-command", { executable: "sh", argv: ["-c", "while [ ! -e gate ]; do sleep 0.1; done"] });
    if (requests.length === 3) return codingToolResponse("await-commands", { handles: [messages.match(/started (\S+) in the background/)![1]], park: true, reason: "Wait for the controlled command." });
    if (requests.length === 4) return "Parked without polling.";
    if (afterwards) return afterwards();
    // The round that goes on finishes the step that waited before its last words: it reads where the board stands, then reports it.
    const next = finishStep(requests.length, messages, 5, "controlled-command");
    return next ? codingToolResponse(next.tool, next.input) : "WENT_ON_AFTER_THE_COMMAND";
  });
  await mkdir(folder);
  const open = async (step: TestContext, more: NonNullable<Parameters<typeof openTestHome>[1]>["host"] = {}) => {
    const f = await openTestHome(step, { homeDirectory: home, host: { completeText: undefined, ...more } }), system = ensureSystemAgentService(f.host, home);
    await system.ready;
    // A plugin of the test's own is found once the Home's plugins were read.
    if (more.pluginFixtures) await homeIntegrationRegistry(home);
    // Hooks run in the order they were given: the folder goes once the Home, whose close was registered just above, is closed.
    t.after(() => rm(home, { recursive: true, force: true }));
    return { ...f, agentHost: system.agentHost, adapter: system.agentHost.adapter("prologue"), plugins: () => existingPartitionPluginHost(home)! };
  };
  return { home, requests, offered, open, folder, finish: () => writeFile(gate, "") };
}
