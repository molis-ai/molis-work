import { escapeHtml, renderButton, renderSelect, renderSettingRow, listArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { characterRefKey, type CharacterChoiceRef } from "@molis-ai/molis-work-contracts/modules/character-refs";
import { type PagePorts, showFailure } from "./dom.js";

/** A model the Host's catalog lists (`state.models`). */
export interface ModelChoice {
  readonly provider_id: string;
  readonly model_id: string;
  readonly label: string;
  /** The person marked the model as taking a reasoning effort. */
  readonly reasoning_effort?: boolean;
  /** What the person marked: true sees pictures, false does not; absent when unmarked. */
  readonly vision?: boolean;
}

/** The round the controls read, as far as they read it. */
export interface ComposerRun {
  readonly ref: { readonly run_id: string };
  readonly frozen?: { readonly provider_id?: string; readonly model_id?: string; readonly reasoning_effort?: string; readonly thinking?: unknown };
  readonly model_switch?: { readonly now?: string; readonly now_provider_id?: string; readonly requested?: string; readonly requested_provider_id?: string };
}

export interface ComposerModelPorts extends Pick<PagePorts, "lifetime" | "translate" | "q" | "status"> {
  /** Asks the running round to take the model from its next call. */
  readonly switchModel: (run: ComposerRun, model: { readonly provider_id: string; readonly model_id: string }) => Promise<unknown>;
  /** The person changed a choice in the bar (the model or the effort): the page keeps it as the session's start. */
  readonly changed: () => void;
  /** Something the bar shows changed (the note beside it is the models' own): the composer draws its controls again. */
  readonly redraw: () => void;
}

export interface ComposerModels {
  /** Fills the model choice from the catalog; `starting` is what a session that has chosen none starts with, if anything is. */
  fill(next: readonly ModelChoice[], starting?: ModelChoice | null): void;
  /** The chosen model as `[provider_id, model_id]` in JSON, the way rounds are started with it; "" when none is. */
  value(): string;
  /** Chooses a model by that value; one the catalog no longer lists is kept, said to be unavailable, so a send can say so. */
  choose(value: string): void;
  /** The chosen model as the catalog lists it, or null. */
  current(): ModelChoice | null;
  /** The first model marked as seeing pictures, as a value `choose` takes, or "" when none is. */
  sighted(): string;
  /** The effort this round is started with, when the chosen model takes one and the person chose it. */
  effort(): { reasoning_effort?: string };
  /** The session's saved start: the effort it was started with, where the model still takes one. */
  apply(config: { readonly reasoning_effort?: string } | null | undefined): void;
  /** Busy, and the round on show: the live one may be switched, and its settings are what the note says. */
  controls(view: { readonly active: boolean; readonly sending: boolean; readonly run: ComposerRun | null | undefined }): void;
  /** The chosen model by name, as the bar's tooltip and ＋ say it: "" when none is chosen, and the unavailable one says so. */
  summary(): string;
}

/**
 * The composer's model controls. Which configured model the next round uses (the Host's own catalog, `state.models`),
 * its reasoning effort where the person marked the model as taking one, and — while a round runs — switching that round
 * to the chosen model from its next model call. They are rows of 「本轮设置」 (screen-polish §6.7: the bar's bottom row keeps
 * ＋, who it goes to, the way of working and send), opened from ＋; the bar's tooltip names the model (`summary`), and a note
 * beside the composer says what the round on show is really using.
 */
export function composerModels(ports: ComposerModelPorts): ComposerModels {
  const { q, lifetime, switchModel, status, changed, redraw, translate: readText } = ports;
  const note = q("[data-coding-model-note]"), rows = q("[data-coding-round-model] > :last-child"); // the rows of the SDK's settings section (ui.ts), which has no title or lead and nothing after its rows
  const effortKeys: Readonly<Record<string, string>> = { low: "coding.effort.low", medium: "coding.effort.medium", high: "coding.effort.high" };
  let list: readonly ModelChoice[] = [], live: ComposerRun | null = null, busy = false, switching = false, round: ComposerRun | null = null;
  let value = "", start = "", effort = "", listed = "", effortListed = "";
  const key = (item: Pick<ModelChoice, "provider_id" | "model_id">) => JSON.stringify([item.provider_id, item.model_id]);
  const inUse = (run: ComposerRun, choice: ModelChoice) => {
    const provider = run.model_switch?.now ? run.model_switch.now_provider_id : run.frozen?.provider_id;
    return choice.model_id === (run.model_switch?.now ?? run.frozen?.model_id) && (!provider || choice.provider_id === provider);
  };
  const chosen = () => list.find((item) => key(item) === value) || null;
  /** No model chosen yet (a session started before any was set up): the one a new session starts with, and none when the person has to pick. */
  const settle = () => { if (!value) value = start; };
  /** What the round on show really uses: its start model, a switch taken or asked for, its effort and thinking. */
  const noteOf = (on: ComposerRun) => [
    readText("coding.model.round", { model: on.model_switch?.now ? readText("coding.model.switched", { now: on.model_switch.now, start: on.frozen?.model_id ?? "" }) : on.frozen?.model_id || "" }),
    ...(on.frozen?.reasoning_effort ? [readText("coding.model.effort", { effort: effortKeys[on.frozen.reasoning_effort] ? readText(effortKeys[on.frozen.reasoning_effort]!) : on.frozen.reasoning_effort })] : []),
    ...(on.frozen?.thinking ? [readText("coding.model.thinking")] : []),
    ...(on.model_switch?.requested ? [readText("coding.model.requested", { model: on.model_switch.requested })] : []),
  ];
  const paint = () => {
    const parts = round ? noteOf(round) : [];
    // The round's model is said beside the composer only when it is not the one the composer shows: a switch taken or
    // asked for, or a round started with another model (screen-polish §6.3). The results panel's run details always name it.
    const using = round?.model_switch?.now || round?.frozen?.model_id;
    note.hidden = !parts.length || !(round?.model_switch?.now || round?.model_switch?.requested || (using && chosen() && !inUse(round!, chosen()!)));
    note.textContent = parts.join(" · ");
    draw(parts);
    redraw();
  };
  const option = (item: { value: string; label: string }, now: string) => `<option value="${escapeHtml(item.value)}"${item.value === now ? " selected" : ""}>${escapeHtml(item.label)}</option>`;
  /** One row of 「本轮设置」 by its mark, made from `markup` the first time it is wanted; `null` when it is not there and no markup is given. */
  const row = (mark: string, markup?: () => string): HTMLElement | null => {
    const had = rows.querySelector<HTMLElement>("[" + mark + "]");
    if (had || !markup) return had;
    const made = document.createElement("template");
    made.innerHTML = markup();
    return made.content.firstElementChild as HTMLElement;
  };
  /**
   * The rows of 「本轮设置」: the model, its effort while no round runs (a running round's is fixed; the row above says which), and
   * switching a live round. A row is made once and kept: each draw sets what changed on the same nodes (the select picker follows
   * its select's options, value and `disabled`), so the control the person is on keeps the focus through a choice. Only a row that
   * no longer applies is taken out, and focus that was in it goes to the model's choice.
   */
  const draw = (parts: readonly string[]) => {
    const options = list.map((item) => ({ value: key(item), label: item.label }));
    // A session started on a model the catalog no longer lists keeps it, said to be unavailable, until another is chosen.
    if (value && !options.some((one) => one.value === value)) options.push({ value, label: readText("coding.model.unavailable") });
    if (!value) options.unshift({ value: "", label: readText(options.length ? "coding.model.choose-first" : "coding.model.none") });
    const modelLabel = readText("coding.model.label");
    const modelRow = row("data-coding-model-row", () => renderSettingRow({ name: modelLabel, hint: "", attrs: { "data-coding-model-row": "" }, nameAttrs: { "data-coding-model-name": "" }, hintAttrs: { "data-coding-model-hint": "" },
      control: renderSelect({ attrs: { "data-coding-model": "", "aria-label": modelLabel } }) }))!;
    if (!modelRow.isConnected) rows.prepend(modelRow);
    const modelName = modelRow.querySelector("[data-coding-model-name]")!;
    if (modelName.textContent !== modelLabel) modelName.textContent = modelLabel;
    modelRow.querySelector("[data-coding-model-hint]")!.textContent = parts.length ? parts.join(" · ") : readText("coding.palette.model-hint");
    const model = modelRow.querySelector<HTMLSelectElement>("[data-coding-model]")!, offered = JSON.stringify(options);
    if (model.getAttribute("aria-label") !== modelLabel) model.setAttribute("aria-label", modelLabel);
    if (offered !== listed) {
      listed = offered;
      model.innerHTML = options.map((one) => option(one, value)).join("");
    }
    choose(model, value);
    let lost = false;
    const leave = (gone: HTMLElement | null) => {
      if (!gone) return;
      lost ||= gone.contains(document.activeElement);
      gone.remove();
    };
    if (chosen()?.reasoning_effort && !live) {
      const effortLabel = readText("coding.effort.label");
      const effortOptions = [{ value: "", label: readText("coding.effort.default") }, ...(["low", "medium", "high"] as const).map((level) => ({ value: level, label: readText(effortKeys[level]!) }))];
      const effortRow = row("data-coding-effort-row", () => renderSettingRow({ name: effortLabel, attrs: { "data-coding-effort-row": "" }, nameAttrs: { "data-coding-effort-name": "" },
        control: renderSelect({ attrs: { "data-coding-effort": "", "aria-label": effortLabel },
          optionsHtml: effortOptions.map((one) => option(one, effort)).join("") }) }))!;
      const effortOffered = JSON.stringify(effortOptions);
      if (!effortRow.isConnected) {
        modelRow.after(effortRow);
        effortListed = effortOffered;
      }
      const effortName = effortRow.querySelector("[data-coding-effort-name]")!;
      if (effortName.textContent !== effortLabel) effortName.textContent = effortLabel;
      const effortSelect = effortRow.querySelector<HTMLSelectElement>("[data-coding-effort]")!;
      if (effortSelect.getAttribute("aria-label") !== effortLabel) effortSelect.setAttribute("aria-label", effortLabel);
      if (effortOffered !== effortListed) {
        effortListed = effortOffered;
        effortSelect.innerHTML = effortOptions.map((one) => option(one, effort)).join("");
      }
      choose(effortSelect, effort);
    } else {
      effortListed = "";
      leave(row("data-coding-effort-row"));
    }
    const target = switchable();
    if (target) {
      const switchLabel = readText("coding.model.switch");
      const switchRow = row("data-coding-model-switch-row", () => renderSettingRow({ name: "", hint: "", attrs: { "data-coding-model-switch-row": "" }, nameAttrs: { "data-coding-model-switch-name": "" }, hintAttrs: { "data-coding-model-switch-hint": "" },
        control: renderButton({ label: switchLabel, variant: "secondary", size: "sm", attrs: { "data-coding-model-switch": "" } }) }))!;
      if (!switchRow.isConnected) rows.append(switchRow);
      // The row is named by the model alone: its button says 本轮改用, its hint when that takes effect.
      switchRow.querySelector("[data-coding-model-switch-name]")!.textContent = target.label;
      switchRow.querySelector("[data-coding-model-switch-hint]")!.textContent = readText("coding.model.switch-title", { model: target.label });
      const press = switchRow.querySelector<HTMLButtonElement>("[data-coding-model-switch]")!, off = busy || switching;
      if (press.textContent !== switchLabel) press.textContent = switchLabel;
      // Pressed, it goes off while the switch is asked for: the focus it held goes to the model's choice rather than nowhere.
      lost ||= off && !press.disabled && press === document.activeElement;
      press.disabled = off;
    } else leave(row("data-coding-model-switch-row"));
    // `focus` on a select the picker has taken is the picker's own control; a choice that is off just now cannot take it, so 关闭 does.
    if (lost) (model.disabled ? rows.closest("dialog")?.querySelector<HTMLElement>("[data-coding-rules-close]") : model)?.focus({ preventScroll: true });
  };
  /** Sets a select to `now` and to whether it can be changed, touching it only where it differs (each touch redraws its picker). */
  const choose = (select: HTMLSelectElement, now: string) => {
    if (select.value !== now) select.value = now;
    if (select.disabled !== busy) select.disabled = busy;
  };
  /** A running round can be sent to another model from its next call; the one it already uses or asked for is no switch. */
  const switchable = () => {
    const model = chosen();
    if (!live || !model || inUse(live, model)) return null;
    const pending = live.model_switch;
    if (pending?.requested === model.model_id && (!pending.requested_provider_id || pending.requested_provider_id === model.provider_id)) return null;
    return model;
  };
  async function switchTo() {
    const model = switchable();
    if (!model || !live || busy || switching) return;
    switching = true;
    paint();
    try {
      await switchModel(live, { provider_id: model.provider_id, model_id: model.model_id });
      status(readText("coding.model.switch-asked", { model: model.label }));
    } catch (error) {
      if (lifetime.alive) status({ error, context: readText("coding.model.switch-failed") });
    } finally {
      switching = false;
      paint();
    }
  }
  lifetime.listen(rows, "change", (event) => {
    const select = event.target;
    if (!(select instanceof HTMLSelectElement)) return;
    if (select.hasAttribute("data-coding-model")) value = select.value;
    else if (select.hasAttribute("data-coding-effort")) effort = select.value;
    else return;
    changed();
    paint();
  });
  lifetime.listen(rows, "click", (event) => { if (event.target instanceof Element && event.target.closest("[data-coding-model-switch]")) void switchTo(); });
  return {
    fill(next, starting) {
      list = next;
      start = starting ? key(starting) : "";
      settle();
      paint();
    },
    value: () => value,
    choose(next) { value = next; settle(); paint(); },
    current: () => chosen(),
    sighted: () => { const one = list.find((item) => item.vision === true); return one ? key(one) : ""; },
    effort: () => chosen()?.reasoning_effort && effort ? { reasoning_effort: effort } : {},
    apply(config) { effort = config?.reasoning_effort || ""; paint(); },
    controls({ active, sending, run }) {
      live = active ? run ?? null : null;
      round = run || null;
      busy = Boolean(sending);
      paint();
    },
    summary: () => chosen()?.label ?? (value ? readText("coding.model.unavailable") : ""),
  };
}

// Merged from browser/characters.ts
/** A role as a session keeps it (resolved at the start of each turn). */
export type CharacterRef = Readonly<CharacterChoiceRef>;

interface ImportedSkill { readonly id: string; readonly name: string; readonly compatibility: string }

/** One role the person can pick, as `GET /sessions/<id>/characters` lists it. */
interface CharacterRow {
  readonly ref: CharacterRef | null;
  readonly title: string;
  readonly plugin_title?: string;
  readonly available: boolean;
  readonly reason?: string;
  readonly note?: string;
  readonly host_tools?: readonly string[] | null;
  readonly imported_skills?: readonly ImportedSkill[];
}

type DefaultRef = CharacterRef | { readonly kind: "assistant" } | null;
interface CharactersRead {
  readonly characters: readonly CharacterRow[];
  readonly limits_verified: boolean;
  readonly defaults: { readonly personal: DefaultRef; readonly project: DefaultRef };
}

/** Why a role cannot be picked, in the person's words; Characters gives the reason as a code (none: the row says it is unavailable). */
const reasonText = (reason: string | undefined) => reason === "disabled" ? uiText.text('coding.character.reason-disabled')
  : reason === "original_disabled" ? uiText.text('coding.character.reason-original_disabled')
  : reason === "plugin_stopped" ? uiText.text('coding.character.reason-plugin_stopped')
  : reason === "plugin_duplicate" ? uiText.text('coding.character.reason-plugin_duplicate')
  : reason;

export interface CharacterPorts extends PagePorts {
  /** The Character each session's next round names, and the title it was picked under. */
  readonly selections: Map<string, CharacterRef | null>;
  readonly titles: Map<string, string>;
  readonly skillSelections: Map<string, readonly string[]>;
  /** Saves the session's choices for its next round. */
  readonly save: (id: string) => Promise<unknown>;
  /** Redraws the composer's controls after a choice changed. */
  readonly controls: () => void;
}

/** The role for the session's next round, as a stable choice; each completed round shows its own admitted content. */
export function characterChoice(ports: CharacterPorts) {
  const { lifetime, q, api, current, selections, titles, skillSelections, save, controls, status } = ports;
  const dialog = q<HTMLDialogElement>('[data-coding-character-dialog]'), list = q('[data-coding-character-list]'), error = q('[data-coding-character-error]'), submit = q<HTMLButtonElement>('[data-coding-character-save]');
  const closeButton = q<HTMLButtonElement>('[data-coding-character-close]');
  const key = (ref: DefaultRef | undefined) => !ref || ref.kind === 'assistant' ? '' : characterRefKey(ref);
  let ticket = 0, session = '', busy = false;
  let rows: CharacterRow[] = [], candidate: CharacterRef | null = null, selectedSkills: string[] = [];
  const close = () => { if (busy)
    return; ticket++; dialog.close(); };
  const open = async () => {
    if (!current() || busy)
      return;
    session = current();
    const id = session, request = ++ticket;
    candidate = structuredClone(selections.get(id) ?? null);
    selectedSkills = [...(skillSelections.get(id) || [])];
    rows = [];
    list.textContent = uiText.text('coding.character.reading');
    error.textContent = '';
    submit.disabled = true;
    dialog.showModal();
    try {
      const data = await api<CharactersRead>('/sessions/' + encodeURIComponent(id) + '/characters');
      if (request !== ticket || current() !== id || !dialog.open)
        return;
      // Where each role stands for a new session: the project's default, else the person's (the same words as the Assistant's picker).
      const tag = (ref: CharacterRef) => key(ref) === key(data.defaults.project) ? ' · ' + uiText.text('coding.character.project-default')
        : !data.defaults.project && key(ref) === key(data.defaults.personal) ? ' · ' + uiText.text('coding.character.my-default') : '';
      rows = data.characters.map(item => ({ ...item, title: item.title + (item.ref ? tag(item.ref) : ''),
        available: item.available && data.limits_verified, reason: data.limits_verified ? reasonText(item.reason) : uiText.text('coding.character.runtime') }));
      if (candidate && !rows.some(item => key(item.ref) === key(candidate)))
        rows.unshift({ ref: candidate, title: titles.get(id) || uiText.text('coding.character.gone-title'), available: false, reason: uiText.text('coding.character.gone') });
      list.replaceChildren();
      const options: CharacterRow[] = [{ ref: null, title: uiText.text('coding.character.no-character'), available: true, note: uiText.text('coding.character.no-character-note') }, ...rows];
      for (const [index, item] of options.entries()) {
        const row = document.createElement('section'), label = document.createElement('label'), radio = document.createElement('input'), name = document.createElement('span');
        // Whether this row is the one chosen when the list is drawn; a later change redraws the skills from the radios.
        const mine = key(candidate) === key(item.ref);
        row.className = 'coding-material';
        label.className = 'mw-check-row';
        radio.className = 'mw-radio';
        radio.type = 'radio';
        radio.name = 'coding-character-choice';
        radio.value = String(index);
        radio.checked = mine;
        radio.disabled = !item.available;
        name.textContent = item.title;
        label.append(radio, name);
        row.append(label);
        lifetime.listen(radio, 'change', () => { if (busy)
          return; candidate = structuredClone(item.ref); selectedSkills = []; list.querySelectorAll<HTMLInputElement>('[data-character-skill]').forEach(input => { input.checked = false; input.disabled = input.dataset.owner !== key(candidate) || input.dataset.compatible !== 'true'; }); submit.disabled = false; error.textContent = ''; });
        // The row's lines under its name: why it cannot be picked, what choosing no role means, and the role's tools.
        const say = (text: string) => { const line = document.createElement('p'); line.textContent = text; row.append(line); };
        if (item.plugin_title)
          say(uiText.text('coding.character.from-plugin', { plugin: item.plugin_title }));
        if (!item.available)
          say(item.reason || uiText.text('coding.character.unavailable'));
        if (!item.ref && item.note)
          say(item.note);
        // A plugin's role always takes the round's own tools, so only the person's roles say which they use.
        if (item.ref && item.ref.kind !== 'plugin') {
          const hostTools = item.host_tools ?? null;
          say(uiText.text('coding.character.tools', { tools: hostTools === null ? uiText.text('coding.character.tools-inherit') : hostTools.length ? listArg(hostTools) : uiText.text('coding.character.tools-none') }));
        }
        if (item.imported_skills?.length) {
          const skills = document.createElement('details'), summary = document.createElement('summary');
          summary.textContent = uiText.text('coding.character.skills');
          skills.append(summary);
          for (const skill of item.imported_skills) {
            const label = document.createElement('label'), check = document.createElement('input'), title = document.createElement('span'), portable = skill.compatibility === 'portable';
            label.className = 'mw-check-row';
            check.type = 'checkbox';
            check.className = 'mw-check';
            check.dataset.characterSkill = skill.id;
            check.dataset.owner = key(item.ref);
            check.dataset.compatible = String(portable);
            check.disabled = !mine || !portable;
            check.checked = mine && selectedSkills.includes(skill.id);
            title.textContent = skill.name + (portable ? '' : uiText.text('coding.character.native'));
            label.append(check, title);
            skills.append(label);
            check.onchange = () => { selectedSkills = check.checked ? [...selectedSkills, skill.id] : selectedSkills.filter(id => id !== skill.id); };
          }
          row.append(skills);
        }
        list.append(row);
      }
      if (!rows.length) {
        const note = document.createElement('p');
        note.textContent = uiText.text('coding.character.none');
        list.append(note);
      }
      submit.disabled = Boolean(candidate && !rows.some(item => key(item.ref) === key(candidate) && item.available));
    }
    catch (failure) {
      if (request === ticket && current() === id)
        showFailure(error, failure);
    }
  };
  lifetime.listen(closeButton, 'click', close);
  lifetime.listen(dialog, 'cancel', event => { event.preventDefault(); close(); });
  lifetime.listen(q('[data-coding-character-form]'), 'submit', async (event) => {
    event.preventDefault();
    if (busy || submit.disabled)
      return;
    if (current() !== session) {
      error.textContent = uiText.text('coding.character.session-changed');
      return;
    }
    const id = session, selected = rows.find(item => key(item.ref) === key(candidate));
    if (candidate && !selected?.available)
      return;
    const previousSelection = selections.get(id), previousSkills = skillSelections.get(id), previousTitle = titles.get(id);
    const nextSelection = structuredClone(candidate), nextSkills = candidate ? [...selectedSkills] : [], nextTitle = selected?.title || '';
    selections.set(id, nextSelection);
    skillSelections.set(id, nextSkills);
    titles.set(id, nextTitle);
    controls();
    busy = true;
    submit.disabled = true;
    closeButton.disabled = true;
    const enabled = [...list.querySelectorAll<HTMLInputElement>('input:not(:disabled)')];
    enabled.forEach(radio => radio.disabled = true);
    try {
      await save(id);
      dialog.close();
      ticket++;
      status(uiText.text('coding.character.saved'));
    }
    catch (failure) {
      if (selections.get(id) === nextSelection) {
        if (previousSelection === undefined) selections.delete(id);
        else selections.set(id, previousSelection);
        if (previousSkills === undefined) skillSelections.delete(id);
        else skillSelections.set(id, previousSkills);
        if (previousTitle === undefined) titles.delete(id);
        else titles.set(id, previousTitle);
        if (current() === id) controls();
      }
      showFailure(error, failure, uiText.text('coding.choice.save-failed'), { retry_save: () => submit.click() });
    }
    finally {
      busy = false;
      submit.disabled = false;
      closeButton.disabled = false;
      enabled.forEach(radio => radio.disabled = false);
    }
  });
  /** Opens the choice for the session on show (the composer's ＋ and `/character`). */
  return { open: () => void open() };
}
