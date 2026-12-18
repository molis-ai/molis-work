import { readFileSync } from "node:fs";
import { escapeHtml, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { scriptJson } from "./plugin-directory.js";

/**
 * 设置 › 评测 (63-2b, the approved sample in docs/design/whole-product/b-eval.js). The page is a frame its own program fills: that program and its
 * styles are fetched only by a page that shows it (`/assets/molis-work-evaluation.js`), and the shared stylesheet carries none of it.
 */
export function renderEvaluationSettings(options: { readonly draft: string | null; readonly models: readonly { readonly provider_id: string; readonly provider_name: string; readonly model_id: string; readonly default?: boolean }[] }): string {
  const draft = options.draft ? ` data-ev-draft="${escapeHtml(options.draft)}"` : "";
  return `<section class="settings-document ev-page" aria-labelledby="ev-title" data-evaluation-settings data-ev-models="${escapeHtml(scriptJson(options.models))}"${draft}>
    <header class="settings-page-heading"><h1 id="ev-title">${uiText("workbench.settings-evaluation.title")}</h1></header>
    <div class="ev-body" data-ev-body><p class="ev-sub mw-loading" role="status">${uiText("workbench.settings-evaluation.loading")}</p></div>
  </section>`;
}

let client: string | null = null;
export function renderMolisWorkEvaluationClientScript(): string {
  return client ??= readFileSync(new URL("./evaluation-client.js", import.meta.url), "utf8").trim();
}
export const EVALUATION_SETTINGS_LOADER_SCRIPT = readFileSync(new URL("../dist/evaluation-loader.js", import.meta.url), "utf8").trim();
