import type { StorageSpace, TeamSpaceStatus } from '@molis-ai/molis-work-contracts/platform/storage';
import { teamAiPanel } from './team-ai.js';
import { teamMemoryPanel } from './team-memory.js';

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

type SpaceTarget = {kind:'local'|'personal'} | {kind:'team';teamId:string};

export async function openTeamSpaceSwitcher(active: StorageSpace['kind'], select: (target: SpaceTarget) => Promise<void>) {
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
  const label = element('label', '', t('workbench.spaces.space'));
  const choices = element('select', 'mw-input');
  label.append(choices);
  choices.add(new Option(t('workbench.account-menu.local-space'), 'local'));
  choices.add(new Option(t('workbench.account-menu.personal-space'), 'personal'));
  const teamKey = (id: string) => 'team:' + id;
  let current: string = active;
  if (active === 'team') choices.add(new Option(t('workbench.spaces.team'), current));
  choices.value = current;
  body.prepend(label);
  const apply = element('button', 'mw-btn mw-btn--primary', t('workbench.spaces.switch'));
  apply.disabled = true;
  choices.addEventListener('change', () => { apply.disabled = choices.value === current; });
  apply.addEventListener('click', () => {
    const value = choices.value;
    dialog.close();
    void select(value === 'local' || value === 'personal' ? {kind:value} : {kind:'team',teamId:value.slice('team:'.length)});
  });
  footer.append(apply);
  dialog.showModal();
  try {
    const view = await molisWorkRequest<SpaceView>('/api/spaces?view=teams', {signal:controller.signal});
    if (!dialog.open) return;
    feedback.textContent = view.unavailable ? t('workbench.spaces.unavailable') : '';
    const chosen = choices.value === current ? null : choices.value;
    if (active === 'team') choices.remove(2);
    for (const {space, name} of view.teams) choices.add(new Option(name, teamKey(space.teamId!)));
    const currentTeam = view.current.teamId;
    if (currentTeam && !view.teams.some(team => team.space.teamId === currentTeam)) choices.add(new Option(currentTeam, teamKey(currentTeam)));
    current = currentTeam ? teamKey(currentTeam) : view.current.kind;
    choices.value = chosen ?? current;
    apply.disabled = choices.value === current;
    if (view.seatUnconfirmed) body.append(element('p', 'mw-muted', t('workbench.spaces.read-only')));
    if (view.status && currentTeam) {
      const status = view.status;
      const fallback = t('workbench.spaces.unknown');
      const facts = [
        ['workbench.spaces.role', t('workbench.spaces.' + status.role.toLowerCase())],
        ['workbench.spaces.plan', status.planCode ?? (status.active ? t('workbench.spaces.active') : t('workbench.spaces.expired'))],
        ['workbench.spaces.storage', t('workbench.spaces.bytes', {used:status.usedBytes.toLocaleString(),limit:status.limitBytes.toLocaleString()})],
        ['workbench.spaces.credits', status.creditBalance?.toLocaleString() ?? fallback],
      ];
      const list = element('dl', '');
      for (const [key, value] of facts) list.append(element('dt', 'mw-muted', t(key!)), element('dd', '', value));
      body.append(list);
      if (status.active && status.seatAssigned) body.append(teamAiPanel(controller.signal));
      body.append(teamMemoryPanel(currentTeam, view.teams.find(team => team.space.teamId === currentTeam)?.name ?? currentTeam, status.readOnly, controller.signal));
      if (status.readOnly) body.append(element('p', 'mw-muted', t('workbench.spaces.read-only')));
      for (const [key, url] of [['workbench.spaces.auth-console', status.authConsoleUrl], ['workbench.spaces.billing-console', status.billingConsoleUrl]] as const) {
        if (!url) continue;
        const destination = new URL(url);
        if (destination.protocol !== 'https:' && !(destination.protocol === 'http:' && destination.hostname === '127.0.0.1')) continue;
        const link = element('a', 'mw-btn mw-btn--secondary', t(key));
        link.href = destination.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        body.append(link);
      }
    }
  } catch (error) {
    if (dialog.open) feedback.textContent = error instanceof Error ? error.message : t('workbench.spaces.unavailable');
  }
}
