import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { assistantServiceFor, offerProjectAutomation } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AutomationReport, AutomationSuggestion } from "@molis-ai/molis-work-contracts/services/automation-recommender";
import type { SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { cogniaScriptedResponse } from "./cognia-model-response.js";
import { seedConfiguredModels } from "./configured-models.js";
import type { TestHome, TestProject } from "./test-home.js";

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
    assert.deepEqual(body.tools?.map(tool => tool.name), ["submit_answer"]);
    const question = materials as FitMaterials;
    asked.push(question);
    const input = { verdicts: question.candidates.map(candidate => ({ candidate: candidate.ref, ...judge(candidate, question) })) };
    return proseOnly() ? cogniaScriptedResponse(undefined, `Here are my verdicts: ${JSON.stringify(input)}`) : cogniaScriptedResponse({ name: "submit_answer", input });
  });
  const catalog = fixture.host.ensureWebCatalog(fixture.home, openMolisWorkProjectCatalog);
  await seedConfiguredModels(fixture.home, [{ provider_id: "fit-fixture", model_id: "fixture-model" }], new URL(endpoint).origin,
    (options, use) => catalog.withCatalog(options, use));
  return { asked, envelopes };
}

/** Installed Skills are in use; the person turned these off. */
export async function turnSkillsOff(fixture: TestHome, projectId: string | null, ids: readonly string[]): Promise<SkillCatalogEntry[]> {
  const at = projectId ? `/projects/${projectId}` : "";
  const { skills } = await fixture.web.post<{ skills: SkillCatalogEntry[] }>(at + "/api/skills/list", {});
  const rows = ids.map(id => skills.find(row => row.ref.skill_id === id)!);
  for (const { ref } of rows) await fixture.web.post(at + "/api/skills/set", { scope: projectId ? "project" : "home", install_id: ref.install_id, skill_id: ref.skill_id, state: "off" });
  return rows;
}

/**
 * The Assistant's card with these Skills on it, turned off first, beside the services a look at the project suggests. A look suggests no Skill, so
 * a test of what a confirmed card may change places one here, through the same offer; it answers the work the card is in.
 */
export async function offerSkills(fixture: TestHome, project: TestProject, ids: readonly string[], offIn: string | null = project.project_id): Promise<string> {
  const at = `/projects/${project.project_id}`, skills = await turnSkillsOff(fixture, offIn, ids);
  const response = await fetch(fixture.origin + at + "/api/automation/recommendations", { headers: { "x-molis-work-control-token": fixture.controlToken } });
  assert.equal(response.status, 200, await response.clone().text());
  const report = await response.json() as AutomationReport;
  const suggestions = skills.map(({ ref, name, description }): AutomationSuggestion => ({ id: createHash("sha256").update(ref.install_id + ref.skill_id).digest("hex"),
    category: "skills", title: name, confidence: "high", reason: description, effect: "", requirements: [], risk: "", evidence: report.evidence.slice(0, 1), next: { kind: "skill", ref } }));
  const { created_at } = await fixture.host.ensureWebCatalog(fixture.home, openMolisWorkProjectCatalog)
    .withCatalog({ homeDirectory: fixture.home }, owner => owner.getProject(project.project_id));
  await fixture.web.get(at + "/api/assistant/works"); // the Home's Assistant is there
  const { service } = assistantServiceFor({ localHost: fixture.host, homeDirectory: fixture.home } as Parameters<typeof assistantServiceFor>[0]);
  const offered = await offerProjectAutomation(fixture.home, { actor: LOCAL_PERSON_ACTOR_ID, project: project.project_id, incarnation: JSON.stringify([created_at, project.reference.storage_key]) },
    { ...report, groups: [{ category: "skills", suggestions }, ...report.groups.filter(group => group.category === "connections")] },
    { place: (input, assertBeforeStart) => service.offers.placeForPerson(input, { project_ref: project.reference, assertBeforeStart }), notify() {} }, () => {});
  assert.ok(offered.offered);
  return offered.work_id;
}
