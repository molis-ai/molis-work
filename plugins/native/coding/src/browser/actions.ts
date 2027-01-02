import { renderInteractionOperation, t as uiText, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { InteractionOperationView, UiPageInteraction } from "@molis-ai/molis-work-contracts/platform/ui";
import { showFailure, type PagePorts, sessionTitle, el, keyLabel, matches } from "./dom.js";
import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";

/** A card a run suggests, with localized fields and actions. */
export interface RunCard { readonly card_id: string; readonly revision: number; readonly view: InteractionOperationView }

/** A run's cards, as the page draws them under its block. */
export interface CardRun { readonly cards?: readonly RunCard[] }

/** What the page keeps on a card it drew: the interaction bound to it and what it showed (FLOW-03). */
export interface CardNode extends HTMLElement {
  ix?: UiPageInteraction;
  ixBase?: string;
  readRevision?: (revision: number) => void;
}

export interface CardPorts extends PagePorts {
  readonly interaction: (node: HTMLElement, options: { onAction: (action: string) => Promise<void> }) => UiPageInteraction;
  readonly make: <Tag extends keyof HTMLElementTagNameMap>(tag: Tag) => HTMLElementTagNameMap[Tag];
  readonly sessionPath: (id: string, runId?: string) => string;
  readonly readCurrent: () => Promise<unknown>;
}

/**
 * What a run suggests, as the operation cards the page draws (specs/ai-interaction-experience D25). The page binds a card's buttons and
 * sends what it holds; a step beside the composer presses a card's run only while it holds no edits the person has not sent (FLOW-03), so
 * `ixBase` keeps what it showed.
 */
/** Draws the operation cards of one run in its block: a card whose html is unchanged stays (and keeps its edits), the others are made again and bound. */
export function cardRenderer(ports: CardPorts) {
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
        node.readRevision?.(card.revision);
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
      const id = current(), held = node;
      let revision = card.revision;
      let paused: HTMLButtonElement[] | undefined;
      const release = () => {
        paused?.forEach(button => { button.disabled = false; });
        paused = undefined;
      };
      // Repeated failures can look identical. Keep edits in the node and wait for both the reply and a newer reading.
      held.readRevision = next => {
        if (next <= revision) return;
        revision = next;
        if (!held.dataset.busy) release();
      };
      const client = held.ix = interaction(held, { onAction: async (action) => {
          if (held.dataset.busy || paused || !['run', 'dismiss'].includes(action))
            return;
          const submitted = revision;
          held.dataset.busy = '1';
          paused = Array.from(held.querySelectorAll('button')).filter(button => !button.disabled);
          paused.forEach(button => { button.disabled = true; });
          held.querySelector('[data-coding-card-error]')?.remove();
          try {
            await api(sessionPath(id) + '/cards/' + encodeURIComponent(card.card_id) + '/' + action, 'POST', { revision: submitted, values: client.read(), time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
          }
          catch (error) {
            if (!lifetime.alive)
              return;
            const note = make('p');
            note.setAttribute('role', 'alert');
            note.dataset.codingCardError = '';
            showFailure(note, error);
            held.append(note);
            release();
          }
          finally {
            delete held.dataset.busy;
            if (revision > submitted) release();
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
