import type { AgentRoleView } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { PromptView } from "@molis-ai/molis-work-contracts/services/prompts";
import type { AgentDisplayModel } from "../../settings-view.js";
import { addReadingStyles, changeReading, overviewButton, prepareReading, rememberScroll, pager, pageSize, readingKeys } from "../kit/reading.js";
import { markdownToggle } from "./markdown.js";
import { element as el } from "./elements.js";

type PromptDefinition = PromptView | AgentRoleView;

// Why a saved edit stays on this device (prompt.sync_blocked): a few words on the row, the whole sentence in the editor.
const PROMPT_SYNC_MARK = {
  path: "workbench.settings-prompts.sync-mark-path",
  secret: "workbench.settings-prompts.sync-mark-secret",
  too_large: "workbench.settings-prompts.sync-mark-too-large",
};
const PROMPT_SYNC_NOTE = {
  path: "workbench.settings-prompts.sync-note-path",
  secret: "workbench.settings-prompts.sync-note-secret",
  too_large: "workbench.settings-prompts.sync-note-too-large",
};

interface PromptCtx {
  root: HTMLElement;
  body: HTMLElement;
  search: HTMLInputElement;
  address: { search: string };
  hasContext: boolean;
  prompts: PromptView[];
  roles: AgentRoleView[];
  page: number;
  filter: string;
  open: string | null;
  focusRole: string | null;
  drafts: Map<string, string>;
  restoreScroll?: () => void;
  display(record: PromptDefinition, field: "name" | "title" | "purpose"): string;
  paint(focusKey?: string): void;
  resetOf(prompt: PromptView, error: HTMLElement | null): (trigger: HTMLButtonElement) => Promise<void>;
  write(
    trigger: HTMLButtonElement,
    path: string,
    payload: object,
    error: HTMLElement | null,
    done: (prompt: PromptView) => void,
  ): Promise<void>;
  restorePrevious(key: string, prevEffective: PromptView["effective"], prevBody: string): () => Promise<void>;
}

const promptApi = <T = { prompt: PromptView }>(path: string, payload?: object) =>
  molisWorkRequest<T>("/api/agent-definitions" + path, payload ? { body: payload } : undefined);

const promptFromTemplate = (root: HTMLElement, selector: string) =>
  root.querySelector<HTMLTemplateElement>(selector)!.content.firstElementChild!.cloneNode(true) as HTMLElement;

function promptButton(label: string, variant: string) {
  const node = el("button", "mw-btn mw-btn--" + variant + " mw-btn--sm", label);
  node.type = "button";
  return node;
}

function bindPromptDisplay(node: HTMLElement, record: PromptDefinition) {
  Object.assign(node.dataset, {
    agentDisplayOwner: record.owner_id,
    ...("role_id" in record
      ? { agentDisplayKind: "roles", agentDisplayId: record.role_id }
      : { agentDisplayKind: "prompts", agentDisplayId: record.prompt_id, agentDisplayHash: record.default_hash }),
    agentDisplaySource: JSON.stringify(record.source),
  });
  return node;
}

function promptDisplayField(
  ctx: PromptCtx,
  tag: "span" | "strong" | "small" | "h3",
  className: string,
  record: PromptDefinition,
  field: "name" | "title" | "purpose",
) {
  const node = el(tag, className, ctx.display(record, field));
  node.translate = false;
  node.dataset.agentDisplayField = field;
  return node;
}

function buildPromptEditor(ctx: PromptCtx, prompt: PromptView) {
  const say = globalThis.t.text;
  const box = el("div", "prompt-editor");
  const area = el("textarea", "mw-textarea prompt-editor-text");
  area.value = ctx.drafts.get(prompt.key) ?? prompt.body;
  const editNote = el("p", "settings-muted", say("workbench.settings-prompts.permission-unchanged-note"));
  editNote.setAttribute("role", "note");
  editNote.hidden = !ctx.drafts.has(prompt.key);
  area.addEventListener("input", () => {
    ctx.drafts.set(prompt.key, area.value);
    editNote.hidden = false;
  });
  area.rows = Math.min(20, Math.max(8, prompt.body.split("\n").length + 1));
  area.setAttribute(
    "aria-label",
    say("workbench.settings-prompts.edit-prompt-title", { title: ctx.display(prompt, "title") }),
  );
  area.dataset.agentDisplayField = "title";
  area.dataset.agentDisplayAttribute = "edit-label";
  const error = el("p", "settings-form-error");
  error.setAttribute("role", "alert");
  error.hidden = true;
  const actions = el("div", "prompt-editor-actions");
  const reset = promptButton(say("workbench.settings-prompts.restore-default"), "ghost");
  reset.hidden = prompt.effective !== "user";
  reset.dataset.promptReset = "";
  const cancel = promptButton(say("common.control.cancel"), "secondary");
  const save = promptButton(say("common.control.save"), "primary");
  reset.addEventListener("click", () => ctx.resetOf(prompt, error)(reset));
  cancel.addEventListener("click", () => {
    ctx.drafts.delete(prompt.key);
    selectPrompt(ctx, null);
  });
  save.addEventListener("click", () => {
    // Clearing a prompt is not a way back to the default: that is 恢复默认, so the empty text says so where it is.
    if (!area.value.trim()) {
      error.textContent = say("workbench.settings-prompts.prompt-cannot-be-empty-use-restore-default-go");
      error.hidden = false;
      area.focus();
      return;
    }
    const prevEffective = prompt.effective,
      prevBody = prompt.body;
    const submitted = area.value;
    void ctx.write(save, "/prompt?key=" + encodeURIComponent(prompt.key), { body: submitted }, error, () => {
      if (ctx.drafts.get(prompt.key) === submitted) ctx.drafts.delete(prompt.key);
      if (ctx.open === prompt.key && !ctx.drafts.has(prompt.key)) selectPrompt(ctx, null);
      else if (!ctx.open) ctx.paint();
      window.molisToast?.(say("workbench.settings-prompts.saved-takes-effect-next-turn"), {
        undo: ctx.restorePrevious(prompt.key, prevEffective, prevBody),
      });
    });
  });
  actions.append(reset, cancel, save);
  box.append(area, editNote);
  const toggle = markdownToggle(area, save, ctx.display(prompt, "title"));
  toggle.dataset.promptEdit = "";
  cancel.hidden = area.hidden;
  toggle.addEventListener("click", () => { cancel.hidden = area.hidden; });
  if (prompt.sync_blocked) {
    const note = promptFromTemplate(ctx.root, "template[data-prompt-sync-note]");
    note.dataset.promptSyncBlocked = prompt.sync_blocked;
    note.querySelector("span")!.textContent = say(PROMPT_SYNC_NOTE[prompt.sync_blocked]);
    box.append(note);
  }
  // The default moved on after this edit: shown beside it, so the person can take what they want from it or restore it whole.
  if (prompt.default_updated) {
    const more = el("details", "mw-collapsible");
    more.dataset.slot = "collapsible";
    more.dataset.promptNewDefault = "";
    const latest = el("textarea", "mw-textarea prompt-editor-text");
    latest.value = prompt.default_body;
    latest.readOnly = true;
    latest.rows = area.rows;
    latest.setAttribute("aria-label", say("workbench.settings-prompts.new-default"));
    const inside = el("div", "mw-collapsible__body");
    inside.append(latest);
    more.append(el("summary", "", say("workbench.settings-prompts.new-default")), inside);
    box.append(more);
  }
  box.append(error, actions);
  return box;
}

function promptState(prompt: PromptView) {
  const say = globalThis.t.text;
  return say(prompt.effective === "user" ? "workbench.settings-prompts.edited-by-you" : "workbench.settings-prompts.default") +
    (prompt.default_updated ? " · " + say("workbench.settings-prompts.default-updated") : "") +
    (prompt.sync_blocked ? " · " + say(PROMPT_SYNC_MARK[prompt.sync_blocked]) : "");
}

function selectPrompt(ctx: PromptCtx, key: string | null) {
  if (ctx.open === key) return;
  if (!ctx.open) ctx.restoreScroll = rememberScroll(ctx.body);
  const from = ctx.open;
  changeReading(ctx.body, () => {
    ctx.open = key;
    ctx.paint(key ? undefined : from ?? undefined);
    if (!key) {
      ctx.restoreScroll?.();
      ctx.restoreScroll = undefined;
    }
  }, !!key, key ?? undefined);
}

function promptChoice(ctx: PromptCtx, prompt: PromptView, number?: number) {
  const choice = bindPromptDisplay(el("button", number ? "kit-row skill-tile" : "", null, { type: "button" }), prompt);
  choice.dataset.kitV = prompt.key;
  choice.dataset.promptOpen = "";
  const name = promptDisplayField(ctx, "strong", number ? "skill-face__name" : "", prompt, "title");
  const source = prompt.source.kind === "plugin" ? prompt.source.title : globalThis.t.text("workbench.settings-prompts.group-system");
  if (!number) {
    choice.append(el("small", "", source, { title: source }), name);
    if (ctx.open === prompt.key) choice.setAttribute("aria-current", "true");
  } else {
    const face = el("span", "skill-face");
    const top = el("span", "skill-face__top");
    const order = el("kbd", "", String(number).padStart(2, "0"));
    order.setAttribute("aria-hidden", "true");
    top.append(order, el("span", "", source, { title: source }));
    face.append(top);
    face.append(name, promptDisplayField(ctx, "small", "skill-face__summary", prompt, "purpose"));
    face.append(el("span", "skill-face__foot", promptState(prompt)));
    choice.append(face);
  }
  choice.addEventListener("click", () => selectPrompt(ctx, prompt.key));
  return choice;
}

function promptReading(ctx: PromptCtx, shown: PromptView[], prompt: PromptView, role?: AgentRoleView) {
  let reader = ctx.body.querySelector<HTMLElement>(".kit-reader");
  if (!reader) {
    reader = el("div", "kit-reader");
    const index = el("div", "kit-index");
    index.innerHTML = overviewButton(globalThis.t.text("workbench.kit.overview-prompts"));
    index.querySelector("button")!.addEventListener("click", () => selectPrompt(ctx, null));
    const rail = el("nav", "kit-rail");
    rail.dataset.overflowFade = "block";
    rail.setAttribute("aria-label", globalThis.t.text("workbench.settings-prompts.prompts"));
    for (const row of shown) rail.append(promptChoice(ctx, row));
    index.append(rail);
    reader.append(index);
    ctx.body.replaceChildren(reader);
    if (role) ctx.body.prepend(buildRoleFocusBanner(ctx, role));
  } else {
    for (const row of reader.querySelectorAll<HTMLElement>(".kit-rail button")) {
      if (row.dataset.kitV === prompt.key) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    }
    reader.querySelector(".kit-detail")?.remove();
  }
  const detail = bindPromptDisplay(el("section", "kit-detail"), prompt);
  detail.dataset.key = prompt.key;
  const back = promptFromTemplate(ctx.root, "template[data-prompt-trail]");
  back.querySelector("button")!.addEventListener("click", () => selectPrompt(ctx, null));
  const title = promptDisplayField(ctx, "h3", "", prompt, "title");
  title.tabIndex = -1;
  const editor = buildPromptEditor(ctx, prompt);
  const heading = el("header", "kit-heading");
  const source = el("div", "kit-source");
  source.append(promptDisplayField(ctx, "span", "", prompt, "purpose"), el("span", "", promptState(prompt)));
  heading.append(title, editor.querySelector("[data-prompt-edit]")!, source);
  detail.append(back, heading, editor);
  reader.append(detail);
  prepareReading(ctx.body);
  title.focus({ preventScroll: true });
  ctx.body.scrollIntoView({ block: "start" });
}

function buildRoleFocusBanner(ctx: PromptCtx, role: AgentRoleView) {
  const say = globalThis.t.text;
  const banner = el("div", "prompt-role-focus");
  const copy = bindPromptDisplay(el("div", "prompt-role-focus-copy"), role);
  copy.append(
    promptDisplayField(ctx, "strong", "", role, "name"),
    el("p", "", say("workbench.settings-prompts.character-made-prompts-below-given-model-order-changes")),
  );
  banner.append(copy);
  // The way back to where the role was chosen: Settings › 角色.
  const back = el("a", "mw-btn mw-btn--secondary mw-btn--sm", say("workbench.settings-prompts.back-characters"));
  const project = new URLSearchParams(ctx.address.search || "").get("project");
  back.href = "/settings/characters" + (project ? "?project=" + encodeURIComponent(project) : "");
  const all = promptButton(say("workbench.settings-prompts.show-all-prompts"), "ghost");
  all.addEventListener("click", () => {
    ctx.focusRole = null;
    ctx.open = null;
    ctx.restoreScroll = undefined;
    if (!ctx.hasContext) {
      const next = new URL(location.href);
      next.searchParams.delete("role");
      history.replaceState(history.state, "", next);
    }
    ctx.paint();
  });
  banner.append(back, all);
  return banner;
}

function paintPromptGroups(ctx: PromptCtx, focusKey?: string) {
  const say = globalThis.t.text;
  const role = ctx.focusRole ? ctx.roles.find((r) => r.key === ctx.focusRole) : undefined;
  const query = String(ctx.search.value || "").trim().toLowerCase();
  const shown = ctx.prompts.filter((prompt) => {
    if (role && !role.prompt_keys.includes(prompt.key)) return false;
    if (ctx.filter === "system" && prompt.source.kind === "plugin" || ctx.filter === "plugin" && prompt.source.kind !== "plugin") return false;
    if (ctx.filter === "edited" && prompt.effective !== "user") return false;
    return (
      !query ||
      [ctx.display(prompt, "title"), ctx.display(prompt, "purpose"), prompt.prompt_id, prompt.body].some((text) =>
        String(text).toLowerCase().includes(query),
      )
    );
  });
  ctx.root.querySelector<HTMLElement>("[data-kit-count]")!.textContent = String(shown.length);
  const current = shown.find(row => row.key === ctx.open);
  ctx.root.classList.toggle("prompt-reading", !!current);
  if (current) {
    promptReading(ctx, shown, current, role);
    return;
  }
  ctx.open = null;
  ctx.body.replaceChildren();
  if (role) ctx.body.append(buildRoleFocusBanner(ctx, role));
  if (!shown.length) {
    ctx.body.append(
      el(
        "p",
        "settings-muted",
        say(
          ctx.filter === "all"
            ? "workbench.settings-prompts.no-matching-prompts"
            : "workbench.settings-prompts.no-prompts-match-filter",
        ),
      ),
    );
    return;
  }
  const total = Math.ceil(shown.length / pageSize);
  const index = shown.findIndex(row => row.key === focusKey);
  ctx.page = index < 0 ? Math.min(ctx.page, total - 1) : Math.floor(index / pageSize);
  const list = el("ul", "kit-rows skill-grid");
  shown.slice(ctx.page * pageSize, (ctx.page + 1) * pageSize).forEach((prompt, i) => {
    const item = el("li");
    item.append(promptChoice(ctx, prompt, i + 1));
    list.append(item);
  });
  ctx.body.append(list);
  ctx.body.insertAdjacentHTML("beforeend", pager(ctx.page, total, list.childElementCount));
  prepareReading(ctx.body);
  if (focusKey) ctx.body.querySelector<HTMLElement>(`[data-kit-v="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

function promptKeys(event: KeyboardEvent) {
  const target = event.target as HTMLElement;
  const root = target === document.body
    ? [...document.querySelectorAll<HTMLElement>("[data-prompt-bound]")].find(page => page.checkVisibility())
    : target.closest<HTMLElement>("[data-prompt-bound]");
  if (root) readingKeys(event, root, root.querySelector<HTMLInputElement>("[data-prompt-search]")!, root.classList.contains("prompt-reading"),
    () => root.querySelector<HTMLButtonElement>(".kit-detail [data-list-up]")?.click());
}

export function mount(root: HTMLElement, context?: { search: string }) {
  if (!root || root.dataset.promptBound) return;
  root.dataset.promptBound = "1";
  addReadingStyles();
  // The settings cover passes the address it loaded; the page itself reads its own.
  const address = context || { search: location.search };
  const project = new URLSearchParams(address.search).get("project");
  if (project) root.querySelector<HTMLAnchorElement>("[data-kit-all-capabilities]")!.href = "/settings/library?project=" + encodeURIComponent(project);
  const say = globalThis.t.text;
  const body = root.querySelector<HTMLElement>("[data-prompt-body]")!;
  const search = root.querySelector<HTMLInputElement>("[data-prompt-search]")!;
  let displayJson = "",
    displayModel: AgentDisplayModel = {};
  const ctx: PromptCtx = {
    root,
    body,
    search,
    address,
    hasContext: Boolean(context),
    prompts: [],
    roles: [],
    page: 0,
    filter: "all",
    open: null,
    // A role is made of its prompts: “?role=” (from Settings › 角色) shows just the ones that make it up.
    focusRole: new URLSearchParams(address.search || "").get("role"),
    drafts: new Map<string, string>(),
    display(record, field) {
      const json = root.querySelector("script[data-agent-display-model]")?.textContent || "{}";
      if (json !== displayJson) {
        displayJson = json;
        displayModel = JSON.parse(json);
      }
      const owner = displayModel[record.owner_id];
      const same = owner && JSON.stringify(owner.source) === JSON.stringify(record.source);
      if ("role_id" in record) {
        const row = owner?.roles[record.role_id];
        return same && row ? row.name : record.name;
      }
      const row = owner?.prompts[record.prompt_id];
      const key = field === "purpose" ? "purpose" : "title";
      return same && row && row.hash === record.default_hash ? row[key] : record[key];
    },
    async write(trigger, path, payload, error, done) {
      trigger.disabled = true;
      if (error) error.hidden = true;
      try {
        const result = await promptApi(path, payload);
        const index = ctx.prompts.findIndex((row) => row.key === result.prompt.key);
        if (index >= 0) ctx.prompts[index] = result.prompt;
        done(result.prompt);
      } catch (failure) {
        if (error) {
          molisWorkRequest.show(error, failure);
          error.hidden = false;
        } else window.molisToast?.(molisWorkRequest.text(failure), { tone: "error" });
      } finally {
        trigger.disabled = false;
      }
    },
    restorePrevious: (key, prevEffective, prevBody) => async () => {
      try {
        const result =
          prevEffective === "user"
            ? await promptApi("/prompt?key=" + encodeURIComponent(key), { body: prevBody })
            : await promptApi("/prompt/reset?key=" + encodeURIComponent(key), {});
        const index = ctx.prompts.findIndex((row) => row.key === result.prompt.key);
        if (index >= 0) ctx.prompts[index] = result.prompt;
        if (ctx.open === key) selectPrompt(ctx, null);
        else if (!ctx.open) ctx.paint(key);
        window.molisToast?.(say("common.control.undo"));
      } catch (failure) {
        window.molisToast?.(molisWorkRequest.text(failure), { tone: "error" });
      }
    },
    resetOf: (prompt, error) => (trigger) => {
      const prevEffective = prompt.effective,
        prevBody = prompt.body;
      return ctx.write(trigger, "/prompt/reset?key=" + encodeURIComponent(prompt.key), {}, error, () => {
        ctx.drafts.delete(prompt.key);
        if (ctx.open === prompt.key) selectPrompt(ctx, null);
        else if (!ctx.open) ctx.paint();
        window.molisToast?.(say("workbench.settings-prompts.restored-default-toast"), {
          undo: prevEffective === "user" ? ctx.restorePrevious(prompt.key, prevEffective, prevBody) : undefined,
        });
      });
    },
    paint: (focusKey) => paintPromptGroups(ctx, focusKey),
  };
  root.querySelectorAll<HTMLElement>("[data-prompt-filter]").forEach((btn) =>
    btn.addEventListener("click", () => {
      ctx.filter = btn.dataset.promptFilter!;
      ctx.page = 0;
      root
        .querySelectorAll<HTMLElement>("[data-prompt-filter]")
        .forEach((other) => other.setAttribute("aria-pressed", String(other === btn)));
      ctx.paint();
    }),
  );
  search.addEventListener("input", () => { ctx.page = 0; ctx.paint(); });
  body.addEventListener("click", event => {
    const next = (event.target as Element).closest<HTMLElement>('[data-kit-act="page"]');
    if (!next) return;
    ctx.page = Number(next.dataset.kitV);
    ctx.paint();
    body.querySelector<HTMLElement>(".kit-row")?.focus();
  });
  document.addEventListener("keydown", promptKeys);
  void Promise.all([promptApi<{ prompts: PromptView[] }>("/prompts"), promptApi<{ roles: AgentRoleView[] }>("/roles")])
    .then(([p, r]) => {
      ctx.prompts = p.prompts;
      ctx.roles = r.roles;
      const role = ctx.focusRole ? ctx.roles.find((r) => r.key === ctx.focusRole) : undefined;
      if (role)
        ctx.open =
          ctx.prompts.find((prompt) => role.prompt_keys.includes(prompt.key) && prompt.layer === "role")?.key ??
          ctx.prompts.find((prompt) => role.prompt_keys.includes(prompt.key))?.key ??
          null;
      ctx.paint();
    })
    .catch((failure) => {
      const note = el("p", "settings-form-error");
      molisWorkRequest.show(note, failure);
      body.replaceChildren(note);
    });
}
