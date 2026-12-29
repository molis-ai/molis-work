import type {
  AuthorizationEntry,
  AuthorizationList,
  AuthorizationDetail,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { UiRequestInit } from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  ProjectApprovalRulePage,
  ProjectApprovalRule,
} from "@molis-ai/molis-work-contracts/services/project-approvals";
import { findPage, type SettingsContainer, type SettingsEmbed } from "../elements.js";
import {
  button,
  commandTierView,
  el,
  groupIconOf,
  groupKindOf,
  isUninstalled,
  muted,
  narrowView,
  originKindOf,
  problem,
  scopeKindOf,
  type CommandTierState,
} from "./controls.js";
import { pluginContextView } from "./plugin-context.js";

interface DirectoryGrant {
  grant_id: string;
  root: string;
  project_id?: string | null;
  project_name: string;
  every_space?: boolean;
  granted_at?: string;
  directory_status: string;
  read_count: number;
  last_read_at?: string;
  reads?: { at: string; origin: string; outcome: string }[];
}
type Rule = ProjectApprovalRule & { owner_title?: string };
type Policy = Omit<ProjectApprovalRulePage, "rules"> & { rules: readonly Rule[] };
interface Reviews {
  omitted: number;
  incomplete?: true;
  rows: { title: string; project_id: string | null; phase: string; source: string | null; at: string }[];
}

declare global {
  var molisWorkBindAuthorizationSettings: typeof bindAuthorizationSettings;
}

const attr = (name: string) => "[data-authorization-" + name + "]";
export function bindAuthorizationSettings(container: SettingsContainer = document, retain?: SettingsEmbed["retain"]) {
  const root = findPage(container, attr("settings"));
  if (!root || root.dataset.bound) return;
  mount(root, retain);
}

const OWNER_WORD = {
  "work-delegation": "workbench.authorization.work-delegation",
  "desktop-app": "workbench.authorization.desktop-app",
  command: "workbench.authorization.command",
  browser: "workbench.authorization.browser",
  "mcp-client": "workbench.authorization.mcp-client",
  "assistant-policy": "workbench.authorization.assistant-policy",
  "uninstalled-plugin": "workbench.authorization.uninstalled-plugin",
  "unsandboxed-commands": "workbench.authorization.unsandboxed-commands",
  "voice-transcription": "workbench.authorization.voice-transcription",
  "unattended-work": "workbench.authorization.unattended-work",
  "plugin-handover": "workbench.authorization.plugin-handover",
};
const ORIGIN_WORD = {
  hand: "workbench.authorization.origin-hand",
  install: "workbench.authorization.origin-install",
  approve: "workbench.authorization.origin-approve",
  deny: "workbench.authorization.origin-deny",
};
const AUTH_PATH = "/api/settings/authorizations";
const authLower = (value: unknown) => String(value || "").toLocaleLowerCase();
const authIcon = (name: string) => {
  const s = el("span", "up-ic");
  s.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-' + name + '"></use></svg>';
  return s;
};
const authDate = (at: string | null) => (at ? format.date(at, "datetime") : "");
const authBusy = (node: HTMLElement, on: boolean) => (on ? node.setAttribute("aria-busy", "true") : node.removeAttribute("aria-busy"));
const authIdentity = (item: { owner: string; id: string }) => JSON.stringify([item.owner, item.id]);
const isProjectValue = (v: string) => Boolean(v && v !== "home" && v !== "device");
const dirWhen = (value: string) =>
  value ? globalThis.t.text("common.generated.formatted", { value: { kind: "date", at: value, style: "datetime-with-seconds" } }) : "";
const authRequest = <T = AuthorizationDetail>(params: URLSearchParams, suffix = "", options?: UiRequestInit) =>
  molisWorkRequest<T>(AUTH_PATH + suffix + (params.toString() ? "?" + params : ""), options);

type AuthRow = ReturnType<typeof buildUnifiedRows>[number];
interface AuthCtx {
  current(): boolean;
  root: HTMLElement;
  list: HTMLElement;
  detail: HTMLElement;
  banner: HTMLElement;
  summaryEl: HTMLElement;
  emptyEl: HTMLElement;
  project: HTMLSelectElement;
  owner: HTMLSelectElement;
  client: HTMLSelectElement;
  search: HTMLInputElement;
  originFilter: HTMLSelectElement;
  scopeBar: HTMLElement;
  rulesSection: HTMLElement;
  ruleForm: HTMLElement;
  ruleList: HTMLElement;
  ruleSwitch: HTMLInputElement;
  ruleError: HTMLElement;
  ruleStatus: HTMLElement;
  reviewsDisclosure: HTMLDetailsElement;
  reviewsBody: HTMLElement;
  commandTier: ReturnType<typeof commandTierView>;
  pluginContext: ReturnType<typeof pluginContextView>;
  narrow: ReturnType<typeof narrowView>;
  grants: readonly AuthorizationEntry[];
  dirGrants: DirectoryGrant[];
  policy: Policy | null;
  authFailed: boolean;
  dirFailed: boolean;
  ownersFailed: boolean;
  allOwnersFailed: boolean;
  rulesErrorReason: unknown;
  generation: number;
  detailGeneration: number;
  reviewsGeneration: number;
  saving: boolean;
  reviewsLoaded: boolean;
  activeProjectId(): string | null;
  projectLabelOf(id: string | null): string;
  query(): URLSearchParams;
  openNarrow(selected: AuthorizationEntry): Promise<void>;
  revokeRow(item: AuthRow, trigger: HTMLButtonElement): Promise<void>;
  submitRule(body: { kind: "withdraw"; id: string } | { kind: "set"; scope: { kind: "project_default" }; requires_person: boolean }): Promise<void>;
  loadReviews(take?: number): Promise<void>;
  load(): Promise<void>;
}

function buildUnifiedRows(ctx: AuthCtx) {
  const ui = globalThis.t.text;
  const dirRows = ctx.dirGrants.map((g) => ({
    kind: "directory-grant" as const,
    owner: "local-directory",
    id: g.grant_id,
    title: g.root,
    hint: (g.project_id ? g.project_name : g.every_space ? ui("workbench.authorization.scope-home") : ui("workbench.authorization.scope-device")) + (g.granted_at ? " · " + authDate(g.granted_at) : ""),
    status: g.directory_status === "changed" ? "gone" : "active",
    project_id: g.project_id || null,
    every_space: Boolean(g.every_space),
    changes: ["revoke"],
    raw: g,
  }));
  // D-28: the consent to run commands without a sandbox is the platform's own record; it reads in the page's words.
  const unsandboxed = (g: { owner: string }) => g.owner === "unsandboxed-commands";
  const authRows = ctx.grants.map((g) => ({
    kind: "grant" as const,
    owner: g.owner,
    id: g.id,
    title: unsandboxed(g) ? ui("workbench.authorization.unsandboxed-commands-title") : g.title,
    hint: unsandboxed(g) ? ui("workbench.authorization.unsandboxed-commands-hint") : [g.project_id ? ctx.projectLabelOf(g.project_id) : "", g.reason || (g.scope && g.scope[0]) || "", g.recent_use_at ? authDate(g.recent_use_at) : ""].filter(Boolean).join(" · "),
    status: g.status,
    project_id: g.project_id || null,
    actor: g.actor,
    scope: g.scope || [],
    source: g.source,
    changes: g.changes || [],
    expected: g.expected,
    uninstalled: isUninstalled(g),
    raw: g,
  }));
  return [...dirRows, ...authRows];
}

function syncScopeUi(ctx: AuthCtx) {
  const val = ctx.project.value;
  const scope = !val ? "all" : val === "device" ? "device" : val === "home" ? "home" : "space";
  ctx.root.dataset.scope = scope;
  ctx.root.dataset.owner = ctx.owner.value;
  if (ctx.scopeBar) {
    for (const btn of ctx.scopeBar.querySelectorAll<HTMLElement>("[data-authorization-scope]")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.authorizationScope === scope));
    }
  }
  ctx.client.hidden = ctx.owner.value !== "mcp-client";
}

function rowMatchesFilters(ctx: AuthCtx, item: AuthRow) {
  const scope = ctx.root.dataset.scope || "all", itemScope = scopeKindOf(item);
  if (scope === "device" && itemScope !== "device") return false;
  if (scope === "home" && itemScope !== "home") return false;
  if (scope === "space") { const pid = ctx.activeProjectId(); if (pid && item.project_id && item.project_id !== pid) return false; }
  if (ctx.owner.value && item.owner !== ctx.owner.value) return false;
  if (ctx.originFilter.value && originKindOf(item) !== ctx.originFilter.value) return false;
  const needle = authLower(ctx.search.value.trim());
  if (needle) {
    const hay = [item.title, item.hint, ...(item.kind === "grant" ? [item.actor, ...item.scope] : [undefined])].map(authLower).join(" ");
    if (!hay.includes(needle)) return false;
  }
  return true;
}

function buildDirGrantCopy(g: DirectoryGrant, originLabel: string) {
  const ui = globalThis.t.text;
  const dirBy: Record<string, string> = {
    person: ui("workbench.settings-local-directories.page"),
    agent: ui("workbench.settings-local-directories.agent"),
    workflow: ui("workbench.settings-local-directories.workflow"),
    mcp: ui("workbench.settings-local-directories.external-client-mcp"),
    background: ui("workbench.settings-local-directories.background-scheduled-task"),
  };
  const copy = el("span", "up-grant-copy");
  copy.append(el("code", "local-directory-root", g.root));
  const changed = g.directory_status === "changed";
  copy.append(
    el(
      "p",
      changed ? "settings-form-error" : "up-grant-hint",
      ui(
        changed
          ? "workbench.settings-local-directories.no-longer-valid-original-folder-could-not-be"
          : "workbench.settings-local-directories.folder-verified",
      ),
    ),
  );
  const scopeLine =
    (g.project_id
      ? ui("workbench.settings-local-directories.project-named", { name: g.project_name })
      : g.every_space
        ? ui("workbench.settings-local-directories.every-space")
        : ui("workbench.settings-local-directories.personal-space")) +
    (g.granted_at ? " · " + ui("workbench.settings-local-directories.allowed-at", { at: dirWhen(g.granted_at) }) : "");
  const hintEl = el("span", "up-grant-hint", scopeLine);
  hintEl.append(el("span", "up-origin-inline", " · " + originLabel));
  const readsSummary = g.read_count
    ? ui("workbench.settings-local-directories.reads-n", { n: g.read_count }) +
      (g.last_read_at ? " · " + ui("workbench.settings-local-directories.last-at", { at: dirWhen(g.last_read_at) }) : "")
    : ui("workbench.settings-local-directories.not-read-yet");
  copy.append(hintEl, el("p", "up-grant-hint", readsSummary));
  if (Array.isArray(g.reads) && g.reads.length) {
    const details = el("details", "local-directory-reads");
    details.append(el("summary", "", ui("workbench.settings-local-directories.recent-reads")));
    const reads = el("ul", "settings-list");
    for (const read of g.reads) {
      const outcomeText =
        read.outcome === "allowed"
          ? ui("workbench.settings-local-directories.outcome-allowed")
          : read.outcome === "denied"
            ? ui("workbench.settings-local-directories.outcome-denied")
            : ui("workbench.settings-local-directories.outcome-other");
      reads.append(
        el(
          "li",
          "",
          dirWhen(read.at) +
            " · " +
            (dirBy[read.origin] || ui("workbench.settings-local-directories.origin-other")) +
            " · " +
            outcomeText,
        ),
      );
    }
    details.append(reads); copy.append(details);
  }
  return copy;
}

function buildAuthRow(ctx: AuthCtx, grp: ReturnType<typeof groupKindOf>, item: AuthRow) {
  const ui = globalThis.t.text, isDir = item.kind === "directory-grant";
  const rowEl = el("div", isDir ? "up-grant authorization-row local-directory-grant" : "up-grant authorization-row");
  rowEl.dataset.authorizationRow = authIdentity(item);
  if (isDir) rowEl.dataset.grantId = item.id;
  if (item.status === "revoked") rowEl.setAttribute("data-revoked", "");
  if (!isDir && item.uninstalled) rowEl.setAttribute("data-away", "");
  const tile = el("span", "up-grant-tile");
  tile.append(authIcon(groupIconOf(grp)));
  const originKind = originKindOf(item), originLabel = ui(ORIGIN_WORD[originKind]);
  let copy: HTMLElement;
  if (isDir) copy = buildDirGrantCopy(item.raw, originLabel);
  else {
    copy = el("span", "up-grant-copy");
    const strong = el("strong", "", item.title);
    if (item.uninstalled) strong.append(el("em", "up-away-tag", ui("workbench.authorization.gone-tag")));
    const hintEl = el("span", "up-grant-hint", item.status === "revoked" ? ui("workbench.authorization.revoked") : item.hint);
    hintEl.append(el("span", "up-origin-inline", " · " + originLabel));
    copy.append(strong, hintEl);
  }
  const originPill = el("span", "up-origin", originLabel);
  originPill.dataset.origin = originKind;
  const actions = el("div", "up-grant-actions");
  if (item.kind === "grant" && item.changes.includes("narrow")) actions.append(button(ui("workbench.authorization.adjust-scope"), () => void ctx.openNarrow(item.raw), "ghost", "sm"));
  if (item.status !== "revoked" && item.changes.includes("revoke")) {
    const actLabel =
      grp === "deny"
        ? ui("workbench.authorization.unblock")
        : isDir
          ? ui("workbench.settings-local-directories.withdraw")
          : ui("workbench.authorization.revoke");
    const actBtn = button(actLabel, () => void ctx.revokeRow(item, actBtn), "secondary", "sm");
    if (isDir) actBtn.setAttribute("aria-label", ui("workbench.settings-local-directories.withdraw-named", { path: item.title }));
    actBtn.dataset.authorizationRevoke = "";
    actions.append(actBtn);
  }
  rowEl.append(tile, copy, originPill, actions);
  return rowEl;
}

function paintAuthList(ctx: AuthCtx) {
  const ui = globalThis.t.text, shown = buildUnifiedRows(ctx).filter((i) => rowMatchesFilters(ctx, i));
  const active = shown.filter((i) => originKindOf(i) !== "deny" && i.status !== "revoked");
  ctx.summaryEl.replaceChildren();
  const total = el("span"); total.append(el("b", "", ui("workbench.authorization.sum-total", { count: active.length })));
  ctx.summaryEl.append(total);
  for (const [kind, icName] of [["hand", "user"], ["install", "package"], ["approve", "check"]] as const) {
    const span = el("span");
    span.append(authIcon(icName), document.createTextNode(ui(ORIGIN_WORD[kind]) + " "), el("b", "", String(active.filter((i) => originKindOf(i) === kind).length)));
    ctx.summaryEl.append(span);
  }
  ctx.list.replaceChildren();
  const order: [ReturnType<typeof groupKindOf>, string, string | null][] = [
    ["folders", ui("workbench.authorization.grp-folders"), null],
    ["ai", ui("workbench.authorization.grp-ai"), ui("workbench.authorization.grp-ai-note")],
    ["plugins", ui("workbench.authorization.grp-plugins"), ui("workbench.authorization.grp-plugins-note")],
    ["ext", ui("workbench.authorization.grp-ext"), null],
    ["time", ui("workbench.authorization.grp-time"), null],
    ["deny", ui("workbench.authorization.grp-deny"), null],
  ];
  let renderedGroups = 0;
  for (const [grp, title, note] of order) {
    const rows = shown.filter((i) => groupKindOf(i) === grp);
    if (!rows.length) continue;
    renderedGroups++;
    const tpl = ctx.root.querySelector<HTMLTemplateElement>("template[data-authorization-group-template]")!;
    const section = tpl.content.firstElementChild!.cloneNode(true) as HTMLElement;
    section.dataset.authorizationGroup = grp;
    if (grp === "folders") { section.classList.add("local-directory-settings"); section.dataset.localDirectorySettings = ""; }
    const heading = section.querySelector("h2");
    if (heading) heading.textContent = grp === "folders" ? ui("workbench.settings-local-directories.local-folders") : title;
    const card = section.querySelector("div")!;
    if (card) card.classList.add("up-perm-card");
    for (const item of rows) card.append(buildAuthRow(ctx, grp, item));
    if (note) card.append(el("p", "up-grant-note", note));
    ctx.list.append(section);
  }
  const isEmpty = renderedGroups === 0, loadFailed = ctx.authFailed || ctx.dirFailed || ctx.ownersFailed;
  const hasFilter = Boolean(ctx.search.value.trim() || ctx.originFilter.value || ctx.owner.value);
  if (isEmpty && loadFailed) { ctx.emptyEl.hidden = true; if (ctx.authFailed || ctx.dirFailed || ctx.allOwnersFailed) ctx.summaryEl.replaceChildren(); return; }
  ctx.emptyEl.hidden = !isEmpty || hasFilter;
  if (isEmpty && hasFilter) ctx.list.append(muted(ui("workbench.authorization.empty")));
}

function paintProjectRules(ctx: AuthCtx) {
  const ui = globalThis.t.text, pid = ctx.activeProjectId();
  if (!pid) { ctx.rulesSection.hidden = true; return; }
  ctx.ruleForm.hidden = ctx.rulesErrorReason !== null;
  if (ctx.rulesErrorReason !== null) { ctx.ruleStatus.hidden = true; ctx.rulesSection.hidden = false; ctx.ruleSwitch.disabled = true; ctx.ruleList.replaceChildren(); problem(ctx.ruleError, ctx.rulesErrorReason); return; }
  if (!ctx.policy) { ctx.rulesSection.hidden = true; return; }
  ctx.ruleError.hidden = true; ctx.rulesSection.hidden = false;
  ctx.ruleSwitch.checked = Boolean(ctx.policy.project_default_requires_person);
  ctx.ruleSwitch.disabled = ctx.saving;
  ctx.ruleList.replaceChildren();
  const scopeName = (kind: string) =>
    ui(
      kind === "project_default"
        ? "workbench.authorization.project-default"
        : kind === "ancestor_minimum"
          ? "workbench.authorization.ancestor-minimum"
          : "workbench.authorization.object-rule",
    );
  const ruleName = (r: Rule) =>
    r.scope.kind === "project_default"
      ? r.owner_title || ui("workbench.authorization.project-default")
      : [scopeName(r.scope.kind), r.owner_title || ui("workbench.authorization.object-rule")]
          .filter(Boolean)
          .join(" · ");
  for (const rule of (ctx.policy.rules || []).filter((r) => r.state === "active" && r.scope.kind !== "project_default")) {
    const rowEl = el("div", "up-grant up-rule-row"),
      copy = el("span", "up-grant-copy");
    const hintText =
      ui(
        rule.requires_person
          ? "workbench.authorization.person-required"
          : "workbench.authorization.no-extra-rule",
      ) + (rule.created_at ? " · " + authDate(rule.created_at) : "");
    copy.append(el("strong", "", ruleName(rule)), el("span", "up-grant-hint", hintText));
    rowEl.append(copy, button(ui("workbench.authorization.revoke"), () => void ctx.submitRule({ kind: "withdraw", id: rule.id }), "ghost", "sm"));
    ctx.ruleList.append(rowEl);
  }
}

async function loadReviewHistory(ctx: AuthCtx, take?: number) {
  const ui = globalThis.t.text, rgen = ++ctx.reviewsGeneration;
  const retry = () => button(ui("common.control.retry"), () => void ctx.loadReviews(take));
  const warn = (message: string) => ctx.reviewsBody.append(el("p", "settings-form-error", message, { role: "alert" }), retry());
  ctx.reviewsLoaded = false;
  authBusy(ctx.reviewsBody, true);
  ctx.reviewsBody.replaceChildren(muted(ui("workbench.authorization.loading")));
  try {
    const params = ctx.query();
    if (take) params.set("take", String(take));
    const history = await authRequest<Reviews>(params, "/reviews");
    if (rgen !== ctx.reviewsGeneration || !ctx.current()) return;
    ctx.reviewsBody.replaceChildren();
    if (!Array.isArray(history?.rows) || history.rows.some(row => typeof row?.phase !== "string" || !row.phase.trim())) {
      warn(ui("workbench.authorization.review-unavailable"));
      return;
    }
    if (history.incomplete) warn(ui("workbench.authorization.review-incomplete"));
    ctx.reviewsLoaded = !history.incomplete;
    if (!history.rows.length) {
      if (!history.incomplete) ctx.reviewsBody.append(muted(ui("workbench.authorization.review-empty")));
      return;
    }
    const ul = el("ul", "up-reviews-list");
    for (const item of history.rows) {
      const li = el("li", "up-review-row"), main = el("div", "up-review-main");
      const meta = [ctx.projectLabelOf(item.project_id), item.phase, item.source, authDate(item.at)]
        .filter(Boolean)
        .join(" · ");
      main.append(el("strong", "", item.title), el("span", "up-grant-hint", meta));
      li.append(main); ul.append(li);
    }
    ctx.reviewsBody.append(ul);
    if (history.omitted) {
      const more = Math.min(100, history.omitted);
      ctx.reviewsBody.append(button(ui("workbench.authorization.review-omitted", { count: more }), () => void loadReviewHistory(ctx, history.rows.length + more)));
    }
  } catch (failure) {
    if (rgen !== ctx.reviewsGeneration || !ctx.current()) return;
    ctx.reviewsBody.replaceChildren();
    const err = el("p", "settings-form-error", "", { role: "alert" }); problem(err, failure); ctx.reviewsBody.append(err, retry());
  } finally { if (rgen === ctx.reviewsGeneration) authBusy(ctx.reviewsBody, false); }
}

async function loadAuthData(ctx: AuthCtx) {
  const ui = globalThis.t.text;
  syncScopeUi(ctx);
  const next = ++ctx.generation, { policy, grants, dirGrants } = ctx;
  ctx.banner.hidden = true;
  if (ctx.ruleError) ctx.ruleError.hidden = true;
  authBusy(ctx.list, true);
  ctx.reviewsLoaded = false;
  if (ctx.reviewsDisclosure?.open) void ctx.loadReviews();
  try {
    const params = ctx.query();
    if (ctx.owner.value) params.set("owner", ctx.owner.value);
    if (ctx.owner.value === "mcp-client" && ctx.client.value) params.set("client", ctx.client.value);
    const pid = ctx.activeProjectId();
    const [authRes, dirRes, rulesRes, tierRes, contextRes] = await Promise.allSettled([
      authRequest<AuthorizationList>(params),
      molisWorkRequest<{ grants: DirectoryGrant[] }>("/api/host/directory-grants"),
      pid ? authRequest<Policy>(new URLSearchParams({ project: pid }), "/project-rules") : Promise.resolve(null),
      ctx.commandTier.read(pid),
      ctx.pluginContext.read(),
    ]);
    if (next !== ctx.generation || !ctx.current()) return;
    // A revoke or a narrower grant was confirmed while this snapshot was in flight.
    if (ctx.grants !== grants || ctx.dirGrants !== dirGrants) return ctx.load();
    ctx.authFailed = ctx.dirFailed = ctx.ownersFailed = ctx.allOwnersFailed = false;
    ctx.rulesErrorReason = null;
    if (authRes.status === "fulfilled") {
      const answer = authRes.value, last = ctx.client.value;
      ctx.client.replaceChildren(new Option(ui("workbench.authorization.all-clients"), ""));
      for (const item of answer.clients || []) ctx.client.add(new Option(item.title, item.id));
      ctx.client.value = (answer.clients || []).some((item) => item.id === last) ? last : "";
      ctx.grants = answer.entries || [];
      const failed = (answer.owners || []).filter((item) => item.state === "failed");
      ctx.ownersFailed = failed.length > 0;
      ctx.allOwnersFailed = failed.length > 0 && failed.length === (answer.owners || []).length;
      if (failed.length) {
        ctx.banner.textContent = ctx.allOwnersFailed ? ui("workbench.authorization.failed") : ui("workbench.authorization.partial", { owners: globalThis.listArg(failed.map((item) => ui(OWNER_WORD[item.owner]))) });
        ctx.banner.hidden = false;
      }
    } else { ctx.grants = []; ctx.authFailed = true; problem(ctx.banner, authRes.reason); }
    if (dirRes.status === "fulfilled") ctx.dirGrants = Array.isArray(dirRes.value?.grants) ? dirRes.value.grants : [];
    else { ctx.dirGrants = []; ctx.dirFailed = true; if (ctx.banner.hidden) problem(ctx.banner, dirRes.reason); }
    if (ctx.policy === policy) {
      if (rulesRes.status === "fulfilled") ctx.policy = rulesRes.value;
      else { ctx.policy = null; ctx.rulesErrorReason = rulesRes.reason; }
    }
    syncScopeUi(ctx); paintAuthList(ctx); paintProjectRules(ctx); ctx.commandTier.show(tierRes); ctx.pluginContext.show(contextRes);
  } finally { if (next === ctx.generation) authBusy(ctx.list, false); }
}

function mount(root: HTMLElement, retain?: SettingsEmbed["retain"]) {
  const events = new AbortController();
  root.dataset.bound = "true";
  const part = <T extends HTMLElement = HTMLElement>(name: string) => root.querySelector<T>(attr(name))!;
  const ui = globalThis.t.text;
  const project = part<HTMLSelectElement>("project");
  let scope = project.value;
  const ctx: AuthCtx = {
    root, list: part("list"), detail: part("detail"), banner: part("error"), summaryEl: part("summary"), emptyEl: part("empty"),
    project, owner: part<HTMLSelectElement>("owner"), client: part<HTMLSelectElement>("client"), search: part<HTMLInputElement>("search"),
    originFilter: part<HTMLSelectElement>("origin"), scopeBar: part("scope-bar"),
    rulesSection: part("rules-section"), ruleForm: part("rule-form"), ruleList: part("rule-list"),
    ruleSwitch: part<HTMLInputElement>("default-switch"), ruleError: part("rule-error"), ruleStatus: part("rule-status"),
    reviewsDisclosure: part<HTMLDetailsElement>("reviews-disclosure"), reviewsBody: part("reviews-body"),
    commandTier: commandTierView(part, (p, change) => authRequest<CommandTierState>(new URLSearchParams({ project: p }), "/command-tier", change ? { method: "POST", body: change } : undefined)),
    pluginContext: pluginContextView(part),
    current: () => retain ? !events.signal.aborted : root.isConnected,
    get narrow() { return narrow; },
    grants: [], dirGrants: [], policy: null, authFailed: false, dirFailed: false, ownersFailed: false, allOwnersFailed: false,
    rulesErrorReason: null, generation: 0, detailGeneration: 0, reviewsGeneration: 0, saving: false, reviewsLoaded: false,
    activeProjectId: () => (isProjectValue(project.value) ? project.value : null),
    projectLabelOf: (id) => (!id ? "" : [...project.options].find((o) => o.value === id)?.textContent || id),
    query() {
      const params = new URLSearchParams();
      if (project.value === "home") params.set("project", "");
      else if (isProjectValue(project.value)) params.set("project", project.value);
      return params;
    },
    revokeRow(item, trigger) {
      return save(async current => {
        trigger.disabled = true; ctx.banner.hidden = true;
        if (item.kind === "directory-grant") {
          await molisWorkRequest("/api/host/directory-grants/grant/" + encodeURIComponent(item.id), {
            method: "DELETE",
          });
          if (current()) ctx.dirGrants = ctx.dirGrants.filter((g) => g.grant_id !== item.id);
        } else {
          const saved = await authRequest(ctx.query(), "", {
            method: "POST",
            body: { owner: item.owner, id: item.id, expected: item.expected, kind: "revoke" },
          });
          if (current()) ctx.grants = ctx.grants.map((g) => (authIdentity(g) === authIdentity(saved) ? saved : g));
        }
        window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
        if (!current()) return;
        // Work that already went to that plugin is its own and goes on (S-agent-handover); everything else of a permission taken back stops.
        window.molisToast?.(groupKindOf(item) === "deny" ? ui("workbench.authorization.restriction-removed", { title: item.title })
          : item.kind !== "directory-grant" && item.owner === "plugin-handover" ? ui("workbench.authorization.revoked-toast-handover", { title: item.title })
          : ui("workbench.authorization.revoked-toast", { title: item.title }));
        paintAuthList(ctx);
      }, failure => { problem(ctx.banner, failure); trigger.disabled = false; });
    },
    async openNarrow(selected) {
      const next = ++ctx.detailGeneration, params = ctx.query();
      ctx.detail.hidden = false; ctx.detail.replaceChildren(muted(ui("workbench.authorization.loading"))); authBusy(ctx.detail, true);
      params.set("owner", selected.owner); params.set("id", selected.id);
      try {
        const current = await authRequest(params);
        if (next !== ctx.detailGeneration || !ctx.current()) return;
        ctx.narrow.paintNarrowDetail(current);
        if (root.isConnected) ctx.detail.focus({ preventScroll: true });
      } catch (failure) {
        if (next === ctx.detailGeneration && ctx.current()) { ctx.detail.replaceChildren(el("p", "settings-form-error", "", { role: "alert" })); problem(ctx.detail.firstChild as HTMLElement, failure); }
      } finally { if (next === ctx.detailGeneration) authBusy(ctx.detail, false); }
    },
    async submitRule(body) {
      const pid = ctx.activeProjectId();
      if (!pid || !ctx.policy) return;
      const previousChecked = Boolean(ctx.policy.project_default_requires_person);
      await save(async current => {
        ctx.ruleError.hidden = true; ctx.ruleStatus.hidden = true;
        const policy = await authRequest<Policy>(new URLSearchParams({ project: pid }), "/project-rules", { method: "POST", body });
        if (!current()) return;
        ctx.policy = policy;
        ctx.ruleStatus.textContent = ui("workbench.authorization.updated"); ctx.ruleStatus.hidden = false; paintProjectRules(ctx);
      }, failure => { problem(ctx.ruleError, failure); if (body.kind === "set") ctx.ruleSwitch.checked = previousChecked; });
    },
    loadReviews: (take) => loadReviewHistory(ctx, take),
    load() {
      if (scope !== project.value) {
        scope = project.value;
        ctx.policy = null; ctx.grants = []; ctx.dirGrants = [];
        ctx.rulesSection.hidden = ctx.ruleStatus.hidden = ctx.emptyEl.hidden = ctx.detail.hidden = true;
        ctx.list.replaceChildren(); ctx.summaryEl.replaceChildren(); ctx.detail.replaceChildren();
        ++ctx.detailGeneration;
        ++ctx.reviewsGeneration;
        ctx.reviewsBody.replaceChildren();
      }
      return loadAuthData(ctx);
    },
  };
  async function save(run: (current: () => boolean) => Promise<void>, failed: (error: unknown) => void) {
    if (ctx.saving) return;
    const { generation } = ctx;
    const current = () => ctx.current() && ctx.generation === generation;
    ctx.saving = ctx.ruleSwitch.disabled = true;
    try { await run(current); }
    catch (error) { if (current()) failed(error); }
    finally {
      ctx.saving = false;
      ctx.ruleSwitch.disabled = !ctx.policy;
      // A read started during the write could have returned the old state, even after switching away and back.
      if (ctx.current() && generation !== ctx.generation) void ctx.load();
    }
  }
  const narrow = narrowView(ctx.detail, (current, keep) => {
    const { detailGeneration } = ctx;
    const sameDetail = () => ctx.detailGeneration === detailGeneration && !ctx.detail.hidden;
    return save(async visible => {
      const saved = await authRequest(ctx.query(), "", { method: "POST", body: { owner: current.owner, id: current.id, expected: current.expected, kind: "narrow", keep } });
      window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
      if (!visible()) return;
      ctx.grants = ctx.grants.map((g) => (authIdentity(g) === authIdentity(saved) ? saved : g));
      paintAuthList(ctx);
      if (sameDetail()) ctx.narrow.paintNarrowDetail(saved, ui("workbench.authorization.updated"));
    }, failure => { if (sameDetail()) ctx.narrow.report(failure); });
  });
  const submitDefault = () => { if (ctx.policy) void ctx.submitRule({ kind: "set", scope: { kind: "project_default" }, requires_person: ctx.ruleSwitch.checked }); };
  ctx.ruleSwitch?.addEventListener("change", submitDefault);
  ctx.ruleForm?.addEventListener("submit", (event) => { event.preventDefault(); submitDefault(); });
  ctx.reviewsDisclosure?.addEventListener("toggle", () => { if (ctx.reviewsDisclosure.open && !ctx.reviewsLoaded) void ctx.loadReviews(); });
  if (ctx.scopeBar) {
    let lastProject = isProjectValue(project.value) ? project.value : [...project.options].find(o => isProjectValue(o.value))?.value;
    project.addEventListener("change", () => { if (isProjectValue(project.value)) lastProject = project.value; });
    for (const btn of ctx.scopeBar.querySelectorAll<HTMLElement>("[data-authorization-scope]")) {
      btn.addEventListener("click", () => {
        const target = btn.dataset.authorizationScope;
        if (target === "all") project.value = "";
        else if (target === "device") project.value = "device";
        else if (target === "home") project.value = "home";
        else if (target === "space" && lastProject) project.value = lastProject;
        void ctx.load();
      });
    }
  }
  for (const select of [project, ctx.owner, ctx.client]) select.addEventListener("change", () => void ctx.load());
  ctx.originFilter.addEventListener("change", () => paintAuthList(ctx));
  ctx.search.addEventListener("input", () => paintAuthList(ctx));
  part("reload").addEventListener("click", () => void ctx.load());
  let pending = false;
  const refresh = () => {
    if (ctx.saving) return;
    if (!ctx.current()) { events.abort(); return; }
    pending = !root.isConnected;
    if (!pending) void ctx.load();
  };
  window.addEventListener("molis:authorization-changed", refresh, { signal: events.signal });
  retain?.({ onShow() { if (pending) refresh(); }, dispose() { events.abort(); } });
  syncScopeUi(ctx);
  void ctx.load();
}
