import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { artifactSubjectId, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { boardReport, finishSteps } from "./board-report.js";
import { codingProductHost, type CodingProviderRequest } from "./coding-product-host.js";
import { compactionPath } from "./compaction.js";
import { goalApplicationOf } from "./goal-application.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./cognia-model-response.js";

/** One conversation of Coding or the Assistant as a whole: real Home, real rounds, only the model stood in for. */
export type Who = "Coding" | "the Assistant";
type Answer = { name: string; input: object } | string;
export type Step = (said: string) => Answer | Promise<Answer>;

/** What a request tells the model, part by part, in the order it is sent. Where a cache breakpoint sits is not part of the text, nor that a message holding one is written as a list. */
export function parts(request: CodingProviderRequest): string[] {
  const plain = JSON.parse(JSON.stringify(request, (key, value: unknown) => key === "cache_control" ? undefined : value)) as { system?: { text: string }[]; tools?: unknown; messages: { content: unknown }[] };
  return [...(plain.system ?? []).map(one => "system " + one.text), "tools " + JSON.stringify(plain.tools),
    ...plain.messages.map(one => JSON.stringify({ ...one, content: typeof one.content === "string" ? [{ type: "text", text: one.content }] : one.content }, (_key, value: unknown) =>
      value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1)) : value))];
}

/** The next request says all the last one did, unchanged and first. */
export function goesOn(last: CodingProviderRequest, next: CodingProviderRequest, about: string): void {
  const [before, after] = [parts(last), parts(next)], at = before.findIndex((part, index) => part !== after[index]);
  assert.ok(at < 0, `${about}: part ${at} of ${before.length} changed from\n${before[at]?.slice(0, 1500)}\nto\n${after[at]?.slice(0, 1500)}`);
}

export const board = (said: string) => { const { board, version } = boardReport(said, "", "", "").input; return { board, version }; };
export const look: Step = said => ({ name: "board-read", input: { board: board(said).board } });
export const list: Step = said => ({ name: "board-plan", input: { ...board(said), nodes: [{ id: "one", title: "Read the notes", dependsOn: [] }, { id: "two", title: "Send them", dependsOn: ["one"] }] } });
export const read = (path: string): Step => () => ({ name: "read", input: { path } });
export const at = (node: string, state: string): Step => said => boardReport(said, node, state, "Checked");
/** Finishes on the board what is still to be, a call at a time, then says `text`. */
export const finish = (script: Step[], text: string): Step => said => { const next = finishSteps(JSON.parse(said) as Parameters<typeof finishSteps>[0]); if (next) script.unshift(finish(script, text)); return next ?? text; };

/** What a request holds, wherever it stands and however deep it is quoted. */
export const holds = (request: CodingProviderRequest, text: string) => JSON.stringify(request).includes(text);

/** One conversation of one AI, its model answering from `script`. `say` runs a round to its end. `part`: what it hands to a role answers from a script of its own: told by its brief, which the conversation has too once it handed it out, and in its snapshot once that is summed up. */
export async function conversation(t: TestContext, who: Who, script: Step[], { part, ...options }: { chatCompletions?: true; thinking?: true; plugins?: string[]; part?: { brief: string; script: Step[] } } = {}) {
  // The rounds' own requests: choosing among memories is a call beside them.
  const requests: CodingProviderRequest[] = [], parts: CodingProviderRequest[] = [], summaries: CodingProviderRequest[] = [];
  const f = await codingProductHost(t, async request => {
    const all = JSON.stringify(request.messages);
    if (part && request.tools?.length && all.includes(part.brief) && !all.includes('"name":"delegate-work"') && !all.includes("THE_SNAPSHOT")) {
      parts.push(request);
      const next = await part.script.shift()?.(all) ?? "Not in the script.";
      return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
    }
    if (compactionPath(request)) { summaries.push(request); return cogniaModelResponse(`THE_SNAPSHOT_${summaries.length}.`); }
    // Sorting a long document into the knowledge is one too: it holds that tool alone.
    if (request.tools?.length === 1 || !JSON.stringify(request.tools ?? []).includes('"name":"read-round-text"')) return cogniaModelResponse(JSON.stringify({ positions: [...JSON.stringify(request.messages).matchAll(/position\W+(\d+)/g)].map(([, position]) => Number(position)) }));
    requests.push(request);
    const next = await script.shift()?.(JSON.stringify(request.messages)) ?? "Not in the script.";
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true, ...options });
  const project = f.project.project_id, coding = `/api/plugins/${builtinPluginUuid("coding")}/sessions`;
  let id: string | undefined;
  const ends: number[] = [];
  /** The Assistant's work once no round of it runs. What it waits for may still be to come: that is work that goes on (`readContinuationState`). */
  const settled = async () => {
    for (let over = false; !over; await new Promise(resolve => setTimeout(resolve, 30))) {
      const { body: { work, rounds } } = await f.call<{ work: { state: string }; rounds: { ended_at?: string | null }[] }>(project, `/api/assistant/works/${id}`);
      over = work.state !== "queued" && rounds.length > 0 && rounds.every(round => round.ended_at);
    }
  };
  /** The session, made if there is none yet. */
  const open = async () => id ??= (await f.call<{ session: { session_id: string } }>(project, coding, {})).body.session.session_id;
  /** Every round of the session is over: those it went on with by itself too. */
  const quiet = async () => {
    if (who === "the Assistant") return settled();
    while (!(await f.call<{ runs: { ended_at?: string }[] }>(project, `${coding}/${await open()}/runs`)).body.runs.every(run => run.ended_at)) await new Promise(resolve => setTimeout(resolve, 50));
  };
  /** A document of the project's knowledge, and how each AI is given it with a message. */
  const shelved = async (filename: string, text: string, title: string) => {
    const admitted = await f.call<{ item: { item_id: string } }>(project, "/api/platform/shelf/items", { filename, bytes_base64: Buffer.from(text).toString("base64") });
    const path = `/api/platform/shelf/items/${admitted.body.item.item_id}/project-material`, preview = await f.call<{ fingerprint: string }>(project, path);
    const { body: { reference } } = await f.call<{ reference: ArtifactReference }>(project, path, { expected_fingerprint: preview.body.fingerprint }), subject = { kind: "artifact", id: artifactSubjectId(reference) };
    return { subject, pick: who === "Coding" ? { ref: { subject, pin: { mode: "fixed", version: reference } }, title }
      : { material_id: title.toLowerCase(), kind: "object", title, explicit: true, reference: { subject }, object: { ...subject, title } },
      /** The person keeps it from the AI. */
      async exclude() { await f.call(project, "/api/knowledge/states"); assert.equal((await f.call(project, "/api/knowledge/exclude", { subject, excluded: true })).status, 200); } };
  };
  /** A Skill in use here, how each AI is given it with a message, and how the person turns it off. */
  const skill = async (skill_id: string) => {
    const { body: { skills } } = await f.call<{ skills: { ref: SkillSelection; name: string }[] }>(project, coding.replace("/sessions", "/state")), { ref, name } = skills.find(one => one.ref.skill_id === skill_id)!;
    return { now: who === "Coding" ? { skills: [ref], named_skills: [ref] } : { materials: [{ material_id: `method-${skill_id}`, kind: "method", title: name, explicit: true, method: { kind: "skill", ref } }] },
      async off() { const { status, body } = await f.call(project, "/api/skills/set", { scope: "project", install_id: ref.install_id, skill_id, state: "off" }); assert.equal(status, 200, JSON.stringify(body)); } };
  };
  /** A goal of the project, the one Coding's session works for. */
  const goal = async (goal_id: string, outcome: string) => {
    const goals = <T>(use: (goals: ReturnType<typeof goalApplicationOf>) => T) =>
      f.host.withProject(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: project }), async runtime => use(goalApplicationOf(runtime)));
    const events = <T>(use: (goalEvents: ReturnType<typeof goalApplicationOf>["goalEvents"]) => T) => goals(all => use(all.goalEvents));
    await events(all => all.createIntent({ project_id: project, goal_id, title: goal_id, outcome, why: "It is due", business_logic: "Ask first", actor_id: "web-user", idempotency_key: goal_id }));
    const plugin = `/api/plugins/${builtinPluginUuid("coding")}`, { body: { digest } } = await f.call<{ digest: string }>(project, `${plugin}/goals/${goal_id}`);
    const linked = await f.call(project, `${coding}/${await open()}/goal`, { goal_id, expected_digest: digest }, "en", "PUT");
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
    return { archive: (archived: boolean) => goals(all => all.goals.lifecycle.setArchived(project, { goal_id, archived, reason: "Not now" }, { actor_id: "web-user", idempotency_key: `${goal_id}:${archived}` })),
      /** What the Goal requires, as the person or an AI last left it. */
      require: (statement: string, person: boolean) => goals(all => all.setRequirements(project, goal_id, [{ requirement_id: `${goal_id}-one`, statement, human_decision_required: false }], person)),
      change: (now: string) => events(all => { const state = all.readState(project, goal_id);
      all.setAgreement({ project_id: project, goal_id, actor_id: "web-user", actor_kind: "user", idempotency_key: now, expected_config_version: state.config.version, expected_agreement_version: state.agreement.version, outcome: now }); }) };
  };
  return { f, project, coding, requests, parts, summaries, script, shelved, skill, goal, ends, settled, open, quiet,
    async say(text: string, extra: object = {}): Promise<AgentRunRef | undefined> {
      let run: AgentRunRef | undefined;
      if (who === "Coding") {
        const send = async () => f.call<{ code?: string; run: { ref: Parameters<typeof f.ended>[0] } }>(project, `${coding}/${await open()}/runs`, { task: text, intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", ...extra });
        // A model that answers at once can be done before the start of a round it went on with by itself is all written down: the person sends it again.
        let { status, body } = await send();
        while (status === 409 && body.code === "coding.session_busy") { await new Promise(resolve => setTimeout(resolve, 50)); ({ status, body } = await send()); }
        assert.equal(status, 200, JSON.stringify(body));
        assert.equal((await f.ended(body.run.ref)).phase, "completed");
        run = body.run.ref;
      } else {
        const { status, body } = await f.call<{ work: { work_id: string } }>(project, "/api/assistant/send", { text, request_id: randomUUID(), workspace_id: f.workspaceId, ...(id ? { work_id: id } : {}), ...extra });
        assert.equal(status, 200, JSON.stringify(body));
        id = body.work.work_id;
        await settled();
      }
      ends.push(requests.length);
      return run;
    } };
}
