import { renderInteractionOperation, t as uiText, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { InteractionOperationView, UiPageInteraction } from "@molis-ai/molis-work-contracts/platform/ui";
import { showFailure, type PagePorts, sessionTitle, el, keyLabel, matches } from "./dom.js";
import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";

/** An action a round is offered, named by reference only: the Host rechecks authority and Character scope before dispatch. */
export interface ActionRef { readonly capability_id: string; readonly provider_id: string }

interface ActionView {
  readonly capability_id: string;
  readonly provider: { readonly provider_id: string; readonly title: string };
  readonly operation: string;
  readonly action: { readonly title: string; readonly description: string; readonly audiences: readonly string[] };
  readonly availability: { readonly available: boolean; readonly reason?: string };
}

interface ActionRow { readonly ref: ActionRef; readonly title: string; readonly source: string; readonly available: boolean; readonly reason: string }

/** A card a run suggests, with localized fields and actions. */
export interface RunCard { readonly card_id: string; readonly revision: number; readonly view: InteractionOperationView }

/** A run's cards, as the page draws them under its block. */
export interface CardRun { readonly cards?: readonly RunCard[] }

/** What the page keeps on a card it drew: the interaction bound to it and what it showed (FLOW-03). */
export interface CardNode extends HTMLElement { ix?: UiPageInteraction; ixBase?: string }

export interface ActionPorts extends PagePorts {
  /** The actions each session's next run is given. */
  readonly selections: Map<string, readonly ActionRef[]>;
  readonly save: (id: string) => Promise<unknown>;
  readonly controls: () => void;
  readonly interaction: (node: HTMLElement, options: { onAction: (action: string) => Promise<void> }) => UiPageInteraction;
  readonly make: <Tag extends keyof HTMLElementTagNameMap>(tag: Tag) => HTMLElementTagNameMap[Tag];
  readonly sessionPath: (id: string, runId?: string) => string;
  readonly readCurrent: () => Promise<unknown>;
  /** The way of working the next round is set to: only running offers actions that change things. */
  readonly intent: () => string;
}

/**
 * The round's actions in the page: which the next run is given (references only; the Host rechecks authority and Character
 * scope before dispatch), and what a run suggests, as the operation cards the page draws (specs/ai-interaction-experience
 * D25), returned as `renderCards`. The page binds a card's buttons and sends what it holds; a step beside the composer
 * presses a card's run only while it holds no edits the person has not sent (FLOW-03), so `ixBase` keeps what it showed.
 */
export function actionsClient(ports: ActionPorts) {
  const { lifetime, q, api, current, selections, save, controls, status } = ports;
  const dialog = q<HTMLDialogElement>('[data-coding-actions-dialog]'), list = q('[data-coding-actions-list]'), error = q('[data-coding-actions-error]'), submit = q<HTMLButtonElement>('[data-coding-actions-save]');
  const key = (ref: ActionRef) => JSON.stringify([ref.capability_id, ref.provider_id]);
  let session = '', ticket = 0, busy = false;
  let chosen: ActionRef[] = [];
  const close = () => { if (busy)
    return; ticket++; dialog.close(); };
  const open = async () => {
    if (!current() || busy)
      return;
    const id = current(), request = ++ticket;
    session = id;
    chosen = structuredClone(selections.get(id) || []) as ActionRef[];
    list.textContent = uiText.text('coding.actions.reading');
    error.textContent = '';
    submit.disabled = true;
    dialog.showModal();
    try {
      await save(id);
      const data = await api<{ actions: ActionView[] }>('/sessions/' + encodeURIComponent(id) + '/actions');
      if (request !== ticket || current() !== id || !dialog.open)
        return;
      const canWrite = ports.intent() === 'execute';
      const rows: ActionRow[] = data.actions.filter(view => view.action.audiences.includes('agent')).map(view => ({ ref: { capability_id: view.capability_id, provider_id: view.provider.provider_id },
        title: view.action.title, source: view.provider.title,
        available: view.availability.available && (canWrite || view.operation === 'query'),
        reason: !view.availability.available ? view.availability.reason ?? '' : !canWrite && view.operation !== 'query' ? uiText.text('coding.actions.query-only') : view.action.description }));
      for (const ref of chosen)
        if (!rows.some(row => key(row.ref) === key(ref)))
          rows.push({ ref, title: ref.capability_id, source: ref.provider_id, available: false, reason: uiText.text('coding.actions.gone') });
      list.replaceChildren();
      for (const row of rows) {
        const label = document.createElement('label'), check = document.createElement('input'), copy = document.createElement('span'), title = document.createElement('strong'), description = document.createElement('span');
        label.className = 'mw-check-row coding-material';
        check.type = 'checkbox';
        check.className = 'mw-check';
        check.checked = chosen.some(ref => key(ref) === key(row.ref));
        check.disabled = !row.available && !check.checked;
        title.textContent = row.title;
        description.textContent = row.source + ' · ' + row.reason;
        copy.append(title, document.createElement('br'), description);
        check.onchange = () => { chosen = chosen.filter(ref => key(ref) !== key(row.ref)); if (check.checked)
          chosen.push(row.ref); };
        label.append(check, copy);
        list.append(label);
      }
      if (!rows.length)
        list.textContent = uiText.text('coding.actions.none');
      submit.disabled = false;
    }
    catch (failure) {
      if (request === ticket && current() === id)
        showFailure(error, failure, uiText.text('coding.actions.read-failed'));
    }
  };
  q('[data-coding-actions-close]').onclick = close;
  lifetime.listen(q('[data-coding-actions-settings]'), 'click', event => {
    if (busy) event.preventDefault();
    else close();
  });
  lifetime.listen(dialog, 'cancel', event => { event.preventDefault(); close(); });
  q('[data-coding-actions-form]').onsubmit = async (event) => {
    event.preventDefault();
    if (busy || submit.disabled)
      return;
    if (current() !== session) {
      error.textContent = uiText.text('coding.actions.session-changed');
      return;
    }
    const id = session, previous = selections.get(id), next = structuredClone(chosen);
    selections.set(id, next);
    controls();
    busy = true;
    submit.disabled = true;
    const enabled = [...list.querySelectorAll<HTMLInputElement>('input:not(:disabled)')];
    enabled.forEach(input => input.disabled = true);
    try {
      await save(id);
      dialog.close();
      ticket++;
      status(uiText.text('coding.actions.saved'));
    }
    catch (failure) {
      if (selections.get(id) === next) {
        if (previous === undefined) selections.delete(id);
        else selections.set(id, previous);
        if (current() === id) controls();
      }
      showFailure(error, failure, uiText.text('coding.choice.save-failed'), { retry_save: () => submit.click() });
    }
    finally {
      busy = false;
      submit.disabled = false;
      enabled.forEach(input => input.disabled = false);
    }
  };
  /** `open` opens the choice for the session on show (the composer's ＋ and `/actions`). */
  return { renderCards: cardRenderer(ports), open: () => void open() };
}

/** Draws the operation cards of one run in its block: a card whose html is unchanged stays (and keeps its edits), the others are made again and bound. */
function cardRenderer(ports: ActionPorts) {
  const { lifetime, api, current, make, sessionPath, readCurrent, interaction } = ports;
  return (block: Element, run: CardRun) => {
    let box = block.querySelector<HTMLElement>(':scope > [data-coding-cards]');
    if (!run.cards?.length) {
      if (box) {
        for (const node of Array.from(box.children) as CardNode[]) node.ix?.destroy();
        box.remove();
      }
      return null;
    }
    if (!box) {
      box = make('div');
      box.className = 'coding-cards';
      box.dataset.codingCards = '';
    }
    for (const card of run.cards) {
      const html = renderInteractionOperation(card.view);
      let node = box.querySelector<CardNode>('[data-card="' + CSS.escape(card.card_id) + '"]');
      if (node?.dataset.html === html) {
        box.append(node);
        continue;
      }
      node?.ix?.destroy();
      node?.remove();
      const template = make('template');
      template.innerHTML = html;
      const first = template.content.firstElementChild;
      if (!(first instanceof HTMLElement))
        continue;
      node = first as CardNode;
      node.dataset.card = card.card_id;
      node.dataset.html = html;
      box.append(node);
      const id = current(), held = node, buttons = (on: boolean) => held.querySelectorAll('button').forEach(button => { button.disabled = !on; });
      const client = held.ix = interaction(held, { onAction: async (action) => {
          if (held.dataset.busy || !['run', 'dismiss'].includes(action))
            return;
          held.dataset.busy = '1';
          buttons(false);
          held.querySelector('[data-coding-card-error]')?.remove();
          try {
            await api(sessionPath(id) + '/cards/' + encodeURIComponent(card.card_id) + '/' + action, 'POST', { revision: card.revision, values: client.read(), time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
          }
          catch (error) {
            if (!lifetime.alive)
              return;
            const note = make('p');
            note.setAttribute('role', 'alert');
            note.dataset.codingCardError = '';
            showFailure(note, error);
            held.append(note);
            buttons(true);
          }
          finally {
            delete held.dataset.busy;
            if (current() === id)
              void readCurrent();
          }
        } });
      held.ixBase = JSON.stringify(client.read());
    }
    for (const node of Array.from(box.children) as CardNode[])
      if (!run.cards.some(card => card.card_id === node.dataset.card)) {
        node.ix?.destroy();
        node.remove();
      }
    return box;
  };
}

// Merged from browser/palette.ts
/** A command the composer's `/` (and ＋, for one that adds to the next round), the palette and the shortcuts offer. */
export interface Command {
  readonly slash: string;
  readonly label: string;
  readonly hint?: string;
  readonly keywords?: readonly string[];
  /** The shortcut, written `Mod+Alt+N`. */
  readonly keys?: string;
  readonly enabled?: boolean;
  /** It sets what the next round is given (materials, a method, a Character…): offered in the composer's ＋ too, with this glyph. */
  readonly adds?: PluginIconName;
  /** The `/` menu group it is listed under (a prompt command's: this project's, or the person's own); none: built-in. */
  readonly group?: string;
  /** Where it is from, said in the palette's first column in place of 「命令」 (a prompt command's 项目, 我的). */
  readonly source?: string;
  /** A short warning beside it in the `/` menu (「读不了」); its hint says why. */
  readonly warning?: string;
  readonly run: () => unknown;
}

/** A session the palette lists. */
export interface SessionLine { readonly session_id: string; readonly title: string; readonly state_label?: string }

export interface PalettePorts extends Pick<PagePorts, "lifetime" | "translate" | "q" | "current"> {
  readonly commands: () => readonly Command[];
  readonly sessions: () => readonly SessionLine[];
  readonly openSession: (id: string, title: string) => unknown;
}

/** One line of the palette: a command or a session. */
interface Entry {
  readonly kind: string;
  readonly label: string;
  readonly detail: string;
  readonly keys?: string;
  readonly run: () => unknown;
  readonly words: readonly string[];
}

interface Palette {
  readonly ports: PalettePorts;
  readonly run: (entry: { readonly run: () => unknown }) => Promise<void>;
  readonly dialog: HTMLDialogElement;
  readonly field: HTMLInputElement;
  readonly list: HTMLElement;
  entries: Entry[];
  selected: number;
  returnFocus: Element | null;
}

const LIMIT = 60;

function entriesOf(palette: Palette): Entry[] {
  const { ports } = palette;
  const commands = ports.commands().filter(command => command.enabled !== false).map((command): Entry => ({ kind: command.source ?? uiText.text("coding.slash.label"), label: command.label, detail: "/" + command.slash, keys: command.keys, run: command.run, words: [command.slash, ...(command.keywords || [])] }));
  const sessions = ports.sessions().filter(session => session.session_id !== ports.current()).map((session): Entry => ({ kind: uiText.text("coding.palette.session"), label: sessionTitle(session), detail: session.state_label || "", run: () => ports.openSession(session.session_id, sessionTitle(session)), words: [] }));
  return [...commands, ...sessions];
}

function entryRow(palette: Palette, entry: Entry, index: number) {
  const item = el("li", "", "coding-palette-item");
  item.id = "coding-palette-" + index;
  item.setAttribute("role", "option");
  item.setAttribute("aria-selected", String(index === palette.selected));
  item.append(el("span", entry.kind, "coding-palette-kind"), el("span", entry.label, "coding-palette-label"), el("span", entry.detail, "coding-palette-detail"));
  if (entry.keys) item.append(el("kbd", keyLabel(entry.keys), "mw-kbd"));
  palette.ports.lifetime.listen(item, "mousedown", event => {
    event.preventDefault();
    choose(palette, index);
  });
  return item;
}

function draw(palette: Palette) {
  const { field, list } = palette;
  palette.entries = entriesOf(palette).filter(entry => matches(field.value, entry.label, entry.detail, ...entry.words)).slice(0, LIMIT);
  palette.selected = Math.min(palette.selected, Math.max(palette.entries.length - 1, 0));
  list.replaceChildren();
  if (!palette.entries.length) list.append(el("li", uiText.text("coding.palette.none"), "coding-palette-empty"));
  palette.entries.forEach((entry, index) => list.append(entryRow(palette, entry, index)));
  field.setAttribute("aria-activedescendant", palette.entries.length ? "coding-palette-" + palette.selected : "");
  list.children[palette.selected]?.scrollIntoView({ block: "nearest" });
}

function choose(palette: Palette, index: number) {
  const entry = palette.entries[index];
  if (!entry) return;
  palette.dialog.close();
  void palette.run(entry);
}

export interface PaletteControl { readonly open: () => void; readonly close: () => void; readonly isOpen: () => boolean }

/** The palette: every command and every session, one list, opened with Mod+Shift+P. */
export function commandPalette(ports: PalettePorts, run: Palette["run"]): PaletteControl {
  const { lifetime, q } = ports;
  const palette: Palette = { ports, run, dialog: q<HTMLDialogElement>("[data-coding-palette]"), field: q<HTMLInputElement>("[data-coding-palette-input]"), list: q("[data-coding-palette-list]"), entries: [], selected: 0, returnFocus: null };
  const { dialog, field } = palette;
  const open = () => {
    if (dialog.open) return;
    palette.returnFocus = document.activeElement;
    field.value = "";
    palette.selected = 0;
    draw(palette);
    dialog.showModal();
    field.focus();
  };
  const close = () => {
    if (!dialog.open) return;
    dialog.close();
    if (palette.returnFocus instanceof HTMLElement && palette.returnFocus.isConnected) palette.returnFocus.focus({ preventScroll: true });
  };
  lifetime.listen(field, "input", () => {
    palette.selected = 0;
    draw(palette);
  });
  const ime = createImeGuard();
  ime.bind(field, lifetime.signal);
  lifetime.listen(field, "keydown", event => {
    if (!(event instanceof KeyboardEvent) || ime.isActive(event)) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (palette.entries.length) {
        palette.selected = (palette.selected + (event.key === "ArrowDown" ? 1 : palette.entries.length - 1)) % palette.entries.length;
        draw(palette);
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(palette, palette.selected);
    }
  });
  lifetime.listen(dialog, "cancel", event => {
    event.preventDefault();
    close();
  });
  lifetime.listen(dialog, "click", event => {
    if (event.target === dialog) close();
  });
  return { open, close, isOpen: () => dialog.open };
}
