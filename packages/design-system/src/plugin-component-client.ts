/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { contractTextOwner, createTextReader, ownedTextRef, t, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginSurfaceWord } from './plugin-surface-text.js';
import type { TextArgs, UiLocalePack, UiPageView } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SandboxPluginContract, SandboxVisibleText } from '@molis-ai/molis-work-contracts/platform/plugin-sandbox';
import type { PluginComponentNode } from './plugin-components.js';
import type { PluginPresentation } from './plugin-presentation.js';
import { createPluginPresentationClient as present } from './plugin-presentation-client.js';
import type { Ctl, Det, Kit, Out, Part, Prt, Qry, Rec, Rel, State, Sub } from './plugin-component-types.js';
import { pcKit } from './plugin-component-kit.js';
import { pcRecords, pcRelations } from './plugin-component-records.js';
import { pcControls, pcDetail } from './plugin-component-controls.js';
import { pcOutput, pcQuery } from './plugin-component-output.js';
import { pcPart, pcSubmit } from './plugin-component-part.js';
import { pcHelp } from './plugin-component-help.js';
export interface PluginComponentView { contract: SandboxPluginContract; nodes: PluginComponentNode[]; connected: string[]; presentation?: PluginPresentation; authoringWords?: readonly UiLocalePack[]; deriveFieldWords?: boolean }
export interface PluginComponentClientOptions { root: HTMLElement; call(nodeId: string, binding: 'read' | 'submit', payload: unknown): Promise<unknown>; inspect?(nodeId: string): void;
  connectionNeed?: import("@molis-ai/molis-work-contracts/platform/ui").UiPluginClientHost<HTMLElement>["connectionNeed"];
  mountSurfaceSlot?: UiPageView<HTMLElement>['surfaceSlot'];
  /** The inspect button's label (the studio passes it translated). */
  inspectLabel?: string;
  /** Observe only accepted query results, with the same request/selection ordering as the rendered view. */
  onRead?(nodeId: string, result: { value: unknown } | { error: string }): void;
}

/**
 * Host-owned browser renderer: model data is always text; generated code never runs in this page. Every part is drawn
 * with the UI catalog's own components (`mw-*`, `/__ui/catalog`), so a generated plugin looks and themes like the rest
 * of the product. The part's kind is the catalog component it was given.
 */
export function createPluginComponentClient(options: PluginComponentClientOptions) {
  let authored: ReturnType<typeof createTextReader> | undefined;
  const word = (ref?: SandboxVisibleText, args?: TextArgs): string => {
    if (!ref) return '';
    const owner = contractTextOwner(state.view!.contract);
    return authored && typeof ref !== 'string' ? authored.text(ownedTextRef(ref, owner), args ? { extra: textArgs(args) } : undefined) : pluginSurfaceWord(owner, ref, args);
  };
  const selectAuthoringWords = (view?: PluginComponentView) => {
    const fallback = view?.contract.ui?.locales.default, packs = view?.authoringWords;
    const shown = document.documentElement.dataset.uiLanguageTag;
    authored = fallback && packs ? createTextReader({
      locale: packs.some(pack => pack.locale === shown) ? shown! : fallback,
      packs: [...packs.filter(pack => pack.locale === fallback), ...packs.filter(pack => pack.locale !== fallback)],
    }) : undefined;
  };
  const update = (view: PluginComponentView) => {
    selectAuthoringWords(view);
    const updated = life.update(view);
    if (authored) kit.refreshWords(root);
    return updated;
  };
  const kit = pcKit(word), { make } = kit;
  const root = options.root; root.classList.add('pc-view');
  const tabs = make('nav', undefined, 'mw-tabs pc-tabs'), tabList = make('div', undefined, 'mw-tabs__list'); tabs.dataset.slot = 'tabs'; tabList.setAttribute('role', 'tablist'); tabList.setAttribute('aria-label', t.text("common.generated.pages")); tabs.append(tabList); root.append(tabs);
  const state: State = { options, root, composition: present(), tabs, tabList, view: undefined, currentPage: '', selection: {}, disposed: false, epoch: 0, fresh: false,
    selectionVersions: new Map(), parts: new Map(), pages: new Map(), regions: new Map(), details: new Map(), refresh: async () => [] };
  // Each layer is a function of the state plus what the layers before it added.
  const c1 = Object.assign(state, kit, { word }), c2 = Object.assign(c1, pcRelations(c1)), c3 = Object.assign(c2, pcRecords(c2), pcDetail(c2), pcControls(c2));
  const c4 = Object.assign(c3, pcOutput(c3)), c5 = Object.assign(c4, pcQuery(c4)), c6 = Object.assign(c5, pcSubmit(c5)), c7 = Object.assign(c6, pcPart(c6));
  const help = pcHelp(c7);
  const life = pcLifecycle(c7, help);
  const localeChanged = () => {
    selectAuthoringWords(state.view);
    kit.refreshWords(root);
    help.syncHelp();
  };
  document.addEventListener("molis-work:language-changed", localeChanged);
  const openInput = (id: string): boolean => {
    const part = state.parts.get(id);
    if (state.disposed || !part?.form || !part.node.submit || !c7.ready(part.node.submit.operationId)) return false;
    c7.selectPage(part.node.pageId);
    help.placeHelp(part.node.pageId);
    if (part.opener) { part.opener.click(); return true; }
    part.root.scrollIntoView({ block: "nearest" });
    part.form.querySelector<HTMLElement>("input:not([type=hidden]),textarea,select")?.focus();
    return true;
  };
  const openRecord = async (id: string): Promise<boolean> => {
    if (state.disposed) return false;
    const locate = () => {
      let match: { part: Part; row: HTMLElement; value: unknown } | undefined;
      for (const part of state.parts.values()) {
        const field = part.node.props.idField;
        if (!field || !c7.ready(part.node.read?.operationId)) continue;
        const records = part.rows?.filter(row => c7.text(c7.at(row, field)) === id) ?? [];
        if (records.length > 1) return undefined;
        if (!records.length) continue;
        const rows = [...part.output.querySelectorAll<HTMLElement>("[data-record-id]")].filter(row => row.dataset.recordId === id);
        if (rows.length > 1 || rows.length && match) return undefined;
        if (rows[0]) match = { part, row: rows[0], value: records[0] };
      }
      return match;
    };
    const match = locate();
    if (!match) return false;
    const { part, value } = match, generation = c7.epoch;
    c7.selectPage(part.node.pageId);
    help.placeHelp(part.node.pageId);
    c7.select(part.node.id, value);
    const selected = c7.selectionVersions.get(part.node.id);
    if (c7.reading(part.node) || c7.selectable(part.node.id)) await c7.refresh();
    if (!c7.live(part, generation) || c7.currentPage !== part.node.pageId || c7.selectionVersions.get(part.node.id) !== selected) return false;
    const actual = locate();
    if (actual?.part !== part || !c7.selection[part.node.id]) return false;
    const row = actual.row;
    part.output.querySelectorAll("[aria-current]").forEach(node => node.removeAttribute("aria-current"));
    row.setAttribute("aria-current", "true");
    if (row instanceof HTMLDetailsElement) row.open = true;
    row.tabIndex = -1; row.focus({ preventScroll: true }); row.scrollIntoView({ block: "center" });
    return true;
  };
  return { update, refresh: c7.refresh, openInput, openRecord, destroy() {
    document.removeEventListener("molis-work:language-changed", localeChanged); life.destroy();
  } };
}
function pcLifecycle(c: State & Kit & Rel & Rec & Det & Ctl & Out & Qry & Sub & Prt, help: ReturnType<typeof pcHelp>) {
  const { root, tabs, tabList, composition, selectionVersions, parts, pages, regions, details, make, words, word, bindWord, headingOf, detailEnabled, ready, rowHost, rowLabel, signature, selectPage, showDetail, syncChoices, query, refresh, createPart } = c;
  async function update(next: PluginComponentView) {
    if (c.disposed) return;
    const refreshNeeded = !c.view || JSON.stringify([c.view.contract.revision, c.view.nodes, c.view.connected]) !== JSON.stringify([next.contract.revision, next.nodes, next.connected]);
    const focused = root.contains(document.activeElement) ? document.activeElement as HTMLInputElement : null;
    const caret = focused && typeof focused.selectionStart === 'number' ? [focused.selectionStart, focused.selectionEnd] : undefined;
    if (c.view?.contract.revision !== next.contract.revision) {
      for (const part of parts.values()) part.connection?.abort();
      c.epoch++;
      c.selection = {};
      selectionVersions.clear();
    }
    c.view = next;
    const pageIds = new Set<string>(), regionIds = new Set<string>(), partIds = new Set<string>(); tabList.replaceChildren();
    // A single page needs no page switcher.
    tabs.hidden = next.contract.pages.length < 2;
    for (const page of next.contract.pages) {
      pageIds.add(page.id); let element = pages.get(page.id);
      if (!element) { element = make('div', undefined, 'pc-page'); element.dataset.page = page.id; pages.set(page.id, element); root.append(element); }
      const tab = words('button', () => word(page.title), 'mw-tabs__tab');
      tab.type = 'button';
      tab.dataset.page = page.id;
      tab.setAttribute('role', 'tab');
      tab.addEventListener('click', () => {
        selectPage(page.id);
        help.placeHelp(page.id);
        void refresh();
      });
      tabList.append(tab);
      for (const region of page.regions) {
        const key = page.id + '/' + region.id; regionIds.add(key); let section = regions.get(key);
        if (!section) { section = make('section', undefined, 'pc-region'); regions.set(key, section); element.append(section); }
        bindWord(section, 'aria-label', () => word(region.title));
        let previousPart: HTMLElement | undefined;
        for (const node of next.nodes.filter(item => item.pageId === page.id && item.regionId === region.id)) {
          partIds.add(node.id); let part = parts.get(node.id);
          if (!part || part.signature !== signature(node)) {
            const previous = part, active = document.activeElement as HTMLInputElement | null;
            const focused = previous?.root.contains(active) ? active?.name : undefined;
            const values = new Map<string, { value: string; checked?: boolean }>();
            previous?.form?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[data-field]').forEach(input => values.set(input.name, { value: input.value, ...('checked' in input ? { checked: input.checked } : {}) }));
            previous?.connection?.abort();
            previous?.slot?.dispose();
            clearTimeout(previous?.feedbackTimer);
            previous?.opener?.remove();
            details.delete(node.id);
            const replacement = createPart(node); previous?.root.replaceWith(replacement.root); part = replacement; parts.set(node.id, part);
            replacement.form?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[data-field]').forEach(input => { const saved = values.get(input.name); if (saved) { input.value = saved.value; if ('checked' in input && saved.checked !== undefined) input.checked = saved.checked; } if (focused === input.name) input.focus(); });
            if (replacement.form) syncChoices(replacement.form);
          } else {
            // Label-only changes update in place, so the person's input, focus and caret stay where they were.
            const before = part.node; part.node = node;
            const heading = part.root.querySelector<HTMLElement>('[data-pc-title]'); if (heading) { heading.textContent = node.intent === 'heading' ? headingOf(node) : word(node.props.title); heading.hidden = !heading.textContent; if (heading.parentElement?.classList.contains('pc-part-head')) heading.parentElement.hidden = heading.hidden; }
            const submit = part.form?.querySelector<HTMLButtonElement>('[type=submit]'); if (submit) submit.textContent = word(node.props.submitLabel) || t.text("common.generated.submit");
            if (part.opener) part.opener.querySelector('[data-slot=button-label]')!.textContent = part.dialog ? word(node.props.title) || word(node.props.submitLabel) || t.text("common.generated.new") : rowLabel(node);
            const overlay = part.dialog ?? part.confirm;
            if (overlay) {
              overlay.querySelector('h2')!.textContent = part.dialog ? word(node.props.title) || word(node.props.submitLabel) || t.text("common.generated.new") : t.text("common.generated.confirm", { action: rowLabel(node) });
              const hint = overlay.querySelector<HTMLElement>('[data-pc-overlay-description]')!;
              if (part.dialog) { hint.textContent = word(node.props.description); hint.hidden = !hint.textContent; }
              const confirmLabel = part.confirm?.querySelector('[data-pc-confirm-yes] [data-slot=button-label]'); if (confirmLabel) confirmLabel.textContent = rowLabel(node);
            }
            const description = part.root.querySelector<HTMLElement>('[data-pc-description]'); if (description) { description.textContent = word(node.props.description); description.hidden = !node.props.description; }
            part.root.setAttribute('aria-label', word(node.props.title) || node.purpose);
            const { title: _t, description: _d, submitLabel: _s, ...shownProps } = node.props, { title: _bt, description: _bd, submitLabel: _bs, ...wasShown } = before.props;
            if (JSON.stringify(shownProps) !== JSON.stringify(wasShown)) void query(part);
          }
          // Parts appear in the view's order; a part already in place is not moved, so focus and input stay.
          const expected = previousPart ? previousPart.nextElementSibling : section.firstElementChild;
          if ((!next.presentation && expected !== part.root) || !part.root.isConnected) section.insertBefore(part.root, expected);
          previousPart = part.root;
          const ids = [node.read?.operationId, node.submit?.operationId].filter(Boolean) as string[], live = ids.every(ready);
          // Whether this part works yet: the studio shows it while building; people using the plugin never see it.
          if (ids.length) part.root.dataset.live = String(live); else delete part.root.dataset.live;
          part.form?.querySelectorAll<HTMLButtonElement>('[type=submit]').forEach(submit => { submit.disabled = part!.busy || !ready(node.submit?.operationId); });
          if (part.opener) part.opener.disabled = !ready(node.submit?.operationId);
        }
      }
    }
    for (const [id, part] of parts) if (!partIds.has(id)) {
      part.query++;
      part.connection?.abort();
      part.slot?.dispose();
      clearTimeout(part.feedbackTimer);
      part.opener?.remove();
      part.root.remove();
      parts.delete(id);
      details.delete(id);
    }
    for (const part of parts.values()) {
      const hasReader = detailEnabled(part.node.id) || next.nodes.some(other => other.id !== part.node.id && other.props.textField && Object.values(other.read?.input ?? {}).some(source => source.source === 'selection' && source.componentId === part.node.id));
      part.root.toggleAttribute('data-reading-preview', !!next.presentation && part.node.kind === 'directory' && hasReader);
      // A record action has no block of its own; what it reports, and the question it asks, go with the collection it acts on.
      const host = rowHost(part.node), home = host ? parts.get(host)?.root : part.root; part.root.hidden = !!host;
      if (home && part.feedback.parentElement !== home) home.append(part.feedback);
      if (home && part.confirm && part.confirm.parentElement !== home) home.append(part.confirm);
      // A page's "new" buttons sit in its header, on the right, when the page has one.
      const head = part.opener && !host && [...parts.values()].find(other => other.node.pageId === part.node.pageId && other.node.kind === 'frame')?.root.querySelector('.pc-app-actions');
      part.root.toggleAttribute('data-header-action', !!head);
      for (const button of [part.opener, part.form?.querySelector<HTMLButtonElement>('[type=submit]')]) if (button && !button.classList.contains('mw-btn--danger-outline')) {
        const primary = next.presentation ? next.presentation.parts[part.node.id]?.emphasis === 'primary' : true;
        button.classList.toggle('mw-btn--primary', primary); button.classList.toggle('mw-btn--secondary', !primary);
      }
      if (part.opener && !host) { const place = head || part.root; if (part.opener.parentElement !== place) place.prepend(part.opener); }
    }
    for (const [id, region] of regions) if (!regionIds.has(id)) { region.remove(); regions.delete(id); }
    for (const [id, page] of pages) if (!pageIds.has(id)) { page.remove(); pages.delete(id); }
    composition.update(next.presentation, pages, parts);
    for (const part of parts.values()) showDetail(part);
    if (focused?.isConnected && !focused.closest('[hidden]')) { focused.focus({ preventScroll: true }); if (caret) focused.setSelectionRange(caret[0]!, caret[1]!); }
    selectPage(pageIds.has(c.currentPage) ? c.currentPage : next.contract.pages[0]!.id);
    help.syncHelp();
    if (refreshNeeded) await refresh();
  }
  function destroy() {
    c.disposed = true;
    c.epoch++;
    for (const part of parts.values()) {
      part.connection?.abort();
      part.slot?.dispose();
      clearTimeout(part.waiting);
      clearTimeout(part.feedbackTimer);
    }
    parts.clear();
    details.clear();
    pages.clear();
    regions.clear();
    root.replaceChildren();
  }
  return { update, destroy };
}
