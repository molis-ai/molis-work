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
import { findPage, type SettingsContainer } from "../elements.js";
import { commandTierView, type CommandTierState } from "./command-tier.js";
import { pluginContextView } from "./plugin-context.js";
import { el, button, muted, problem } from "./controls.js";
import { narrowView, type Keep } from "./narrow.js";
import { isUninstalled, scopeKindOf, groupKindOf, originKindOf, groupIconOf } from "./groups.js";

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

function mount(root: HTMLElement) {
  root.dataset.bound = "true";
  const part = <T extends HTMLElement = HTMLElement>(name: string) => root.querySelector<T>(attr(name))!;
  const list = part("list"),
    detail = part("detail"),
    banner = part("error");
  const summaryEl = part("summary"),
    emptyEl = part("empty");
  const project = part<HTMLSelectElement>("project"),
    owner = part<HTMLSelectElement>("owner"),
    client = part<HTMLSelectElement>("client"),
    search = part<HTMLInputElement>("search"),
    originFilter = part<HTMLSelectElement>("origin");
  const scopeBar = part("scope-bar"),
    spacePill = part("space-pill");
  const rulesSection = part("rules-section"),
    ruleForm = part("rule-form"),
    ruleList = part("rule-list");
  const ruleSwitch = part<HTMLInputElement>("default-switch"),
    ruleError = part("rule-error"),
    ruleStatus = part("rule-status");
  const reviewsDisclosure = part<HTMLDetailsElement>("reviews-disclosure"),
    reviewsBody = part("reviews-body");
  const OWNER_WORD = {
    "work-delegation": "workbench.authorization.work-delegation",
    "desktop-app": "workbench.authorization.desktop-app",
    command: "workbench.authorization.command",
    browser: "workbench.authorization.browser",
    "mcp-client": "workbench.authorization.mcp-client",
    "assistant-policy": "workbench.authorization.assistant-policy",
    "uninstalled-plugin": "workbench.authorization.uninstalled-plugin",
    "unsandboxed-commands": "workbench.authorization.unsandboxed-commands",
  };
  const ORIGIN_WORD = {
    hand: "workbench.authorization.origin-hand",
    install: "workbench.authorization.origin-install",
    approve: "workbench.authorization.origin-approve",
    deny: "workbench.authorization.origin-deny",
  };
  const ui = globalThis.t.text;
  const who = (value: string) =>
    value === "local:person" || value === "web-user" ? ui("workbench.common.label") : value;
  const lower = (value: unknown) => String(value || "").toLocaleLowerCase();
  const iconSvg = (name: string) => {
    const s = el("span", "up-ic");
    s.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-' + name + '"></use></svg>';
    return s;
  };
  const date = (at: string | null) => (at ? format.date(at, "datetime") : "");
  const busy = (node: HTMLElement, on: boolean) =>
    on ? node.setAttribute("aria-busy", "true") : node.removeAttribute("aria-busy");
  const identity = (item: { owner: string; id: string }) => JSON.stringify([item.owner, item.id]);
  const path = "/api/settings/authorizations";
  const isProjectValue = (v: string) => Boolean(v && v !== "home" && v !== "device");
  const activeProjectId = () => (isProjectValue(project.value) ? project.value : null);
  const projectLabelOf = (id: string | null) => {
    if (!id) return "";
    const opt = [...project.options].find((o) => o.value === id);
    return opt ? opt.textContent : id;
  };

  let grants: readonly AuthorizationEntry[] = [],
    dirGrants: DirectoryGrant[] = [],
    policy: Policy | null = null;
  let authFailed = false,
    dirFailed = false,
    ownersFailed = false,
    allOwnersFailed = false,
    rulesErrorReason: unknown = null;
  let generation = 0,
    detailGeneration = 0,
    reviewsGeneration = 0,
    saving = false,
    reviewsLoaded = false;
  const dirWhen = (value: string) =>
    value
      ? ui("common.generated.formatted", { value: { kind: "date", at: value, style: "datetime-with-seconds" } })
      : "";
  const DIR_BY: Record<string, string> = {
    person: ui("workbench.settings-local-directories.page"),
    agent: ui("workbench.settings-local-directories.agent"),
    workflow: ui("workbench.settings-local-directories.workflow"),
    mcp: ui("workbench.settings-local-directories.external-client-mcp"),
    background: ui("workbench.settings-local-directories.background-scheduled-task"),
  };

  const query = () => {
    const params = new URLSearchParams();
    if (project.value === "home") params.set("project", "");
    else if (isProjectValue(project.value)) params.set("project", project.value);
    return params;
  };
  const request = <T = AuthorizationDetail>(params: URLSearchParams, suffix = "", options?: UiRequestInit) =>
    molisWorkRequest<T>(path + suffix + (params.toString() ? "?" + params : ""), options);
  const commandTier = commandTierView(part, (project, change) =>
    request<CommandTierState>(new URLSearchParams({ project }), "/command-tier", change ? { method: "POST", body: change } : undefined),
  );

  const pluginContext = pluginContextView(part);

  const syncScopeUi = () => {
    const val = project.value;
    const scope = !val ? "all" : val === "device" ? "device" : val === "home" ? "home" : "space";
    root.dataset.scope = scope;
    root.dataset.owner = owner.value;
    if (scopeBar) {
      for (const btn of scopeBar.querySelectorAll<HTMLElement>("[data-authorization-scope]")) {
        btn.setAttribute("aria-pressed", String(btn.dataset.authorizationScope === scope));
      }
      if (spacePill && isProjectValue(val)) spacePill.textContent = projectLabelOf(val);
    }
    const showClient = owner.value === "mcp-client";
    client.hidden = !showClient;
  };

  const unifiedRows = () => {
    const dirRows = dirGrants.map((g) => ({
      kind: "directory-grant" as const,
      owner: "local-directory",
      id: g.grant_id,
      title: g.root,
      hint:
        (g.project_id
          ? g.project_name
          : g.every_space
            ? ui("workbench.authorization.scope-home")
            : ui("workbench.authorization.scope-device")) + (g.granted_at ? " · " + date(g.granted_at) : ""),
      status: g.directory_status === "changed" ? "gone" : "active",
      project_id: g.project_id || null,
      every_space: Boolean(g.every_space),
      changes: ["revoke"],
      raw: g,
    }));
    // D-28: the consent to run commands without a sandbox is the platform's own record; it reads in the page's words.
    const unsandboxed = (g: { owner: string }) => g.owner === "unsandboxed-commands";
    const authRows = grants.map((g) => ({
      kind: "grant" as const,
      owner: g.owner,
      id: g.id,
      title: unsandboxed(g) ? ui("workbench.authorization.unsandboxed-commands-title") : g.title,
      hint: unsandboxed(g) ? ui("workbench.authorization.unsandboxed-commands-hint") : [
        g.project_id ? projectLabelOf(g.project_id) : "",
        g.reason || (g.scope && g.scope[0]) || "",
        g.recent_use_at ? date(g.recent_use_at) : "",
      ]
        .filter(Boolean)
        .join(" · "),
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
  };

  type Row = ReturnType<typeof unifiedRows>[number];
  const matchesFilters = (item: Row) => {
    const scope = root.dataset.scope || "all";
    const itemScope = scopeKindOf(item);
    if (scope === "device" && itemScope !== "device") return false;
    if (scope === "home" && itemScope !== "home") return false;
    if (scope === "space") {
      const pid = activeProjectId();
      if (pid && item.project_id && item.project_id !== pid) return false;
    }
    if (owner.value && item.owner !== owner.value) return false;
    if (originFilter.value && originKindOf(item) !== originFilter.value) return false;
    const needle = lower(search.value.trim());
    if (needle) {
      const hay = [item.title, item.hint, ...(item.kind === "grant" ? [item.actor, ...item.scope] : [undefined])]
        .map(lower)
        .join(" ");
      if (!hay.includes(needle)) return false;
    }
    return true;
  };

  const paintSummary = (items: Row[]) => {
    const active = items.filter((i) => originKindOf(i) !== "deny" && i.status !== "revoked");
    const countOrigin = (kind: string) => active.filter((i) => originKindOf(i) === kind).length;
    summaryEl.replaceChildren();
    const total = el("span");
    total.append(el("b", "", ui("workbench.authorization.sum-total", { count: active.length })));
    summaryEl.append(total);
    for (const [kind, icName] of [
      ["hand", "user"],
      ["install", "package"],
      ["approve", "check"],
    ] as const) {
      const span = el("span");
      span.append(
        iconSvg(icName),
        document.createTextNode(ui(ORIGIN_WORD[kind]) + " "),
        el("b", "", String(countOrigin(kind))),
      );
      summaryEl.append(span);
    }
  };

  const paintList = () => {
    const all = unifiedRows();
    const shown = all.filter(matchesFilters);
    paintSummary(shown);
    list.replaceChildren();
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
      const tpl = root.querySelector<HTMLTemplateElement>("template[data-authorization-group-template]")!;
      const section = tpl.content.firstElementChild!.cloneNode(true) as HTMLElement;
      section.dataset.authorizationGroup = grp;
      if (grp === "folders") {
        section.classList.add("local-directory-settings");
        section.dataset.localDirectorySettings = "";
      }
      const heading = section.querySelector("h2");
      if (heading)
        heading.textContent = grp === "folders" ? ui("workbench.settings-local-directories.local-folders") : title;
      const card = section.querySelector("div")!;
      if (card) card.classList.add("up-perm-card");
      for (const item of rows) {
        const isDir = item.kind === "directory-grant";
        const rowEl = el(
          "div",
          isDir ? "up-grant authorization-row local-directory-grant" : "up-grant authorization-row",
        );
        rowEl.dataset.authorizationRow = identity(item);
        if (isDir) rowEl.dataset.grantId = item.id;
        if (item.status === "revoked") rowEl.setAttribute("data-revoked", "");
        if (!isDir && item.uninstalled) rowEl.setAttribute("data-away", "");
        const tile = el("span", "up-grant-tile");
        tile.append(iconSvg(groupIconOf(grp)));
        const copy = el("span", "up-grant-copy");
        const originKind = originKindOf(item);
        const originLabel = ui(ORIGIN_WORD[originKind]);
        if (isDir) {
          const g = item.raw;
          copy.append(el("code", "local-directory-root", g.root));
          const changed = g.directory_status === "changed";
          copy.append(
            el(
              "p",
              changed ? "settings-form-error" : "up-grant-hint",
              changed
                ? ui("workbench.settings-local-directories.no-longer-valid-original-folder-could-not-be")
                : ui("workbench.settings-local-directories.folder-verified"),
            ),
          );
          const scopeLine =
            (g.project_id
              ? ui("workbench.settings-local-directories.project-named", { name: g.project_name })
              : g.every_space
                ? ui("workbench.settings-local-directories.every-space")
                : ui("workbench.settings-local-directories.personal-space")) +
            (g.granted_at
              ? " · " + ui("workbench.settings-local-directories.allowed-at", { at: dirWhen(g.granted_at) })
              : "");
          const hintEl = el("span", "up-grant-hint", scopeLine);
          hintEl.append(el("span", "up-origin-inline", " · " + originLabel));
          copy.append(hintEl);
          copy.append(
            el(
              "p",
              "up-grant-hint",
              g.read_count
                ? ui("workbench.settings-local-directories.reads-n", { n: g.read_count }) +
                    (g.last_read_at
                      ? " · " + ui("workbench.settings-local-directories.last-at", { at: dirWhen(g.last_read_at) })
                      : "")
                : ui("workbench.settings-local-directories.not-read-yet"),
            ),
          );
          if (Array.isArray(g.reads) && g.reads.length) {
            const details = el("details", "local-directory-reads");
            details.append(el("summary", "", ui("workbench.settings-local-directories.recent-reads")));
            const reads = el("ul", "settings-list");
            for (const read of g.reads) {
              const outcomeText = read.outcome === "allowed" ? ui("workbench.settings-local-directories.outcome-allowed")
                : read.outcome === "denied" ? ui("workbench.settings-local-directories.outcome-denied")
                : ui("workbench.settings-local-directories.outcome-other");
              reads.append(
                el("li", "", dirWhen(read.at) + " · " + (DIR_BY[read.origin] || ui("workbench.settings-local-directories.origin-other")) + " · " + outcomeText),
              );
            }
            details.append(reads);
            copy.append(details);
          }
        } else {
          const strong = el("strong", "", item.title);
          if (item.uninstalled) strong.append(el("em", "up-away-tag", ui("workbench.authorization.gone-tag")));
          const hintEl = el(
            "span",
            "up-grant-hint",
            item.status === "revoked" ? ui("workbench.authorization.revoked") : item.hint,
          );
          const originInline = el("span", "up-origin-inline", " · " + originLabel);
          hintEl.append(originInline);
          copy.append(strong, hintEl);
        }
        const originPill = el("span", "up-origin", originLabel);
        originPill.dataset.origin = originKind;
        const actions = el("div", "up-grant-actions");
        if (item.kind === "grant" && item.changes.includes("narrow")) {
          const narrowBtn = button(
            ui("workbench.authorization.adjust-scope"),
            () => {
              void openNarrow(item.raw);
            },
            "ghost",
            "sm",
          );
          actions.append(narrowBtn);
        }
        if (item.status !== "revoked" && item.changes.includes("revoke")) {
          const actLabel =
            grp === "deny"
              ? ui("workbench.authorization.unblock")
              : isDir
                ? ui("workbench.settings-local-directories.withdraw")
                : ui("workbench.authorization.revoke");
          const actBtn = button(
            actLabel,
            () => {
              void revokeRow(item, actBtn);
            },
            "secondary",
            "sm",
          );
          if (isDir)
            actBtn.setAttribute(
              "aria-label",
              ui("workbench.settings-local-directories.withdraw-named", { path: item.title }),
            );
          actBtn.dataset.authorizationRevoke = "";
          actions.append(actBtn);
        }
        rowEl.append(tile, copy, originPill, actions);
        card.append(rowEl);
      }
      if (note) card.append(el("p", "up-grant-note", note));
      list.append(section);
    }
    const isEmpty = renderedGroups === 0;
    const loadFailed = authFailed || dirFailed || ownersFailed;
    const hasFilter = Boolean(search.value.trim() || originFilter.value || owner.value);
    if (isEmpty && loadFailed) {
      emptyEl.hidden = true;
      if (authFailed || dirFailed || allOwnersFailed) summaryEl.replaceChildren();
      return;
    }
    emptyEl.hidden = !isEmpty || hasFilter;
    if (isEmpty && hasFilter) list.append(muted(ui("workbench.authorization.empty")));
  };

  async function revokeRow(item: Row, trigger: HTMLButtonElement) {
    if (saving) return;
    saving = true;
    trigger.disabled = true;
    banner.hidden = true;
    try {
      if (item.kind === "directory-grant") {
        await molisWorkRequest("/api/host/directory-grants/grant/" + encodeURIComponent(item.id), { method: "DELETE" });
        dirGrants = dirGrants.filter((g) => g.grant_id !== item.id);
      } else {
        const saved = await request(query(), "", {
          method: "POST",
          body: { owner: item.owner, id: item.id, expected: item.expected, kind: "revoke" },
        });
        grants = grants.map((g) => (identity(g) === identity(saved) ? saved : g));
      }
      window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
      window.molisToast?.(ui("workbench.authorization.revoked-toast", { title: item.title }));
      paintList();
    } catch (failure) {
      problem(banner, failure);
      trigger.disabled = false;
    } finally {
      saving = false;
    }
  }

  const { paintNarrowDetail, report } = narrowView(detail, saveNarrow);
  async function openNarrow(selected: AuthorizationEntry) {
    const next = ++detailGeneration,
      params = query();
    detail.hidden = false;
    detail.replaceChildren(muted(ui("workbench.authorization.loading")));
    busy(detail, true);
    params.set("owner", selected.owner);
    params.set("id", selected.id);
    try {
      const current = await request(params);
      if (next !== detailGeneration || !root.isConnected) return;
      paintNarrowDetail(current);
      detail.focus({ preventScroll: true });
    } catch (failure) {
      if (next === detailGeneration && root.isConnected) {
        detail.replaceChildren(el("p", "settings-form-error", "", { role: "alert" }));
        problem(detail.firstChild as HTMLElement, failure);
      }
    } finally {
      if (next === detailGeneration) busy(detail, false);
    }
  }

  async function saveNarrow(current: AuthorizationDetail, keep: Keep) {
    if (saving) return;
    saving = true;
    try {
      const saved = await request(query(), "", {
        method: "POST",
        body: { owner: current.owner, id: current.id, expected: current.expected, kind: "narrow", keep },
      });
      window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
      grants = grants.map((g) => (identity(g) === identity(saved) ? saved : g));
      paintList();
      paintNarrowDetail(saved, ui("workbench.authorization.updated"));
    } catch (failure) {
      report(failure);
    } finally {
      saving = false;
    }
  }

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
      : [scopeName(r.scope.kind), r.owner_title || ui("workbench.authorization.object-rule")].filter(Boolean).join(" · ");

  function paintRules() {
    const pid = activeProjectId();
    if (!pid) {
      rulesSection.hidden = true;
      return;
    }
    if (rulesErrorReason !== null) {
      rulesSection.hidden = false;
      ruleSwitch.disabled = true;
      ruleList.replaceChildren();
      problem(ruleError, rulesErrorReason);
      return;
    }
    if (!policy) {
      rulesSection.hidden = true;
      return;
    }
    ruleError.hidden = true;
    rulesSection.hidden = false;
    ruleSwitch.checked = Boolean(policy.project_default_requires_person);
    ruleSwitch.disabled = saving;
    ruleList.replaceChildren();
    const activeRules = (policy.rules || []).filter((r) => r.state === "active" && r.scope.kind !== "project_default");
    for (const rule of activeRules) {
      const rowEl = el("div", "up-grant up-rule-row");
      const copy = el("span", "up-grant-copy");
      copy.append(
        el("strong", "", ruleName(rule)),
        el(
          "span",
          "up-grant-hint",
          ui(
            rule.requires_person ? "workbench.authorization.person-required" : "workbench.authorization.no-extra-rule",
          ) + (rule.created_at ? " · " + date(rule.created_at) : ""),
        ),
      );
      const withdrawBtn = button(
        ui("workbench.authorization.revoke"),
        () => void submitRule({ kind: "withdraw", id: rule.id }),
        "ghost",
        "sm",
      );
      rowEl.append(copy, withdrawBtn);
      ruleList.append(rowEl);
    }
  }

  async function submitRule(
    body:
      | { kind: "withdraw"; id: string }
      | { kind: "set"; scope: { kind: "project_default" }; requires_person: boolean },
  ) {
    const pid = activeProjectId();
    if (!pid || saving || !policy) return;
    const previousChecked = Boolean(policy.project_default_requires_person);
    saving = true;
    ruleSwitch.disabled = true;
    ruleError.hidden = true;
    ruleStatus.hidden = true;
    try {
      const params = new URLSearchParams({ project: pid });
      policy = await request<Policy>(params, "/project-rules", { method: "POST", body });
      ruleStatus.textContent = ui("workbench.authorization.updated");
      ruleStatus.hidden = false;
      paintRules();
    } catch (failure) {
      problem(ruleError, failure);
      if (body.kind === "set") ruleSwitch.checked = previousChecked;
    } finally {
      saving = false;
      ruleSwitch.disabled = false;
    }
  }

  ruleSwitch?.addEventListener("change", () => {
    if (!policy) return;
    void submitRule({ kind: "set", scope: { kind: "project_default" }, requires_person: ruleSwitch.checked });
  });
  ruleForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!policy) return;
    void submitRule({ kind: "set", scope: { kind: "project_default" }, requires_person: ruleSwitch.checked });
  });

  async function loadReviews(take?: number) {
    const rgen = ++reviewsGeneration;
    busy(reviewsBody, true);
    reviewsBody.replaceChildren(muted(ui("workbench.authorization.loading")));
    try {
      const params = query();
      if (take) params.set("take", String(take));
      const history = await request<Reviews>(params, "/reviews");
      if (rgen !== reviewsGeneration || !root.isConnected) return;
      reviewsLoaded = true;
      reviewsBody.replaceChildren();
      if (!history.rows?.length) {
        reviewsBody.append(muted(ui("workbench.authorization.review-empty")));
        return;
      }
      const ul = el("ul", "up-reviews-list");
      for (const item of history.rows) {
        const li = el("li", "up-review-row");
        const main = el("div", "up-review-main");
        main.append(
          el("strong", "", item.title),
          el(
            "span",
            "up-grant-hint",
            [
              projectLabelOf(item.project_id),
              item.decision === "approved" || item.decision === "approve" || item.decision === "allow"
                ? ui("workbench.authorization.review-approved")
                : item.decision === "rejected" || item.decision === "reject" || item.decision === "deny"
                  ? ui("workbench.authorization.review-rejected")
                  : ui("workbench.authorization.review-other"),
              item.source || who(item.person),
              date(item.at),
            ]
              .filter(Boolean)
              .join(" · "),
          ),
        );
        li.append(main);
        ul.append(li);
      }
      reviewsBody.append(ul);
      if (history.omitted) {
        const more = Math.min(100, history.omitted);
        reviewsBody.append(
          button(
            ui("workbench.authorization.review-omitted", { count: more }),
            () => void loadReviews(history.rows.length + more),
          ),
        );
      }
    } catch (failure) {
      if (rgen !== reviewsGeneration || !root.isConnected) return;
      reviewsBody.replaceChildren();
      const err = el("p", "settings-form-error", "", { role: "alert" });
      problem(err, failure);
      reviewsBody.append(err);
    } finally {
      if (rgen === reviewsGeneration) busy(reviewsBody, false);
    }
  }

  reviewsDisclosure?.addEventListener("toggle", () => {
    if (reviewsDisclosure.open && !reviewsLoaded) void loadReviews();
  });

  async function load() {
    syncScopeUi();
    const next = ++generation;
    banner.hidden = true;
    if (ruleError) ruleError.hidden = true;
    busy(list, true);
    reviewsLoaded = false;
    if (reviewsDisclosure?.open) void loadReviews();
    try {
      const params = query();
      if (owner.value) params.set("owner", owner.value);
      if (owner.value === "mcp-client" && client.value) params.set("client", client.value);
      const pid = activeProjectId();
      const [authRes, dirRes, rulesRes, tierRes, contextRes] = await Promise.allSettled([
        request<AuthorizationList>(params),
        molisWorkRequest<{ grants: DirectoryGrant[] }>("/api/host/directory-grants"),
        pid ? request<Policy>(new URLSearchParams({ project: pid }), "/project-rules") : Promise.resolve(null),
        commandTier.read(pid),
        pluginContext.read(),
      ]);
      if (next !== generation || !root.isConnected) return;
      authFailed = false;
      dirFailed = false;
      ownersFailed = false;
      allOwnersFailed = false;
      rulesErrorReason = null;
      if (authRes.status === "fulfilled") {
        const answer = authRes.value;
        const last = client.value;
        client.replaceChildren(new Option(ui("workbench.authorization.all-clients"), ""));
        for (const item of answer.clients || []) client.add(new Option(item.title, item.id));
        client.value = (answer.clients || []).some((item) => item.id === last) ? last : "";
        grants = answer.entries || [];
        const failed = (answer.owners || []).filter((item) => item.state === "failed");
        ownersFailed = failed.length > 0;
        allOwnersFailed = failed.length > 0 && failed.length === (answer.owners || []).length;
        if (failed.length) {
          banner.textContent = allOwnersFailed
            ? ui("workbench.authorization.failed")
            : ui("workbench.authorization.partial", {
                owners: globalThis.listArg(failed.map((item) => ui(OWNER_WORD[item.owner]))),
              });
          banner.hidden = false;
        }
      } else {
        grants = [];
        authFailed = true;
        problem(banner, authRes.reason);
      }
      if (dirRes.status === "fulfilled") {
        dirGrants = Array.isArray(dirRes.value?.grants) ? dirRes.value.grants : [];
      } else {
        dirGrants = [];
        dirFailed = true;
        if (banner.hidden) problem(banner, dirRes.reason);
      }
      if (rulesRes.status === "fulfilled") {
        policy = rulesRes.value;
      } else {
        policy = null;
        rulesErrorReason = rulesRes.reason;
      }
      syncScopeUi();
      paintList();
      paintRules();
      commandTier.show(tierRes);
      pluginContext.show(contextRes);
    } finally {
      if (next === generation) busy(list, false);
    }
  }

  if (scopeBar) {
    for (const btn of scopeBar.querySelectorAll<HTMLElement>("[data-authorization-scope]")) {
      btn.addEventListener("click", () => {
        const target = btn.dataset.authorizationScope;
        if (target === "all") project.value = "";
        else if (target === "device") project.value = "device";
        else if (target === "home") project.value = "home";
        else if (target === "space") {
          const firstProject = [...project.options].find((o) => isProjectValue(o.value));
          if (firstProject && !isProjectValue(project.value)) project.value = firstProject.value;
        }
        void load();
      });
    }
  }
  for (const select of [project, owner, client])
    select.addEventListener("change", () => {
      void load();
    });
  originFilter.addEventListener("change", paintList);
  search.addEventListener("input", paintList);
  part("reload").addEventListener("click", () => {
    void load();
  });
  window.addEventListener("molis:authorization-changed", () => {
    if (root.isConnected && !saving) void load();
  });
  syncScopeUi();
  void load();
}
