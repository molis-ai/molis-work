import type {} from '@molis-ai/molis-work-plugin-sdk';
import { isLoopbackHttpUrl } from '@molis-ai/molis-work-contracts/platform/loopback';
import type { StorageSpace, TeamSpaceStatus } from '@molis-ai/molis-work-contracts/platform/storage';
import { teamAiPanel } from './team-ai.js';
import { teamMemoryPanel } from './team-memory.js';

const ROLE_LABEL = { OWNER: "workbench.spaces.owner", ADMIN: "workbench.spaces.admin", MEMBER: "workbench.spaces.member" } as const;

interface SpaceView {
  current: StorageSpace;
  teams: {space: StorageSpace; name: string}[];
  status: TeamSpaceStatus|null;
  unavailable: boolean;
  seatUnconfirmed: boolean;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) {
  const node = document.createElement(tag);
  node.className = cls;
  if (text) node.textContent = text;
  return node;
}

export async function openTeamSpaceSwitcher(select: (id: string|null) => Promise<void>) {
  const t = globalThis.t.text;
  const dialog = element('dialog', 'mw-dialog mw-dialog--form');
  const title = element('h2', '', t('workbench.spaces.switch'));
  title.id = 'space-switcher-title';
  dialog.setAttribute('aria-labelledby', title.id);
  const header = element('header', 'mw-form__header');
  header.append(title);
  const body = element('div', 'mw-form__body');
  const feedback = element('p', 'mw-muted', t('workbench.account-menu.reading-account-status'));
  feedback.setAttribute('role', 'status');
  const footer = element('footer', 'mw-form__footer');
  const close = element('button', 'mw-btn mw-btn--secondary', t('common.control.close'));
  close.addEventListener('click', () => dialog.close());
  footer.append(close);
  const content = element('div', 'mw-form mw-dialog__shell');
  content.append(header, body, footer);
  body.append(feedback);
  dialog.append(content);
  document.body.append(dialog);
  const controller = new AbortController();
  dialog.addEventListener('close', () => { controller.abort(); dialog.remove(); }, {once:true});
  dialog.showModal();
  try {
    const view = await molisWorkRequest<SpaceView>('/api/spaces?view=teams', {signal:controller.signal});
    if (!dialog.open) return;
    feedback.textContent = view.unavailable ? t('workbench.spaces.unavailable') : '';
    const label = element('label', '', t('workbench.spaces.space'));
    const choices = element('select', 'mw-input');
    label.append(choices);
    choices.add(new Option(t('workbench.account-menu.personal-space'), ''));
    for (const {space, name} of view.teams) choices.add(new Option(name, space.teamId!));
    const current = view.current.teamId ?? '';
    if (current && !view.teams.some(team => team.space.teamId === current)) choices.add(new Option(current, current));
    choices.value = current;
    body.prepend(label);
    if (view.seatUnconfirmed) body.append(element('p', 'mw-muted', t('workbench.spaces.read-only')));
    if (view.status) {
      const status = view.status;
      const fallback = t('workbench.spaces.unknown');
      const facts = [
        [t('workbench.spaces.role'), t(ROLE_LABEL[status.role])],
        [t('workbench.spaces.plan'), status.planCode ?? (status.active ? t('workbench.spaces.active') : t('workbench.spaces.expired'))],
        [t('workbench.spaces.storage'), t('workbench.spaces.bytes', {used:globalThis.format.number(status.usedBytes),limit:globalThis.format.number(status.limitBytes)})],
        [t('workbench.spaces.credits'), status.creditBalance != null ? globalThis.format.number(status.creditBalance) : fallback],
      ];
      const list = element('dl', '');
      for (const [label, value] of facts) list.append(element('dt', 'mw-muted', label!), element('dd', '', value));
      body.append(list);
      if (status.active && status.seatAssigned) body.append(teamAiPanel(controller.signal));
      body.append(teamMemoryPanel(current, view.teams.find(team => team.space.teamId === current)?.name ?? current, status.readOnly, controller.signal));
      if (status.readOnly) body.append(element('p', 'mw-muted', t('workbench.spaces.read-only')));
      for (const [label, url] of [[t('workbench.spaces.auth-console'), status.authConsoleUrl], [t('workbench.spaces.billing-console'), status.billingConsoleUrl]] as const) {
        if (!url) continue;
        let destination: URL;
        try { destination = new URL(url); } catch { continue; }
        if (destination.protocol !== 'https:' && !isLoopbackHttpUrl(destination)) continue;
        const link = element('a', 'mw-btn mw-btn--secondary', label);
        link.href = destination.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        body.append(link);
      }
    }
    const apply = element('button', 'mw-btn mw-btn--primary', t('workbench.spaces.switch'));
    apply.disabled = true;
    choices.addEventListener('change', () => { apply.disabled = choices.value === current; });
    apply.addEventListener('click', () => { dialog.close(); void select(choices.value || null); });
    footer.append(apply);
  } catch (error) {
    if (dialog.open) feedback.textContent = error instanceof Error ? error.message : t('workbench.spaces.unavailable');
  }
}
