import { randomUUID } from "node:crypto";
import { type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { assistantRoundActions, type ContextOnboardingPorts } from "@molis-ai/molis-work-app-local-host/testing";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { ARRANGEMENT_PROVIDER_ID, arrangementActions as tools } from "@molis-ai/molis-work-contracts/services/arrangement";
import { blueprintActions as scenes } from "@molis-ai/molis-work-contracts/services/blueprints";
import { stageContextText, withContextJourneys } from "../../apps/local-host/dist/context-onboarding-store.js";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { plugin, scene } from "./scene-adoption.js";
import { testProjectReference } from "./test-home.js";

/** Materials an arrangement has read, staged as reading leaves them. */
export async function selectMaterials(home: string, journeyId: string, materials: readonly { label: string; title: string; text: string; selected?: false; session_key?: string }[]) {
  const sources = await Promise.all(materials.map(async ({ label, title, text, selected, session_key }) => {
    const staged = await stageContextText(home, journeyId, text);
    return { kind: "files" as const, selected: selected ?? true, references: [{ source_id: label, version: 1 as const, label, title, path: `${title}.md`, text: staged, ...(session_key ? { session_key } : {}),
      original: { filename: `${title}.md`, mime: "text/markdown", sha256: staged.sha256, size_bytes: staged.bytes } }] };
  }));
  withContextJourneys(home, store => { const journey = store.get(journeyId); journey.sources = sources; store.save(journey); });
}

/** Everything a round of this arrangement's conversation can be given of what the person brought: its list, and each material whole. */
export async function givenToRound(host: MolisWorkLocalHost, home: string, journeyId: string, projectId = PERSONAL_SPACE_PROJECT_ID): Promise<string[]> {
  const project_ref = await testProjectReference(host, home)(projectId);
  const work = host.assistantStore!().create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "整理", scope: projectId, origin: null, project_ref, arrangement: { id: journeyId } });
  const round = await assistantRoundActions(host, work, () => new Set()).actions!("prologue");
  const call = <I, O>(tool: ActionDefinition<I, O>, input: I) => round.invoke({ capability_id: tool.capability_id, provider_id: ARRANGEMENT_PROVIDER_ID }, input) as Promise<O>;
  const state = await call(tools.state, {});
  return [JSON.stringify(state), ...await Promise.all(state.materials.map(async ({ label }) => (await call(tools.material, { label })).text))];
}

/** The person adopts a scene that opens Pages in a project of its own; the answer is what the round's own adoption takes. */
export async function adoptNewProject(host: MolisWorkLocalHost, title: string): Promise<{ adoption_id: string; project_id: string }> {
  const caller = await host.localPersonContext(), person = bindActionClient(host.homeActionClient(), () => caller);
  const { draft } = await person.invoke(scenes.draftSave, { blueprint: scene({ pages: plugin(builtinPluginUuid("pages")) }) });
  const preview = await person.invoke(scenes.preview, { source: draft.source, target: { kind: "new_project", display_name: title }, part_ids: ["pages"] });
  const applied = await person.invoke(scenes.apply, { preview_id: preview.preview_id, part_ids: ["pages"], request_id: `adopt-${title}` });
  if (applied.target.kind !== "project") throw new Error("The scene made no project");
  return { adoption_id: applied.adoption_id, project_id: applied.target.project_id };
}

const landedIn = new Map<string, Map<string, { project_id: string; title: string }>>();

/** Projects a scene made, as the person's own adoption leaves them, for rounds driven without a page: `land` makes one and answers its adoption. */
export function sceneLandings(withCatalog: ContextOnboardingPorts["withCatalog"], home: string) {
  // One Home's adoptions, whichever ports read them: a retry of an adoption gets ports of its own.
  const made = landedIn.get(home) ?? new Map<string, { project_id: string; title: string }>();
  landedIn.set(home, made);
  return {
    adopted: async (_home: string, adoptionId: string) => made.get(adoptionId) ?? null,
    async land(title: string): Promise<string> {
      const { project_id } = await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: title, actor_id: LOCAL_PERSON_ACTOR_ID }));
      const adoptionId = randomUUID();
      made.set(adoptionId, { project_id, title });
      return adoptionId;
    },
  };
}
