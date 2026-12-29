/**
 * A part Coding does for the Assistant, as the person gets one: they say something, the Assistant hands it out, and they let it go there for good. The
 * Assistant's own replies are given here; what Coding answers is the test's.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AssistantSendInput, AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./cognia-model-response.js";
import type { codingProductHost, CodingProviderRequest } from "./coding-product-host.js";
import { untilSetup } from "./connector-assistant-model.js";

export const CODING = builtinPluginUuid("coding");

/**
 * Every new request of the person's to the Assistant goes to Coding as it is, in the way named; what comes back is only taken note of. `coding`: what
 * Coding's rounds are answered, with how many of those there were.
 */
export function handsToCoding(coding: (request: CodingProviderRequest, turn: number) => Response | Promise<Response>, way = "builder") {
  const asked: CodingProviderRequest[] = [];
  const respond = async (request: CodingProviderRequest): Promise<Response> => {
    // Only a conversation of its own can look after what it handed out; a part, which has the person's words too, cannot.
    const said = JSON.stringify(request.messages), [, brief] = request.tools?.some(tool => tool.name === "check-delegated-work") ? /HAND_OUT\[([^\]]*)\]/u.exec(said) ?? [] : [];
    if (brief === undefined) return coding(request, asked.push(request));
    return !said.includes("delegate-work") ? cogniaScriptedResponse({ name: "delegate-work", input: { title: brief, brief, acceptance: "办好", role: `plugin:${CODING}/${way}` } }) : cogniaModelResponse("知道了。");
  };
  return { respond, /** Coding's own requests, in order. */ asked };
}

/** Says it and lets it go: the work above, the part, and the session of it there. */
export async function codingPart(f: Awaited<ReturnType<typeof codingProductHost>>, task: string, more: Partial<AssistantSendInput> = {}) {
  const project = f.project.project_id;
  const sent = await f.call<AssistantSendResult>(project, "/api/assistant/send", { text: `HAND_OUT[${task}]`, request_id: randomUUID(), scope: project, ...more });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const above = sent.body.work.work_id, read = async (id: string) => (await f.call<AssistantWorkView>(project, `/api/assistant/works/${id}`)).body;
  const found = await untilSetup(async () => {
    const { reviews, delegated } = await read(above), [card] = reviews;
    if (card) assert.equal((await f.call(project, `/api/assistant/works/${above}/reviews/${encodeURIComponent(card.review_id)}`, { decision: "approve", version: card.version, remember: "permanent" }, "zh")).status, 200);
    return delegated?.[0];
  }, "the part");
  const { work } = await untilSetup(async () => { const view = await read(found.work_id); return view.work.executor.kind === "plugin" && view.work.executor.session_id && view.rounds.length ? view : undefined; }, "its first round there");
  const session = (work.executor as { session_id: string }).session_id;
  return { above, work_id: found.work_id, session, page: `/api/plugins/${CODING}/sessions/${session}`, read: () => read(found.work_id), readAbove: () => read(above) };
}
