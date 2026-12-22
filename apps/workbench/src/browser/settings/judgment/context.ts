import type {
  ChoiceCriterion,
  JudgmentRuleActionMap,
  JudgmentRuleAuthoringCatalog as Catalog,
  JudgmentRuleAuthoringDestination,
  JudgmentRuleAuthoringOption as Option,
  JudgmentRuleDefinition,
  JudgmentRuleRecord as Rule,
  JudgmentRuleSceneMap,
  ScoreCriteria,
} from "@molis-ai/molis-work-contracts/modules/functions";
import type { ActionSceneTarget } from "@molis-ai/molis-work-contracts/platform/actions";
import { element as el, type SettingsPage } from "../elements.js";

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
    return id === "home.dock"
      ? say("workbench.judgment-rules-client.home")
      : id === "agent.mcp"
        ? say("workbench.judgment-rules-client.agent-mcp")
        : id || say("workbench.judgment-rules-client.none");
  };
  const optionIds = () =>
    new Set(editor.cat.options.filter((row) => !row.destination_id || optionMatches(row, destKey())).map((row) => row.option_id));
  const matchesSubjects = (beh: Option, kinds: string[]) =>
    !kinds.length || !beh.subject_kinds?.length || beh.subject_kinds.some((kind) => kinds.includes(kind));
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

type Api = <T>(path: string, method: "GET" | "POST", body?: unknown) => Promise<T>;
export interface Host {
  root: Document | HTMLElement;
  page: SettingsPage;
  api: Api | null;
}
interface EditorState {
  records: Rule[];
  sel: Rule | null;
  selectSeq: number;
  openingId: string | null;
  saveTick?: ReturnType<typeof setTimeout>;
  dirty: boolean;
  editRevision: number;
  listSeq: number;
  usagesSeq: number;
  cat: Catalog;
  configReads: WeakMap<
    Element,
    Pick<ActionSceneTarget, "scene_id" | "scene_version" | "provider_id" | "binding_id"> & { id: string; enabled: boolean }
  >;
}

export type Context = ReturnType<typeof createContext>;
export function createContext(bench: HTMLElement, { page, api }: Host) {
  const editor: EditorState = {
    records: [],
    sel: null,
    selectSeq: 0,
    openingId: null,
    dirty: false,
    editRevision: 0,
    listSeq: 0,
    usagesSeq: 0,
    configReads: new WeakMap(),
    cat: { subjects: [], destinations: [], options: [] },
  };
  const q = <T extends HTMLElement = HTMLElement>(selector: string) => bench.querySelector<T>(selector)!;
  const destKey = () => q("[data-functions-destination].is-current")?.dataset.functionsDestination || editor.sel?.scene_id || "";
  const req = <T = { function: Rule }>(method: "GET" | "POST", path: string, body?: unknown) =>
    molisWorkRequest<T>(path, { method, body, fallback: globalThis.t.text("workbench.judgment-rules-client.request-failed") });
  const write = <T = { function: Rule }>(method: "GET" | "POST", path: string, body?: unknown) =>
    api ? api<T>(path, method, body) : req<T>(method, path, body);
  return {
    editor,
    bench,
    page,
    api,
    list: q("[data-functions=directory]"),
    rowsEl: q("[data-functions-rows]"),
    empty: q("[data-functions-empty]"),
    workspace: q("[data-functions-stage-workspace]"),
    titleEl: q("[data-functions-editor-title]"),
    deleteBtn: q<HTMLButtonElement>("[data-functions-delete]"),
    copyBtn: q<HTMLButtonElement>("[data-functions-copy]"),
    form: q<HTMLFormElement>("[data-functions-editor]"),
    nameInput: q<HTMLInputElement>("[data-functions-name]"),
    keyInput: q<HTMLInputElement>("[data-functions-key]"),
    promptInput: q<HTMLTextAreaElement>("[data-functions-instructions]"),
    critLabel: q("[data-functions-criteria-label]"),
    addCrit: q<HTMLButtonElement>("[data-functions-add-criterion]"),
    criteriaHead: q("[data-functions-criteria-head]"),
    critHint: q("[data-functions-criteria-hint]"),
    critEl: q("[data-functions-criteria]"),
    paletteEl: q("[data-functions-palette]"),
    mapPanel: q("[data-functions-map-panel]"),
    mapEl: q("[data-functions-map]"),
    samplesEl: q("[data-functions-samples]"),
    sampleText: q<HTMLTextAreaElement>("[data-functions-preview-input]"),
    releaseFactsEl: q("[data-functions-release-facts]"),
    note: q("[data-functions-note]"),
    lastPreview: q("[data-functions-last-preview]"),
    usagesEl: q("[data-functions-usages]"),
    createBox: q<HTMLDialogElement>("[data-functions-create-dialog]"),
    createForm: q<HTMLFormElement>("[data-functions-create-form]"),
    choiceOnlyHint: q("[data-functions-choice-only]"),
    saveStatus: q("[data-functions-save-status]"),
    paletteFind: q<HTMLInputElement>("[data-functions-palette-search]"),
    paletteInfo: q<HTMLDetailsElement>("[data-functions-palette-details]"),
    destinationHint: q("[data-functions-destination-hint]"),
    trialHint: q("[data-functions-trial-hint]"),
    undoEl: q("[data-functions-undo]"),
    destKey,
    req,
    write,
    ...createCatalog(editor, destKey, globalThis.t.text),
  };
}

const scoreText = (level: ScoreCriteria[number]) =>
  typeof level === "string" ? level : globalThis.t.text(level.endpoint === "low" ? "workbench.score.low" : "workbench.score.high");

function appendChoiceRow(context: Context, key: string, description: string) {
  const { editor, critEl, destKey, optionMatches, optionTitle } = context;
  const row = el("div", "capabilities-criterion");
  row.dataset.choiceRow = "true";
  const keyEl = el("input", "mw-input", null, {
    spellcheck: false,
    autocomplete: "off",
    placeholder: globalThis.t.text("workbench.judgment-rules-client.option-key"),
    value: key || "",
  });
  keyEl.dataset.choiceKey = "true";
  keyEl.setAttribute("aria-label", globalThis.t.text("workbench.judgment-rules-client.result-key"));
  const desc = el("input", "mw-input", null, {
    autocomplete: "off",
    placeholder: globalThis.t.text("workbench.judgment-rules-client.when-should-result-be-chosen"),
    value: description || "",
  });
  desc.dataset.choiceDescription = "true";
  desc.setAttribute("aria-label", globalThis.t.text("workbench.judgment-rules-client.when-choose-result"));
  const remove = el("button", "mw-btn mw-btn--ghost mw-btn--icon-only", null, { type: "button" });
  remove.dataset.choiceRemove = "true";
  remove.setAttribute("aria-label", globalThis.t.text("workbench.judgment-rules-client.remove-option"));
  remove.innerHTML = '<svg aria-hidden="true"><use href="#icon-x"></use></svg>';
  const label = el("label", "capabilities-field capabilities-option-condition");
  const beh = editor.cat.options.find((item) => item.option_id === key && (!item.destination_id || optionMatches(item, destKey())));
  label.append(el("span", "", beh ? optionTitle(beh) : globalThis.t.text("workbench.judgment-rules-client.result") + " · " + (key || "")), desc);
  const advanced = el("details", "capabilities-option-key");
  advanced.append(el("summary", "", globalThis.t.text("workbench.judgment-rules-client.key")), keyEl);
  row.append(label, advanced, remove);
  critEl.append(row);
}

function appendScoreRow(critEl: HTMLElement, value: ScoreCriteria[number]) {
  const row = el("div", "capabilities-criterion");
  row.innerHTML =
    "<code data-score-index></code>" +
    '<input class="mw-input" data-score-level autocomplete="off" placeholder="' +
    globalThis.t.text("workbench.judgment-rules-client.level") +
    '">' +
    '<button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-score-remove aria-label="' +
    globalThis.t.text("workbench.judgment-rules-client.remove-level") +
    '"><svg aria-hidden="true"><use href="#icon-x"></use></svg></button>';
  const input = row.querySelector<HTMLInputElement>("[data-score-level]")!;
  if (typeof value === "string") input.value = value;
  else {
    input.dataset.endpoint = value.endpoint;
    input.placeholder = scoreText(value);
  }
  input.setAttribute("aria-label", globalThis.t.text("workbench.judgment-rules-client.level") + " " + critEl.children.length);
  critEl.append(row);
  [...critEl.querySelectorAll<HTMLElement>("[data-score-index]")].forEach((node, index) => { node.textContent = String(index); });
}

function readRuleDefinition(critEl: HTMLElement, kind: Rule["primitive"] | string): JudgmentRuleDefinition {
  if (kind === "noul") {
    return {
      primitive: kind,
      criteria: {
        true_description: critEl.querySelector<HTMLTextAreaElement>("[data-noul-true]")?.value || "",
        false_description: critEl.querySelector<HTMLTextAreaElement>("[data-noul-false]")?.value || "",
      },
    };
  }
  if (kind === "score") {
    return {
      primitive: kind,
      criteria: [...critEl.querySelectorAll<HTMLInputElement>("[data-score-level]")].map((input) =>
        input.dataset.endpoint && !input.value ? { endpoint: input.dataset.endpoint as "low" | "high" } : input.value,
      ),
    };
  }
  return {
    primitive: kind as "choice",
    criteria: [...critEl.querySelectorAll<HTMLElement>("[data-choice-row]")]
      .map((row) => ({
        key: (row.querySelector<HTMLInputElement>("[data-choice-key]")?.value || "").trim(),
        description: (row.querySelector<HTMLInputElement>("[data-choice-description]")?.value || "").trim(),
      }))
      .filter((row) => row.key),
  };
}

export type Fields = ReturnType<typeof createFields>;
export function createFields(context: Context) {
  const { editor, bench, api, critHint, critEl, mapEl, destKey, destOf, optionIds } = context;
  const defaultChoiceRows = () => [{ key: "yes", description: "" }, { key: "no", description: "" }];
  const prim = (rec: Rule | null) => rec?.primitive || "choice";
  const destRef = (node: HTMLElement) => ({
    scene_id: node?.dataset.functionsDestination || null,
    scene_version: Number(node?.dataset.sceneVersion) || null,
    scene_provider_id: node?.dataset.sceneProvider || null,
  });
  const sceneRef = () => {
    const current = bench.querySelector<HTMLElement>("[data-functions-destination].is-current")!;
    return current
      ? destRef(current)
      : { scene_id: editor.sel?.scene_id || null, scene_version: editor.sel?.scene_version || null, scene_provider_id: editor.sel?.scene_provider_id || null };
  };
  const readKinds = () =>
    [...bench.querySelectorAll<HTMLElement>("[data-functions-source]:checked")]
      .map((node) => node.dataset.functionsSource)
      .filter((value): value is string => Boolean(value));
  const readKeys = () => {
    const kind = prim(editor.sel);
    if (kind === "noul") return ["true", "false"];
    if (kind === "score") return [];
    return [...critEl.querySelectorAll<HTMLElement>("[data-choice-row]")]
      .map((row) => (row.querySelector<HTMLInputElement>("[data-choice-key]")?.value || "").trim())
      .filter(Boolean);
  };
  const followContext = (keys: string[]) =>
    !keys.length || (keys.length === 2 && keys[0] === "yes" && keys[1] === "no") || keys.every((key) => optionIds().has(key));
  const currentChoiceMap = () => {
    const map = new Map<string, string>();
    critEl.querySelectorAll<HTMLElement>("[data-choice-row]").forEach((row) => {
      const key = (row.querySelector<HTMLInputElement>("[data-choice-key]")?.value || "").trim();
      if (key) map.set(key, (row.querySelector<HTMLInputElement>("[data-choice-description]")?.value || "").trim());
    });
    return map;
  };
  const addChoice = (key: string, description: string) => appendChoiceRow(context, key, description);
  const applyChoiceRows = (rows: ChoiceCriterion[]) => {
    const prev = currentChoiceMap();
    critEl.replaceChildren();
    rows.forEach((row) => addChoice(row.key, prev.has(row.key) ? prev.get(row.key)! : row.description || ""));
  };
  const pruneSceneMap = (map: JudgmentRuleSceneMap, dst: string) => {
    const dest = destOf(dst);
    if (!dst || dst === "agent.mcp" || dest?.kind !== "event") return {};
    const keys = new Set(readKeys());
    return Object.fromEntries(Object.entries(map || {}).filter(([key]) => keys.has(key)));
  };
  const syncHint = (dst: string, hinted: Option[]) => {
    if (!critHint || prim(editor.sel) !== "choice") return;
    const dest = destOf(dst);
    const follow = followContext(readKeys());
    critHint.textContent =
      dest?.kind === "event" && follow && hinted.length >= 2 && readKeys().every((key) => optionIds().has(key))
        ? globalThis.t.text("workbench.judgment-rules-client.actions-suggested-use-describe-when-choose-each-changing")
        : dest?.kind === "event" && follow && hinted.length < 2
          ? dst === "home.dock" && !api
            ? globalThis.t.text("workbench.judgment-rules-client.choose-project-first-then-configure-home-actions-available")
            : hinted.length
              ? globalThis.t.text("workbench.judgment-rules-client.can-set-several-judgment-results-then-choose-action")
              : globalThis.t.text("workbench.judgment-rules-client.no-recommended-actions-available-check-subject-type-plugin")
          : globalThis.t.text("workbench.judgment-rules-client.keep-least-two-results-explain-when-each-should");
  };
  const sceneMap = () => {
    const dst = destKey();
    if (!dst || dst === "agent.mcp" || destOf(dst)?.kind !== "event") return {};
    const mapped: Record<string, string> = {};
    mapEl.querySelectorAll<HTMLSelectElement>("[data-map-key]").forEach((select) => {
      if (select.dataset.mapKey && (select.value || "").trim()) mapped[select.dataset.mapKey] = select.value.trim();
    });
    return mapped;
  };
  const actionMap = () => {
    if (destKey() !== "agent.mcp") return {};
    const mapped: Record<string, JudgmentRuleActionMap[string]> = {};
    mapEl.querySelectorAll<HTMLSelectElement>("[data-map-key]").forEach((select) => {
      if (select.dataset.mapKey && select.value) mapped[select.dataset.mapKey] = JSON.parse(select.value);
    });
    return mapped;
  };
  const actionRef = (ref: Option["action_ref"]) => (ref ? JSON.stringify({ capability_id: ref.capability_id, provider_id: ref.provider_id }) : "");
  const readDefinition = (): JudgmentRuleDefinition => readRuleDefinition(critEl, prim(editor.sel));
  const addScoreRow = (value: ScoreCriteria[number]) => appendScoreRow(critEl, value);
  const nextOptionKey = () => {
    const used = new Set(readKeys());
    let n = 1;
    while (used.has("option_" + n)) n += 1;
    return "option_" + n;
  };
  return {
    defaultChoiceRows, followContext, applyChoiceRows, pruneSceneMap, syncHint, prim, destRef, readKinds, readKeys,
    sceneMap, actionMap, sceneRef, actionRef, readDefinition, scoreLabel: scoreText, addScoreRow, nextOptionKey, addChoice,
  };
}
