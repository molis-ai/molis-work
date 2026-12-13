import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { SKILL_SETTINGS_CLIENT_SCRIPT } from "../settings-skills.js";
import { KIT_SETTINGS_LOADER_SCRIPT } from "../settings-kit.js";
import { CHARACTERS_SETTINGS_LOADER_SCRIPT } from "../characters/client-asset.js";
import { UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { pluginSurfaceClients } from "../plugin-workbench.js";
import { PROMPT_SETTINGS_CLIENT_SCRIPT } from "../settings-prompts.js";
import { SYNC_SETTINGS_CLIENT_SCRIPT } from '../settings-sync.js';
import { ASSISTANT_SETTINGS_CLIENT_SCRIPT } from "../settings-assistant.js";
import { WEB_SEARCH_SETTINGS_CLIENT_SCRIPT } from "../settings-web-search.js";
import { MEMORY_SETTINGS_CLIENT_SCRIPT } from "../settings-memory.js";
import { WORK_RECORDS_SETTINGS_LOADER_SCRIPT } from "../settings-work-records.js";
import { AGENT_DIAGNOSTICS_CLIENT_SCRIPT } from "../settings-agent-diagnostics.js";
import { SETTINGS_UPDATE_CLIENT_SCRIPT } from "./settings-update.js";
import { MCP_ACCESS_CLIENT_SCRIPT } from "./mcp-access.js";
import { MODEL_SETTINGS_CLIENT_SCRIPT } from "./settings-models.js";
import { PROJECT_SETTINGS_CLIENT_SCRIPT } from "./project-settings.js";
import { WEB_SERVICE_SETTINGS_SCRIPT } from "./settings-web-service.js";
import { FUNCTIONS_SETTINGS_CLIENT_SCRIPT } from "../judgment-rules/settings-client.js";
import { CONNECTORS_SETTINGS_CLIENT_SCRIPT } from "./connectors-settings.js";
import { SETTINGS_VIEW_HEIGHT_CLIENT_SCRIPT } from "./settings-view-height.js";
import { SETTINGS_REREAD_CLIENT_SCRIPT } from "./settings-reread.js";

export const RUNTIME_PLAN_CLIENT_SCRIPT = `
  (() => {
    const dialog = document.querySelector("[data-runtime-plan-dialog]");
    if (!dialog) return;
    const title = dialog.querySelector("[data-runtime-plan-title]");
    const message = dialog.querySelector("[data-runtime-plan-message]");
    const changes = dialog.querySelector("[data-runtime-change-list]");
    const backup = dialog.querySelector("[data-runtime-plan-backup]");
    const restart = dialog.querySelector("[data-runtime-plan-restart]");
    const confirmRow = dialog.querySelector("[data-runtime-confirm-row]");
    const confirmInput = dialog.querySelector("[data-runtime-confirm]");
    const confirmLabel = dialog.querySelector("[data-runtime-confirm-label]");
    const applyButton = dialog.querySelector("[data-runtime-plan-apply]");
    const errorBox = dialog.querySelector("[data-runtime-plan-error]");
    const toast = document.querySelector("[data-settings-toast], [data-toast]");
    let activePlan = null, previewGeneration = 0;
    // The settings page whose runtime a confirmed plan changed: it is read again when the preview closes.
    let changedPage = null, planButton = null;
    const showToast = (text) => {
      if (!toast) return;
      toast.textContent = text; toast.dataset.mwState = "done"; toast.classList.remove("is-error");
      toast.classList.add("is-visible");
      setTimeout(() => toast.classList.remove("is-visible"), 2600);
    };
    const invalidatePlan = () => { previewGeneration++; activePlan = null; };
    dialog.addEventListener("cancel", invalidatePlan);
    const closeDialog = () => {
      invalidatePlan();
      dialog.close();
      const changed = changedPage;
      changedPage = null;
      if (changed) void globalThis.molisWorkRereadSettings?.(changed);
    };
    dialog.querySelectorAll("[data-runtime-plan-close]").forEach((button) => button.addEventListener("click", closeDialog));
    confirmInput?.addEventListener("change", () => {
      applyButton.disabled = !confirmInput.checked || !activePlan || activePlan.status !== "ready";
    });
    document.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-runtime-plan]");
      if (!button) return;
      const generation = ++previewGeneration;
      planButton = button;
      const runtimeId = button.dataset.runtimePlan;
      const action = button.dataset.runtimeAction;
      activePlan = null;
      changedPage = null;
      title.textContent = globalThis.t.text("workbench.settings.preparing-connection-preview");
      message.textContent = globalThis.t.text("workbench.settings.molis-work-checking-current-runtime-config-read-only");
      changes.innerHTML = "";
      backup.textContent = globalThis.t.text("workbench.settings.checking");
      restart.textContent = globalThis.t.text("workbench.settings.checking");
      confirmRow.hidden = true;
      confirmInput.checked = false;
      applyButton.disabled = true;
      applyButton.hidden = false;
      applyButton.textContent = globalThis.t.text("workbench.settings.apply");
      errorBox.hidden = true;
      dialog.showModal();
      try {
        const plan = await molisWorkRequest("/api/settings/runtimes/" + encodeURIComponent(runtimeId) + "/plan", { body: { action }, fallback: globalThis.t.text("workbench.settings.could-not-build-runtime-connection-preview") });
        if (generation !== previewGeneration || !dialog.open) return;
        activePlan = plan;
        title.textContent = globalThis.t.text(plan.action === "remove" ? "workbench.settings.removal-preview" : "workbench.settings.connection-preview", { name: plan.display_name });
        message.textContent = plan.message;
        changes.innerHTML = (plan.changes || []).map((change) => "<li><strong>" + escapeText(change.operation === "remove" ? globalThis.t.text("workbench.settings.remove") : change.operation === "replace" ? globalThis.t.text("workbench.settings.replace") : globalThis.t.text("workbench.settings.add")) + "</strong><div><p>" + escapeText(change.target_path) + "</p><small>" + escapeText(change.before) + " → " + escapeText(change.after) + "</small></div></li>").join("") || "<li><strong>" + escapeText(globalThis.t.text("workbench.settings.no-change")) + "</strong><div><p>" + escapeText(globalThis.t.text("workbench.settings.no-change-detail")) + "</p></div></li>";
        backup.textContent = plan.backup_path || globalThis.t.text("workbench.settings.change-needs-no-backup");
        restart.textContent = (plan.restart_instructions || []).join(" ") || globalThis.t.text("workbench.settings.no-restart-needed");
        confirmRow.hidden = plan.status !== "ready";
        confirmLabel.textContent = plan.confirmation;
        applyButton.hidden = plan.status !== "ready";
      } catch (error) {
        if (generation !== previewGeneration || !dialog.open) return;
        molisWorkRequest.show(errorBox, error);
        errorBox.hidden = false;
        message.textContent = globalThis.t.text("workbench.settings.no-configuration-was-changed");
      }
    });
    applyButton?.addEventListener("click", async () => {
      if (!dialog.open || activePlan?.status !== "ready" || !confirmInput.checked || applyButton.disabled) return;
      const generation = previewGeneration, planId = activePlan.plan_id;
      const current = () => generation === previewGeneration && activePlan?.plan_id === planId && dialog.open;
      applyButton.disabled = true;
      applyButton.textContent = globalThis.t.text("workbench.settings.verifying");
      errorBox.hidden = true;
      try {
        const result = await molisWorkRequest("/api/settings/runtimes/" + encodeURIComponent(activePlan.runtime_id) + "/confirm", { body: { plan_id: planId, decision: "confirmed" }, fallback: globalThis.t.text("workbench.settings.runtime-connection-did-not-finish") });
        if (!current()) return;
        message.textContent = result.message;
        changes.innerHTML = "<li><strong>" + escapeText(globalThis.t.text("workbench.settings.done")) + "</strong><div><p>" + escapeText(result.message) + "</p></div></li>";
        confirmRow.hidden = true;
        applyButton.hidden = true;
        changedPage = planButton;
        showToast(result.message);
      } catch (error) {
        if (!current()) return;
        if (error.body?.message) errorBox.textContent = error.body.message; else molisWorkRequest.show(errorBox, error);
        errorBox.hidden = false;
        applyButton.disabled = false;
        applyButton.textContent = globalThis.t.text("workbench.settings.confirm-again");
      }
    });
    const escapeText = ${escapeHtml};
  })();
`;

export const PLUGIN_SETTINGS_EDITOR = String.raw`
document.addEventListener('submit', async event => {
  const form = event.target.closest?.('[data-plugin-setting-editor]');
  if (!form || event.defaultPrevented) return;
  event.preventDefault();
  const row = form.closest('[data-plugin-setting-key]'), section = form.closest('[data-dynamic-plugin-settings]');
  const field = form.elements.namedItem('value'), button = form.querySelector('[type=submit]'), output = form.querySelector('output');
  if (button.disabled) return;
  const identity = section.dataset;
  button.disabled = true;
  try {
    const submitted = field.type === 'checkbox' ? field.checked : field.value;
    const value = field.dataset.format === 'json' ? JSON.parse(submitted)
      : field.dataset.original && submitted === field.defaultValue ? JSON.parse(field.dataset.original) : submitted;
    const result = await molisWorkRequest('/api/settings/plugin-entries/write', { body: {
      plugin_id: identity.dynamicPluginSettings, project_id: identity.dynamicPluginProject || null,
      scope: identity.pluginScope, plugin_install_id: identity.pluginInstallId, installation_generation: identity.installationGeneration,
      manifest_digest: identity.manifestDigest, key: row.dataset.pluginSettingKey, layer: row.dataset.pluginSettingLayer,
      expected_revision: row.dataset.pluginSettingRevision, change: { set: value }, request_id: crypto.randomUUID()
    } });
    const saved = result.values.find(item => item.key === row.dataset.pluginSettingKey);
    if (!saved || saved.state !== 'ok') throw Error(globalThis.t.text('workbench.settings.plugin-value-unavailable'));
    row.dataset.pluginSettingRevision = saved.layer_revisions?.[row.dataset.pluginSettingLayer] || saved.revision;
    row.querySelector('[data-plugin-setting-source]').textContent = JSON.parse(identity.settingSources)[saved.source];
    const unchanged = (field.type === 'checkbox' ? field.checked : field.value) === submitted;
    if (field.type === 'checkbox') {
      const checked = saved.value === true;
      field.defaultChecked = checked;
      if (!unchanged) { output.textContent = ''; return; }
      field.checked = checked;
    } else {
      const formatted = field.dataset.format === 'json' ? JSON.stringify(saved.value) : String(saved.value ?? '');
      const displayValue = field.tagName === 'SELECT' || field.dataset.format === 'json' ? formatted : formatted.replace(/\r\n?/g, '\n');
      if (field.tagName === 'SELECT') {
        for (const option of field.options || []) option.defaultSelected = option.value === formatted;
      } else {
        field.defaultValue = displayValue;
      }
      if (!field.dataset.format && typeof saved.value === 'string' && saved.value.includes('\r')) field.dataset.original = JSON.stringify(saved.value);
      else delete field.dataset.original;
      if (!unchanged) { output.textContent = ''; return; }
      field.value = displayValue;
    }
    output.textContent = globalThis.t.text('workbench.settings.plugin-value-saved');
  } catch(error) {
    if (error instanceof SyntaxError) output.textContent = globalThis.t.text('workbench.settings.plugin-value-invalid');
    else molisWorkRequest.show(output, error);
  } finally { button.disabled = false; }
});
`;

export const SETTINGS_PLUGIN_FRAME_CLIENT_SCRIPT = `
  (() => {
    const packs = Object.fromEntries(${JSON.stringify(pluginSurfaceClients().map(({ id, plugin_id, bundle, assets }) => [id, { id, plugin_id, bundle, assets }]))});
    const mountedByContainer = new WeakMap();
    const mountedByRoot = new WeakMap();
    let frameScript = null;
    const ensureFrameBridge = () => {
      if (typeof globalThis.molisPluginFrames?.mount === "function") return Promise.resolve();
      if (!frameScript) {
        frameScript = new Promise((resolve, reject) => {
          const script = document.createElement("script");
          script.src = "/assets/molis-work-plugin-frame.js";
          script.onload = () => resolve();
          script.onerror = () => { frameScript = null; reject(new Error(globalThis.t.text("common.child.view-code-not-fetched"))); };
          document.head.append(script);
        });
      }
      return frameScript;
    };
    const showToast = (text, opt) => {
      const toast = document.querySelector("[data-settings-toast], [data-toast]");
      if (!toast) return;
      const isError = opt === true || (opt && typeof opt === "object" && opt.tone === "error");
      toast.textContent = String(text ?? "");
      toast.classList.toggle("is-error", Boolean(isError));
      toast.classList.add("is-visible");
      setTimeout(() => toast.classList.remove("is-visible"), 3000);
    };
    const disposeFrames = (container) => {
      const entry = mountedByContainer.get(container);
      if (entry) { mountedByContainer.delete(container); entry.dispose(); }
    };
    globalThis.molisWorkDisposeSettingsFrames = disposeFrames;
    const mountSettingsFrames = (root = document, page = null) => {
      const scope = root && root.querySelectorAll ? root : document;
      const targets = [
        ...(scope instanceof HTMLElement && scope.matches('[data-plugin-slot="workbench.settings"]') ? [scope] : []),
        ...scope.querySelectorAll('[data-plugin-slot="workbench.settings"]'),
      ];
      if (!targets.length) return;
      const container = scope instanceof HTMLElement ? scope : (document.querySelector("body.settings-page .settings-content") || document.body);
      const pending = targets.filter(frameRoot => {
        const live = mountedByRoot.get(frameRoot);
        return !(live && live.alive() && frameRoot.isConnected && (frameRoot.dataset.uiClientState === "loading" || frameRoot.querySelector(":scope > iframe[data-plugin-frame]")?.isConnected));
      });
      const existing = mountedByContainer.get(container);
      if (!pending.length && existing) {
        if (page?.retain) page.retain({ dispose: existing.dispose, beforeReplace: async () => true });
        return;
      }
      disposeFrames(container);
      let disposed = false;
      const scopes = [];
      const dispose = () => {
        if (disposed) return;
        disposed = true;
        while (scopes.length) scopes.pop().dispose();
      };
      mountedByContainer.set(container, { dispose });
      if (page?.retain) page.retain({ dispose, beforeReplace: async () => true });
      const baseMountPluginClient = (globalThis.__molisSettingsLifecycle ||= (${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT})());
      void ensureFrameBridge().then(() => {
        if (disposed) return;
        for (const frameRoot of targets) {
          if (!frameRoot.isConnected) continue;
          const prev = mountedByRoot.get(frameRoot);
          if (prev) { mountedByRoot.delete(frameRoot); prev.dispose(); }
          frameRoot.querySelectorAll(":scope > iframe[data-plugin-frame]").forEach(node => node.remove());
          frameRoot.removeAttribute("data-ui-client-state");
          const source = frameRoot.dataset.pluginPageSource;
          const id = frameRoot.dataset.pluginClient || frameRoot.dataset.settingsSurface || "";
          const base = source
            ? { id: frameRoot.dataset.settingsSurface || id, plugin_id: frameRoot.dataset.installedPlugin || frameRoot.dataset.pluginOwner || "", bundle: id, assets: [], projection: source }
            : packs[id] || { id, plugin_id: frameRoot.dataset.pluginOwner || "", bundle: id, assets: [] };
          const pack = frameRoot.dataset.pluginStatic === "true" ? { ...base, static: true } : base;
          const prefix = frameRoot.dataset.settingsRoutePrefix || "";
          let rootScope = null;
          const frameHost = {
            mountPluginClient: (el) => {
              const s = baseMountPluginClient(el);
              if (s && el === frameRoot) {
                rootScope = s;
                scopes.push(s);
                mountedByRoot.set(frameRoot, { alive: () => s.alive, dispose: () => s.dispose() });
                s.own(() => { if (mountedByRoot.get(frameRoot)?.dispose) mountedByRoot.delete(frameRoot); });
                if (frameRoot.closest("[data-work-surface]")) {
                  s.whenVisible(() => () => { if (!disposed) disposeFrames(container); });
                }
              }
              return s;
            },
            route: path => prefix + path,
            projectId: () => (prefix.startsWith("/projects/") ? decodeURIComponent(prefix.slice("/projects/".length)) : document.body.dataset.projectId || ""),
            projectTitle: () => "",
            showToast,
          };
          void globalThis.molisPluginFrames.mount(frameRoot, frameHost, pack).then(mounted => {
            if (disposed) mounted.scope.dispose();
            else if (mounted.scope !== rootScope) scopes.push(mounted.scope);
          }, error => {
            if (!disposed && frameRoot.isConnected) showToast(error?.message || String(error), true);
          });
        }
      }, error => { if (!disposed) showToast(error?.message || String(error), true); });
    };
    globalThis.molisWorkMountSettingsFrames = mountSettingsFrames;
    if (!globalThis.__molisStandaloneSettingsLinkListener) {
      globalThis.__molisStandaloneSettingsLinkListener = true;
      document.addEventListener("molis-work:open-settings-path", event => {
        if (event.defaultPrevented || !document.body.classList.contains("settings-page") || document.querySelector("[data-tab-workspace]")) return;
        const href = event.detail?.href;
        if (typeof href !== "string") return;
        let url;
        try { url = new URL(href, location.origin); } catch { return; }
        if (url.origin === location.origin && url.pathname.startsWith("/settings")) {
          event.preventDefault();
          location.assign(url.pathname + url.search + url.hash);
        }
      });
    }
    if (document.body.classList.contains("settings-page")) mountSettingsFrames(document);
  })();
`;

export const SETTINGS_PLUGIN_ENABLE_CLIENT_SCRIPT = `
  (() => {
    const bind = (root = document) => {
      const scope = root && root.querySelectorAll ? root : document;
      scope.querySelectorAll("[data-settings-plugin-disabled]").forEach(card => {
        if (card.dataset.bound === "1") return;
        card.dataset.bound = "1";
        const pluginId = card.dataset.pluginId || "";
        const projectId = card.dataset.projectId || "";
        let expectedRevision = card.dataset.expectedRevision || "";
        const statusEl = card.querySelector("[data-settings-plugin-enable-status]");
        const button = card.querySelector("[data-settings-plugin-enable]");
        if (!pluginId || !projectId || !button) return;
        button.addEventListener("click", async () => {
          button.disabled = true;
          try {
            await molisWorkRequest("/api/settings/projects/" + encodeURIComponent(projectId) + "/plugins", {
              method: "POST",
              body: { plugin_id: pluginId, expected_revision: expectedRevision },
              fallback: globalThis.t.text("workbench.settings.plugin-enable-failed"),
            });
            await globalThis.molisWorkRereadSettings?.(card);
          } catch (error) {
            if (!card.isConnected) return;
            const message = error?.message || globalThis.t.text("workbench.settings.plugin-enable-failed");
            if (error?.body?.details?.committed === true) {
              if (statusEl) statusEl.textContent = message;
              button.remove();
              return;
            }
            try {
              const { projects } = await molisWorkRequest("/api/settings/project-plugins", {
                fallback: globalThis.t.text("workbench.settings.plugin-enable-failed"),
              });
              if (!card.isConnected) return;
              const observed = (projects || []).find(row => row.project_id === projectId);
              if (observed?.plugins?.includes(pluginId)) {
                await globalThis.molisWorkRereadSettings?.(card);
                return;
              }
              if (observed?.revision) {
                expectedRevision = observed.revision;
                card.dataset.expectedRevision = expectedRevision;
              }
              if (statusEl) statusEl.textContent = message;
              button.disabled = false;
            } catch (readError) {
              if (statusEl) statusEl.textContent = readError?.message || message;
              button.disabled = false;
            }
          }
        });
      });
    };
    globalThis.molisWorkBindPluginEnableSettings = bind;
    bind(document);
  })();
`;

export const SETTINGS_CLIENT_SCRIPT = SETTINGS_REREAD_CLIENT_SCRIPT + PLUGIN_SETTINGS_EDITOR + SETTINGS_PLUGIN_FRAME_CLIENT_SCRIPT + SETTINGS_PLUGIN_ENABLE_CLIENT_SCRIPT + SKILL_SETTINGS_CLIENT_SCRIPT + KIT_SETTINGS_LOADER_SCRIPT + CHARACTERS_SETTINGS_LOADER_SCRIPT + MODEL_SETTINGS_CLIENT_SCRIPT + WEB_SERVICE_SETTINGS_SCRIPT + PROJECT_SETTINGS_CLIENT_SCRIPT + RUNTIME_PLAN_CLIENT_SCRIPT + CONNECTORS_SETTINGS_CLIENT_SCRIPT + PROMPT_SETTINGS_CLIENT_SCRIPT + ASSISTANT_SETTINGS_CLIENT_SCRIPT + WEB_SEARCH_SETTINGS_CLIENT_SCRIPT + MEMORY_SETTINGS_CLIENT_SCRIPT + AGENT_DIAGNOSTICS_CLIENT_SCRIPT + SETTINGS_UPDATE_CLIENT_SCRIPT + `
` + FUNCTIONS_SETTINGS_CLIENT_SCRIPT + MCP_ACCESS_CLIENT_SCRIPT + SYNC_SETTINGS_CLIENT_SCRIPT + WORK_RECORDS_SETTINGS_LOADER_SCRIPT + SETTINGS_VIEW_HEIGHT_CLIENT_SCRIPT;


export const PROJECT_GUIDANCE_CLIENT_SCRIPT = `
  (() => {
    const bind = (root = document, options = {}) => {
    const scope = root && root.querySelector ? root : document;
    const editor = scope.querySelector("[data-guidance-editor]");
    const form = scope.querySelector("[data-guidance-form]");
    const dataNode = scope.querySelector("[data-project-guidance-json], #project-guidance-data");
    if (!editor || !form || !dataNode || editor.dataset.bound === "1") return;
    editor.dataset.bound = "1";
    const routePrefix = (scope.closest && scope.closest("[data-route-prefix]"))?.dataset.routePrefix
      || scope.dataset?.routePrefix
      || document.body.dataset.routePrefix || "";
    const state = JSON.parse(dataNode.textContent || "{}");
    const entries = [...(state.entries || []), ...(state.inactive_entries || [])];
    const fields = form.querySelector("[data-guidance-editor-fields]");
    const title = editor.querySelector("[data-guidance-editor-title]");
    const description = editor.querySelector("[data-guidance-editor-description]");
    const errorBox = form.querySelector("[data-guidance-editor-error]");
    const submit = form.querySelector('button[type="submit"]');
    const modeInput = form.elements.action;
    const idInput = form.elements.guidance_id;
    const kindInput = form.elements.kind;
    const contentInput = form.elements.content;
    const reasonInput = form.elements.reason;
    let returnFocus = null;
    let saving = false;
    let focusTimer;
    const labels = {
      add: { title: globalThis.t.text("workbench.settings.add-project-guidance"), description: globalThis.t.text("workbench.settings.after-saving-immediately-becomes-long-term-context-shared"), submit: globalThis.t.text("workbench.settings.save-guidance") },
      edit: { title: globalThis.t.text("workbench.settings.edit-project-guidance"), description: globalThis.t.text("workbench.settings.previous-revision-remains-history-below"), submit: globalThis.t.text("workbench.settings.save-new-revision") },
    };
    const receiptKey = "molis-work-guidance-receipt:" + routePrefix;
    const guidancePath = (id) => routePrefix + "/api/project-guidance" + (id ? "/" + encodeURIComponent(id) : "");
    // What puts an entry back as it was before this write: the page's undo (D-16), sent through the same route as the person.
    const undoFor = (applied, entry, before) => {
      if (!entry) return null;
      if (applied === "add" || applied === "restore") return { path: guidancePath(entry.guidance_id), body: { action: "deactivate" } };
      if (applied === "deactivate") return { path: guidancePath(entry.guidance_id), body: { action: "restore" } };
      if (applied === "edit" && before) return { path: guidancePath(entry.guidance_id), body: { action: "edit", kind: before.kind, content: before.content } };
      return null;
    };
    // After a write this page is read again in place; the new page's binding shows the receipt, and its undo, once.
    const remember = async (text, undo) => {
      try { sessionStorage.setItem(receiptKey, JSON.stringify({ text, undo })); } catch { /* The write stands without its receipt. */ }
      saving = false;
      await globalThis.molisWorkRereadSettings?.(form);
    };
    const openEditor = (mode, guidanceId = "", trigger = null) => {
      if (saving) return;
      clearTimeout(focusTimer);
      const entry = entries.find((item) => item.guidance_id === guidanceId);
      const copy = labels[mode] || labels.add;
      returnFocus = trigger?.nodeType === 1
        ? trigger
        : document.activeElement?.nodeType === 1
          ? document.activeElement
          : null;
      form.reset();
      modeInput.value = mode;
      idInput.value = guidanceId;
      title.textContent = copy.title;
      description.textContent = copy.description;
      submit.textContent = copy.submit;
      errorBox.hidden = true;
      if (entry) {
        kindInput.value = entry.kind;
        contentInput.value = entry.content;
      } else {
        kindInput.value = trigger?.dataset.guidanceKind || "context";
        contentInput.value = "";
      }
      reasonInput.value = "";
      editor.hidden = false; editor.closest(".guidance-document")?.setAttribute("data-editing", "");
      const reduceMotion = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
      editor.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
      focusTimer = setTimeout(() => { if (!editor.hidden) contentInput.focus(); }, reduceMotion ? 0 : 220);
    };
    const closeEditor = () => {
      if (saving) return;
      clearTimeout(focusTimer);
      const focusTarget = returnFocus;
      editor.hidden = true; editor.closest(".guidance-document")?.removeAttribute("data-editing");
      form.reset();
      errorBox.hidden = true;
      returnFocus = null;
      focusTarget?.focus();
    };
    const bindEditorTrigger = (button, mode, guidanceId = "") => {
      const open = () => openEditor(mode, guidanceId, button);
      button.addEventListener("click", open);
      button.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        open();
      });
    };
    scope.querySelectorAll("[data-guidance-new]").forEach((button) => {
      bindEditorTrigger(button, "add");
    });
    scope.querySelectorAll("[data-guidance-edit]").forEach((button) => {
      bindEditorTrigger(button, "edit", button.dataset.guidanceEdit);
    });
    // Switching an entry off or back on is one click, with an undo; nothing to fill in (D-16).
    const act = async (button, path, body, done) => {
      if (saving || button.disabled) return;
      saving = true;
      button.disabled = true;
      const problem = scope.querySelector("[data-guidance-proposal-error]") || receipt;
      try {
        done(await molisWorkRequest(path, { method: "POST", body, fallback: globalThis.t.text("workbench.settings.could-not-save-project-guidance-check-input-try") }));
      } catch (error) {
        saving = false;
        button.disabled = false;
        if (problem) { problem.hidden = false; problem.setAttribute("role", "alert"); molisWorkRequest.show(problem.querySelector("[data-guidance-receipt-text]") || problem, error); }
      }
    };
    scope.querySelectorAll("[data-guidance-action]").forEach((button) => {
      const mode = button.dataset.guidanceAction, guidanceId = button.dataset.guidanceId;
      button.addEventListener("click", () => act(button, guidancePath(guidanceId), { action: mode },
        (result) => remember(copyReceipt(mode), undoFor(mode, result.entry, null))));
    });
    // A proposal from the Assistant, an Agent or a workflow is written only when the person accepts it (user 2026-12-06).
    scope.querySelectorAll("[data-guidance-proposal-decide]").forEach((button) => {
      const decision = button.dataset.guidanceProposalDecide, proposalId = button.dataset.proposalId;
      const proposal = (state.proposals || []).find((item) => item.proposal_id === proposalId);
      const before = proposal?.guidance_id ? entries.find((item) => item.guidance_id === proposal.guidance_id) : null;
      button.addEventListener("click", () => act(button, routePrefix + "/api/project-guidance/proposals/" + encodeURIComponent(proposalId), { decision },
        (result) => remember(decision === "accept" ? copyReceipt(result.applied) : globalThis.t.text("workbench.project-guidance.proposal-dismissed"),
          decision === "accept" ? undoFor(result.applied, result.entry, before) : null)));
    });
    editor.querySelectorAll("[data-guidance-editor-close]").forEach((button) => {
      button.addEventListener("click", closeEditor);
    });
    editor.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeEditor();
    });
    form.addEventListener("input", () => { errorBox.hidden = true; });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (saving) return;
      const mode = modeInput.value;
      const guidanceId = idInput.value;
      const content = String(contentInput.value || "").trim();
      const reason = String(reasonInput.value || "").trim();
      if (!content) {
        errorBox.textContent = globalThis.t.text("workbench.settings.enter-project-guidance-text");
        errorBox.hidden = false;
        contentInput.focus();
        return;
      }
      const submitLabel = submit.textContent;
      saving = true;
      errorBox.hidden = true;
      form.setAttribute("aria-busy", "true");
      const enabledControls = [...editor.querySelectorAll("button, input, select, textarea")].filter(control => !control.disabled);
      enabledControls.forEach(control => { control.disabled = true; });
      submit.disabled = true;
      submit.textContent = globalThis.t.text("workbench.settings.saving");
      try {
        const isAdd = mode === "add";
        const before = entries.find((item) => item.guidance_id === guidanceId) || null;
        const result = await molisWorkRequest(guidancePath(isAdd ? "" : guidanceId), {
          method: "POST",
          body: { action: isAdd ? undefined : mode, kind: kindInput.value, content, reason },
          fallback: globalThis.t.text("workbench.settings.could-not-save-project-guidance-check-input-try"),
        });
        await remember(copyReceipt(mode), undoFor(mode, result.entry, before));
      } catch (error) {
        molisWorkRequest.show(errorBox, error);
        errorBox.hidden = false;
        saving = false;
        form.removeAttribute("aria-busy");
        enabledControls.forEach(control => { control.disabled = false; });
        submit.textContent = submitLabel;
        submit.focus();
      }
    });
    const receipt = scope.querySelector("[data-guidance-receipt]");
    try {
      const saved = JSON.parse(sessionStorage.getItem(receiptKey) || "null");
      sessionStorage.removeItem(receiptKey);
      const undoButton = receipt?.querySelector("[data-guidance-undo]");
      if (receipt && saved?.text) {
        receipt.querySelector("[data-guidance-receipt-text]").textContent = saved.text;
        receipt.hidden = false;
        queueMicrotask(() => { if (receipt.isConnected && !receipt.hidden) receipt.scrollIntoView({ block: "nearest", behavior: "instant" }); });
        if (undoButton && saved.undo) {
          undoButton.hidden = false;
          undoButton.addEventListener("click", () => act(undoButton, saved.undo.path, saved.undo.body,
            () => remember(globalThis.t.text("workbench.project-guidance.undone"), null)));
        }
      }
    } catch { /* Ignore unavailable sessionStorage when reading settings receipt. */ }
    // D0225: only an opaque, actor/project/purpose-bound one-time reference crosses the URL.
    const reference = new URLSearchParams(options.search || location.search).get("draft_ref");
    if (reference) {
      if (new URLSearchParams(location.search).has("draft_ref")) history.replaceState(null, "", location.pathname);
      else if (scope.dataset?.settingsSearch) delete scope.dataset.settingsSearch;
      void molisWorkRequest(routePrefix + "/api/contextual/draft-reference/take", { body: { purpose: "project-guidance", reference } }).then(async draft => {
        const [id, version] = JSON.parse(draft.text);
        const data = await molisWorkRequest(routePrefix + "/api/memory/overview?scope=project");
        if (!editor.isConnected) return;
        const memory = data.items.find(item => item.memory_id === id && item.scope === "project" && item.version === version);
        if (!memory) throw new Error(globalThis.t.text("workbench.settings.this-memory-has-changed-or-is-unavailable-return"));
        openEditor("add"); kindInput.value = "convention";
        contentInput.value = memory.text.trim();
        reasonInput.value = globalThis.t.text("workbench.settings.promoted-project-memory");
      }).catch(failure => { if (receipt?.isConnected) { receipt.hidden = false; receipt.setAttribute("role", "alert"); molisWorkRequest.show(receipt.querySelector("[data-guidance-receipt-text]"), failure); } });
    }
    function copyReceipt(mode) {
      if (mode === "edit") return globalThis.t.text("workbench.settings.new-project-guidance-revision-active");
      if (mode === "deactivate") return globalThis.t.text("workbench.settings.project-guidance-was-deactivated-will-no-longer-be");
      if (mode === "restore") return globalThis.t.text("workbench.settings.project-guidance-was-restored-back-runtime-prompt");
      return globalThis.t.text("workbench.settings.project-guidance-was-added-will-be-used-all");
    }
    };
    globalThis.molisWorkBindProjectGuidance = bind;
    bind(document);
  })();
`;
