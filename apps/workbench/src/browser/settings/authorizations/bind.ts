import type { AuthorizationDefault, AuthorizationDefaultKind, AuthorizationEntry, AuthorizationList, AuthorizationOwner } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PermissionAnswer } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { UiRequestInit } from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  ProjectApprovalRulePage,
  ProjectApprovalRule,
} from "@molis-ai/molis-work-contracts/services/project-approvals";
import { findPage, type SettingsContainer } from "../elements.js";
import {
  ANSWER_WORD,
  answerSelect,
  button,
  commandTierView,
  el,
  groupIconOf,
  groupKindOf,
  muted,
  problem,
  scopeKindOf,
  type CommandTierState,
  type GroupKind,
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
  rows: { title: string; project_id: string | null; decision: string; source?: string; person: string; at: string }[];
}

declare global {
  var molisWorkBindAuthorizationSettings: (container?: SettingsContainer) => void;
}

const attr = (name: string) => "[data-authorization-" + name + "]";
export function bindAuthorizationSettings(container: SettingsContainer = document) {
  const root = findPage(container, attr("settings"));
  if (!root || root.dataset.bound) return;
  mount(root);
}

const AUTH_PATH = "/api/settings/authorizations";
const authWho = (value: string) => (value === "local:person" || value === "web-user" ? globalThis.t.text("workbench.common.label") : value);
const authLower = (value: unknown) => String(value || "").toLocaleLowerCase();
const authIcon = (name: string) => {
  const s = el("span", "up-ic");
  s.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-' + name + '"></use></svg>';
  return s;
};
const authDate = (at: string | null) => (at ? format.date(at, "datetime") : "");
const authBusy = (node: HTMLElement, on: boolean) => (on ? node.setAttribute("aria-busy", "true") : node.removeAttribute("aria-busy"));
const authIdentity = (item: { owner: AuthorizationOwner | "local-directory"; id: string }) => JSON.stringify([item.owner, item.id]);
const isProjectValue = (v: string) => Boolean(v && v !== "home" && v !== "device");
const dirWhen = (value: string) =>
  value ? globalThis.t.text("common.generated.formatted", { value: { kind: "date", at: value, style: "datetime-with-seconds" } }) : "";
const authRequest = <T>(params: URLSearchParams, suffix = "", options?: UiRequestInit) =>
  molisWorkRequest<T>(AUTH_PATH + suffix + (params.toString() ? "?" + params : ""), options);

type AuthRow = ReturnType<typeof buildUnifiedRows>[number];
type AnswerRow = Extract<AuthRow, { kind: "answer" }>;
interface AuthCtx {
  root: HTMLElement;
  list: HTMLElement;
  banner: HTMLElement;
  summaryEl: HTMLElement;
  emptyEl: HTMLElement;
  project: HTMLSelectElement;
  owner: HTMLSelectElement;
  client: HTMLSelectElement;
  search: HTMLInputElement;
  answerFilter: HTMLSelectElement;
  defaultsBody: HTMLElement;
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
  grants: readonly AuthorizationEntry[];
  defaults: readonly AuthorizationDefault[];
  dirGrants: DirectoryGrant[];
  policy: Policy | null;
  authFailed: boolean;
  dirFailed: boolean;
  rulesErrorReason: unknown;
  generation: number;
  reviewsGeneration: number;
  saving: boolean;
  reviewsLoaded: boolean;
  activeProjectId(): string | null;
  projectLabelOf(id: string | null): string;
  query(): URLSearchParams;
  /** Gives a row another answer; null takes it away. */
  answer(item: AnswerRow, answer: PermissionAnswer | null): Promise<void>;
  answerKind(kind: AuthorizationDefaultKind, answer: PermissionAnswer | null): Promise<void>;
  forgetFolder(item: Extract<AuthRow, { kind: "directory-grant" }>): Promise<void>;
  submitRule(body: { kind: "withdraw"; id: string } | { kind: "set"; scope: { kind: "project_default" }; requires_person: boolean }): Promise<void>;
  loadReviews(take?: number): Promise<void>;
  load(): Promise<void>;
}

function buildUnifiedRows(ctx: AuthCtx) {
  const ui = globalThis.t.text;
  const dirRows = ctx.dirGrants.map((g) => ({
    kind: "directory-grant" as const,
    owner: "local-directory" as const,
    id: g.grant_id,
    title: g.root,
    hint: (g.project_id ? g.project_name : g.every_space ? ui("workbench.authorization.scope-home") : ui("workbench.authorization.scope-device")) + (g.granted_at ? " · " + authDate(g.granted_at) : ""),
    project_id: g.project_id || null,
    every_space: Boolean(g.every_space),
    answer: "allow" as const,
    raw: g,
  }));
  const answerRows = ctx.grants.map((g) => ({
    kind: "answer" as const,
    owner: g.owner,
    id: g.id,
    title: g.title,
    // Whose it is, unless the row is about them; where it holds; what else is to know of it.
    hint: [g.actor === g.title ? "" : g.actor, g.project_id ? ctx.projectLabelOf(g.project_id) : g.answers.length && scopeKindOf(g) === "home" ? ui("workbench.authorization.scope-home") : "", g.scope[0] === g.title ? "" : g.scope[0] ?? "", g.reason ?? "",
      g.recent_use_at ? ui("workbench.authorization.last-used", { at: { kind: "date", at: g.recent_use_at, style: "datetime" } }) : ""].filter((part, at, all) => part && all.indexOf(part) === at).join(" · "),
    project_id: g.project_id,
    answer: g.answer,
    raw: g,
  }));
  return [...dirRows, ...answerRows];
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
  if (ctx.answerFilter.value && item.answer !== ctx.answerFilter.value) return false;
  const needle = authLower(ctx.search.value.trim());
  if (needle) {
    const hay = [item.title, item.hint, ...(item.kind === "answer" ? [item.raw.actor, ...item.raw.scope] : [])].map(authLower).join(" ");
    if (!hay.includes(needle)) return false;
  }
  return true;
}

function buildDirGrantCopy(g: DirectoryGrant) {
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

function buildAuthRow(ctx: AuthCtx, grp: GroupKind, item: AuthRow) {
  const ui = globalThis.t.text, isDir = item.kind === "directory-grant";
  const rowEl = el("div", isDir ? "up-grant authorization-row local-directory-grant" : "up-grant authorization-row");
  rowEl.dataset.authorizationRow = authIdentity(item);
  rowEl.dataset.answer = item.answer;
  if (isDir) rowEl.dataset.grantId = item.id;
  const tile = el("span", "up-grant-tile");
  tile.append(authIcon(groupIconOf(grp)));
  let copy: HTMLElement;
  if (isDir) copy = buildDirGrantCopy(item.raw);
  else {
    copy = el("span", "up-grant-copy");
    const strong = el("strong", "", item.title);
    if (item.owner === "uninstalled-plugin") strong.append(el("em", "up-away-tag", ui("workbench.authorization.gone-tag")));
    copy.append(strong, el("span", "up-grant-hint", item.hint));
  }
  const actions = el("div", "up-grant-actions");
  if (isDir) {
    const undo = button(ui("workbench.settings-local-directories.withdraw"), () => { undo.disabled = true; void ctx.forgetFolder(item); });
    undo.setAttribute("aria-label", ui("workbench.settings-local-directories.withdraw-named", { path: item.title }));
    undo.dataset.authorizationRevoke = "";
    actions.append(undo);
  } else if (item.raw.answers.length) {
    actions.append(answerSelect(item.title, item.answer, item.raw.answers, ui("workbench.authorization.answer-reset"), (answer) => void ctx.answer(item, answer)));
  } else if (item.raw.removable) {
    const undo = button(ui("workbench.authorization.revoke"), () => { undo.disabled = true; void ctx.answer(item, null); });
    undo.dataset.authorizationRevoke = "";
    actions.append(undo);
  }
  rowEl.append(tile, copy, actions);
  return rowEl;
}

const DEFAULT_WORD = {
  local_write: ["workbench.authorization.default-change", "workbench.authorization.default-change-hint"],
  external_send: ["workbench.authorization.default-send", "workbench.authorization.default-send-hint"],
  destructive: ["workbench.authorization.default-delete", "workbench.authorization.default-delete-hint"],
} as const satisfies Record<AuthorizationDefaultKind, readonly [string, string]>;

/** What goes for each kind of an AI's acts where nothing was said of the act itself. Sending out and deleting ask on their own, so that is no choice beside the default. */
function paintDefaults(ctx: AuthCtx) {
  const ui = globalThis.t.text;
  ctx.defaultsBody.replaceChildren(...ctx.defaults.map(({ kind, answer, answers }) => {
    const [name, hint] = DEFAULT_WORD[kind], row = el("div", "up-grant"), copy = el("span", "up-grant-copy"), asks = kind !== "local_write";
    copy.append(el("strong", "", ui(name)), el("span", "up-grant-hint", ui(hint)));
    const select = answerSelect(ui(name), asks ? answer ?? "ask" : answer, answers, asks ? undefined : ui("workbench.authorization.answer-default"), (next) => void ctx.answerKind(kind, asks && next === "ask" ? null : next));
    select.dataset.authorizationDefault = kind;
    row.append(copy, select);
    return row;
  }));
}

/** Agreed to with a plugin's install: it stands as long as the plugin does. */
const comesWithPlugin = (item: AuthRow) => item.kind === "answer" && !item.raw.answers.length && !item.raw.removable;

function paintAuthList(ctx: AuthCtx) {
  const ui = globalThis.t.text, shown = buildUnifiedRows(ctx).filter((i) => rowMatchesFilters(ctx, i));
  ctx.summaryEl.replaceChildren(...(["allow", "ask", "deny"] as const).map((answer) => {
    const span = el("span");
    span.append(document.createTextNode(ui(ANSWER_WORD[answer]) + " "), el("b", "", String(shown.filter((i) => i.answer === answer && !comesWithPlugin(i)).length)));
    return span;
  }));
  ctx.list.replaceChildren();
  const order: [GroupKind, string, string | null][] = [
    ["folders", ui("workbench.settings-local-directories.local-folders"), null],
    ["ai", ui("workbench.authorization.grp-ai"), ui("workbench.authorization.grp-ai-note")],
    ["plugins", ui("workbench.authorization.grp-plugins"), ui("workbench.authorization.grp-plugins-note")],
    ["ext", ui("workbench.authorization.grp-ext"), null],
    ["time", ui("workbench.authorization.grp-time"), null],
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
    if (heading) heading.textContent = title;
    const card = section.querySelector("div")!;
    if (card) card.classList.add("up-perm-card");
    for (const item of rows) if (!comesWithPlugin(item)) card.append(buildAuthRow(ctx, grp, item));
    // What came with the plugins is no choice here: one line that opens, not a row for each.
    const fixed = rows.filter(comesWithPlugin);
    if (fixed.length) {
      const fold = el("details", "mw-disclosure authorization-installed");
      fold.open = Boolean(ctx.search.value.trim());
      fold.append(el("summary", "", ui("workbench.authorization.plugins-installed", { count: fixed.length })), ...fixed.map((item) => buildAuthRow(ctx, grp, item)));
      card.append(fold);
    }
    if (note) card.append(el("p", "up-grant-note", note));
    ctx.list.append(section);
  }
  const isEmpty = renderedGroups === 0;
  const hasFilter = Boolean(ctx.search.value.trim() || ctx.answerFilter.value || ctx.owner.value);
  if (isEmpty && (ctx.authFailed || ctx.dirFailed)) { ctx.emptyEl.hidden = true; ctx.summaryEl.replaceChildren(); return; }
  ctx.emptyEl.hidden = !isEmpty || hasFilter;
  if (isEmpty && hasFilter) ctx.list.append(muted(ui("workbench.authorization.empty")));
}

function paintProjectRules(ctx: AuthCtx) {
  const ui = globalThis.t.text, pid = ctx.activeProjectId();
  if (!pid) { ctx.rulesSection.hidden = true; return; }
  if (ctx.rulesErrorReason !== null) { ctx.rulesSection.hidden = false; ctx.ruleSwitch.disabled = true; ctx.ruleList.replaceChildren(); problem(ctx.ruleError, ctx.rulesErrorReason); return; }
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
  authBusy(ctx.reviewsBody, true);
  ctx.reviewsBody.replaceChildren(muted(ui("workbench.authorization.loading")));
  try {
    const params = ctx.query();
    if (take) params.set("take", String(take));
    const history = await authRequest<Reviews>(params, "/reviews");
    if (rgen !== ctx.reviewsGeneration || !ctx.root.isConnected) return;
    ctx.reviewsLoaded = true; ctx.reviewsBody.replaceChildren();
    if (!history.rows?.length) { ctx.reviewsBody.append(muted(ui("workbench.authorization.review-empty"))); return; }
    const ul = el("ul", "up-reviews-list");
    for (const item of history.rows) {
      const li = el("li", "up-review-row"), main = el("div", "up-review-main");
      const decisionText =
        item.decision === "approved" || item.decision === "approve" || item.decision === "allow"
          ? ui("workbench.authorization.review-approved")
          : item.decision === "rejected" || item.decision === "reject" || item.decision === "deny"
            ? ui("workbench.authorization.review-rejected")
            : ui("workbench.authorization.review-other");
      const meta = [ctx.projectLabelOf(item.project_id), decisionText, item.source || authWho(item.person), authDate(item.at)]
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
    if (rgen !== ctx.reviewsGeneration || !ctx.root.isConnected) return;
    ctx.reviewsBody.replaceChildren();
    const err = el("p", "settings-form-error", "", { role: "alert" }); problem(err, failure); ctx.reviewsBody.append(err);
  } finally { if (rgen === ctx.reviewsGeneration) authBusy(ctx.reviewsBody, false); }
}

async function loadAuthData(ctx: AuthCtx) {
  const ui = globalThis.t.text;
  syncScopeUi(ctx);
  const next = ++ctx.generation;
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
    if (next !== ctx.generation || !ctx.root.isConnected) return;
    ctx.authFailed = ctx.dirFailed = false;
    ctx.rulesErrorReason = null;
    if (authRes.status === "fulfilled") {
      const answer = authRes.value, last = ctx.client.value;
      ctx.client.replaceChildren(new Option(ui("workbench.authorization.all-clients"), ""));
      for (const item of answer.clients || []) ctx.client.add(new Option(item.title, item.id));
      ctx.client.value = (answer.clients || []).some((item) => item.id === last) ? last : "";
      ctx.grants = answer.entries;
      ctx.defaults = answer.defaults;
    } else { ctx.grants = []; ctx.defaults = []; ctx.authFailed = true; problem(ctx.banner, authRes.reason); }
    if (dirRes.status === "fulfilled") ctx.dirGrants = Array.isArray(dirRes.value?.grants) ? dirRes.value.grants : [];
    else { ctx.dirGrants = []; ctx.dirFailed = true; if (ctx.banner.hidden) problem(ctx.banner, dirRes.reason); }
    if (rulesRes.status === "fulfilled") ctx.policy = rulesRes.value;
    else { ctx.policy = null; ctx.rulesErrorReason = rulesRes.reason; }
    syncScopeUi(ctx); paintDefaults(ctx); paintAuthList(ctx); paintProjectRules(ctx); ctx.commandTier.show(tierRes); ctx.pluginContext.show(contextRes);
  } finally { if (next === ctx.generation) authBusy(ctx.list, false); }
}

function mount(root: HTMLElement) {
  root.dataset.bound = "true";
  const part = <T extends HTMLElement = HTMLElement>(name: string) => root.querySelector<T>(attr(name))!;
  const ui = globalThis.t.text;
  const project = part<HTMLSelectElement>("project");
  const ctx: AuthCtx = {
    root, list: part("list"), banner: part("error"), summaryEl: part("summary"), emptyEl: part("empty"),
    project, owner: part<HTMLSelectElement>("owner"), client: part<HTMLSelectElement>("client"), search: part<HTMLInputElement>("search"),
    answerFilter: part<HTMLSelectElement>("answer"), defaultsBody: part("defaults"), scopeBar: part("scope-bar"),
    rulesSection: part("rules-section"), ruleForm: part("rule-form"), ruleList: part("rule-list"),
    ruleSwitch: part<HTMLInputElement>("default-switch"), ruleError: part("rule-error"), ruleStatus: part("rule-status"),
    reviewsDisclosure: part<HTMLDetailsElement>("reviews-disclosure"), reviewsBody: part("reviews-body"),
    commandTier: commandTierView(part, (p, change) => authRequest<CommandTierState>(new URLSearchParams({ project: p }), "/command-tier", change ? { method: "POST", body: change } : undefined)),
    pluginContext: pluginContextView(part),
    grants: [], defaults: [], dirGrants: [], policy: null, authFailed: false, dirFailed: false,
    rulesErrorReason: null, generation: 0, reviewsGeneration: 0, saving: false, reviewsLoaded: false,
    activeProjectId: () => (isProjectValue(project.value) ? project.value : null),
    projectLabelOf: (id) => (!id ? "" : [...project.options].find((o) => o.value === id)?.textContent || id),
    query() {
      const params = new URLSearchParams();
      if (project.value === "home") params.set("project", "");
      else if (isProjectValue(project.value)) params.set("project", project.value);
      return params;
    },
    async answer(item, answer) {
      await save(async () => {
        const { entry } = await authRequest<{ entry: AuthorizationEntry | null }>(ctx.query(), "", { method: "POST", body: { owner: item.owner, id: item.id, expected: item.raw.expected, answer } });
        ctx.grants = ctx.grants.flatMap((g) => (g === item.raw ? (entry ? [entry] : []) : [g]));
        // Work that already went to that plugin is its own and goes on (S-agent-handover); everything else of a permission taken back stops.
        told(answer === null && !item.raw.answers.length
          ? ui(item.owner === "plugin-handover" ? "workbench.authorization.revoked-toast-handover" : "workbench.authorization.revoked-toast", { title: item.title }) : changed(item.title, answer));
      });
    },
    async answerKind(kind, answer) {
      await save(async () => {
        await authRequest(ctx.query(), "", { method: "POST", body: { default: kind, answer } });
        ctx.defaults = ctx.defaults.map((row) => (row.kind === kind ? { ...row, answer } : row));
        told(changed(ui(DEFAULT_WORD[kind][0]), kind === "local_write" ? answer : answer ?? "ask"));
      });
    },
    async forgetFolder(item) {
      await save(async () => {
        await molisWorkRequest("/api/host/directory-grants/grant/" + encodeURIComponent(item.id), { method: "DELETE" });
        ctx.dirGrants = ctx.dirGrants.filter((g) => g.grant_id !== item.id);
        told(ui("workbench.authorization.revoked-toast", { title: item.title }));
      });
    },
    async submitRule(body) {
      const pid = ctx.activeProjectId();
      if (!pid || ctx.saving || !ctx.policy) return;
      const previousChecked = Boolean(ctx.policy.project_default_requires_person);
      ctx.saving = true; ctx.ruleSwitch.disabled = true; ctx.ruleError.hidden = true; ctx.ruleStatus.hidden = true;
      try {
        ctx.policy = await authRequest<Policy>(new URLSearchParams({ project: pid }), "/project-rules", { method: "POST", body });
        ctx.ruleStatus.textContent = ui("workbench.authorization.updated"); ctx.ruleStatus.hidden = false; paintProjectRules(ctx);
      } catch (failure) { problem(ctx.ruleError, failure); if (body.kind === "set") ctx.ruleSwitch.checked = previousChecked; }
      finally { ctx.saving = false; ctx.ruleSwitch.disabled = false; }
    },
    loadReviews: (take) => loadReviewHistory(ctx, take),
    load: () => loadAuthData(ctx),
  };
  const told = (words: string) => window.molisToast?.(words);
  const changed = (title: string, answer: PermissionAnswer | null) => ui("workbench.authorization.answered-toast", { title, answer: ui(answer ? ANSWER_WORD[answer] : "workbench.authorization.answer-default") });
  /** One change at a time. Whether it was saved or not, the page is drawn from what stands. */
  async function save(change: () => Promise<void>) {
    if (ctx.saving) return;
    ctx.saving = true; ctx.banner.hidden = true;
    try { await change(); window.dispatchEvent(new CustomEvent("molis:authorization-changed")); }
    catch (failure) { problem(ctx.banner, failure); if ((failure as { status?: number }).status === 409 || (failure as { status?: number }).status === 404) { ctx.saving = false; void ctx.load(); } }
    finally { ctx.saving = false; paintDefaults(ctx); paintAuthList(ctx); }
  }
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
  ctx.answerFilter.addEventListener("change", () => paintAuthList(ctx));
  ctx.search.addEventListener("input", () => paintAuthList(ctx));
  part("reload").addEventListener("click", () => void ctx.load());
  window.addEventListener("molis:authorization-changed", () => { if (root.isConnected && !ctx.saving) void ctx.load(); });
  syncScopeUi(ctx);
  void ctx.load();
}
