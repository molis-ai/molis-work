import { renderObjectRow, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
/**
 * Settings › 诊断 › “助理与执行服务”: the execution runtime's own account of its assembly, and the Assistant's latest
 * rounds with the exact identities and versions they ran with. For developers; the conversation never shows these.
 */
export function renderAgentDiagnostics({ }: { readText(text: string): string }): string {
  // One row of the installation card; it opens in place like every other object row.
  return renderObjectRow({ name: uiText.text("workbench.settings-agent-diagnostics.assistant-execution-service"),
    hint: uiText.text("workbench.settings-agent-diagnostics.what-execution-service-actually-assembled-which-local-capabiliti"),
    attrs: { id: "agent-diagnostics", "data-agent-diagnostics": true },
    body: `<div data-agent-diagnostics-body><p class="mw-settings-section__note mw-loading">${uiText("workbench.settings-agent-diagnostics.loading")}</p></div>` });
}

/** Settings › 诊断 › “提示词与角色登记”: what each source registered, what did not take effect and why. For developers. */
export function renderPromptRegistryDiagnostics(): string {
  return renderObjectRow({ name: uiText.text("workbench.settings-call-diagnostics.prompt-character-registry"),
    hint: uiText.text("workbench.settings-call-diagnostics.see-what-each-source-registered-what-not-effect"),
    attrs: { id: "prompt-registry", "data-prompt-diagnostics": true },
    body: `<div data-prompt-diagnostics-body><p class="mw-settings-section__note mw-loading">${uiText("workbench.settings-agent-diagnostics.loading")}</p></div>` });
}
