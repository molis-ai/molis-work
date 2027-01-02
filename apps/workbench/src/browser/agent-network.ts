import type { AgentNetworkRule, AgentNetworkState } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import type { AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { escapeHtml, renderButton, renderPopover, renderSwitch, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installAnchoredMenu } from "@molis-ai/molis-work-design-system/browser";
import { toastFailure } from "./browser-utils.js";
import { COVER_WORDS, watchCover } from "./plugin-frame/card-cover.js";
import type { FrameScope } from "./plugin-frame/types.js";

/**
 * The platform's network menu beside an AI conversation (115-2): a button that says whether its work may reach the network, and under it the
 * project's and the conversation's switches and the commands the person always allows. Drawn and answered by the shell only; the page it
 * stands on keeps an empty place for it.
 */
export interface AgentNetworkMenu {
  /** The conversation it stands beside; null before the first message, when only the project's switch applies. */
  show(session: AgentSessionRef | null): void;
}

type Change = { readonly project_open: boolean } | { readonly conversation_open: boolean } | { readonly revoke_rule: string } | { readonly unsandboxed: false };

const escape = (value: string) => escapeHtml(value);
const word = (key: Parameters<typeof uiText.text>[0], args?: Parameters<typeof uiText.text>[1]) => escape(uiText.text(key, args));
const shellWord = (value: string) => /^[A-Za-z0-9_./:=@%+,-]+$/u.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
const commandLine = ({ command, args, file }: AgentNetworkRule) =>
  [command, ...args].map((value, index) => file && index === file.argument + 1 ? `${file.directory}/*${file.suffix}` : shellWord(value)).join(" ");

let sequence = 0;

export function mountAgentNetwork(place: HTMLElement, scope: FrameScope, options: { route(path: string): string; headers(): Record<string, string> }): AgentNetworkMenu {
  const id = `agent-network-${++sequence}`;
  let session: AgentSessionRef | null = null, state: AgentNetworkState | undefined, failed = false, rules = false, busy = false, generation = 0, said = "";
  let refreshAfterSave = false;
  /** While the menu is open: a side view cannot see what the window around it draws over it, such as a toast with a page's own words. */
  let watching: AbortController | undefined, refused: ReturnType<typeof watchCover> | undefined;
  place.classList.add("agent-network");
  installAnchoredMenu();
  const offline = () => state !== undefined && (!state.project_open || state.conversation_open === false);

  const row = (name: "project" | "task", label: string, off: boolean, disabled = false) => renderSwitch({ label, checked: off, disabled: disabled || busy, attrs: { "data-agent-network-switch": name } });
  const ruleRow = (rule: AgentNetworkRule) => `<li class="agent-network__rule"><code translate="no">${escape(commandLine(rule))}</code>
      <p>${rule.file ? word("workbench.agent-network.rule-files", { directory: rule.file.directory, suffix: rule.file.suffix }) : word("workbench.agent-network.rule-exact")}</p>
      <p><span translate="no" title="${escape(rule.cwd)}">${escape(rule.cwd.split("/").filter(Boolean).at(-1) ?? rule.cwd)}</span> · ${word("workbench.agent-network.rule-until")}</p>
      ${renderButton({ label: uiText.text("workbench.agent-network.rule-revoke"), variant: "danger", size: "sm", disabled: busy, attrs: { "data-agent-network-revoke": rule.id } })}</li>`;
  const body = () => (said ? `<p role="alert">${escape(said)}</p>` : "") + content();
  const content = () => {
    if (failed) return `<p role="alert">${word("workbench.agent-network.failed")}</p>${renderButton({ label: uiText.text("workbench.agent-network.retry"), size: "sm", attrs: { "data-agent-network-retry": "" } })}`;
    if (!state) return `<p role="status">${word("workbench.agent-network.loading")}</p>`;
    if (rules) return `${renderButton({ label: uiText.text("workbench.agent-network.rules"), icon: "chevron-left", variant: "ghost", size: "sm", attrs: { "data-agent-network-back": "", "aria-label": uiText.text("workbench.agent-network.rules-back") } })}
      ${state.rules.length ? `<ul class="agent-network__rules">${state.rules.map(ruleRow).join("")}</ul>` : `<p>${word("workbench.agent-network.rules-empty")}</p>`}
      ${state.unsandboxed ? renderButton({ label: uiText.text("workbench.agent-network.consent-withdraw"), variant: "danger", size: "sm", disabled: busy, attrs: { "data-agent-network-withdraw": "" } }) : ""}`;
    return `<strong>${word(offline() ? "workbench.agent-network.offline" : "workbench.agent-network.online")}</strong>${row("project", uiText.text("workbench.agent-network.project-off"), !state.project_open)}
      ${row("task", uiText.text("workbench.agent-network.task-off"), state.conversation_open === false, state.conversation_open === null)}
      <p>${word(state.conversation_open === null ? "workbench.agent-network.task-later" : "workbench.agent-network.reach")}</p><p>${word("workbench.agent-network.restriction")}</p>
      ${renderButton({ label: uiText.text("workbench.agent-network.rules"), icon: "shield", variant: "ghost", size: "sm", attrs: { "data-agent-network-rules": "" } })}`;
  };
  place.innerHTML = `<span data-agent-network-button></span>${renderPopover({ body: `<div class="agent-network__body" data-agent-network-body></div>`, className: "mw-anchored-menu agent-network__menu", attrs: { id, role: "dialog", "aria-label": uiText.text("workbench.agent-network.rules") } })}`;
  const slot = place.querySelector<HTMLElement>("[data-agent-network-button]")!, menu = place.querySelector<HTMLElement>(`#${id}`)!, panel = menu.querySelector<HTMLElement>("[data-agent-network-body]")!;
  const draw = () => {
    const off = offline();
    const name = uiText.text(!state ? "workbench.agent-network.settings" : off ? "workbench.agent-network.offline" : "workbench.agent-network.online");
    const label = uiText.text("workbench.agent-network.label", {
      state: state ? name : uiText.text(failed ? "workbench.agent-network.failed" : "workbench.agent-network.loading"),
    });
    let button = slot.querySelector<HTMLButtonElement>("button");
    if (!button) {
      slot.innerHTML = renderButton({ label: name, variant: "ghost", size: "sm", icon: "globe", attrs: { id: `${id}-button`, "data-anchored-menu": true, popovertarget: id, "aria-controls": id, "aria-haspopup": "dialog", "aria-expanded": String(menu.matches(":popover-open")) } });
      button = slot.querySelector<HTMLButtonElement>("button")!;
    }
    // The button stays the same element: the open menu is anchored to it and focus returns to it.
    button.querySelector("use")?.setAttribute("href", `#icon-${off ? "lock" : "globe"}`);
    const text = [...button.childNodes].filter(node => !(node instanceof SVGElement) && node.textContent?.trim()).at(-1);
    if (text) text.textContent = name;
    button.setAttribute("aria-label", label); button.title = label; button.toggleAttribute("data-offline", off);
    menu.setAttribute("aria-label", label);
    const active = document.activeElement, key = active instanceof HTMLElement && panel.contains(active) ? [...active.attributes].find(attribute => attribute.name.startsWith("data-agent-network-")) : undefined;
    panel.innerHTML = body(); panel.setAttribute("aria-busy", String(busy));
    if (key) (panel.querySelector<HTMLElement>(`[${key.name}="${CSS.escape(key.value)}"]`) ?? panel.querySelector<HTMLElement>("button, input"))?.focus();
  };
  const ask = async (change?: Change) => {
    // Opening the menu or hearing of another grant must not supersede a pending write with an earlier state.
    if (busy && !change) { refreshAfterSave = true; return; }
    const mine = ++generation, query = session ? `?${new URLSearchParams({ runtime: session.runtime_id, session: session.session_id })}` : "";
    try {
      const next = await molisWorkRequest<AgentNetworkState>(options.route("/api/agent/network") + query, { headers: options.headers(), scope, ...(change ? { body: change } : {}) });
      if (mine !== generation || !scope.alive) return;
      state = next; failed = false;
    } catch (error) {
      if (mine !== generation || !scope.alive) return;
      if (change) toastFailure(error);
      state = undefined; failed = true;
    }
    busy = false; draw();
    if (refreshAfterSave) { refreshAfterSave = false; void ask(); }
  };
  const save = (change: Change) => {
    if (busy) return;
    // The menu tells that it opened a moment after it shows; nothing was looked at before that.
    const reason = refused ? refused() : "moved";
    said = reason ? uiText.text(COVER_WORDS[reason]) : "";
    // Drawn again from what was read, so a switch pressed in vain goes back.
    if (reason) { draw(); return; }
    busy = true; draw(); void ask(change);
  };
  scope.listen(place, "change", event => {
    const input = event.target as HTMLInputElement, name = input.dataset.agentNetworkSwitch;
    if (name === "project") save({ project_open: !input.checked }); else if (name === "task") save({ conversation_open: !input.checked });
  });
  scope.listen(place, "click", event => {
    const button = (event.target as Element).closest<HTMLElement>("button");
    if (!button) return;
    if (button.dataset.agentNetworkRules !== undefined) { rules = true; draw(); panel.querySelector<HTMLElement>("button")?.focus(); }
    else if (button.dataset.agentNetworkBack !== undefined) { rules = false; draw(); panel.querySelector<HTMLElement>("input")?.focus(); }
    else if (button.dataset.agentNetworkRetry !== undefined) void ask();
    else if (button.dataset.agentNetworkRevoke) save({ revoke_rule: button.dataset.agentNetworkRevoke });
    else if (button.dataset.agentNetworkWithdraw !== undefined) save({ unsandboxed: false });
  });
  // Opened: read again, as a rule may have been kept or taken back elsewhere since.
  scope.listen(menu, "toggle", event => {
    watching?.abort(); watching = refused = undefined; said = "";
    if ((event as ToggleEvent).newState !== "open") return;
    watching = new AbortController(); refused = watchCover(document, () => [menu], { signal: watching.signal });
    rules = false; draw(); void ask();
  });
  scope.own(() => watching?.abort());
  scope.listen(window, "molis:authorization-changed", () => { void ask(); });
  draw();
  return { show(next) {
    if (generation && next?.session_id === session?.session_id && next?.runtime_id === session?.runtime_id) return;
    session = next; state = undefined; failed = busy = rules = refreshAfterSave = false; said = "";
    draw(); void ask();
  } };
}
