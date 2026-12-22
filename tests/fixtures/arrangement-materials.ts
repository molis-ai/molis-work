import { stageContextText, withContextJourneys } from "../../apps/local-host/dist/context-onboarding-store.js";

/** Materials an arrangement has read, staged as reading leaves them. */
export async function selectMaterials(home: string, journeyId: string, materials: readonly { label: string; title: string; text: string; selected?: false }[]) {
  const sources = await Promise.all(materials.map(async ({ label, title, text, selected }) => {
    const staged = await stageContextText(home, journeyId, text);
    return { kind: "files" as const, selected: selected ?? true, references: [{ source_id: label, version: 1 as const, label, title, path: `${title}.md`, text: staged,
      original: { filename: `${title}.md`, mime: "text/markdown", sha256: staged.sha256, size_bytes: staged.bytes } }] };
  }));
  withContextJourneys(home, store => { const journey = store.get(journeyId); journey.sources = sources; store.save(journey); });
}
