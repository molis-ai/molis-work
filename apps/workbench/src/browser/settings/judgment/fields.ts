import type {
  JudgmentRuleRecord as Rule,
  JudgmentRuleAuthoringOption as Option,
  ChoiceCriterion,
  JudgmentRuleDefinition,
  ScoreCriteria,
  JudgmentRuleActionMap,
  JudgmentRuleSceneMap,
} from "@molis-ai/molis-work-contracts/modules/functions";
import type { Context } from "./context.js";

export type Fields = ReturnType<typeof createFields>;
export function createFields(context: Context) {
  const { editor, bench, api, critHint, critEl, mapEl, destKey, destOf, optionMatches, optionTitle, optionIds } = context;
  const defaultChoiceRows = () => [
    { key: "yes", description: "" },
    { key: "no", description: "" },
  ];
  const followContext = (keys: string[]) => {
    if (!keys.length) return true;
    if (keys.length === 2 && keys[0] === "yes" && keys[1] === "no") return true;
    const ids = optionIds();
    return keys.every((key) => ids.has(key));
  };
  const currentChoiceMap = () => {
    const map = new Map<string, string>();
    critEl.querySelectorAll<HTMLElement>("[data-choice-row]").forEach((row) => {
      const key = (row.querySelector<HTMLInputElement>("[data-choice-key]")?.value || "").trim();
      if (!key) return;
      map.set(key, (row.querySelector<HTMLInputElement>("[data-choice-description]")?.value || "").trim());
    });
    return map;
  };
  const applyChoiceRows = (rows: ChoiceCriterion[]) => {
    const prev = currentChoiceMap();
    critEl.replaceChildren();
    rows.forEach((row) => {
      addChoice(row.key, prev.has(row.key) ? prev.get(row.key)! : row.description || "");
    });
  };
  const pruneSceneMap = (map: JudgmentRuleSceneMap, dst: string) => {
    const dest = destOf(dst);
    if (!dst || dst === "agent.mcp" || dest?.kind !== "event") return {};
    const keys = new Set(readKeys());
    const next: Record<string, string> = {};
    Object.entries(map || {}).forEach(([key, value]) => {
      if (keys.has(key)) next[key] = value;
    });
    return next;
  };
  const syncHint = (dst: string, hinted: Option[]) => {
    if (!critHint || prim(editor.sel) !== "choice") return;
    const dest = destOf(dst);
    const follow = followContext(readKeys());
    if (dest && dest.kind === "event" && follow && hinted.length >= 2 && readKeys().every((key) => optionIds().has(key))) {
      critHint.textContent = globalThis.t.text(
        "workbench.judgment-rules-client.actions-suggested-use-describe-when-choose-each-changing",
      );
    } else if (dest && dest.kind === "event" && follow && hinted.length < 2) {
      critHint.textContent =
        dst === "home.dock" && !api
          ? globalThis.t.text("workbench.judgment-rules-client.choose-project-first-then-configure-home-actions-available")
          : hinted.length
            ? globalThis.t.text("workbench.judgment-rules-client.can-set-several-judgment-results-then-choose-action")
            : globalThis.t.text("workbench.judgment-rules-client.no-recommended-actions-available-check-subject-type-plugin");
    } else {
      critHint.textContent = globalThis.t.text("workbench.judgment-rules-client.keep-least-two-results-explain-when-each-should");
    }
  };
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
      : {
          scene_id: editor.sel?.scene_id || null,
          scene_version: editor.sel?.scene_version || null,
          scene_provider_id: editor.sel?.scene_provider_id || null,
        };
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
      .map((row) => {
        const key = (row.querySelector<HTMLInputElement>("[data-choice-key]")?.value || "").trim();
        return key;
      })
      .filter((value): value is string => Boolean(value));
  };
  const sceneMap = () => {
    const dst = destKey();
    const dest = destOf(dst);
    if (!dst || dst === "agent.mcp" || dest?.kind !== "event") return {};
    const mapped: Record<string, string> = {};
    mapEl.querySelectorAll<HTMLSelectElement>("[data-map-key]").forEach((select) => {
      const key = select.dataset.mapKey;
      const value = (select.value || "").trim();
      if (key && value) mapped[key] = value;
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
  const actionVersion = (ref: NonNullable<Option["action_ref"]> & { version?: number }) => ref.version;
  const actionRef = (ref: Option["action_ref"]) =>
    ref ? JSON.stringify({ capability_id: ref.capability_id, version: actionVersion(ref), provider_id: ref.provider_id }) : "";
  const readDefinition = (): JudgmentRuleDefinition => {
    const kind = prim(editor.sel);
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
    const picked = [...critEl.querySelectorAll<HTMLElement>("[data-choice-row]")]
      .map((row) => ({
        key: (row.querySelector<HTMLInputElement>("[data-choice-key]")?.value || "").trim(),
        description: (row.querySelector<HTMLInputElement>("[data-choice-description]")?.value || "").trim(),
      }))
      .filter((row) => row.key);
    return { primitive: kind, criteria: picked };
  };
  const scoreLabel = (level: ScoreCriteria[number]) =>
    typeof level === "string"
      ? level
      : globalThis.t.text(level.endpoint === "low" ? "workbench.score.low" : "workbench.score.high");
  const addScoreRow = (value: ScoreCriteria[number]) => {
    const row = document.createElement("div");
    row.className = "functions-criterion";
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
      input.placeholder = scoreLabel(value);
    }
    row
      .querySelector<HTMLInputElement>("[data-score-level]")!
      .setAttribute("aria-label", globalThis.t.text("workbench.judgment-rules-client.level") + " " + critEl.children.length);
    critEl.append(row);
    [...critEl.querySelectorAll<HTMLElement>("[data-score-index]")].forEach((node, index) => {
      node.textContent = String(index);
    });
  };
  const nextOptionKey = () => {
    const used = new Set(readKeys());
    let n = 1;
    while (used.has("option_" + n)) n += 1;
    return "option_" + n;
  };
  const addChoice = (key: string, description: string) => {
    const row = document.createElement("div");
    row.className = "functions-criterion";
    row.dataset.choiceRow = "true";
    const keyEl = document.createElement("input");
    keyEl.className = "mw-input";
    keyEl.dataset.choiceKey = "true";
    keyEl.spellcheck = false;
    keyEl.autocomplete = "off";
    keyEl.placeholder = globalThis.t.text("workbench.judgment-rules-client.option-key");
    keyEl.value = key || "";
    keyEl.setAttribute("aria-label", globalThis.t.text("workbench.judgment-rules-client.result-key"));
    const desc = document.createElement("input");
    desc.className = "mw-input";
    desc.dataset.choiceDescription = "true";
    desc.autocomplete = "off";
    desc.placeholder = globalThis.t.text("workbench.judgment-rules-client.how-judge");
    desc.value = description || "";
    desc.setAttribute("aria-label", globalThis.t.text("workbench.judgment-rules-client.when-choose-result"));
    desc.placeholder = globalThis.t.text("workbench.judgment-rules-client.when-should-result-be-chosen");
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "mw-btn mw-btn--ghost mw-btn--icon-only";
    remove.dataset.choiceRemove = "true";
    remove.setAttribute("aria-label", globalThis.t.text("workbench.judgment-rules-client.remove-option"));
    remove.innerHTML = '<svg aria-hidden="true"><use href="#icon-x"></use></svg>';
    const label = document.createElement("label");
    label.className = "functions-field functions-option-condition";
    const beh = editor.cat.options.find(
      (item) => item.option_id === key && (!item.destination_id || optionMatches(item, destKey())),
    );
    const caption = document.createElement("span");
    caption.textContent = beh
      ? optionTitle(beh)
      : globalThis.t.text("workbench.judgment-rules-client.result") + " · " + (key || "");
    label.append(caption, desc);
    const advanced = document.createElement("details");
    advanced.className = "functions-option-key";
    const summary = document.createElement("summary");
    summary.textContent = globalThis.t.text("workbench.judgment-rules-client.key");
    advanced.append(summary, keyEl);
    row.append(label, advanced, remove);
    critEl.append(row);
  };

  return {
    defaultChoiceRows,
    followContext,
    applyChoiceRows,
    pruneSceneMap,
    syncHint,
    prim,
    destRef,
    readKinds,
    readKeys,
    sceneMap,
    actionMap,
    sceneRef,
    actionRef,
    actionVersion,
    readDefinition,
    scoreLabel,
    addScoreRow,
    nextOptionKey,
    addChoice,
  };
}
