import type {
  JudgmentRuleAuthoringOption as Option,
  JudgmentRulePlace as Place,
  JudgmentRuleRecord as Rule,
} from "@molis-ai/molis-work-contracts/modules/functions";
import type { ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionRefusalText } from "../../../permission-words.js";
import { actionButton, element as el } from "../elements.js";
import type { Context, Destination, Fields } from "./context.js";

const say = globalThis.t.text;
const unavailableText = (availability: Extract<ActionAvailability, { available: false }> | { available: false; reason: string }) =>
  "code" in availability ? actionRefusalText(availability, say) : availability.reason;
const sourceLabel = (source: Option["source"]) =>
  source === "mcp" ? "MCP" : source === "plugin" ? say("workbench.client-render.plugin") : say("workbench.client-render.system");
const meter = (value: number) => {
  const bar = el("div", "capabilities-meter");
  const fill = el("i");
  fill.style.width = Math.max(0, Math.min(100, Number(value) * 100)) + "%";
  bar.append(fill);
  return bar;
};

function addPaletteRow(context: Context, beh: Option, parent: HTMLElement) {
  const row = el("div", "capabilities-palette-row");
  const body = el("span");
  const bits = [sourceLabel(beh.source)];
  if (beh.plugin_title && beh.source !== "system") bits.push(beh.plugin_title);
  if (beh.hint) bits.push(beh.hint);
  body.append(el("strong", "", context.optionTitle(beh)), el("small", "", bits.join(" · ")));
  const effect = el(
    "span",
    "capabilities-effect",
    !beh.effect
      ? ""
      : beh.effect === "read"
        ? say("workbench.client-render.read-only")
        : beh.effect === "exec"
          ? say("workbench.client-render.runs-program-when-executed")
          : say("workbench.client-render.changes-data-when-executed"),
  );
  if (beh.effect) effect.dataset.effect = beh.effect;
  const add = actionButton(say("workbench.client-render.add"), "ghost", "");
  add.dataset.paletteAdd = beh.option_id;
  add.disabled = beh.availability?.available === false;
  row.append(body, effect, add);
  parent.append(row);
}

function paintRulePalette(context: Context, fields: Fields, rec: Rule) {
  const { paletteEl, paletteInfo, destKey, hints } = context;
  paletteEl.replaceChildren();
  if (paletteInfo) paletteInfo.hidden = fields.prim(rec) !== "choice" || Boolean(rec.declared_by);
  if (fields.prim(rec) !== "choice" || rec.declared_by) return;
  const dst = destKey() || rec.use_id || "";
  const kinds = fields.readKinds();
  const used = new Set(fields.readKeys());
  const query = (context.paletteFind?.value || "").trim().toLocaleLowerCase();
  const fresh = hints(dst, kinds)
    .filter((row) => row && !used.has(row.option_id))
    .filter((row) => !query || [row.title, row.hint, row.plugin_title, row.option_id].join(" ").toLocaleLowerCase().includes(query));
  if (!fresh.length) {
    paletteEl.append(
      el(
        "p",
        "capabilities-hint",
        query
          ? say("workbench.client-render.no-matching-capabilities-try-different-search")
          : !dst && !kinds.length
            ? say("workbench.client-render.choose-use-subject-see-relevant-capabilities")
            : say("workbench.client-render.no-actions-add-they-may-already-be-included"),
      ),
    );
    return;
  }
  paletteEl.append(el("strong", "", say("workbench.client-render.add-actions")));
  if (dst === "agent.mcp") {
    const groups = new Map<string, Option[]>();
    fresh.forEach((row) => {
      const label = row.source === "system" ? say("workbench.client-render.system") : sourceLabel(row.source) + " · " + row.plugin_title;
      groups.set(label, [...(groups.get(label) || []), row]);
    });
    groups.forEach((groupItems, label) => {
      const group = el("div", "capabilities-option-group");
      group.append(el("span", "", label));
      groupItems.forEach((beh) => addPaletteRow(context, beh, group));
      paletteEl.append(group);
    });
    return;
  }
  fresh.forEach((beh) => addPaletteRow(context, beh, paletteEl));
}

function renderRuleMap(context: Context, fields: Fields, rec: Rule) {
  const { mapEl, mapPanel, critEl, destOf, optionOf, hints } = context;
  mapEl.replaceChildren();
  const dst = rec.use_id || "";
  const dest = destOf(dst, rec);
  const kind = fields.prim(rec);
  const agentDest = dst === "agent.mcp";
  const visible = (dest?.kind === "event" || agentDest) && kind !== "score";
  if (mapPanel) mapPanel.hidden = !visible;
  if (!visible) return;
  mapPanel.querySelector<HTMLElement>("[data-functions-map-title]")!.textContent = say(
    agentDest ? "workbench.client-render.capabilities-recommended-each-result" : "workbench.client-render.map-results-page-actions",
  );
  mapPanel.querySelector<HTMLElement>("[data-functions-map-hint]")!.textContent = say(
    agentDest
      ? "workbench.client-render.recommend-capability-each-result-return-judgment-alone-recommend"
      : "workbench.client-render.map-every-result-action-before-activating-page",
  );
  const pool = agentDest ? hints(dst, fields.readKinds()) : (dest!.option_ids || []).map((id) => optionOf(id));
  const rows =
    kind === "noul"
      ? [{ key: "true", label: say("workbench.client-render.true") }, { key: "false", label: say("workbench.client-render.false") }]
      : [...critEl.querySelectorAll<HTMLElement>("[data-choice-row]")].flatMap((row) => {
          const key = (row.querySelector<HTMLInputElement>("[data-choice-key]")?.value || "").trim();
          if (!key) return [];
          return [{ key, label: (row.querySelector<HTMLInputElement>("[data-choice-description]")?.value || "").trim() || key }];
        });
  rows.forEach((row) => {
    const line = el("label", "capabilities-map-row");
    const select = document.createElement("select");
    select.className = "mw-select";
    select.disabled = Boolean(rec.declared_by);
    select.dataset.mapKey = row.key;
    select.append(el("option", "", say(agentDest ? "workbench.client-render.return-judgment-only" : "workbench.client-render.choose-matching-action"), { value: "" }));
    pool.forEach((beh) => {
      select.append(
        el(
          "option",
          "",
          beh.title + (agentDest ? " · " + beh.plugin_title : "") + (beh.availability?.available === false ? " · " + unavailableText(beh.availability) : ""),
          { value: agentDest ? fields.actionRef(beh.action_ref) : beh.option_id, disabled: beh.availability?.available === false },
        ),
      );
    });
    const current = agentDest
      ? fields.actionRef(rec.action_map && Object.hasOwn(rec.action_map, row.key) ? rec.action_map[row.key] : undefined)
      : rec.option_map && Object.hasOwn(rec.option_map, row.key) ? rec.option_map[row.key]! : row.key;
    if (current && ![...select.options].some((option) => option.value === current)) {
      select.append(el("option", "", say("workbench.client-render.original-action-unavailable-choose-again"), { value: current, disabled: true }));
    }
    select.value = current;
    line.append(el("strong", "", row.label), select);
    mapEl.append(line);
  });
}

function renderRuleRoute(context: Context, fields: Fields, rec: Rule) {
  const { editor, bench, choiceOnlyHint, destinationHint, destOf, destName, destFrom } = context;
  const kind = fields.prim(rec);
  const dst = rec.use_id || "";
  const kindSet = new Set(rec.subject_kinds || []);
  const list = bench.querySelector<HTMLElement>(".capabilities-dest-list")!;
  list.replaceChildren();
  const destinations: Destination[] = [
    { destination_id: "", kind: "none", title: say("workbench.client-render.standalone"), when: say("workbench.client-render.write-test-rules-without-connecting-page-yet") },
    ...editor.cat.destinations,
  ];
  const chosen = destOf(dst, rec);
  if (dst && chosen && !editor.cat.destinations.some((item) => item === chosen)) destinations.push(chosen);
  destinations.forEach((destination) => {
    const btnEl = el("button", "capabilities-dest", null, { type: "button" });
    btnEl.dataset.functionsDestination = destination.destination_id;
    btnEl.dataset.kind = destination.kind;
    if (destination.owner) btnEl.dataset.useOwner = destination.owner;
    const from = destFrom(destination);
    btnEl.append(
      el("strong", "", destName(destination)),
      ...(from ? [el("small", "capabilities-dest-from", from)] : []),
      el("small", "", destination.availability?.available === false ? unavailableText(destination.availability) : destination.when || ""),
    );
    list.append(btnEl);
  });
  for (const kindId of kindSet) {
    if ([...bench.querySelectorAll<HTMLInputElement>("[data-functions-source]")].some((node) => node.dataset.functionsSource === kindId)) continue;
    const label = el("label", "capabilities-chip");
    label.dataset.functionsUnlistedKind = "";
    const input = el("input", "mw-check", null, { type: "checkbox" });
    input.dataset.functionsSource = kindId;
    label.append(input, el("span", "", kindId + " · " + say("workbench.client-render.original-subject-type")));
    bench.querySelector<HTMLElement>("[data-functions-subject-list]")!.append(label);
  }
  bench.querySelectorAll<HTMLButtonElement>("[data-functions-destination]").forEach((node) => {
    const id = node.dataset.functionsDestination || "";
    const ref = fields.destRef(node);
    const on = id === dst && (!id || ref.use_owner === (chosen?.owner || null));
    node.classList.toggle("is-current", on);
    node.setAttribute("aria-pressed", String(on));
    const dest = destOf(id, ref);
    node.classList.toggle("is-related", Boolean(dest?.subject_kinds?.some((item) => kindSet.has(item)) && !on));
    node.disabled = Boolean(rec.declared_by) || dest?.availability?.available === false || (kind === "score" && dest?.kind === "event");
  });
  if (choiceOnlyHint) choiceOnlyHint.hidden = kind !== "score";
  const availability = destOf(dst)?.availability;
  destinationHint.textContent =
    availability?.available === false
      ? unavailableText(availability)
      : dst === "agent.mcp"
        ? say("workbench.client-render.returns-suggestion-agent-without-running-tools-calls-depend")
        : dst
          ? say("workbench.client-render.results-suggest-page-actions-turn-on-in-project")
          : say("workbench.client-render.save-test-without-binding-page");
  bench.querySelectorAll<HTMLInputElement>("[data-functions-source]").forEach((node) => {
    const kindId = node.dataset.functionsSource!;
    node.checked = kindSet.has(kindId);
    node.disabled = Boolean(rec.declared_by);
    node.closest<HTMLElement>(".capabilities-chip")?.classList.toggle("is-related", Boolean(destOf(dst)?.subject_kinds?.includes(kindId)));
  });
}

const ruleSaysWhatItDecides = (rec: Rule) =>
  Boolean(rec?.instructions?.trim()) &&
  (rec.primitive === "choice"
    ? rec.criteria.every((item) => item.description?.trim())
    : rec.primitive === "score"
      ? rec.criteria.every((level) => typeof level !== "string" || level.trim())
      : true);

function paintRuleTrial(trialHint: HTMLElement | null, rec: Rule) {
  if (!trialHint) return;
  const hint = !ruleSaysWhatItDecides(rec)
    ? say("workbench.client-render.not-in-effect-yet")
    : rec?.last_preview
      ? ""
      : say("workbench.client-render.not-tried-yet");
  trialHint.hidden = !hint;
  trialHint.textContent = hint;
}

function renderRulePreview(context: Context, fields: Fields, rec: Rule) {
  const { lastPreview, sampleText, trialHint, outputLabel } = context;
  const peek = rec?.last_preview;
  lastPreview.replaceChildren();
  paintRuleTrial(trialHint, rec);
  if (!peek) {
    lastPreview.hidden = true;
    if (rec && !sampleText.value) sampleText.value = "";
    return;
  }
  if (!sampleText.value) sampleText.value = peek.input || "";
  lastPreview.hidden = false;
  const head = el("div", "capabilities-preview-head");
  const kind = peek.primitive || fields.prim(rec);
  const label =
    peek.outcome === "needs_review"
      ? say("workbench.client-render.needs-review")
      : kind === "choice"
        ? say("workbench.client-render.picked") + " " + outputLabel(rec, peek.choice || "")
        : kind === "noul"
          ? say(peek.holds ? "workbench.client-render.true" : "workbench.client-render.false")
              + (peek.probability === null ? "" : " · " + say("workbench.client-render.probability") + " " + peek.probability.toFixed(2))
          : say("workbench.client-render.judged") + " " + String(peek.score ?? "");
  head.append(el("strong", "", label), el("small", "", peek.model ? say("workbench.client-render.evaluated-by", { model: peek.model }) : ""));
  lastPreview.append(head);
  if (peek.probability !== null || Object.keys(peek.probabilities).length) lastPreview.append(el("small", "", say("workbench.client-render.probability-not-accuracy")));
  if (kind === "noul" && peek.probability !== null) lastPreview.append(meter(peek.probability));
  if (kind === "choice") {
    Object.entries(peek.probabilities || {}).forEach(([key, value]) => {
      const row = el("div", "capabilities-probability");
      row.append(el("code", "", outputLabel(rec, key), { title: key }), meter(value), el("small", "", (Number(value) * 100).toFixed(1) + "%"));
      lastPreview.append(row);
    });
  }
  if (kind === "score") {
    const legend = el("div", "capabilities-score-legend");
    (peek.legend || []).forEach((itemLabel, index) => {
      const item = el("span", Number(peek.score) === index ? "is-chosen" : "");
      item.append(el("code", "", String(index)), document.createTextNode(" " + fields.scoreLabel(itemLabel)));
      legend.append(item);
    });
    lastPreview.append(legend);
  }
}

interface Namesake { function_key: string; name: string; own_id: string; choice: "undecided" | "declared" | "own" }
const PLACE_STATE = {
  on: "workbench.client-render.enabled",
  off: "workbench.client-render.switched-off",
  other: "workbench.client-render.another-rule-use",
  none: "workbench.client-render.check-not-enabled-yet",
} as const satisfies Record<Place["state"], string>;

/** A plugin's rule and one of the person's own with its name: which is in use, and the way to the other. */
function namesakeSection({ function_key, name, own_id, choice }: Namesake) {
  const own = choice === "own", section = el("div", "capabilities-usage-target");
  const swap = actionButton(say(own ? "workbench.connection-lines.judgment-switch-back" : "workbench.connection-lines.judgment-use-mine"), "secondary", "");
  Object.assign(swap.dataset, { functionsNamesake: function_key, own: own_id, useOwn: String(!own) });
  section.append(el("p", "", say(own ? "workbench.connection-lines.judgment-own-in-use" : "workbench.connection-lines.judgment-same-name", { name })), swap);
  return section;
}

async function paintRuleUses(context: Context, rec: Rule) {
  const { editor, usagesEl, write } = context;
  if (!usagesEl) return;
  const sequence = ++editor.usagesSeq;
  const current = () => editor.sel?.id === rec.id && sequence === editor.usagesSeq;
  const box = document.createDocumentFragment();
  const head = el("strong", "", say("workbench.client-render.usage-status"));
  usagesEl.replaceChildren(head);
  try {
    const [{ places }, { rules }] = await Promise.all([
      write<{ places: Place[] }>("GET", "/api/functions/" + encodeURIComponent(rec.id) + "/places"),
      write<{ rules: Namesake[] }>("GET", "/api/functions/namesakes"),
    ]);
    if (!current()) return;
    const matches = rules.filter(row => row.function_key === rec.function_key || row.own_id === rec.id);
    for (const twin of matches) {
      const section = namesakeSection(twin);
      if (matches.some(other => other !== twin && other.name === twin.name)) {
        section.prepend(el("p", "", say("workbench.connection-lines.judgment-rule-key", { key: twin.function_key })));
      }
      box.append(section);
    }
    const shown = places.filter((place) => place.availability.available || place.state === "on" || place.state === "off" || place.use_id === rec.use_id);
    for (const place of shown) {
      const section = el("div", "capabilities-usage-target"), summary = el("p"), detail = el("p");
      if (place.href?.startsWith("/") && !place.href.startsWith("//")) summary.append(el("a", "", place.title, { href: place.href }));
      else summary.append(document.createTextNode(place.title));
      const on = place.state === "on";
      const ambiguous = shown.some(row => row.provider_id !== place.provider_id && (row.use_id === place.use_id || row.use_title === place.use_title));
      const use = ambiguous ? say("workbench.scene-choice.title-from-plugin", { title: place.use_title, plugin: place.provider_title }) : place.use_title;
      detail.append(use, " · ", el("span", "", say(PLACE_STATE[place.state])));
      section.append(summary, detail);
      if (!place.availability.available) section.append(el("p", "", unavailableText(place.availability)));
      const btnEl = actionButton(
        say(on ? "workbench.client-render.deactivate" : place.state === "other" ? "workbench.client-render.use" : "workbench.client-render.enable-here"),
        "secondary",
        "",
      );
      btnEl.dataset.functionsPlace = on ? "off" : "on";
      btnEl.disabled = !on && !place.availability.available;
      editor.configReads.set(btnEl, { id: rec.id, use_id: place.use_id, provider_id: place.provider_id, slot_id: place.slot_id, enabled: !on });
      section.append(btnEl);
      box.append(section);
    }
    if (!shown.length)
      box.append(
        el(
          "p",
          "",
          say(
            rec.use_id === "agent.mcp"
              ? "workbench.client-render.authorized-agents-returns-judgment-recommended-capabil"
              : rec.use_id
                ? "workbench.client-render.scope-has-no-places-configure-create-rule-matching"
                : "workbench.client-render.no-place-uses-rule-can-be-called-alone",
          ),
        ),
      );
    usagesEl.replaceChildren(head, box);
  } catch (error) {
    if (current()) {
      const status = el("p");
      molisWorkRequest.show(status, error, say("workbench.client-render.couldn-t-load-where-actually-used-please-retry"));
      usagesEl.replaceChildren(head, status);
    }
  }
}

export type View = ReturnType<typeof createView>;
export function createView(context: Context, fields: Fields) {
  const { editor, bench, critLabel, addCrit, criteriaHead, critHint, critEl, samplesEl, releaseFactsEl, destKey, write, destOf, optionIds, hints } = context;
  const { defaultChoiceRows, followContext, applyChoiceRows, pruneOptionMap, syncHint, prim, readKinds, readKeys, readDefinition, addScoreRow, addChoice } = fields;
  const paintPalette = (rec: Rule) => paintRulePalette(context, fields, rec);
  const renderMap = (rec: Rule) => renderRuleMap(context, fields, rec);
  const renderRoute = (rec: Rule) => renderRuleRoute(context, fields, rec);
  const renderPreview = (rec: Rule) => renderRulePreview(context, fields, rec);
  const paintTrial = (rec: Rule) => paintRuleTrial(context.trialHint, rec);
  const paintUses = (rec: Rule) => paintRuleUses(context, rec);
  const renderCriteria = (rec: Rule) => {
    const kind = rec.primitive;
    critEl.replaceChildren();
    addCrit.hidden = kind === "noul";
    if (criteriaHead) criteriaHead.hidden = kind === "noul";
    if (critHint) critHint.hidden = kind !== "choice";
    if (kind === "noul") {
      critLabel.textContent = say("workbench.client-render.when-true");
      const wrap = el("div", "capabilities-noul-fields");
      wrap.innerHTML =
        '<label class="capabilities-field">' + say("workbench.client-render.when-true") + '<textarea class="mw-input" data-noul-true rows="2"></textarea></label>' +
        '<label class="capabilities-field">' + say("workbench.client-render.when-false") + '<textarea class="mw-input" data-noul-false rows="2"></textarea></label>';
      wrap.querySelector<HTMLTextAreaElement>("[data-noul-true]")!.value = rec.criteria?.true_description || "";
      wrap.querySelector<HTMLTextAreaElement>("[data-noul-false]")!.value = rec.criteria?.false_description || "";
      critEl.append(wrap);
    } else if (kind === "score") {
      critLabel.textContent = say("workbench.client-render.levels");
      (Array.isArray(rec.criteria) && rec.criteria.length ? rec.criteria : ["", ""]).forEach((level) => addScoreRow(level));
    } else {
      critLabel.textContent = say("workbench.client-render.possible-results");
      (Array.isArray(rec.criteria) && rec.criteria.length ? rec.criteria : defaultChoiceRows()).forEach((row) => addChoice(row.key, row.description || ""));
    }
    const fixed = Boolean(rec.declared_by);
    critEl.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement>("input, textarea, button").forEach((node) => { node.disabled = fixed; });
    addCrit.disabled = fixed;
    paintPalette(rec);
    renderMap(rec);
    syncHint(rec.use_id || "", hints(rec.use_id || "", readKinds()));
  };
  const renderSamples = (rec: Rule) => {
    samplesEl.replaceChildren();
    (rec.samples || []).forEach((sample, index) => {
      const row = el("div", "capabilities-sample");
      row.dataset.sampleId = sample.id;
      const name = sample.label || say("workbench.judgment-rules-client.sample-number", { number: index + 1 });
      const load = actionButton(name, "ghost", "");
      load.setAttribute("aria-label", say("workbench.client-render.load", { name }));
      load.dataset.sampleLoad = "true";
      const remove = el("button", "mw-btn mw-btn--ghost mw-btn--icon-only", null, { type: "button" });
      remove.dataset.sampleRemove = "true";
      remove.setAttribute("aria-label", say("workbench.client-render.remove-sample", { name }));
      remove.innerHTML = '<svg aria-hidden="true"><use href="#icon-x"></use></svg>';
      row.append(load, remove);
      samplesEl.append(row);
    });
  };
  const renderReleaseFacts = (rec: Rule) => {
    if (!releaseFactsEl) return;
    releaseFactsEl.replaceChildren();
    if (!rec) return;
    const dest = destOf(rec.use_id || "", rec);
    const section = el("section", "mw-facts");
    section.dataset.slot = "facts";
    section.append(el("h4", "mw-facts__heading", say("workbench.client-render.release-facts-heading")));
    const addRow = (tone: string, text: string, detail?: string) => {
      const row = el("div", "mw-fact-row" + (tone ? " mw-fact-row--" + tone : ""));
      const body = el("span", "mw-fact-row__body", text);
      if (detail) body.append(el("small", "mw-fact-row__detail", detail));
      row.append(body);
      section.append(row);
    };
    addRow("", say("workbench.client-render.release-fact-service"), say("workbench.client-render.release-fact-service-detail"));
    if (dest?.kind === "event") {
      addRow("ok", say("workbench.client-render.release-fact-scope-event", { destination: dest.title }), say("workbench.client-render.release-fact-scope-event-detail"));
    } else {
      addRow("", say("workbench.client-render.release-fact-scope-standalone"), say("workbench.client-render.release-fact-scope-standalone-detail"));
    }
    releaseFactsEl.append(section);
  };
  const ruleRequest = <T = unknown>(rec: Rule, suffix: string, method: "GET" | "POST" = "GET", body?: unknown) =>
    write<T>(method, "/api/functions/" + encodeURIComponent(rec.id) + "/" + suffix, body);
  const syncPanel = () => {
    if (!editor.sel) return;
    const dst = destKey(), kinds = readKinds(), hinted = hints(dst, kinds);
    if (destOf(dst)?.availability?.available === false) {
      editor.sel = { ...editor.sel, use_id: dst || null, subject_kinds: kinds };
      paintPalette(editor.sel); renderMap(editor.sel); return;
    }
    if (prim(editor.sel) !== "choice") {
      editor.sel = { ...editor.sel, use_id: dst || null, subject_kinds: kinds };
      syncHint(dst, hinted); paintPalette(editor.sel); renderMap(editor.sel); return;
    }
    const keys = readKeys(), eventDest = destOf(dst)?.kind === "event", follow = followContext(keys);
    let nextMap = editor.sel.option_map || {};
    if (follow && eventDest && hinted.length >= 2) {
      applyChoiceRows(hinted.map((row) => ({ key: row.option_id, description: row.title || "" })));
      nextMap = {};
    } else if (follow && keys.some((key) => optionIds().has(key)) && dst !== "agent.mcp") {
      applyChoiceRows(defaultChoiceRows()); nextMap = {};
    } else if (!eventDest) nextMap = {};
    else nextMap = pruneOptionMap(nextMap, dst);
    editor.sel = { ...editor.sel, use_id: dst || null, subject_kinds: kinds, option_map: nextMap, ...readDefinition() };
    syncHint(dst, hinted); paintPalette(editor.sel); renderMap(editor.sel);
  };
  let activeStep = "look";
  const stepOrder = ["look", "fn", "use"];
  const setStep = (step: string, focus = false) => {
    activeStep = step;
    bench.querySelectorAll<HTMLElement>("[data-functions-col]").forEach((node) => { node.hidden = node.dataset.functionsCol !== step; });
    bench.querySelectorAll<HTMLElement>("[data-functions-step]").forEach((node) => {
      if (node.dataset.functionsStep === step) node.setAttribute("aria-current", "step");
      else node.removeAttribute("aria-current");
    });
    bench.querySelector<HTMLElement>("[data-functions-prev]")!.hidden = step === "look";
    const next = bench.querySelector<HTMLElement>("[data-functions-next]")!;
    next.hidden = step === "use";
    next.textContent = say(step === "look" ? "workbench.judgment-rules-client.next-judgment-rules" : "workbench.judgment-rules-client.next-try-and-use");
    bench.querySelector<HTMLElement>("[data-functions-columns]")!.scrollTop = 0;
    if (focus) bench.querySelector<HTMLElement>('[data-functions-col="' + step + '"] h2')?.focus();
    if (step === "use" && editor.sel) void paintUses(editor.sel);
  };
  bench.querySelectorAll<HTMLElement>("[data-functions-step]").forEach((node) => node.addEventListener("click", () => setStep(node.dataset.functionsStep!, true)));
  bench.querySelector<HTMLElement>("[data-functions-prev]")!.addEventListener("click", () => setStep(stepOrder[Math.max(0, stepOrder.indexOf(activeStep) - 1)], true));
  bench.querySelector<HTMLElement>("[data-functions-next]")!.addEventListener("click", () => setStep(stepOrder[Math.min(2, stepOrder.indexOf(activeStep) + 1)], true));
  return { paintPalette, renderMap, renderCriteria, renderRoute, renderSamples, renderPreview, renderReleaseFacts, saysWhatItDecides: ruleSaysWhatItDecides, paintTrial, ruleRequest, paintUses, syncPanel, setStep };
}
