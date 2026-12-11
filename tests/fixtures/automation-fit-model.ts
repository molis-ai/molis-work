import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MODEL_SUBMIT_ANSWER_TOOL } from "@molis-ai/molis-work-contracts/platform/plugin";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { cogniaScriptedResponse } from "./cognia-model-response.js";
import { seedConfiguredModels } from "./configured-models.js";
import type { TestHome } from "./test-home.js";

export interface FitMaterials {
  readonly project_evidence: ReadonlyArray<{ ref: number; folder: string; path: string; dependencies?: readonly string[]; text?: string }>;
  readonly candidates: ReadonlyArray<{ ref: number; kind: string; name: string; description: string; when_to_use?: string }>;
}
type Verdict = { fits: boolean; already_configured: boolean; confidence?: "high" | "medium"; reason: string; evidence?: number[] };
type Judge = (candidate: FitMaterials["candidates"][number], materials: FitMaterials) => Verdict;

/**
 * The verdict a test model gives: a candidate fits when its own words name one of `ids` (the fixture packages' skills say
 * 「用户要做<id>时使用」), resting on every piece of evidence; any other candidate, such as a built-in skill, does not fit.
 */
export const fitsSkills = (ids: readonly string[]): Judge => (candidate, materials) => {
  const fits = ids.some(id => candidate.name === id || candidate.description.includes(id));
  return { fits, already_configured: false, reason: "fixture verdict for " + candidate.name, evidence: fits ? materials.project_evidence.map(entry => entry.ref) : [] };
};

const texts = (value: unknown): string[] => typeof value === "string" ? [value]
  : Array.isArray(value) ? value.flatMap(texts) : value && typeof value === "object" ? Object.values(value).flatMap(texts) : [];

/**
 * The Home's text model, as a local server that answers the project automation fit question (`automation.fit`) with `judge`'s verdicts and
 * every other request with an empty object. `asked` is each fit question it received, as the materials the Host sent.
 */
export async function automationFitModel(t: TestContext, fixture: TestHome, judge: Judge = fitsSkills(["review-tests", "coverage-tests", "home-review-tests"]), proseOnly = () => false) {
  const asked: FitMaterials[] = [];
  const envelopes: Array<{ system?: unknown; tools?: unknown }> = [];
  const endpoint = await loopbackModel(t, (_url, request) => {
    const body = JSON.parse(request.body) as { messages?: Array<{ content: string | Array<{ type: string }> }>; system?: unknown; tools?: Array<{ name: string }> };
    const fenced = texts(body.messages).map(text => /BEGIN_(MATERIALS_\w+)\n([\s\S]*?)\nEND_\1/u.exec(text)).find(Boolean);
    const materials = fenced ? JSON.parse(fenced[2]!) as Partial<FitMaterials> : undefined;
    if (!materials?.candidates || !materials.project_evidence) return cogniaScriptedResponse(undefined, "{}");
    envelopes.push({ system: body.system, tools: body.tools });
    assert.deepEqual(body.tools?.map(tool => tool.name), [MODEL_SUBMIT_ANSWER_TOOL]);
    if (body.messages?.some(({ content }) => Array.isArray(content) && content.some(part => part.type === "tool_result"))) {
      return cogniaScriptedResponse();
    }
    const question = materials as FitMaterials;
    asked.push(question);
    const input = { verdicts: question.candidates.map(candidate => ({ candidate: candidate.ref, ...judge(candidate, question) })) };
    return proseOnly() ? cogniaScriptedResponse(undefined, JSON.stringify(input)) : cogniaScriptedResponse({ name: MODEL_SUBMIT_ANSWER_TOOL, input });
  });
  const catalog = fixture.host.ensureWebCatalog(fixture.home, openMolisWorkProjectCatalog);
  await seedConfiguredModels(fixture.home, [{ provider_id: "fit-fixture", model_id: "fixture-model" }], new URL(endpoint).origin,
    (options, use) => catalog.withCatalog(options, use));
  return { asked, envelopes };
}
