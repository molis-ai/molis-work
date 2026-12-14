import type {} from '@molis-ai/molis-work-plugin-sdk';
import { isLoopbackHttpUrl } from '@molis-ai/molis-work-contracts/platform/loopback';
import type { StorageSpace, TeamSpaceStatus } from '@molis-ai/molis-work-contracts/platform/storage';
import type { TenantView } from '@molis-ai/molis-work-contracts/services/account';
import { teamAiPanel } from './team-ai.js';
import { teamMemoryPanel } from './team-memory.js';

const ROLE_LABEL = { OWNER: "workbench.spaces.owner", ADMIN: "workbench.spaces.admin", MEMBER: "workbench.spaces.member" } as const;

interface SpaceView {
  current: StorageSpace;
  teams: { space: StorageSpace; name: string; role?: TenantView['myRole'] }[];
  status: TeamSpaceStatus | null;
  unavailable: boolean;
  seatUnconfirmed: boolean;
}

type SpaceTarget = { kind: 'local' | 'personal' } | { kind: 'team'; teamId: string };

interface ActiveSwitcher {
  trigger: HTMLElement | null;
  close(restoreFocus?: boolean): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
let stylesInstalled = false;
let activeSwitcher: ActiveSwitcher | null = null;
let cachedSpaceView: { scopeKey: string; view: SpaceView } | null = null;
let prefetchInFlight: { scopeKey: string; controller: AbortController } | null = null;

export function clearTeamSpacesCache(): void {
  cachedSpaceView = null;
  prefetchInFlight?.controller.abort();
  prefetchInFlight = null;
}

export function prefetchTeamSpaces(scopeKey: string): void {
  if (!scopeKey) return;
  if (cachedSpaceView?.scopeKey === scopeKey) return;
  if (prefetchInFlight?.scopeKey === scopeKey) return;
  prefetchInFlight?.controller.abort();
  const controller = new AbortController();
  prefetchInFlight = { scopeKey, controller };
  void molisWorkRequest<SpaceView>('/api/spaces?view=teams', { signal: controller.signal })
    .then(view => {
      if (prefetchInFlight?.controller !== controller) return;
      if (!view.unavailable) cachedSpaceView = { scopeKey, view };
    })
    .catch(() => { /* Background warmup is best-effort; opening the switcher retries live. */ })
    .finally(() => {
      if (prefetchInFlight?.controller === controller) prefetchInFlight = null;
    });
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function spriteIcon(name: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#icon-${name}`);
  svg.append(use);
  return svg;
}

function teamInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'T';
  return Array.from(trimmed)[0]!.toUpperCase();
}

function installStyles(): void {
  if (stylesInstalled) return;
  stylesInstalled = true;
  const style = document.createElement('style');
  style.textContent = [
    '.mw-space-popover{position:fixed;z-index:10000;width:296px;max-width:calc(100vw - 24px);max-height:calc(100dvh - 88px);overflow-y:auto;box-sizing:border-box;padding:5px;border:1px solid var(--control-border,var(--line));border-radius:var(--r-card,12px);background:var(--popover,var(--paper));color:var(--ink);box-shadow:inset 0 1px 0 var(--edge-highlight,transparent),var(--lift-2);font:13px/1.45 var(--font);animation:craft-drop var(--dur-hover,130ms) var(--ease-quint)}',
    '@media (prefers-reduced-motion:reduce){.mw-space-popover{animation:none}}',
    '.mw-space-popover__section{display:grid;gap:2px}',
    '.mw-space-popover__head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 5px 3px;font-size:11.5px;font-weight:500;color:var(--muted)}',
    '.mw-space-popover__divider{height:1px;margin:6px 4px;background:var(--line)}',
    '.mw-space-popover__item{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;box-sizing:border-box;min-height:42px;padding:6px 5px 6px 4px;border:1px solid transparent;border-radius:var(--r-row,10px);background:transparent;color:inherit;font:inherit;text-align:start;cursor:pointer;transition:background-color var(--dur-hover,130ms) var(--ease-quint),border-color var(--dur-hover,130ms) var(--ease-quint)}',
    '.mw-space-popover__item:hover{background:var(--nav-hover,var(--control-fill))}',
    '.mw-space-popover__item[aria-current="true"]{background:var(--control-fill,var(--nav-hover));border-color:var(--control-border,var(--line))}',
    '.mw-space-popover__item:focus-visible{outline:var(--focus-stroke);outline-offset:-2px}',
    '.mw-space-popover__lead{display:flex;align-items:center;gap:10px;min-width:0;flex:1}',
    '.mw-space-popover__mark{display:grid;place-items:center;flex:none;width:28px;height:28px;border-radius:8px;background:var(--rail,var(--surface-soft,var(--wash)));color:var(--ink-soft,var(--ink));box-shadow:0 0 0 1px var(--line);font-size:12px;font-weight:600}',
    '.mw-space-popover__mark svg{width:16px;height:16px;stroke-width:1.7}',
    '.mw-space-popover__copy{display:flex;flex-direction:column;min-width:0;line-height:1.25}',
    '.mw-space-popover__copy strong{font-size:13px;font-weight:var(--weight-title,600);color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.mw-space-popover__copy small{margin-top:2px;font-size:11.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.mw-space-popover__check{display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--accent,var(--ink))}',
    '.mw-space-popover__check svg{width:15px;height:15px;stroke-width:2.2}',
    '.mw-space-popover__skeleton{display:grid;gap:6px;padding:4px 6px}',
    '.mw-space-popover__bar{height:34px;border-radius:var(--r-control,8px);background:var(--control-fill,var(--wash));opacity:.7}',
    '.mw-space-popover__note{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:var(--r-row,10px);border:1px dashed var(--line);font-size:12px;color:var(--muted)}',
    '.mw-space-popover__retry{flex:none;padding:2px 6px;border:0;border-radius:6px;background:transparent;color:var(--accent,var(--ink));font:inherit;font-size:12px;font-weight:500;cursor:pointer}',
    '.mw-space-popover__retry:hover{background:var(--nav-hover,var(--control-fill))}',
    '.mw-space-popover__footer-btn{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;box-sizing:border-box;min-height:38px;padding:7px 10px;border:0;border-radius:var(--r-control,8px);background:transparent;color:var(--ink-soft,var(--ink));font:inherit;font-size:12.5px;cursor:pointer;text-align:start}',
    '.mw-space-popover__footer-btn:hover{background:var(--nav-hover,var(--control-fill));color:var(--ink)}',
    '.mw-space-popover__footer-btn:focus-visible{outline:var(--focus-stroke);outline-offset:-2px}',
    '.mw-space-popover__footer-lead{display:inline-flex;align-items:center;gap:8px;min-width:0}',
    '.mw-space-popover__footer-btn svg{width:14px;height:14px;flex:none;color:var(--muted)}',
  ].join('');
  document.head.append(style);
}

function openTeamDetailsDialog(view: SpaceView, currentTeam: string): void {
  const t = globalThis.t.text;
  const dialog = element('dialog', 'mw-dialog mw-dialog--form');
  const teamName = view.teams.find(team => team.space.teamId === currentTeam)?.name ?? currentTeam;
  const title = element('h2', '', teamName);
  title.id = 'space-team-details-title';
  dialog.setAttribute('aria-labelledby', title.id);
  const header = element('header', 'mw-form__header');
  header.append(title);
  const body = element('div', 'mw-form__body');
  const footer = element('footer', 'mw-form__footer');
  const close = element('button', 'mw-btn mw-btn--secondary', t('common.control.close'));
  close.type = 'button';
  close.addEventListener('click', () => dialog.close());
  footer.append(close);
  const content = element('div', 'mw-form mw-dialog__shell');
  content.append(header, body, footer);
  dialog.append(content);
  document.body.append(dialog);
  const controller = new AbortController();
  dialog.addEventListener('close', () => { controller.abort(); dialog.remove(); }, { once: true });

  if (view.seatUnconfirmed) body.append(element('p', 'mw-muted', t('workbench.spaces.read-only')));
  if (view.status) {
    const status = view.status;
    const fallback = t('workbench.spaces.unknown');
    const facts = [
      [t('workbench.spaces.role'), t(ROLE_LABEL[status.role])],
      [t('workbench.spaces.plan'), status.planCode ?? (status.active ? t('workbench.spaces.active') : t('workbench.spaces.expired'))],
      [t('workbench.spaces.storage'), t('workbench.spaces.bytes', { used: globalThis.format.number(status.usedBytes), limit: globalThis.format.number(status.limitBytes) })],
      [t('workbench.spaces.credits'), status.creditBalance != null ? globalThis.format.number(status.creditBalance) : fallback],
    ];
    const list = element('dl', '');
    for (const [label, value] of facts) list.append(element('dt', 'mw-muted', label!), element('dd', '', value));
    body.append(list);
    if (status.active && status.seatAssigned) body.append(teamAiPanel(controller.signal));
    body.append(teamMemoryPanel(currentTeam, teamName, status.readOnly, controller.signal));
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
  dialog.showModal();
}

function positionPopover(popover: HTMLElement, rect: DOMRect | null): void {
  const matched = rect && rect.width >= 200 ? Math.round(rect.width) : Math.max(264, Math.min(rect?.width ?? 288, 320));
  const width = Math.min(matched, innerWidth - 24);
  popover.style.width = `${width}px`;
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    popover.style.left = `${Math.max(12, Math.round((innerWidth - width) / 2))}px`;
    popover.style.top = '72px';
    return;
  }
  const alignRight = rect.left + rect.width / 2 > innerWidth / 2;
  const left = alignRight ? rect.right - width : rect.left;
  popover.style.left = `${Math.max(12, Math.min(Math.round(left), innerWidth - width - 12))}px`;
  if (rect.top > innerHeight / 2) {
    popover.style.bottom = `${Math.max(12, Math.round(innerHeight - rect.top + 8))}px`;
    popover.style.top = '';
  } else {
    popover.style.top = `${Math.max(12, Math.round(rect.bottom + 8))}px`;
    popover.style.bottom = '';
  }
}

export async function openTeamSpaceSwitcher(
  active: StorageSpace['kind'],
  select: (target: SpaceTarget) => Promise<void>,
  anchor?: { trigger?: HTMLElement | null; rect?: DOMRect | null; scopeKey?: string },
): Promise<void> {
  const trigger = anchor?.trigger ?? null;
  if (activeSwitcher) {
    const sameTrigger = trigger !== null && activeSwitcher.trigger === trigger;
    activeSwitcher.close(sameTrigger);
    if (sameTrigger) return;
  }

  installStyles();
  const t = globalThis.t.text;
  const controller = new AbortController();
  const teamKey = (id: string) => `team:${id}`;
  let currentKey: string = active;
  let closed = false;

  const popover = element('div', 'mw-space-popover');
  popover.setAttribute('role', 'menu');
  popover.setAttribute('aria-label', t('workbench.spaces.switch'));
  popover.dataset.spaceSwitcher = '';

  const close = (restoreFocus = false) => {
    if (closed) return;
    closed = true;
    controller.abort();
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('molis-work:place-changed', onWindowDismiss);
    removeEventListener('molis:surface-interaction', onWindowDismiss);
    removeEventListener('resize', onWindowDismiss);
    removeEventListener('blur', onWindowDismiss);
    popover.remove();
    trigger?.setAttribute('aria-expanded', 'false');
    if (activeSwitcher?.close === close) activeSwitcher = null;
    if (restoreFocus && trigger?.isConnected) trigger.focus();
  };

  const onPointerDown = (event: PointerEvent) => {
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (popover.contains(target) || trigger?.contains(target)) return;
    close();
  };

  const onWindowDismiss = () => close();

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = [...popover.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'ArrowDown'
      ? (index + 1) % items.length
      : (index - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  const choose = (key: string, target: SpaceTarget) => {
    close();
    if (key === currentKey) return;
    void select(target);
  };

  const createRow = (options: {
    key: string;
    title: string;
    subtitle: string;
    mark: Node;
    target: SpaceTarget;
    current: boolean;
  }): HTMLButtonElement => {
    const btn = element('button', 'mw-space-popover__item');
    btn.type = 'button';
    btn.setAttribute('role', 'menuitemradio');
    btn.setAttribute('aria-checked', String(options.current));
    if (options.current) btn.setAttribute('aria-current', 'true');
    btn.dataset.spaceOption = options.key;

    const lead = element('span', 'mw-space-popover__lead');
    const mark = element('span', 'mw-space-popover__mark');
    mark.setAttribute('aria-hidden', 'true');
    mark.append(options.mark);
    const copy = element('span', 'mw-space-popover__copy');
    copy.append(element('strong', '', options.title), element('small', '', options.subtitle));
    lead.append(mark, copy);
    btn.append(lead);

    const check = element('span', 'mw-space-popover__check');
    check.hidden = !options.current;
    check.append(spriteIcon('check'));
    btn.append(check);

    btn.addEventListener('click', () => choose(options.key, options.target));
    return btn;
  };

  const setCurrentKey = (nextKey: string) => {
    currentKey = nextKey;
    popover.querySelectorAll<HTMLButtonElement>('[data-space-option]').forEach(row => {
      const isCurrent = row.dataset.spaceOption === nextKey;
      row.setAttribute('aria-checked', String(isCurrent));
      if (isCurrent) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
      const check = row.querySelector<HTMLElement>('.mw-space-popover__check');
      if (check) check.hidden = !isCurrent;
    });
  };

  // Section 1: Local & Personal Cloud (instant, never blocked by team network fetch)
  const personalSection = element('div', 'mw-space-popover__section');
  const personalHead = element('div', 'mw-space-popover__head');
  personalHead.append(element('span', '', t('workbench.spaces.personal-section')));
  const localRow = createRow({
    key: 'local',
    title: t('workbench.account-menu.local-space'),
    subtitle: t('workbench.chooser.workspace-local-sub'),
    mark: spriteIcon('home'),
    target: { kind: 'local' },
    current: active === 'local',
  });
  const personalRow = createRow({
    key: 'personal',
    title: t('workbench.account-menu.personal-space'),
    subtitle: t('workbench.spaces.personal-cloud-sub'),
    mark: spriteIcon('cloud'),
    target: { kind: 'personal' },
    current: active === 'personal',
  });
  personalSection.append(personalHead, localRow, personalRow);

  // Section 2: Team Workspaces (async, non-blocking)
  const teamSection = element('div', 'mw-space-popover__section');
  const teamHead = element('div', 'mw-space-popover__head');
  const teamStatus = element('span', '', t('workbench.spaces.loading-teams'));
  teamStatus.setAttribute('role', 'status');
  teamHead.append(element('span', '', t('workbench.spaces.team')), teamStatus);
  const teamBody = element('div', 'mw-space-popover__section');
  teamSection.append(teamHead, teamBody);

  // Section 3: Secondary Team Details Footer (shown only when currently inside a team workspace)
  const footerWrap = element('div', '');
  footerWrap.hidden = true;

  popover.append(personalSection, element('div', 'mw-space-popover__divider'), teamSection, footerWrap);
  document.body.append(popover);
  positionPopover(popover, anchor?.rect ?? trigger?.getBoundingClientRect() ?? null);
  trigger?.setAttribute('aria-expanded', 'true');

  activeSwitcher = { trigger, close };
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('molis-work:place-changed', onWindowDismiss);
  addEventListener('molis:surface-interaction', onWindowDismiss);
  addEventListener('resize', onWindowDismiss);
  addEventListener('blur', onWindowDismiss);
  (popover.querySelector<HTMLButtonElement>('[aria-current="true"]') ?? localRow).focus();

  const renderLoading = () => {
    teamStatus.textContent = t('workbench.spaces.loading-teams');
    const skeleton = element('div', 'mw-space-popover__skeleton');
    skeleton.append(element('div', 'mw-space-popover__bar'), element('div', 'mw-space-popover__bar'));
    teamBody.replaceChildren(skeleton);
    footerWrap.hidden = true;
    footerWrap.replaceChildren();
  };

  const renderError = (message: string) => {
    teamStatus.textContent = '';
    const note = element('div', 'mw-space-popover__note');
    note.append(element('span', '', message));
    const retry = element('button', 'mw-space-popover__retry', t('common.control.retry'));
    retry.type = 'button';
    retry.addEventListener('click', () => void loadTeams(true));
    note.append(retry);
    teamBody.replaceChildren(note);
  };

  const applyView = (view: SpaceView) => {
    teamStatus.textContent = '';
    const currentTeam = view.current.teamId;
    const nextKey = currentTeam ? teamKey(currentTeam) : view.current.kind;
    const teams = [...view.teams];
    if (currentTeam && !teams.some(team => team.space.teamId === currentTeam)) {
      teams.unshift({ space: view.current, name: currentTeam, role: view.status?.role });
    }
    teamBody.replaceChildren();

    if (teams.length === 0) {
      if (view.unavailable) {
        renderError(t('workbench.spaces.unavailable'));
      } else {
        const empty = element('div', 'mw-space-popover__note');
        empty.append(element('span', '', t('workbench.spaces.no-teams')));
        teamBody.append(empty);
      }
    } else {
      for (const team of teams) {
        const id = team.space.teamId!;
        const key = teamKey(id);
        const isCur = key === nextKey;
        const roleText = team.role ? t(ROLE_LABEL[team.role]) : t('workbench.spaces.team');
        const readOnly = isCur && (view.seatUnconfirmed || view.status?.readOnly === true);
        const subtitle = readOnly ? `${roleText} · ${t('workbench.spaces.read-only')}` : roleText;
        teamBody.append(createRow({
          key,
          title: team.name,
          subtitle,
          mark: document.createTextNode(teamInitial(team.name)),
          target: { kind: 'team', teamId: id },
          current: isCur,
        }));
      }
      if (view.unavailable) {
        const warn = element('div', 'mw-space-popover__note');
        warn.append(element('span', '', t('workbench.spaces.unavailable')));
        teamBody.append(warn);
      }
    }

    setCurrentKey(nextKey);

    if (currentTeam && (view.status || view.seatUnconfirmed)) {
      footerWrap.hidden = false;
      const detailsBtn = element('button', 'mw-space-popover__footer-btn');
      detailsBtn.type = 'button';
      detailsBtn.dataset.spaceTeamDetails = '';
      const lead = element('span', 'mw-space-popover__footer-lead');
      lead.append(spriteIcon('settings'), element('span', '', t('workbench.spaces.team-details')));
      detailsBtn.append(lead, spriteIcon('chevron-right'));
      detailsBtn.addEventListener('click', () => {
        close();
        openTeamDetailsDialog(view, currentTeam);
      });
      footerWrap.replaceChildren(element('div', 'mw-space-popover__divider'), detailsBtn);
    } else {
      footerWrap.hidden = true;
      footerWrap.replaceChildren();
    }
  };

  const scopeKey = anchor?.scopeKey ?? '';
  const initialCached = scopeKey && cachedSpaceView?.scopeKey === scopeKey ? cachedSpaceView.view : null;
  if (initialCached) applyView(initialCached);

  const loadTeams = async (showSkeleton: boolean) => {
    if (showSkeleton) renderLoading();
    try {
      const view = await molisWorkRequest<SpaceView>('/api/spaces?view=teams', { signal: controller.signal });
      if (closed) return;
      if (scopeKey && !view.unavailable) cachedSpaceView = { scopeKey, view };
      applyView(view);
    } catch (error) {
      if (closed) return;
      if (showSkeleton) renderError(error instanceof Error ? error.message : t('workbench.spaces.unavailable'));
    }
  };

  await loadTeams(!initialCached);
}
