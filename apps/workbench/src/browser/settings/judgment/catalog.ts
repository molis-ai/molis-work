import type {
  JudgmentRuleRecord as Rule,
  JudgmentRuleAuthoringCatalog as Catalog,
  JudgmentRuleAuthoringOption as Option,
  JudgmentRuleAuthoringDestination,
} from "@molis-ai/molis-work-contracts/modules/functions";

type Scene = Pick<Rule, "scene_id" | "scene_version" | "scene_provider_id">;
export type Destination = Pick<JudgmentRuleAuthoringDestination, "destination_id" | "title" | "when" | "plugin_title"> & {
  availability?: JudgmentRuleAuthoringDestination["availability"] | { available: false; reason: string };
  kind: JudgmentRuleAuthoringDestination["kind"] | "none";
  scene_version?: number | null;
  provider_id?: string | null;
  option_ids?: readonly string[];
  subject_kinds?: readonly string[];
};
export function createCatalog(editor: { sel: Scene | null; cat: Catalog }, destKey: () => string, say: typeof globalThis.t.text) {
  const matchesScene = (row: JudgmentRuleAuthoringDestination, rec: Scene) =>
    row.destination_id === rec?.scene_id &&
    (!rec.scene_version || row.scene_version === rec.scene_version) &&
    (!rec.scene_provider_id || row.provider_id === rec.scene_provider_id);
  const destOf = (id: string | null, rec: Scene | null = editor.sel): Destination | null => {
    const ref = rec && rec.scene_id === id ? rec : { scene_id: id };
    const matches = editor.cat.destinations.filter((row) => matchesScene(row, ref));
    return matches.length === 1
      ? matches[0]
      : id
        ? {
            destination_id: id,
            scene_version: ref.scene_version,
            provider_id: ref.scene_provider_id,
            kind: "event",
            title: say("workbench.judgment-rules-client.original-purpose-unavailable"),
            when: "",
            subject_kinds: [],
            option_ids: [],
            availability: {
              available: false,
              reason: say(
                matches.length > 1
                  ? "workbench.judgment-rules-client.choose-specific-version-original-purpose"
                  : "workbench.judgment-rules-client.original-purpose-isn-t-registered-scope-check-plugin",
              ),
            },
          }
        : null;
  };
  const optionMatches = (row: Option, dst: string | null, rec: Scene | null = editor.sel) => {
    const dest = destOf(dst, rec);
    return (
      row.destination_id === dst &&
      (!row.scene_version || row.scene_version === dest?.scene_version) &&
      (!row.provider_id || row.provider_id === dest?.provider_id)
    );
  };
  const optionOf = (id: string, dst = destKey()): Option =>
    editor.cat.options.find((row) => row.option_id === id && optionMatches(row, dst)) ||
    editor.cat.options.find((row) => row.option_id === id && !row.destination_id) || {
      option_id: id,
      title: id,
      effect: "read",
      source: "system",
      plugin_id: "system",
      plugin_title: say("workbench.judgment-rules-client.system"),
      subject_kinds: [],
      clickable: true,
    };
  const optionTitle = (beh: Option) => (beh.source === "mcp" && beh.hint ? beh.hint.split(/[。.\n]/)[0] : beh.title);
  const outputLabel = (rec: Rule, key: string) => {
    const beh = editor.cat.options.find(
      (row) => row.option_id === key && (!row.destination_id || optionMatches(row, rec.scene_id, rec)),
    );
    if (beh) return optionTitle(beh);
    const criterion = Array.isArray(rec.criteria) && rec.criteria.find((row) => row.key === key);
    return criterion?.description || key;
  };
  const destName = (dest: Destination) => dest.title + (dest.scene_version ? " · v" + dest.scene_version : "");
  // Plugins may offer scenes under the same name (user decision 94): a destination another plugin also offers says which plugin it is from.
  const destFrom = (dest: Destination) =>
    dest?.plugin_title &&
    editor.cat.destinations.some(
      (row) =>
        row !== dest &&
        row.provider_id !== dest.provider_id &&
        (row.destination_id === dest.destination_id || row.title === dest.title),
    )
      ? say("workbench.scene-choice.from-plugin", { plugin: dest.plugin_title })
      : "";
  const destTitle = (recOrId: Scene | string | null) => {
    const id = recOrId !== null && typeof recOrId === "object" ? recOrId.scene_id : recOrId;
    const dest = destOf(id, typeof recOrId === "object" ? recOrId : editor.sel);
    if (dest?.title)
      return destFrom(dest)
        ? say("workbench.scene-choice.title-from-plugin", { title: destName(dest), plugin: dest.plugin_title! })
        : destName(dest);
    // A scene that is not in the catalog any more reads as its id; the catalog's own titles come from each scene's declaration (M9).
    return id === "home.dock"
      ? say("workbench.judgment-rules-client.home")
      : id === "agent.mcp"
        ? say("workbench.judgment-rules-client.agent-mcp")
        : id || say("workbench.judgment-rules-client.none");
  };
  const optionIds = () =>
    new Set(editor.cat.options.filter((row) => !row.destination_id || optionMatches(row, destKey())).map((row) => row.option_id));
  const matchesSubjects = (beh: Option, kinds: string[]) => {
    if (!kinds.length || !beh.subject_kinds?.length) return true;
    return (beh.subject_kinds || []).some((kind) => kinds.includes(kind));
  };
  const hints = (dst: string, kinds: string[]) => {
    const dest = destOf(dst);
    const match = (row: Option) => matchesSubjects(row, kinds);
    if (!dst) return kinds.length ? editor.cat.options.filter((row) => !row.destination_id && match(row)) : [];
    if (dst === "agent.mcp" || dest?.kind === "mcp")
      return editor.cat.options.filter((row) => row.destination_id === "agent.mcp" && match(row));
    return (dest?.option_ids || []).map((id) => optionOf(id, dst)).filter(match);
  };

  return { destOf, optionMatches, optionOf, optionTitle, outputLabel, destName, destFrom, destTitle, optionIds, hints };
}
