import type {
  JudgmentRuleRecord as Rule,
  JudgmentRuleAuthoringOption as Option,
} from "@molis-ai/molis-work-contracts/modules/functions";
import type { ActionSceneTarget, ActionSceneUsage, ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Context } from "./context.js";
import type { Fields } from "./fields.js";
import { actionRefusalText } from "../../../action-availability.js";
import type { Destination } from "./catalog.js";

export type View = ReturnType<typeof createView>;
export function createView(context: Context, fields: Fields) {
  const {
    editor,
    bench,
    critLabel,
    addCrit,
    criteriaHead,
    critHint,
    critEl,
    paletteEl,
    mapPanel,
    mapEl,
    samplesEl,
    sampleText,
    releaseFactsEl,
    lastPreview,
    usagesEl,
    choiceOnlyHint,
    paletteFind,
    paletteInfo,
    destinationHint,
    trialHint,
    destKey,
    write,
    destOf,
    optionOf,
    optionTitle,
    outputLabel,
    destName,
    destFrom,
    destTitle,
    optionIds,
    hints,
  } = context;
  const {
    defaultChoiceRows,
    followContext,
    applyChoiceRows,
    pruneSceneMap,
    syncHint,
    prim,
    destRef,
    readKinds,
    readKeys,
    actionRef,
    actionVersion,
    readDefinition,
    scoreLabel,
    addScoreRow,
    addChoice,
  } = fields;
  const say = globalThis.t.text;
  const unavailableText = (
    availability: Extract<ActionAvailability, { available: false }> | { available: false; reason: string },
  ) => ("code" in availability ? actionRefusalText(availability, say) : availability.reason);
  const sourceLabel = (source: Option["source"]) =>
    source === "mcp" ? "MCP" : source === "plugin" ? say("workbench.client-render.plugin") : say("workbench.client-render.system");
  const addPalette = (beh: Option, parent: HTMLElement) => {
    const row = document.createElement("div");
    row.className = "functions-palette-row";
    const body = document.createElement("span");
    const title = document.createElement("strong");
    title.textContent = optionTitle(beh);
    const meta = document.createElement("small");
    const bits = [sourceLabel(beh.source)];
    if (beh.plugin_title && beh.source !== "system") bits.push(beh.plugin_title);
    if (beh.hint) bits.push(beh.hint);
    meta.textContent = bits.join(" · ");
    body.append(title, meta);
    const effect = document.createElement("span");
    effect.className = "functions-effect";
    if (beh.effect) effect.dataset.effect = beh.effect;
    effect.textContent = !beh.effect
      ? ""
      : beh.effect === "read"
        ? say("workbench.client-render.read-only")
        : beh.effect === "exec"
          ? say("workbench.client-render.runs-program-when-executed")
          : say("workbench.client-render.changes-data-when-executed");
    const add = document.createElement("button");
    add.type = "button";
    add.className = "mw-btn mw-btn--ghost";
    add.dataset.paletteAdd = beh.option_id;
    add.textContent = say("workbench.client-render.add");
    add.disabled = beh.availability?.available === false;
    row.append(body, effect, add);
    parent.append(row);
  };
  const paintPalette = (rec: Rule) => {
    paletteEl.replaceChildren();
    if (paletteInfo) paletteInfo.hidden = prim(rec) !== "choice" || Boolean(rec.declared_by);
    if (prim(rec) !== "choice" || rec.declared_by) return;
    const dst = destKey() || rec.scene_id || "";
    const kinds = readKinds();
    const used = new Set(readKeys());
    const query = (paletteFind?.value || "").trim().toLocaleLowerCase();
    const fresh = hints(dst, kinds)
      .filter((row) => row && !used.has(row.option_id))
      .filter(
        (row) => !query || [row.title, row.hint, row.plugin_title, row.option_id].join(" ").toLocaleLowerCase().includes(query),
      );
    if (!fresh.length) {
      const hint = document.createElement("p");
      hint.className = "functions-hint";
      hint.textContent = query
        ? say("workbench.client-render.no-matching-capabilities-try-different-search")
        : !dst && !kinds.length
          ? say("workbench.client-render.choose-use-subject-see-relevant-capabilities")
          : say("workbench.client-render.no-actions-add-they-may-already-be-included");
      paletteEl.append(hint);
      return;
    }
    const head = document.createElement("strong");
    head.textContent = say("workbench.client-render.add-actions");
    paletteEl.append(head);
    if (dst === "agent.mcp") {
      const groups = new Map<string, Option[]>();
      fresh.forEach((row) => {
        const label =
          row.source === "system" ? say("workbench.client-render.system") : sourceLabel(row.source) + " · " + row.plugin_title;
        const listItems = groups.get(label) || [];
        listItems.push(row);
        groups.set(label, listItems);
      });
      groups.forEach((groupItems, label) => {
        const group = document.createElement("div");
        group.className = "functions-option-group";
        const name = document.createElement("span");
        name.textContent = label;
        group.append(name);
        groupItems.forEach((beh) => addPalette(beh, group));
        paletteEl.append(group);
      });
      return;
    }
    fresh.forEach((beh) => addPalette(beh, paletteEl));
  };
  const renderMap = (rec: Rule) => {
    mapEl.replaceChildren();
    const dst = rec.scene_id || "";
    const dest = destOf(dst, rec);
    const eventDest = dest && dest.kind === "event";
    const kind = prim(rec);
    const agentDest = dst === "agent.mcp";
    if (mapPanel) mapPanel.hidden = !(eventDest || agentDest) || kind === "score";
    if (!(eventDest || agentDest) || kind === "score") return;
    mapPanel.querySelector<HTMLElement>("[data-functions-map-title]")!.textContent = say(
      agentDest
        ? "workbench.client-render.capabilities-recommended-each-result"
        : "workbench.client-render.map-results-page-actions",
    );
    mapPanel.querySelector<HTMLElement>("[data-functions-map-hint]")!.textContent = say(
      agentDest
        ? "workbench.client-render.recommend-capability-each-result-return-judgment-alone-recommend"
        : "workbench.client-render.map-every-result-action-before-activating-page",
    );
    const pool = agentDest ? hints(dst, readKinds()) : (dest!.option_ids || []).map((id) => optionOf(id));
    const rows =
      kind === "noul"
        ? [
            { key: "true", label: say("workbench.client-render.true") },
            { key: "false", label: say("workbench.client-render.false") },
          ]
        : [...critEl.querySelectorAll<HTMLElement>("[data-choice-row]")].flatMap((row) => {
            const key = (row.querySelector<HTMLInputElement>("[data-choice-key]")?.value || "").trim();
            if (!key) return [];
            const description = (row.querySelector<HTMLInputElement>("[data-choice-description]")?.value || "").trim();
            return [{ key, label: description || key }];
          });
    rows.forEach((row) => {
      const line = document.createElement("label");
      line.className = "functions-map-row";
      const title = document.createElement("strong");
      title.textContent = row.label;
      const select = document.createElement("select");
      select.className = "mw-select";
      select.dataset.mapKey = row.key;
      const empty = document.createElement("option");
      empty.value = "";
      empty.textContent = say(
        agentDest ? "workbench.client-render.return-judgment-only" : "workbench.client-render.choose-matching-action",
      );
      select.append(empty);
      pool.forEach((beh) => {
        const option = document.createElement("option");
        option.value = agentDest ? actionRef(beh.action_ref) : beh.option_id;
        option.textContent =
          beh.title +
          (agentDest ? " · " + beh.plugin_title + " · v" + actionVersion(beh.action_ref!) : "") +
          (beh.availability?.available === false ? " · " + unavailableText(beh.availability) : "");
        option.disabled = beh.availability?.available === false;
        select.append(option);
      });
      const current = agentDest ? actionRef(rec.action_map?.[row.key]) : rec.scene_map?.[row.key] || row.key;
      if (current && ![...select.options].some((option) => option.value === current)) {
        const missing = document.createElement("option");
        missing.value = current;
        missing.textContent = say("workbench.client-render.original-action-unavailable-choose-again");
        missing.disabled = true;
        select.append(missing);
      }
      select.value = current;
      select.disabled = Boolean(rec.declared_by);
      line.append(title, select);
      mapEl.append(line);
    });
  };
  const renderCriteria = (rec: Rule) => {
    const kind = rec.primitive;
    critEl.replaceChildren();
    addCrit.hidden = kind === "noul";
    if (criteriaHead) criteriaHead.hidden = kind === "noul";
    if (critHint) critHint.hidden = kind !== "choice";
    if (kind === "noul") {
      critLabel.textContent = say("workbench.client-render.when-true");
      const wrap = document.createElement("div");
      wrap.className = "functions-noul-fields";
      wrap.innerHTML =
        '<label class="functions-field">' +
        say("workbench.client-render.when-true") +
        '<textarea class="mw-input" data-noul-true rows="2"></textarea></label>' +
        '<label class="functions-field">' +
        say("workbench.client-render.when-false") +
        '<textarea class="mw-input" data-noul-false rows="2"></textarea></label>';
      wrap.querySelector<HTMLTextAreaElement>("[data-noul-true]")!.value = rec.criteria?.true_description || "";
      wrap.querySelector<HTMLTextAreaElement>("[data-noul-false]")!.value = rec.criteria?.false_description || "";
      critEl.append(wrap);
    } else if (kind === "score") {
      critLabel.textContent = say("workbench.client-render.levels");
      const levels = Array.isArray(rec.criteria) && rec.criteria.length ? rec.criteria : ["", ""];
      levels.forEach((level) => addScoreRow(level));
    } else {
      critLabel.textContent = say("workbench.client-render.possible-results");
      const rows =
        Array.isArray(rec.criteria) && rec.criteria.length
          ? rec.criteria
          : [
              { key: "yes", description: "" },
              { key: "no", description: "" },
            ];
      rows.forEach((row) => addChoice(row.key, row.description || ""));
    }
    const fixed = Boolean(rec.declared_by);
    critEl
      .querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement>("input, textarea, button")
      .forEach((node) => {
        node.disabled = fixed;
      });
    addCrit.disabled = fixed;
    paintPalette(rec);
    renderMap(rec);
    syncHint(rec.scene_id || "", hints(rec.scene_id || "", readKinds()));
  };
  const renderRoute = (rec: Rule) => {
    const kind = prim(rec);
    const dst = rec.scene_id || "";
    const kindSet = new Set(rec.subject_kinds || []);
    const list = bench.querySelector<HTMLElement>(".functions-dest-list")!;
    list.replaceChildren();
    const destinations: Destination[] = [
      {
        destination_id: "",
        kind: "none",
        title: say("workbench.client-render.standalone"),
        when: say("workbench.client-render.write-test-rules-without-connecting-page-yet"),
      },
      ...editor.cat.destinations,
    ];
    const chosen = destOf(dst, rec);
    if (dst && chosen && !editor.cat.destinations.some((item) => item === chosen)) destinations.push(chosen);
    destinations.forEach((destination) => {
      const btnEl = document.createElement("button");
      btnEl.type = "button";
      btnEl.className = "functions-dest";
      btnEl.dataset.functionsDestination = destination.destination_id;
      btnEl.dataset.kind = destination.kind;
      if (destination.scene_version) btnEl.dataset.sceneVersion = String(destination.scene_version);
      if (destination.provider_id) btnEl.dataset.sceneProvider = destination.provider_id;
      const title = document.createElement("strong");
      title.textContent = destName(destination);
      const from = destFrom(destination);
      const source = document.createElement("small");
      source.className = "functions-dest-from";
      source.textContent = from;
      const hint = document.createElement("small");
      hint.textContent =
        destination.availability?.available === false ? unavailableText(destination.availability) : destination.when || "";
      btnEl.append(title, ...(from ? [source] : []), hint);
      list.append(btnEl);
    });
    for (const kindId of kindSet)
      if (
        ![...bench.querySelectorAll<HTMLInputElement>("[data-functions-source]")].some(
          (node) => node.dataset.functionsSource === kindId,
        )
      ) {
        const label = document.createElement("label");
        label.className = "functions-chip";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.className = "mw-check";
        input.dataset.functionsSource = kindId;
        const text = document.createElement("span");
        text.textContent = kindId + " · " + say("workbench.client-render.original-subject-type");
        label.append(input, text);
        bench.querySelector<HTMLElement>("[data-functions-subject-list]")!.append(label);
      }
    bench.querySelectorAll<HTMLButtonElement>("[data-functions-destination]").forEach((node) => {
      const id = node.dataset.functionsDestination || "";
      const ref = destRef(node);
      const on =
        id === dst &&
        (id
          ? ref.scene_version === (chosen?.scene_version || null) && ref.scene_provider_id === (chosen?.provider_id || null)
          : true);
      node.classList.toggle("is-current", on);
      node.setAttribute("aria-pressed", String(on));
      const dest = destOf(id, ref);
      const related = dest && dest.subject_kinds && dest.subject_kinds.some((item) => kindSet.has(item));
      node.classList.toggle("is-related", Boolean(related && !on));
      node.disabled =
        Boolean(rec.declared_by) || dest?.availability?.available === false || (kind === "score" && dest?.kind === "event");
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
      const dest = destOf(dst);
      node.closest<HTMLElement>(".functions-chip")?.classList.toggle("is-related", Boolean(dest?.subject_kinds?.includes(kindId)));
    });
  };
  const renderSamples = (rec: Rule) => {
    samplesEl.replaceChildren();
    (rec.samples || []).forEach((sample) => {
      const row = document.createElement("div");
      row.className = "functions-sample";
      row.dataset.sampleId = sample.id;
      const load = document.createElement("button");
      load.type = "button";
      load.className = "mw-btn mw-btn--ghost";
      load.dataset.sampleLoad = "true";
      load.textContent = sample.label || say("workbench.client-render.load");
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "mw-btn mw-btn--ghost mw-btn--icon-only";
      remove.dataset.sampleRemove = "true";
      remove.setAttribute("aria-label", say("workbench.client-render.remove-sample"));
      remove.innerHTML = '<svg aria-hidden="true"><use href="#icon-x"></use></svg>';
      row.append(load, remove);
      samplesEl.append(row);
    });
  };
  const meter = (value: number) => {
    const bar = document.createElement("div");
    bar.className = "functions-meter";
    const fill = document.createElement("i");
    fill.style.width = Math.max(0, Math.min(100, Number(value) * 100)) + "%";
    bar.append(fill);
    return bar;
  };
  const renderPreview = (rec: Rule) => {
    const peek = rec?.last_preview;
    lastPreview.replaceChildren();
    paintTrial(rec);
    if (!peek) {
      lastPreview.hidden = true;
      if (rec && !sampleText.value) sampleText.value = "";
      return;
    }
    if (!sampleText.value) sampleText.value = peek.input || "";
    lastPreview.hidden = false;
    const head = document.createElement("div");
    head.className = "functions-preview-head";
    const title = document.createElement("strong");
    const kind = peek.primitive || prim(rec);
    if (peek.outcome === "needs_review") title.textContent = say("workbench.client-render.needs-review");
    else if (kind === "choice")
      title.textContent = say("workbench.client-render.picked") + " " + outputLabel(rec, peek.choice || "");
    else if (kind === "noul")
      title.textContent = say("workbench.client-render.probability") + " " + Number(peek.noul ?? 0).toFixed(2);
    else title.textContent = say("workbench.client-render.judged") + " " + String(peek.score ?? "");
    const model = document.createElement("small");
    model.textContent = peek.model ? say("workbench.client-render.evaluated-by", { model: peek.model }) : "";
    head.append(title, model);
    lastPreview.append(head);
    const hint = document.createElement("small");
    hint.textContent = say("workbench.client-render.probability-not-accuracy");
    lastPreview.append(hint);
    if (kind === "noul") lastPreview.append(meter(peek.noul ?? 0));
    if (kind === "choice") {
      Object.entries(peek.probabilities || {}).forEach(([key, value]) => {
        const row = document.createElement("div");
        row.className = "functions-probability";
        const code = document.createElement("code");
        code.textContent = outputLabel(rec, key);
        code.title = key;
        const pct = document.createElement("small");
        pct.textContent = (Number(value) * 100).toFixed(1) + "%";
        row.append(code, meter(value), pct);
        lastPreview.append(row);
      });
    }
    if (kind === "score") {
      const legend = document.createElement("div");
      legend.className = "functions-score-legend";
      (peek.legend || []).forEach((label, index) => {
        const item = document.createElement("span");
        if (Number(peek.score) === index) item.className = "is-chosen";
        const code = document.createElement("code");
        code.textContent = String(index);
        item.append(code, document.createTextNode(" " + scoreLabel(label)));
        legend.append(item);
      });
      lastPreview.append(legend);
    }
  };
  const renderReleaseFacts = (rec: Rule) => {
    if (!releaseFactsEl) return;
    releaseFactsEl.replaceChildren();
    if (!rec) return;
    const dst = rec.scene_id || "";
    const dest = destOf(dst, rec);
    const section = document.createElement("section");
    section.className = "mw-facts";
    section.dataset.slot = "facts";
    const heading = document.createElement("h4");
    heading.className = "mw-facts__heading";
    heading.textContent = say("workbench.client-render.release-facts-heading");
    section.append(heading);
    const addRow = (tone: string, text: string, detail?: string) => {
      const row = document.createElement("div");
      row.className = "mw-fact-row" + (tone ? " mw-fact-row--" + tone : "");
      const body = document.createElement("span");
      body.className = "mw-fact-row__body";
      body.textContent = text;
      if (detail) {
        const sub = document.createElement("small");
        sub.className = "mw-fact-row__detail";
        sub.textContent = detail;
        body.append(sub);
      }
      row.append(body);
      section.append(row);
    };
    addRow("", say("workbench.client-render.release-fact-service"), say("workbench.client-render.release-fact-service-detail"));
    if (dest && dest.kind === "event") {
      addRow(
        "ok",
        say("workbench.client-render.release-fact-scope-event", { destination: dest.title }),
        say("workbench.client-render.release-fact-scope-event-detail"),
      );
    } else {
      addRow(
        "",
        say("workbench.client-render.release-fact-scope-standalone"),
        say("workbench.client-render.release-fact-scope-standalone-detail"),
      );
    }
    releaseFactsEl.append(section);
  };
  /** What the Home checks before offering a rule (isReadyToEvaluate): instructions, and a description for every option or level. */
  const saysWhatItDecides = (rec: Rule) =>
    Boolean(rec?.instructions?.trim()) &&
    (rec.primitive === "choice"
      ? rec.criteria.every((item) => item.description?.trim())
      : rec.primitive === "score"
        ? rec.criteria.every((level) => typeof level !== "string" || level.trim())
        : true);
  /** A rule is live once saved; a trial run is optional, so not having one is only mentioned here, never asked for (D-16). */
  const paintTrial = (rec: Rule) => {
    if (!trialHint) return;
    const hint = !saysWhatItDecides(rec)
      ? say("workbench.client-render.not-in-effect-yet")
      : rec?.last_preview
        ? ""
        : say("workbench.client-render.not-tried-yet");
    trialHint.hidden = !hint;
    trialHint.textContent = hint;
  };
  const ruleRequest = <T = unknown>(rec: Rule, suffix: string, method: "GET" | "POST" = "GET", body?: unknown) => {
    return write<T>(method, "/api/functions/" + encodeURIComponent(rec.id) + "/" + suffix, body);
  };
  const paintUses = async (rec: Rule) => {
    if (!usagesEl) return;
    const sequence = ++editor.usagesSeq;
    const current = () => editor.sel?.id === rec.id && sequence === editor.usagesSeq;
    // Built aside and swapped in whole, so a redraw never blanks the panel while its two reads are on the way.
    const box = document.createDocumentFragment();
    const head = document.createElement("strong");
    head.textContent = say("workbench.client-render.usage-status");
    box.append(head);
    const line = (text: string) => {
      const p = document.createElement("p");
      p.textContent = say(text);
      box.append(p);
      return p;
    };
    try {
      const [uses, locations] = await Promise.all([
        ruleRequest<{ usages: ActionSceneUsage[] }>(rec, "usages"),
        ruleRequest<{ targets: ActionSceneTarget[] }>(rec, "targets"),
      ]);
      if (!current()) return;
      const usages = uses.usages || [];
      const sameRule = (binding: ActionSceneTarget["binding"]) =>
        binding?.function?.capability_id === "functions.rule." + rec.function_key &&
        binding.function.provider_id === "system.functions";
      const targets = (locations.targets || []).filter(
        (aim) => aim.availability.available || sameRule(aim.binding) || aim.scene_id === rec.scene_id,
      );
      const title = (container: HTMLElement, row: ActionSceneTarget | ActionSceneUsage) => {
        if (row.href?.startsWith("/") && !row.href.startsWith("//")) {
          const link = document.createElement("a");
          link.href = row.href;
          link.textContent = row.title;
          container.append(link);
        } else container.append(document.createTextNode(row.title || destTitle(row.scene_id)));
      };
      const targetKey = (row: ActionSceneTarget | ActionSceneUsage) =>
        JSON.stringify([row.scene_id, row.scene_version, row.binding_id, row.project_id]);
      const shown = new Set();
      targets.forEach((aim) => {
        const own = sameRule(aim.binding);
        const active = own && aim.binding!.enabled;
        const section = document.createElement("div");
        section.className = "functions-usage-target";
        const summary = document.createElement("p");
        title(summary, aim);
        const state = say(
          own
            ? active
              ? "workbench.client-render.enabled"
              : "workbench.client-render.switched-off"
            : aim.binding?.enabled
              ? "workbench.client-render.another-rule-use"
              : "workbench.client-render.check-not-enabled-yet",
        );
        section.append(summary);
        const detail = document.createElement("p");
        const badge = document.createElement("span");
        badge.textContent = state;
        detail.append(
          destTitle({ scene_id: aim.scene_id, scene_version: aim.scene_version, scene_provider_id: aim.provider_id }),
          " · ",
          badge,
        );
        section.append(detail);
        const availability = active ? aim.configuration_availability : aim.availability;
        if (!aim.availability.available) {
          const reason = document.createElement("p");
          reason.textContent = unavailableText(aim.availability);
          section.append(reason);
        }
        const btnEl = document.createElement("button");
        btnEl.type = "button";
        btnEl.className = "mw-btn mw-btn--secondary";
        btnEl.textContent = say(
          active
            ? "workbench.client-render.deactivate"
            : aim.binding && !own
              ? "workbench.client-render.use"
              : "workbench.client-render.enable-here",
        );
        btnEl.dataset.functionsSceneBind = active ? "off" : "on";
        btnEl.dataset.functionsBindingId = aim.binding_id;
        btnEl.dataset.functionsSceneId = aim.scene_id;
        btnEl.dataset.functionsSceneVersion = String(aim.scene_version);
        btnEl.disabled = !availability.available;
        editor.configReads.set(btnEl, {
          id: rec.id,
          scene_id: aim.scene_id,
          scene_version: aim.scene_version,
          provider_id: aim.provider_id,
          binding_id: aim.binding_id,
          enabled: !active,
        });
        section.append(btnEl);
        box.append(section);
        if (own) shown.add(targetKey(aim));
      });
      usages
        .filter((row) => !shown.has(targetKey(row)))
        .forEach((row) => {
          const summary = document.createElement("p");
          title(summary, row);
          const unavailable = row.availability?.available === false;
          const state = unavailable
            ? unavailableText(row.availability)
            : row.enabled === undefined
              ? ""
              : say(row.enabled ? "workbench.client-render.enabled" : "workbench.client-render.switched-off");
          if (state) {
            const badge = document.createElement("span");
            badge.textContent = state;
            if (unavailable && !row.availability.text_key) badge.translate = false;
            summary.append(" · ", badge);
          }
          box.append(summary);
        });
      if (!targets.length && !usages.length)
        line(
          rec.scene_id === "agent.mcp"
            ? "workbench.client-render.authorized-agents-returns-judgment-recommended-capabil"
            : rec.scene_id
              ? "workbench.client-render.scope-has-no-places-configure-create-rule-matching"
              : "workbench.client-render.no-consuming-scene-bound-scope-so-can-be",
        );
      usagesEl.replaceChildren(box);
    } catch (error) {
      if (current()) {
        const status = document.createElement("p");
        molisWorkRequest.show(status, error, say("workbench.client-render.couldn-t-load-where-actually-used-please-retry"));
        usagesEl.replaceChildren(head, status);
      }
    }
  };
  const syncPanel = () => {
    if (!editor.sel) return;
    const dst = destKey();
    const kinds = readKinds();
    const hinted = hints(dst, kinds);
    if (destOf(dst)?.availability?.available === false) {
      editor.sel = { ...editor.sel, scene_id: dst || null, subject_kinds: kinds };
      paintPalette(editor.sel);
      renderMap(editor.sel);
      return;
    }
    if (prim(editor.sel) !== "choice") {
      editor.sel = { ...editor.sel, scene_id: dst || null, subject_kinds: kinds };
      syncHint(dst, hinted);
      paintPalette(editor.sel);
      renderMap(editor.sel);
      return;
    }
    const keys = readKeys();
    const dest = destOf(dst);
    const eventDest = Boolean(dest && dest.kind === "event");
    const follow = followContext(keys);
    const hasCatalogKeys = keys.some((key) => optionIds().has(key));
    let nextMap = editor.sel.scene_map || {};
    if (follow && eventDest && hinted.length >= 2) {
      applyChoiceRows(hinted.map((row) => ({ key: row.option_id, description: row.title || "" })));
      nextMap = {};
    } else if (follow && hasCatalogKeys && dst !== "agent.mcp") {
      applyChoiceRows(defaultChoiceRows());
      nextMap = {};
    } else if (!eventDest) {
      nextMap = {};
    } else {
      nextMap = pruneSceneMap(nextMap, dst);
    }
    editor.sel = {
      ...editor.sel,
      scene_id: dst || null,
      subject_kinds: kinds,
      scene_map: nextMap,
      ...readDefinition(),
    };
    syncHint(dst, hinted);
    paintPalette(editor.sel);
    renderMap(editor.sel);
  };
  let activeStep = "look";
  const stepOrder = ["look", "fn", "use"];
  const setStep = (step: string, focus = false) => {
    activeStep = step;
    bench.querySelectorAll<HTMLElement>("[data-functions-col]").forEach((node) => {
      node.hidden = node.dataset.functionsCol !== step;
    });
    bench.querySelectorAll<HTMLElement>("[data-functions-step]").forEach((node) => {
      if (node.dataset.functionsStep === step) node.setAttribute("aria-current", "step");
      else node.removeAttribute("aria-current");
    });
    const prev = bench.querySelector<HTMLElement>("[data-functions-prev]")!;
    const next = bench.querySelector<HTMLElement>("[data-functions-next]")!;
    prev.hidden = step === "look";
    next.hidden = step === "use";
    next.textContent =
      step === "look"
        ? globalThis.t.text("workbench.judgment-rules-client.next-judgment-rules")
        : globalThis.t.text("workbench.judgment-rules-client.next-try-and-use");
    bench.querySelector<HTMLElement>("[data-functions-columns]")!.scrollTop = 0;
    if (focus) bench.querySelector<HTMLElement>('[data-functions-col="' + step + '"] h2')?.focus();
    // A use stopped or moved elsewhere since the last save shows when the person comes back to the step that lists them.
    if (step === "use" && editor.sel) void paintUses(editor.sel);
  };
  bench
    .querySelectorAll<HTMLElement>("[data-functions-step]")
    .forEach((node) => node.addEventListener("click", () => setStep(node.dataset.functionsStep!, true)));
  bench
    .querySelector<HTMLElement>("[data-functions-prev]")!
    .addEventListener("click", () => setStep(stepOrder[Math.max(0, stepOrder.indexOf(activeStep) - 1)], true));
  bench
    .querySelector<HTMLElement>("[data-functions-next]")!
    .addEventListener("click", () => setStep(stepOrder[Math.min(2, stepOrder.indexOf(activeStep) + 1)], true));

  return {
    paintPalette,
    renderMap,
    renderCriteria,
    renderRoute,
    renderSamples,
    renderPreview,
    renderReleaseFacts,
    saysWhatItDecides,
    paintTrial,
    ruleRequest,
    paintUses,
    syncPanel,
    setStep,
  };
}
