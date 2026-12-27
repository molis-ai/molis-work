import { type ModelChoice, type ModelPrice, type ModelApiFormat, type ModelProviderCheck, type ModelProviderHealth, type ModelProviderRecord, type ModelProviderStatus, type ModelPromptCacheMode, type ModelRecord, type ModelTemplateChoice, type ModelThinkingMode, TEXT_MODEL_API_FORMATS, ASSUMED_MODEL_WINDOW_TOKENS, COMPACT_AT_PERCENT, DEFAULT_PROMPT_CACHE_MODE, promptCacheIsClientControlled } from "@molis-ai/molis-work-contracts/services/models";
import { escapeHtml, renderCollapsible as renderPriceCollapsible, t, format, listArg, t as uiText, renderButton, renderCard, renderChoice, renderSettingRow, renderSettingsSection, renderStatusMark, renderSwitch, type MwStatusTone, type PluginIconName, type StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderCollapsible, renderCombobox, renderDialog } from "@molis-ai/molis-work-design-system";
import type { JudgmentModelOption } from "@molis-ai/molis-work-contracts/modules/functions";
import type { ConnectorConnectionView } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { JudgmentSettingsView } from "./settings-view.js";
import { renderConnectionProgress } from "./service-connection-parts.js";

/** The same units and field names in the full model form and the usage page's short editor. */
export function renderPriceFields(price?: ModelPrice): string {
  const amount = (key: Exclude<keyof ModelPrice, "currency">, label: string, optional = false) =>
    `<label class="model-row-flag">${escapeHtml(label)}
      <input class="mw-input model-row-number" data-price-amount="${key}" inputmode="decimal" autocomplete="off"
        value="${escapeHtml(String(price?.[key] ?? ""))}"${optional ? ` placeholder="${t("workbench.model-price.as-input")}"` : ""}></label>`;
  const currency = price?.currency ?? "CNY";
  const currencies = [...new Set(["CNY", "USD", currency])];
  return `<div class="model-row" data-price-fields>
    <label class="model-row-flag">${t("workbench.model-price.currency")}
      <select class="mw-select" data-price-currency>${currencies.map(code => `<option${code === currency ? " selected" : ""}>${escapeHtml(code)}</option>`).join("")}</select></label>
    ${amount("input", t.text("workbench.model-price.input"))}
    ${amount("output", t.text("workbench.model-price.output"))}
    ${amount("cache_read", t.text("workbench.model-price.cache-read"), true)}
    ${amount("cache_write", t.text("workbench.model-price.cache-write"), true)}
  </div>`;
}

export function renderPriceEditor(price?: ModelPrice, template?: string | null): string {
  const suggested = price && template;
  const body = `${suggested ? `<p class="model-field-note" data-price-reference>${template === "deepseek"
      ? t("workbench.model-price.off-peak") : t("workbench.model-price.standard")}</p>` : ""}
    ${renderPriceFields(price)}
    <p class="model-field-note">${t("workbench.model-price.explain")}
      <button type="button" class="mw-btn mw-btn--link" data-price-clear>${t("workbench.model-price.clear")}</button></p>
  `;
  return renderPriceCollapsible({ summary: t.text("workbench.model-price.per-million"), body, open: Boolean(suggested), attrs: { "data-model-price": "" } });
}

/**
 * Static brand artwork from @lobehub/icons-static-svg 1.107.0, https://github.com/lobehub/lobe-icons.
 * The template id selects artwork only. Never derive image URLs or markup from provider input.
 *
 * MIT License
 *
 * Copyright (c) 2023 LobeHub
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
const marks = /* @__PURE__ */ new Map<string, string>([
  ["anthropic", '<symbol id="model-mark-anthropic" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd"><path d="M13.827 3.52h3.603L24 20h-3.603l-6.57-16.48zm-7.258 0h3.767L16.906 20h-3.674l-1.343-3.461H5.017l-1.344 3.46H0L6.57 3.522zm4.132 9.959L8.453 7.687 6.205 13.48H10.7z"/></symbol>'],
  ["openai", '<symbol id="model-mark-openai" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd"><path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"/></symbol>'],
  ["gemini", '<symbol id="model-mark-gemini" viewBox="0 0 24 24"><path d="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z" fill="#3186FF"/><path d="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z" fill="url(#mw-model-gemini-0-_R_0_)"/><path d="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z" fill="url(#mw-model-gemini-1-_R_0_)"/><path d="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z" fill="url(#mw-model-gemini-2-_R_0_)"/><defs><linearGradient gradientUnits="userSpaceOnUse" id="mw-model-gemini-0-_R_0_" x1="7" x2="11" y1="15.5" y2="12"><stop stop-color="#08B962"/><stop offset="1" stop-color="#08B962" stop-opacity="0"/></linearGradient><linearGradient gradientUnits="userSpaceOnUse" id="mw-model-gemini-1-_R_0_" x1="8" x2="11.5" y1="5.5" y2="11"><stop stop-color="#F94543"/><stop offset="1" stop-color="#F94543" stop-opacity="0"/></linearGradient><linearGradient gradientUnits="userSpaceOnUse" id="mw-model-gemini-2-_R_0_" x1="3.5" x2="17.5" y1="13.5" y2="12"><stop stop-color="#FABC12"/><stop offset=".46" stop-color="#FABC12" stop-opacity="0"/></linearGradient></defs></symbol>'],
  ["deepseek", '<symbol id="model-mark-deepseek" viewBox="0 0 24 24"><path d="M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z" fill="#4D6BFE"/></symbol>'],
  ["qwen", '<symbol id="model-mark-qwen" viewBox="0 0 24 24"><path d="M19.713 2.825h-5.907c0-.251-.066-.503-.196-.728L12.819.728A1.46 1.46 0 0 0 11.559 0h-1.58c-.52 0-1 .275-1.26.728l-2.42 4.19a1.45 1.45 0 0 0 0 1.453l.791 1.37c.26.448.74.727 1.26.727h11.36c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-.79-1.37a1.46 1.46 0 0 0-1.26-.728zM.195 9.905l2.951 5.115a1.46 1.46 0 0 0-.531.531l-.791 1.37a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h4.84c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451L5.086 7.083a1.46 1.46 0 0 0-1.26-.728h-1.58c-.52 0-1 .276-1.26.728l-.79 1.37a1.45 1.45 0 0 0 0 1.452m15.888 13.367 2.951-5.115c.217.125.469.196.728.196h1.582c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-2.42-4.191a1.46 1.46 0 0 0-1.259-.728h-1.582c-.52 0-1 .276-1.259.728l-5.678 9.838a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h1.582c.52 0 1-.275 1.26-.728z" fill="#082dff"/></symbol>'],
  ["kimi", '<symbol id="model-mark-kimi" viewBox="0 0 24 24"><path d="M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z" fill="#1783FF"/><path d="M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z" fill="currentColor"/></symbol>'],
  ["minimax", '<symbol id="model-mark-minimax" viewBox="0 0 24 24"><defs><linearGradient id="mw-model-minimax-_R_0_" x1="0%" x2="100.182%" y1="50.057%" y2="50.057%"><stop offset="0%" stop-color="#E2167E"/><stop offset="100%" stop-color="#FE603C"/></linearGradient></defs><path d="M16.278 2c1.156 0 2.093.927 2.093 2.07v12.501a.74.74 0 00.744.709.74.74 0 00.743-.709V9.099a2.06 2.06 0 012.071-2.049A2.06 2.06 0 0124 9.1v6.561a.649.649 0 01-.652.645.649.649 0 01-.653-.645V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v7.472a2.037 2.037 0 01-2.048 2.026 2.037 2.037 0 01-2.048-2.026v-12.5a.785.785 0 00-.788-.753.785.785 0 00-.789.752l-.001 15.904A2.037 2.037 0 0113.441 22a2.037 2.037 0 01-2.048-2.026V18.04c0-.356.292-.645.652-.645.36 0 .652.289.652.645v1.934c0 .263.142.506.372.638.23.131.514.131.744 0a.734.734 0 00.372-.638V4.07c0-1.143.937-2.07 2.093-2.07zm-5.674 0c1.156 0 2.093.927 2.093 2.07v11.523a.648.648 0 01-.652.645.648.648 0 01-.652-.645V4.07a.785.785 0 00-.789-.78.785.785 0 00-.789.78v14.013a2.06 2.06 0 01-2.07 2.048 2.06 2.06 0 01-2.071-2.048V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v3.8a2.06 2.06 0 01-2.071 2.049A2.06 2.06 0 010 12.9v-1.378c0-.357.292-.646.652-.646.36 0 .653.29.653.646V12.9c0 .418.343.757.766.757s.766-.339.766-.757V9.099a2.06 2.06 0 012.07-2.048 2.06 2.06 0 012.071 2.048v8.984c0 .419.343.758.767.758.423 0 .766-.339.766-.758V4.07c0-1.143.937-2.07 2.093-2.07z" fill="url(#mw-model-minimax-_R_0_)" fill-rule="nonzero"/></symbol>'],
  ["glm", '<symbol id="model-mark-glm" viewBox="0 0 24 24"><path d="M11.991 23.503a.24.24 0 00-.244.248.24.24 0 00.244.249.24.24 0 00.245-.249.24.24 0 00-.22-.247l-.025-.001zM9.671 5.365a1.697 1.697 0 011.099 2.132l-.071.172-.016.04-.018.054c-.07.16-.104.32-.104.498-.035.71.47 1.279 1.186 1.314h.366c1.309.053 2.338 1.173 2.286 2.523-.052 1.332-1.152 2.38-2.478 2.327h-.174c-.715.018-1.274.64-1.239 1.368 0 .124.018.23.053.337.209.373.54.658.96.8.75.23 1.517-.125 1.9-.782l.018-.035c.402-.64 1.17-.96 1.92-.711.854.284 1.378 1.226 1.099 2.167a1.661 1.661 0 01-2.077 1.102 1.711 1.711 0 01-.907-.711l-.017-.035c-.2-.323-.463-.58-.851-.711l-.056-.018a1.646 1.646 0 00-1.954.746 1.66 1.66 0 01-1.065.764 1.677 1.677 0 01-1.989-1.279c-.209-.906.332-1.83 1.257-2.043a1.51 1.51 0 01.296-.035h.018c.68-.071 1.151-.622 1.116-1.333a1.307 1.307 0 00-.227-.693 2.515 2.515 0 01-.366-1.403 2.39 2.39 0 01.366-1.208c.14-.195.21-.444.227-.693.018-.71-.506-1.261-1.186-1.332l-.07-.018a1.43 1.43 0 01-.299-.07l-.05-.019a1.7 1.7 0 01-1.047-2.114 1.68 1.68 0 012.094-1.101zm-5.575 10.11c.26-.264.639-.367.994-.27.355.096.633.379.728.74.095.362-.007.748-.267 1.013-.402.41-1.053.41-1.455 0a1.062 1.062 0 010-1.482zm14.845-.294c.359-.09.738.024.992.297.254.274.344.665.237 1.025-.107.36-.396.634-.756.718-.551.128-1.1-.22-1.23-.781a1.05 1.05 0 01.757-1.26zm-.064-4.39c.314.32.49.753.49 1.206 0 .452-.176.886-.49 1.206-.315.32-.74.5-1.185.5-.444 0-.87-.18-1.184-.5a1.727 1.727 0 010-2.412 1.654 1.654 0 012.369 0zm-11.243.163c.364.484.447 1.128.218 1.691a1.665 1.665 0 01-2.188.923c-.855-.36-1.26-1.358-.907-2.228a1.68 1.68 0 011.33-1.038c.593-.08 1.183.169 1.547.652zm11.545-4.221c.368 0 .708.2.892.524.184.324.184.724 0 1.048a1.026 1.026 0 01-.892.524c-.568 0-1.03-.47-1.03-1.048 0-.579.462-1.048 1.03-1.048zm-14.358 0c.368 0 .707.2.891.524.184.324.184.724 0 1.048a1.026 1.026 0 01-.891.524c-.569 0-1.03-.47-1.03-1.048 0-.579.461-1.048 1.03-1.048zm10.031-1.475c.925 0 1.675.764 1.675 1.706s-.75 1.705-1.675 1.705-1.674-.763-1.674-1.705c0-.942.75-1.706 1.674-1.706zm-2.626-.684c.362-.082.653-.356.761-.718a1.062 1.062 0 00-.238-1.028 1.017 1.017 0 00-.996-.294c-.547.14-.881.7-.752 1.257.13.558.675.907 1.225.783zm0 16.876c.359-.087.644-.36.75-.72a1.062 1.062 0 00-.237-1.019 1.018 1.018 0 00-.985-.301 1.037 1.037 0 00-.762.717c-.108.361-.017.754.239 1.028.245.263.606.377.953.305l.043-.01zM17.19 3.5a.631.631 0 00.628-.64c0-.355-.279-.64-.628-.64a.631.631 0 00-.628.64c0 .355.28.64.628.64zm-10.38 0a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64a.631.631 0 00-.628.64c0 .355.279.64.628.64zm-5.182 7.852a.631.631 0 00-.628.64c0 .354.28.639.628.639a.63.63 0 00.627-.606l.001-.034a.62.62 0 00-.628-.64zm5.182 9.13a.631.631 0 00-.628.64c0 .355.279.64.628.64a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64zm10.38.018a.631.631 0 00-.628.64c0 .355.28.64.628.64a.631.631 0 00.628-.64c0-.355-.279-.64-.628-.64zm5.182-9.148a.631.631 0 00-.628.64c0 .354.279.639.628.639a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64zm-.384-4.992a.24.24 0 00.244-.249.24.24 0 00-.244-.249.24.24 0 00-.244.249c0 .142.122.249.244.249zM11.991.497a.24.24 0 00.245-.248A.24.24 0 0011.99 0a.24.24 0 00-.244.249c0 .133.108.236.223.247l.021.001zM2.011 6.36a.24.24 0 00.245-.249.24.24 0 00-.244-.249.24.24 0 00-.244.249.24.24 0 00.244.249zm0 11.263a.24.24 0 00-.243.248.24.24 0 00.244.249.24.24 0 00.244-.249.252.252 0 00-.244-.248zm19.995-.018a.24.24 0 00-.245.248.24.24 0 00.245.25.24.24 0 00.244-.25.252.252 0 00-.244-.248z" fill="#3859FF" fill-rule="nonzero"/></symbol>'],
  ["openrouter", '<symbol id="model-mark-openrouter" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd"><path d="M18.654 3.87a5.087 5.087 0 110 10.174L23.7 19.09c.64.641.187 1.737-.72 1.737H8.48a8.479 8.479 0 010-16.958h10.175zM8.479 7.26a5.087 5.087 0 100 10.176 5.087 5.087 0 000-10.175z"/></symbol>'],
  ["ollama", '<symbol id="model-mark-ollama" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd"><path d="M7.905 1.09c.216.085.411.225.588.41.295.306.544.744.734 1.263.191.522.315 1.1.362 1.68a5.054 5.054 0 012.049-.636l.051-.004c.87-.07 1.73.087 2.48.474.101.053.2.11.297.17.05-.569.172-1.134.36-1.644.19-.52.439-.957.733-1.264a1.67 1.67 0 01.589-.41c.257-.1.53-.118.796-.042.401.114.745.368 1.016.737.248.337.434.769.561 1.287.23.934.27 2.163.115 3.645l.053.04.026.019c.757.576 1.284 1.397 1.563 2.35.435 1.487.216 3.155-.534 4.088l-.018.021.002.003c.417.762.67 1.567.724 2.4l.002.03c.064 1.065-.2 2.137-.814 3.19l-.007.01.01.024c.472 1.157.62 2.322.438 3.486l-.006.039a.651.651 0 01-.747.536.648.648 0 01-.54-.742c.167-1.033.01-2.069-.48-3.123a.643.643 0 01.04-.617l.004-.006c.604-.924.854-1.83.8-2.72-.046-.779-.325-1.544-.8-2.273a.644.644 0 01.18-.886l.009-.006c.243-.159.467-.565.58-1.12a4.229 4.229 0 00-.095-1.974c-.205-.7-.58-1.284-1.105-1.683-.595-.454-1.383-.673-2.38-.61a.653.653 0 01-.632-.371c-.314-.665-.772-1.141-1.343-1.436a3.288 3.288 0 00-1.772-.332c-1.245.099-2.343.801-2.67 1.686a.652.652 0 01-.61.425c-1.067.002-1.893.252-2.497.703-.522.39-.878.935-1.066 1.588a4.07 4.07 0 00-.068 1.886c.112.558.331 1.02.582 1.269l.008.007c.212.207.257.53.109.785-.36.622-.629 1.549-.673 2.44-.05 1.018.186 1.902.719 2.536l.016.019a.643.643 0 01.095.69c-.576 1.236-.753 2.252-.562 3.052a.652.652 0 01-1.269.298c-.243-1.018-.078-2.184.473-3.498l.014-.035-.008-.012a4.339 4.339 0 01-.598-1.309l-.005-.019a5.764 5.764 0 01-.177-1.785c.044-.91.278-1.842.622-2.59l.012-.026-.002-.002c-.293-.418-.51-.953-.63-1.545l-.005-.024a5.352 5.352 0 01.093-2.49c.262-.915.777-1.701 1.536-2.269.06-.045.123-.09.186-.132-.159-1.493-.119-2.73.112-3.67.127-.518.314-.95.562-1.287.27-.368.614-.622 1.015-.737.266-.076.54-.059.797.042zm4.116 9.09c.936 0 1.8.313 2.446.855.63.527 1.005 1.235 1.005 1.94 0 .888-.406 1.58-1.133 2.022-.62.375-1.451.557-2.403.557-1.009 0-1.871-.259-2.493-.734-.617-.47-.963-1.13-.963-1.845 0-.707.398-1.417 1.056-1.946.668-.537 1.55-.849 2.485-.849zm0 .896a3.07 3.07 0 00-1.916.65c-.461.37-.722.835-.722 1.25 0 .428.21.829.61 1.134.455.347 1.124.548 1.943.548.799 0 1.473-.147 1.932-.426.463-.28.7-.686.7-1.257 0-.423-.246-.89-.683-1.256-.484-.405-1.14-.643-1.864-.643zm.662 1.21l.004.004c.12.151.095.37-.056.49l-.292.23v.446a.375.375 0 01-.376.373.375.375 0 01-.376-.373v-.46l-.271-.218a.347.347 0 01-.052-.49.353.353 0 01.494-.051l.215.172.22-.174a.353.353 0 01.49.051zm-5.04-1.919c.478 0 .867.39.867.871a.87.87 0 01-.868.871.87.87 0 01-.867-.87.87.87 0 01.867-.872zm8.706 0c.48 0 .868.39.868.871a.87.87 0 01-.868.871.87.87 0 01-.867-.87.87.87 0 01.867-.872zM7.44 2.3l-.003.002a.659.659 0 00-.285.238l-.005.006c-.138.189-.258.467-.348.832-.17.692-.216 1.631-.124 2.782.43-.128.899-.208 1.404-.237l.01-.001.019-.034c.046-.082.095-.161.148-.239.123-.771.022-1.692-.253-2.444-.134-.364-.297-.65-.453-.813a.628.628 0 00-.107-.09L7.44 2.3zm9.174.04l-.002.001a.628.628 0 00-.107.09c-.156.163-.32.45-.453.814-.29.794-.387 1.776-.23 2.572l.058.097.008.014h.03a5.184 5.184 0 011.466.212c.086-1.124.038-2.043-.128-2.722-.09-.365-.21-.643-.349-.832l-.004-.006a.659.659 0 00-.285-.239h-.004z"/></symbol>'],
  ["lm-studio", '<symbol id="model-mark-lm-studio" viewBox="0 0 24 24" fill="#6749c2" fill-rule="evenodd"><path d="M2.84 2a1.273 1.273 0 100 2.547h14.107a1.273 1.273 0 100-2.547H2.84zM7.935 5.33a1.273 1.273 0 000 2.548H22.04a1.274 1.274 0 000-2.547H7.935zM3.624 9.935c0-.704.57-1.274 1.274-1.274h14.106a1.274 1.274 0 010 2.547H4.898c-.703 0-1.274-.57-1.274-1.273zM1.273 12.188a1.273 1.273 0 100 2.547H15.38a1.274 1.274 0 000-2.547H1.273zM3.624 16.792c0-.704.57-1.274 1.274-1.274h14.106a1.273 1.273 0 110 2.547H4.898c-.703 0-1.274-.57-1.274-1.273zM13.029 18.849a1.273 1.273 0 100 2.547h9.698a1.273 1.273 0 100-2.547h-9.698z" fill-opacity=".3"/><path d="M2.84 2a1.273 1.273 0 100 2.547h10.287a1.274 1.274 0 000-2.547H2.84zM7.935 5.33a1.273 1.273 0 000 2.548H18.22a1.274 1.274 0 000-2.547H7.935zM3.624 9.935c0-.704.57-1.274 1.274-1.274h10.286a1.273 1.273 0 010 2.547H4.898c-.703 0-1.274-.57-1.274-1.273zM1.273 12.188a1.273 1.273 0 100 2.547H11.56a1.274 1.274 0 000-2.547H1.273zM3.624 16.792c0-.704.57-1.274 1.274-1.274h10.286a1.273 1.273 0 110 2.547H4.898c-.703 0-1.274-.57-1.274-1.273zM13.029 18.849a1.273 1.273 0 100 2.547h5.78a1.273 1.273 0 100-2.547h-5.78z"/></symbol>'],
]);

/** One copy of each shape and gradient per settings document, including when two connections use the same brand. */
export const modelMarkSprite = /* @__PURE__ */ (() => `<svg class="model-mark-sprite" aria-hidden="true" width="0" height="0"><defs>${[...marks.values()].join("")}</defs></svg>`)();

export function providerMark(id: string | undefined, fallback: string) {
  const brand = id?.replace(/-images$/u, ""); // A maker's image service carries the maker's mark.
  const mark = brand && marks.has(brand) ? `<svg data-brand="${brand}" viewBox="0 0 24 24"><use href="#model-mark-${brand}"></use></svg>` : fallback;
  return `<span class="model-mark" aria-hidden="true">${mark}</span>`;
}

/**
 * The model settings page: which providers exist, what each speaks, and which models they offer.
 *
 * Laid out as the service-connection decision's plan A (specs/assistant-service-connections §13.1): a provider asks only for
 * what it needs on the default path (a key, said where to get it, and the models), a saved one says in four plain rows whose key
 * it uses, whether it answers (with when it was checked), what it can do and who uses it, and the address, format, cache and
 * thinking modes and the raw check sit in the folded 高级 at the bottom. A draft whose template cannot know the address or format
 * asks for those on the default path too (§13.2: they are the basic configuration when nothing fills them in).
 *
 * The API key is never rendered. The field shows whether one is stored and nothing more — a page that echoed the key would put
 * it in every screenshot, cache and view-source.
 */

export interface ModelSettingsPrimitives {
  readText(text: string, values?: Record<string, string | number>): string;
  escape(value: unknown): string;
  icon(name: PluginIconName): string;
}

export interface ModelSettingsManagedModel {
  readonly model_id: string;
  readonly display_name: string;
  readonly supports_vision: boolean;
  readonly context_tokens: number;
  readonly est_credits_hint: string;
}

export interface ModelSettingsManaged {
  readonly status_pending?: boolean;
  readonly signed_in: boolean;
  readonly space_kind: "local" | "personal" | "team";
  readonly owner_kind: "USER" | "TENANT";
  readonly active_track: "managed" | "byok";
  readonly selected_model_id: string;
  /** Canonical decimal string; balances are never parsed through JS Number. */
  readonly available_credits: string | null;
  readonly reserved_credits?: string | null;
  readonly monthly_used_credits: string | null;
  readonly monthly_request_count: number | null;
  readonly cache_hit_ratio: number | null;
  readonly plan_name: string | null;
  readonly period_ends_at: number | null;
  readonly billing_console_url: string | null;
  readonly unavailable_reason: string | null;
  readonly output_downgraded?: boolean;
  readonly balance_insufficient?: boolean;
  readonly models: readonly ModelSettingsManagedModel[];
}

export interface ModelSettingsModel {
  readonly managed?: ModelSettingsManaged;
  /** The model the person picked for everything that names none; null takes their services in order. */
  readonly default_model?: ModelChoice | null;
  readonly choice_revisions?: { readonly default?: string; readonly image?: string };
  /** Which model makes pictures, what may be picked instead, and a pick that no longer holds. */
  readonly image_model?: { readonly choices: readonly (ModelChoice & { readonly label: string })[]; readonly current: ModelChoice | null; readonly unavailable?: { readonly label: string } };
  /** Which model judges, and what may be picked instead. */
  readonly judgment?: JudgmentSettingsView;
  readonly providers: readonly ModelProviderRecord[];
  readonly provider_template_ids?: Readonly<Record<string, string | undefined>>;
  readonly health: readonly ModelProviderHealth[];
  /** The one-click choices the Host offers, in the order shown. */
  readonly templates: readonly ModelTemplateChoice[];
  readonly draft_provider?: ModelProviderRecord;
  /** The provider template the draft started from, shown as chosen. Null for a blank form. */
  readonly draft_template_id?: string | null;
  /** A specific provider opens its editor. With no selection, show the saved list or the first-run picker. */
  readonly selected_provider_id: string | null;
  readonly connections?: readonly ConnectorConnectionView[];
  readonly selected_connection_ids?: Readonly<Record<string, string>>;
  /** Each model-api connection's `updated_at` revision (by `connection_id`), guarding `store.retarget` against concurrent edits. */
  readonly connection_updated_at?: Readonly<Record<string, string>>;
  /** Where to get a key for the provider shown (a Chinese key the page translates), from the Host's template catalog. */
  readonly key_hint?: string;
  /** Whether that provider's address is the one its template fills in; a custom or proxy address is not said to be the template's. */
  readonly address_from_template?: boolean;
  readonly primitives: ModelSettingsPrimitives;
}

const API_FORMATS: ReadonlyArray<{ value: ModelApiFormat; label: string }> = [
  { value: "anthropic-messages", label: "Anthropic Messages (/v1/messages)" },
  { value: "openai-chat-completions", label: "OpenAI Chat Completions (/chat/completions)" },
  { value: "openai-images", label: "OpenAI Images (/images/generations)" },
  { value: "gemini-images", label: "Gemini Images (:generateContent)" },
  { value: "openai-transcriptions", label: "OpenAI Transcriptions (/audio/transcriptions)" },
  { value: "typesafe", label: "TypeSafe (/v1/systemone)" },
];

const PROMPT_CACHE_MODES: ReadonlyArray<{ value: ModelPromptCacheMode; label: string }> = [
  { value: "off", get label() { return uiText.text("workbench.settings-models.prompt-cache-off"); } },
  { value: "best-effort", get label() { return uiText.text("workbench.settings-models.prompt-cache-best-effort"); } },
  { value: "required", get label() { return uiText.text("workbench.settings-models.prompt-cache-required"); } },
];

/** The first key's three steps, the same names the component board's key specimen uses. */
const keySteps = (local: boolean) => [local ? uiText.text("workbench.settings-models.model-id") : uiText.text("workbench.settings-models.enter-key"),
  local ? uiText.text("workbench.settings-models.check-service") : uiText.text("workbench.settings-models.check-key"), uiText.text("workbench.settings-models.ready")] as const;

/** Status maps to the family colours already in the palette, never to new ones. */
const STATUS_TONE: Record<ModelProviderStatus, MwStatusTone> = {
  ready: "done",
  "needs-credential": "attention",
  "credential-unavailable": "attention",
  "no-models": "attention",
  disabled: "idle",
};

const STATUS_RING: Record<ModelProviderStatus, StateRingState> = { ready: "ready", "needs-credential": "reauth", "credential-unavailable": "unavailable", "no-models": "unavailable", disabled: "disabled" };

/** A failed check's reason (`ModelProviderCheck.code`) in the person's words, with the ring and tone it shows in. */
const CHECK_FAILURES: Readonly<Record<string, readonly [() => string, StateRingState, MwStatusTone]>> = {
  "model_provider.key_rejected": [() => uiText.text("workbench.settings-models.check-key-rejected"), "failed", "blocked"],
  "model_provider.permission_denied": [() => uiText.text("workbench.settings-models.check-permission-denied"), "failed", "blocked"],
  // An account the provider says is out of credit has its own reason; a bare 429 can still be either, so it says both (§13.2, user 11-05).
  "model_provider.quota_exhausted": [() => uiText.text("workbench.settings-models.check-quota-exhausted"), "failed", "attention"],
  "model_provider.rate_limited": [() => uiText.text("workbench.settings-models.check-rate-limited"), "retrying", "hold"],
  "model_provider.request_refused": [() => uiText.text("workbench.settings-models.check-request-refused"), "failed", "attention"],
  "model_provider.provider_failed": [() => uiText.text("workbench.settings-models.check-provider-failed"), "failed", "attention"],
  "model_provider.unreachable": [() => uiText.text("workbench.settings-models.check-unreachable"), "unavailable", "attention"],
  "model_provider.keyless_remote": [() => uiText.text("workbench.settings-models.check-keyless-remote"), "failed", "attention"],
  "model_provider.timed_out": [() => uiText.text("workbench.settings-models.check-timed-out"), "unavailable", "attention"],
  "model_provider.response_invalid": [() => uiText.text("workbench.settings-models.check-response-invalid"), "failed", "attention"],
  "model_provider.context_overflow": [() => uiText.text("workbench.settings-models.check-context-overflow"), "failed", "attention"],
  "model_provider.content_refused": [() => uiText.text("workbench.settings-models.check-content-refused"), "failed", "attention"],
  "model_provider.output_truncated": [() => uiText.text("workbench.settings-models.check-output-truncated"), "failed", "attention"],
};

export function renderModelSettingsDocument(model: ModelSettingsModel): string {
  const { draft_provider: draft } = model;
  const selected = draft ?? model.providers.find(provider => provider.provider_id === model.selected_provider_id);
  const first = !model.providers.length && !selected;
  const showChoices = first ? "" : " hidden";
  const picking = Boolean(draft) || !selected;
  const back = selected ? renderButton({
    variant: "link", icon: "chevron-left",
    label: draft ? uiText.text("workbench.settings-models.choose-provider") : uiText.text("workbench.settings-models.custom-providers"),
    attrs: draft ? { "data-model-choose": "" } : { "data-model-back": "" },
  }) : "";
  const refresh = renderButton({ variant: "ghost", icon: "refresh", iconOnly: true,
    label: uiText.text("workbench.settings-models.refresh-provider-configuration"), attrs: { "data-model-refresh": "" } });
  const manage = selected || first ? "" : `<div class="model-settings-actions" data-model-main>
    ${refresh}
    ${renderButton({ variant: "primary", label: uiText.text("workbench.settings-models.add-provider"), icon: "plus", attrs: { "data-model-choose": "" } })}
  </div>`;
  const title = picking && model.providers.length
    ? `<span data-model-main>${uiText("workbench.settings-models.models")}</span><span data-model-selection hidden>${uiText("workbench.settings-models.add-provider")}</span>`
    : uiText("workbench.settings-models.models");
  return `<section class="settings-document model-settings-document" aria-labelledby="settings-title" data-model-settings>
    ${modelMarkSprite}
    <header class="settings-heading">
      <div class="model-settings-head">
        ${back ? `<span data-model-main>${back}</span>` : ""}
        <div class="settings-heading-title"><h1 id="settings-title">${title}</h1></div>
        ${manage}
        ${picking && first ? `<div class="model-settings-actions" data-model-selection${showChoices}>${refresh}</div>` : ""}
      </div>
      ${!selected && !first ? `<p data-model-main>${uiText("workbench.settings-models.configure-model-providers")}</p>` : ""}
      ${picking ? `<p data-model-selection${showChoices}>${uiText("workbench.settings-models.select-intro")}</p>` : ""}
    </header>
    <p role="status" aria-live="polite" data-model-status></p>
    ${selected || first ? "" : `<div data-model-main>${renderUses(model)}</div>`}
    <div data-model-released hidden><p></p><button class="mw-btn" type="button" data-model-released-remove>${uiText("workbench.settings-models.remove-old-key")}</button><button class="mw-btn mw-btn--ghost" type="button" data-model-released-keep>${uiText("workbench.settings-models.keep")}</button></div>
    <div class="model-tracks">
      ${model.managed && !selected ? renderManagedTrack(model.managed, model.primitives) : ""}
      ${picking ? `<div data-model-selection${showChoices}${first ? " data-model-detail-empty" : ""}>
        ${renderTemplateChoices(model)}
        ${first ? "" : renderButton({ variant: "link", icon: "chevron-left", className: "model-resume",
          label: draft ? uiText.text("workbench.settings-models.continue-editing") : uiText.text("workbench.settings-models.custom-providers"),
          attrs: { "data-model-resume": "" } })}
      </div>` : ""}
      ${first ? "" : `<div data-model-main>${selected ? renderProviderDetail(selected, model, Boolean(draft)) : renderProviderList(model)}</div>`}
    </div>
  </section>`;
}

const MANAGED_UNITS_PER_CREDIT = 100_000_000n;

/** Canonical minimum-unit amounts render as two-decimal Credits; the integer string itself never passes through Number. */
function managedCreditText(value: string): string | null {
  if (!/^(?:0|[1-9][0-9]*)$/u.test(value)) return null;
  const units = BigInt(value);
  const whole = units / MANAGED_UNITS_PER_CREDIT;
  const cents = ((units % MANAGED_UNITS_PER_CREDIT) * 100n + MANAGED_UNITS_PER_CREDIT / 2n) / MANAGED_UNITS_PER_CREDIT;
  return cents === 100n ? (whole + 1n).toString() : `${whole}.${cents.toString().padStart(2, "0")}`;
}

function renderManagedTrack(managed: ModelSettingsManaged, p: ModelSettingsPrimitives): string {
  const spaceLabel = uiText(managed.space_kind === "team"
    ? "workbench.settings-models.managed-space-team"
    : managed.space_kind === "personal"
      ? "workbench.settings-models.managed-space-personal"
      : "workbench.settings-models.managed-space-local");
  const subscribe = `<a class="mw-btn mw-btn--secondary mw-btn--sm model-managed-subscribe" href="/settings/subscription" data-managed-subscribe><span>${uiText("workbench.settings-models.managed-manage-subscription")}</span>${p.icon("chevron-right")}</a>`;
  const availableText = managed.available_credits === null ? null : managedCreditText(managed.available_credits);
  const usedText = managed.monthly_used_credits === null ? null : managedCreditText(managed.monthly_used_credits);
  const credits = availableText === null
    ? uiText("workbench.settings-models.managed-credits-unavailable")
    : uiText("workbench.settings-models.managed-credits-value", { credits: availableText });
  const used = usedText === null
    ? uiText("workbench.settings-models.managed-credits-unavailable")
    : uiText("workbench.settings-models.managed-credits-value", { credits: usedText });
  const usageSub = managed.monthly_request_count === null || managed.monthly_used_credits === null
    ? uiText("workbench.settings-models.managed-monthly-usage-unavailable")
    : uiText("workbench.settings-models.managed-monthly-usage", {
      count: managed.monthly_request_count,
      ratio: managed.cache_hit_ratio === null ? 0 : Math.round(managed.cache_hit_ratio * 100),
    });
  const billed = managed.owner_kind === "TENANT"
    ? uiText("workbench.settings-models.managed-billed-tenant")
    : uiText("workbench.settings-models.managed-billed-user");
  const options = managed.models.map((entry) => `<option value="${p.escape(entry.model_id)}"${entry.model_id === managed.selected_model_id ? " selected" : ""}>${p.escape(entry.display_name)}</option>`).join("");
  const pending = managed.status_pending === true;
  const lowCredits = managed.signed_in && (managed.balance_insufficient || managed.available_credits === "0");
  const downgraded = managed.signed_in && managed.output_downgraded === true;
  const warning = lowCredits ? `<div class="model-managed-warning" role="status" data-managed-low-credits>
      <p>${uiText("workbench.settings-models.managed-low-credits")}</p>
      <div class="model-managed-warning__actions">
        ${subscribe}
        <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-managed-switch-byok>${uiText("workbench.settings-models.managed-switch-byok")}</button>
      </div>
    </div>` : "";
  const downgradeNote = downgraded
    ? `<p class="model-managed-note" role="status" data-managed-output-downgraded>${uiText("workbench.model-provider.output-downgraded")}</p>`
    : "";
  const notice = !managed.signed_in ? `<p class="model-managed-note">${uiText("workbench.settings-models.managed-signed-out")}</p>`
    : !pending && managed.unavailable_reason === "gateway_unavailable" ? `<p class="model-managed-note">${uiText("workbench.settings-models.managed-unavailable")}</p>`
      : "";
  const enabled = managed.active_track === "managed";
  return renderSettingsSection({
    title: uiText.text("workbench.settings-models.managed-track-title"),
    action: `<span class="model-managed-space" data-managed-space>${spaceLabel}</span>${subscribe}`,
    lead: `<p class="model-managed-subtitle">${uiText("workbench.settings-models.managed-track-subtitle")}</p>`,
    className: "model-managed-track",
    attrs: { "data-managed-track": "", "data-managed-pending": pending ? "1" : undefined },
    body: `
      ${renderSettingRow({ name: uiText.text("workbench.settings-models.managed-available-credits"), control: `<strong class="tabular-nums" data-managed-available>${credits}</strong>` })}
      ${renderSettingRow({ name: uiText.text("workbench.settings-models.managed-monthly-used"), hint: usageSub, hintAttrs: { "data-managed-usage": "" }, control: `<strong class="tabular-nums" data-managed-used>${used}</strong>` })}
      ${renderSettingRow({ name: uiText.text("workbench.settings-models.managed-billed-to"), control: billed })}
      ${renderSettingRow({ name: uiText.text("workbench.settings-models.managed-enable"), hint: uiText.text("workbench.settings-models.managed-enable-hint"), label: true, control: renderSwitch({ checked: enabled, attrs: { "data-managed-enabled": "", "aria-label": uiText.text("workbench.settings-models.managed-enable") } }) })}
      ${renderSettingRow({ name: uiText.text("workbench.settings-models.managed-default-model"), className: enabled ? undefined : "model-managed-row--dim", control: `<select class="mw-select" data-managed-model aria-label="${uiText("workbench.settings-models.managed-default-model")}">${options}</select>` })}
      <div data-managed-warning>${warning}</div>
      <div data-managed-downgrade>${downgradeNote}</div>
      <div data-managed-notice>${notice}</div>
    `,
  });
}

/** Usable text models in the order the Host takes its default from (`textModelCandidates`): the first is what a call that names no model uses. */
function usableTextModels(model: ModelSettingsModel): Array<{ provider: ModelProviderRecord; model: ModelRecord }> {
  return model.providers.filter((provider) => provider.enabled && TEXT_MODEL_API_FORMATS.includes(provider.api_format)
    && model.health.find((entry) => entry.provider_id === provider.provider_id)?.status === "ready")
    .flatMap((provider) => provider.models.filter((row) => row.enabled).map((row) => ({ provider, model: row })))
    .sort((one, other) => Number(isDefault(model, other)) - Number(isDefault(model, one)));
}
type UsableModel = { provider: ModelProviderRecord; model: ModelRecord };
const isDefault = ({ default_model: picked }: ModelSettingsModel, { provider, model }: UsableModel) => picked?.provider_id === provider.provider_id && picked.model_id === model.model_id;
const modelName = ({ provider, model }: UsableModel) => `${provider.display_name} · ${model.display_name ?? model.model_id}`;
const choiceOption = (value: readonly [string, string], label: string, selected: boolean) => `<option value="${escapeHtml(JSON.stringify(value))}"${selected ? " selected" : ""}>${escapeHtml(label)}</option>`;

/** One line for each use: what answers it now stands at the right, and is changed there. */
function renderUses(model: ModelSettingsModel): string {
  return `<div class="model-uses" data-model-uses data-default-revision="${escapeHtml(model.choice_revisions?.default ?? "")}" data-image-revision="${escapeHtml(model.choice_revisions?.image ?? "")}">${renderDefaultModel(model)}${renderFallback(model)}${renderJudgment(model.judgment)}${renderImageModel(model.image_model)}${renderVoiceService()}</div>`;
}

/** What writes and works wherever no model was picked. While the platform's models are in use, theirs does, and it is picked with them below. */
function renderDefaultModel(model: ModelSettingsModel): string {
  const { managed, default_model: picked } = model, choices = usableTextModels(model), [now] = choices;
  const row = (control: string, hint = uiText.text("workbench.settings-models.use-default-about")) => `<div data-model-default>${renderSettingRow({ name: uiText.text("workbench.settings-models.use-default"), hint, control })}
    <p class="settings-form-error" data-model-default-error role="alert" hidden></p></div>`;
  if (managed?.active_track === "managed") {
    const name = managed.models.find((one) => one.model_id === managed.selected_model_id)?.display_name ?? managed.selected_model_id;
    return row(`<strong>${uiText("workbench.settings-models.use-default-credits", { model: name })}</strong>`);
  }
  if (!now) return row("", uiText.text("workbench.settings-models.use-default-none"));
  const gone = picked && !isDefault(model, now) ? model.providers.find((one) => one.provider_id === picked.provider_id)?.models.find((one) => one.model_id === picked.model_id)?.display_name ?? picked.model_id : undefined;
  // The personal pick sorts first. Also identify the host's original first
  // usable model for an inherited or unavailable selection after undo.
  const implicit = picked ? usableTextModels({ ...model, default_model: null })[0]! : now;
  const implicitId = JSON.stringify([implicit.provider.provider_id, implicit.model.model_id]);
  return row(`<select class="mw-select" data-model-default-choice data-model-implicit="${escapeHtml(implicitId)}" aria-label="${uiText("workbench.settings-models.use-default")}">${choices.map((one) => choiceOption([one.provider.provider_id, one.model.model_id], modelName(one), one === now)).join("")}</select>`,
    gone === undefined ? undefined : uiText.text("workbench.settings-models.use-default-gone", { gone, model: modelName(now) }));
}

/** What makes a picture wherever no image model was picked. The platform's models make none, so the line stands while they are in use too. */
function renderImageModel(view: ModelSettingsModel["image_model"]): string {
  if (!view) return "";
  const { choices, current, unavailable } = view, is = (one: ModelChoice) => one.provider_id === current?.provider_id && one.model_id === current.model_id;
  const now = choices.find(is), name = uiText.text("workbench.settings-models.use-image");
  return `<div data-model-image>${renderSettingRow({ name,
    hint: !now ? uiText.text("workbench.settings-models.use-image-none") : unavailable ? uiText.text("workbench.settings-models.use-default-gone", { gone: unavailable.label, model: now.label }) : uiText.text("workbench.settings-models.use-image-about"),
    control: now ? `<select class="mw-select" data-model-image-choice aria-label="${escapeHtml(name)}">${choices.map((one) => choiceOption([one.provider_id, one.model_id], one.label, one === now)).join("")}</select>`
      : renderButton({ label: uiText.text("workbench.settings-models.use-image-add"), variant: "secondary", icon: "plus", attrs: { "data-model-choose": "image" } }) })}
    <p class="settings-form-error" data-model-image-error role="alert" hidden></p></div>`;
}

/** A plugin's rule and one of the person's own with its name are asked about once; which of them is in use can be changed on the rule's own page. */
const renderNamesake = ({ function_key, own_id, name }: JudgmentSettingsView["namesakes"][number]) => {
  const answer = (own: boolean, label: string) => renderButton({ label, size: "sm", variant: own ? "secondary" : "ghost", attrs: { "data-judgment-namesake": function_key, "data-own": own_id, "data-use-own": String(own) } });
  return renderSettingRow({ name: uiText.text("workbench.connection-lines.judgment-same-name", { name }),
    control: answer(false, uiText.text("workbench.connection-lines.judgment-keep")) + answer(true, uiText.text("workbench.connection-lines.judgment-use-mine")) });
};

/**
 * 判断 (124-3): sorting, suggestions and rules ask any connected text model, or TypeSafe, one of the services that only judge. One that is
 * picked and gone gives way to the default model, and the line says so; with no model at all what waits is said instead.
 */
function renderJudgment(view: JudgmentSettingsView | undefined): string {
  if (!view) return "";
  const { status: { current, follows_default, default_label, unavailable }, options, typesafe } = view;
  const label = (item: JudgmentModelOption) => item.probabilities ? uiText.text("workbench.connection-lines.judgment-with-odds", { model: item.label }) : item.label;
  const option = (value: string, words: string, selected: boolean, state = "") => `<option value="${escapeHtml(value)}"${state ? ` data-state="${state}"` : ""}${selected ? " selected" : ""}>${escapeHtml(words)}</option>`;
  // Nothing judges, but there is something to pick (platform credits are on and cannot be used, so nothing of the person's is taken by itself).
  const choices = (current ? "" : `<option value="" disabled selected>${uiText("workbench.connection-lines.judgment-choose-model")}</option>`)
    + (default_label === null ? "" : option("", uiText.text("workbench.settings-models.judgment-same"), follows_default))
    + options.map((item) => option(JSON.stringify([item.provider_id, item.model_id]), label(item), current !== null && !follows_default && item.provider_id === current.provider_id && item.model_id === current.model_id)).join("")
    + (typesafe ? option("typesafe", uiText.text("workbench.connection-lines.judgment-odds-unconnected", { model: typesafe.display_name }), false, "not_connected") : "");
  const key = uiText("workbench.connection-lines.key-of", { name: typesafe?.display_name ?? "" });
  return `<div data-judgment-settings>
    ${renderSettingRow({ name: uiText.text("workbench.settings-models.judgment"),
      hint: !current ? uiText.text("workbench.connection-lines.judgment-no-model") : unavailable ? uiText.text("workbench.connection-lines.judgment-gone", { gone: unavailable.label, model: current.label }) : uiText.text("workbench.settings-models.judgment-about"),
      control: current || options.length || typesafe ? `<select class="mw-select" data-judgment-pick aria-label="${uiText("workbench.connection-lines.judgment-which")}">${choices}</select>` : "" })}
    ${typesafe ? `<form class="model-judgment-key" data-judgment-key="${escapeHtml(JSON.stringify(typesafe))}" hidden><input class="mw-input" type="password" autocomplete="off" required placeholder="${key}" aria-label="${key}">${renderButton({ label: uiText.text("workbench.connection-lines.save-key"), type: "submit" })}</form>` : ""}
    <p class="settings-form-error" data-judgment-error role="alert" hidden></p>
    ${view.namesakes.filter((one) => one.choice === "undecided").map(renderNamesake).join("")}
  </div>`;
}

/**
 * 备用模型 (104-1): off unless the person picks one, and picking one asks them, on one screen, to confirm where their materials would
 * go. The script reads the saved choice and writes it through the model preferences; with fewer than two usable models there is
 * nothing to fall back to, so there is no row. Nor while platform credits are on: a call to the platform's model has no backup.
 */
function renderFallback(model: ModelSettingsModel): string {
  const { primitives: p } = model;
  const [primary, ...others] = usableTextModels(model);
  if (model.managed?.active_track === "managed" || !primary || others.length === 0) return "";
  const options = others.map((choice) => `<option value="${p.escape(JSON.stringify([choice.provider.provider_id, choice.model.model_id]))}"
    data-origin="${p.escape(new URL(choice.provider.base_url).origin)}" data-service="${p.escape(choice.provider.display_name)}">${p.escape(modelName(choice))}</option>`).join("");
  const fact = (term: string, value: string) => `<div class="model-fallback-fact"><dt>${uiText(term)}</dt><dd>${value}</dd></div>`;
  return `<div class="model-fallback" data-model-fallback>
    ${renderSettingRow({ name: uiText.text("workbench.settings-models.fallback"), hint: uiText.text("workbench.settings-models.fallback-effect"), label: true,
      detail: `<span class="model-fallback-note" data-model-fallback-note hidden></span>`,
      control: `<select class="mw-select" data-model-fallback-choice disabled><option value="">${uiText("workbench.settings-models.fallback-off")}</option>${options}</select>` })}
    <p class="settings-form-error" data-model-fallback-error role="alert" hidden></p>
    ${renderDialog({ labelledBy: "model-fallback-confirm-title", title: uiText.text("workbench.settings-models.fallback-confirm-title"),
      attrs: { "data-model-fallback-confirm": "" },
      body: `<dl class="model-fallback-facts">
        ${fact("workbench.settings-models.fallback-primary", p.escape(modelName(primary)))}
        ${fact("workbench.settings-models.fallback-backup", "<span data-model-fallback-backup-name></span>")}
        ${fact("workbench.settings-models.fallback-receiver", "<span data-model-fallback-receiver></span>")}
        ${fact("workbench.settings-models.fallback-sends", uiText("workbench.settings-models.fallback-sends-what"))}
        ${fact("workbench.settings-models.fallback-cost", uiText("workbench.settings-models.fallback-cost-who"))}
      </dl>`,
      footer: `${renderButton({ label: uiText.text("common.control.cancel"), variant: "ghost", type: "submit", attrs: { value: "cancel" } })}
        ${renderButton({ label: uiText.text("workbench.settings-models.fallback-confirm"), variant: "primary", type: "submit", key: "↵", attrs: { value: "confirm" } })}` })}</div>`;
}

/**
 * What turns dictation into text (120-2): this Mac, or one of the person's transcription services once they agreed, on one screen, to where
 * their recordings go. Drawn hidden: the script reads the services and the choice, and shows the row when there is a service to choose.
 */
function renderVoiceService(): string {
  return `<div class="model-voice" data-model-voice hidden>
    ${renderSettingRow({ name: uiText.text("workbench.settings-models.voice"), hint: uiText.text("workbench.settings-models.voice-effect"), label: true,
      detail: `<span class="model-fallback-note" data-model-voice-note hidden>${uiText("workbench.settings-models.voice-reconfirm")}</span>`,
      control: `<select class="mw-select" data-model-voice-choice disabled></select>` })}
    <p class="settings-form-error" data-model-voice-error role="alert" hidden></p>
    ${renderDialog({ labelledBy: "model-voice-confirm-title", title: uiText.text("common.voice.service-title"), attrs: { "data-model-voice-confirm": "" },
      body: `<p data-model-voice-what></p>`,
      footer: `${renderButton({ label: uiText.text("common.control.cancel"), variant: "ghost", type: "submit", attrs: { value: "cancel" } })}
        ${renderButton({ label: uiText.text("common.voice.use-service"), variant: "primary", type: "submit", key: "↵", attrs: { value: "confirm" } })}` })}</div>`;
}

function renderProviderStatus(health: ModelProviderHealth | undefined): string {
  if (!health) return "";
  const status = health.status;
  const label = status === "needs-credential" ? uiText.text("workbench.settings-models.no-key-yet")
    : status === "credential-unavailable" ? uiText.text("workbench.settings-models.cant-read-key")
    : status === "no-models" ? uiText.text("workbench.settings-models.no-model-turned")
    : status === "disabled" ? uiText.text("workbench.settings-models.switched-off")
    : uiText.text("workbench.settings-models.configured");
  return renderStatusMark({ state: STATUS_RING[status], tone: STATUS_TONE[status], plain: true, label,
    labelAttrs: { title: health.detail || label } });
}

/** A usable configuration need not have made a request. Only a current check proves connectivity. */
function renderListStatus(health: ModelProviderHealth | undefined): string {
  if (health?.status !== "ready") return renderProviderStatus(health);
  const check = health.last_check;
  if (!check?.current) return renderStatusMark({ state: "idle", tone: "quiet", plain: true,
    label: uiText.text("workbench.settings-models.unchecked") });
  if (check.outcome === "connected") return renderStatusMark({ state: "connected", tone: "done", plain: true,
    label: uiText.text("workbench.settings-models.connected") });
  const [, state, tone] = CHECK_FAILURES[check.code ?? ""] ?? [undefined, "failed", "attention"] as const;
  return renderStatusMark({ state, tone, plain: true, label: uiText.text("workbench.settings-models.check-failed") });
}

function renderProviderList(model: ModelSettingsModel): string {
  const { primitives: p } = model;
  const rows = model.providers.map((provider) => {
    const health = model.health.find((entry) => entry.provider_id === provider.provider_id);
    const enabled = provider.models.filter(row => row.enabled).map(row => row.display_name ?? row.model_id);
    return `<button type="button" class="model-provider-row" data-model-provider="${p.escape(provider.provider_id)}">
      ${providerMark(model.provider_template_ids?.[provider.provider_id], p.icon("package"))}
      <span class="model-provider-name">${p.escape(provider.display_name)}<small>${enabled.length ? format.list(enabled) : uiText("workbench.settings-models.no-model-turned")}</small></span>
      ${renderListStatus(health)}
      ${p.icon("chevron-right")}
    </button>`;
  }).join("");
  return renderSettingsSection({ title: uiText.text("workbench.settings-models.custom-providers"),
    className: "model-provider-list", body: rows });
}

/** The catalog owns the order and labels. Group by what the form requires, never by the translated name. */
function renderTemplateChoices(model: ModelSettingsModel): string {
  const { primitives: p, templates } = model;
  const manualButton = renderButton({
    variant: "secondary", size: "sm", icon: "tune",
    label: uiText.text("workbench.settings-models.manual"),
    attrs: { "data-model-add-provider": "" },
  });
  const header = `<header class="model-custom-head">
    <div class="model-custom-head__row">
      <h2>${uiText("workbench.settings-models.byok-track-title")}</h2>
      ${manualButton}
    </div>
    <p class="model-managed-subtitle">${uiText("workbench.settings-models.byok-track-subtitle")}</p>
  </header>`;
  if (!templates.length) return `<section class="model-custom-track">${header}<p>${uiText("workbench.settings-models.no-providers-configured-yet")}</p></section>`;
  const group = (kind: string, title: string, hint: string, items: readonly ModelTemplateChoice[]) =>
    items.length ? renderSettingsSection({ title, className: `model-templates model-templates--${kind}`,
      action: `<span class="model-field-hint">${p.escape(hint)}</span>`,
      body: items.map(template => {
        const fallback = template.fills_base_url ? "package" : template.template_id === "anthropic-compatible" ? "message" : "code";
        // The full catalog name stays accessible, even when there is only room for the wordmark.
        const short = template.template_id === "qwen" ? uiText.text("workbench.settings-models.short-qwen")
          : template.template_id === "kimi" ? uiText.text("workbench.settings-models.short-kimi")
          : template.template_id === "glm" ? uiText.text("workbench.settings-models.short-glm") : undefined;
        return `<div class="model-option">
          ${providerMark(template.template_id, p.icon(fallback))}
          ${renderChoice({ label: template.display_name, selected: template.template_id === model.draft_template_id,
            attrs: { "data-model-template": template.template_id,
              ...(short ? { "data-short-label": short, "aria-label": template.display_name, title: template.display_name } : {}) } })}
          ${p.icon("chevron-right")}
        </div>`;
      }).join("") }) : "";
  return `<section class="model-custom-track">${header}<div class="model-choices" role="group" aria-label="${uiText(model.draft_provider ? "workbench.settings-models.start-common-provider" : "workbench.settings-models.common-providers")}">
    ${group("cloud", uiText.text("workbench.settings-models.cloud"), uiText.text("workbench.settings-models.key-required"), templates.filter(t => !t.no_key && !t.makes_images && t.fills_base_url))}
    ${group("local", uiText.text("workbench.settings-models.local"), uiText.text("workbench.settings-models.key-free"), templates.filter(t => t.no_key))}
    ${group("custom", uiText.text("workbench.settings-models.compatible"), uiText.text("workbench.settings-models.custom-address"), templates.filter(t => !t.no_key && !t.makes_images && !t.fills_base_url))}
    ${group("image", uiText.text("workbench.settings-models.image-services"), uiText.text("workbench.settings-models.key-required"), templates.filter(t => t.makes_images))}
  </div></section>`;
}

function renderProviderDetail(provider: ModelProviderRecord, model: ModelSettingsModel, draft: boolean): string {
  const { primitives: p } = model;
  const id = p.escape(provider.provider_id);
  const health = model.health.find((entry) => entry.provider_id === provider.provider_id);
  const hasCredential = health?.credential_status === "present" || health?.status === "ready";
  // A draft is told what its template cannot know: the address unless the template fills it, the format only on the blank form.
  const template = draft ? model.templates.find((choice) => choice.template_id === model.draft_template_id) ?? null : undefined;
  const askAddress = draft && template?.fills_base_url !== true, askFormat = draft && template === null;
  const name = `<div class="model-field"><label for="model-provider-name">${uiText("workbench.settings-models.name")}</label><input class="mw-input" id="model-provider-name" data-model-name value="${p.escape(provider.display_name)}"></div>`;
  const noKey = `<div class="model-field">${renderSwitch({ label: uiText.text("workbench.settings-models.no-key-needed-local-service"), checked: provider.auth_mode === "none", attrs: { "data-model-no-key": provider.provider_id } })}
    <p class="model-field-note">${uiText("workbench.settings-models.local-service-no-key-only-this-computer")}</p></div>`;
  const connection = [
    askFormat ? "" : name,
    askAddress ? "" : renderAddressField(provider, p, model.address_from_template === true
      ? uiText.text("workbench.settings-models.filled-template-change-only-proxy-own-deployment") : uiText.text("workbench.settings-models.services-api-address-change-here-when-switch-proxy")),
    askFormat ? "" : renderFormatField(provider, p),
    template || !draft ? noKey : "",
  ].join("");
  const advanced = `${connection ? `<section class="model-advanced-group">
      <h3>${uiText("workbench.settings-models.interface-settings")}</h3>${connection}
    </section>` : ""}
    <section class="model-advanced-group">
      <h3>${uiText("workbench.settings-models.model-behavior")}</h3>
      ${renderPromptCacheField(provider, p)}
      ${renderThinkingField(provider, p)}
    </section>
    ${draft ? "" : renderDiagnostics(provider, health, model, p)}`;
  // Removal undo can restore only what was saved, never a draft key or changes in the live form.
  const restore = draft ? "" : p.escape(JSON.stringify({
    check_connection: false, display_name: provider.display_name, base_url: provider.base_url,
    api_format: provider.api_format, enabled: provider.enabled, prompt_cache: provider.prompt_cache,
    thinking: provider.thinking, auth_mode: provider.auth_mode, models: provider.models,
    connection_id: model.selected_connection_ids?.[provider.provider_id],
  }));
  const selectedConnectionId = draft ? "" : model.selected_connection_ids?.[provider.provider_id] ?? "";
  const connectionUpdatedAt = selectedConnectionId ? model.connection_updated_at?.[selectedConnectionId] ?? "" : "";
  return `<div class="model-provider-detail" data-model-detail="${id}" data-model-updated="${draft ? "" : p.escape(provider.updated_at)}" data-model-connection-updated="${p.escape(connectionUpdatedAt)}" data-model-restore="${restore}"${draft ? " data-model-draft" : hasCredential ? " data-model-saved" : ""}>
    <header class="model-provider-detail-head">
      ${providerMark(draft ? template?.template_id : model.provider_template_ids?.[provider.provider_id], p.icon(askFormat ? "tune" : askAddress ? "code" : "package"))}
      <h2>${askFormat ? uiText("workbench.settings-models.manual") : p.escape(provider.display_name)}</h2>
      ${draft ? "" : renderProviderStatus(health)}
      ${renderSwitch({ label: uiText.text("workbench.settings-models.enable-provider"), checked: provider.enabled, attrs: { "data-model-provider-enabled": provider.provider_id } })}
      ${draft ? "" : renderButton({ variant: "ghost", icon: "trash", label: uiText.text("workbench.settings-models.remove-provider"), attrs: { "data-model-provider-remove": provider.provider_id } })}
    </header>
    ${draft ? renderDraftNote(template, p) : renderFacts(provider, health, model)}
    ${health?.status === "credential-unavailable" ? `<p class="mw-alert mw-alert--danger" role="alert">${p.escape(health.detail)}</p>` : ""}
    ${renderSettingsSection({ className: "model-form", body: `
      ${askFormat ? name : ""}
      ${askAddress ? renderAddressField(provider, p, uiText.text("workbench.settings-models.find-base-url-services-documentation-stop-domain-version")) : ""}
      ${askFormat ? renderFormatField(provider, p) : ""}
      ${askFormat ? noKey : ""}
      ${renderCredentialField(provider, hasCredential, model)}
      ${renderModelList(provider, p, draft, template?.template_id)}
      ${renderCollapsible({ summary: uiText.text("workbench.settings-models.advanced"), body: advanced, className: "model-advanced" })}` })}
    <div class="mw-alert mw-alert--warning" role="status" data-model-limited hidden><strong>${uiText("workbench.settings-models.name-says-too-many-requests-out-credit", { name: provider.display_name })}</strong><p></p>${renderButton({ label: uiText.text("workbench.settings-models.check-now"), variant: "secondary", size: "sm", attrs: { "data-model-recheck": "" } })}</div>
    <footer class="model-settings-actions model-save-bar">
      ${draft ? `<div data-model-check-progress hidden>${renderConnectionProgress({ steps: keySteps(provider.auth_mode === "none"), at: 0, state: "running" }, p.readText)}</div>` : ""}
      <div class="model-save-buttons">
      ${renderButton({ variant: "ghost", label: draft ? uiText.text("common.control.cancel") : uiText.text("workbench.settings-models.discard-unsaved-changes"), attrs: { "data-model-discard": "" } })}
      ${renderButton({ label: uiText.text("workbench.settings-models.save-check"), variant: "secondary", attrs: { "data-model-save-check": "" } })}
      ${renderButton({ label: uiText.text("common.control.save"), variant: "primary", key: "↵", attrs: { "data-model-save": "" } })}
      </div>
    </footer>
  </div>`;
}

function renderAddressField(provider: ModelProviderRecord, p: ModelSettingsPrimitives, note: string): string {
  return `<div class="model-field">
      <label for="model-base-url">${uiText("workbench.settings-models.address-base-url")}</label>
      <input class="mw-input" id="model-base-url" type="url" inputmode="url" spellcheck="false" placeholder="https://"
        value="${p.escape(provider.base_url)}" data-model-base-url="${p.escape(provider.provider_id)}">
      <p class="model-field-note">${note}</p>
    </div>`;
}

function renderFormatField(provider: ModelProviderRecord, p: ModelSettingsPrimitives): string {
  const formats = API_FORMATS.map((format) => `<option value="${format.value}"${format.value === provider.api_format ? " selected" : ""}>${p.escape(format.label)}</option>`).join("");
  return `<div class="model-field">
      <label for="model-api-format">${uiText("workbench.settings-models.api-format")}</label>
      <select class="mw-select" id="model-api-format" data-model-api-format="${p.escape(provider.provider_id)}">${formats}</select>
    </div>`;
}

/** A new provider starts from a template or from nothing; what the template cannot know is named, not guessed. */
function renderDraftNote(template: ModelTemplateChoice | null | undefined, p: ModelSettingsPrimitives): string {
  if (!template) return `<p class="model-field-note model-instruction">${uiText("workbench.settings-models.manual-hint")}</p>`;
  const name = template.display_name;
  const note = template.no_key ? uiText.text("workbench.settings-models.name-runs-computer-still-needed-model-id", { name })
    : !template.fills_base_url ? uiText.text("workbench.settings-models.name-format-chosen-still-needed-base-url-api", { name })
    : !template.fills_model ? uiText.text("workbench.settings-models.name-address-format-filled-still-needed-api-key", { name })
    : uiText.text("workbench.settings-models.name-address-format-model-filled-still-needed-api", { name });
  return `<p class="model-field-note model-instruction">${p.escape(note)}</p>`;
}

/** A check's time as month-day and hour:minute in the Host's clock (the page and the Host are the same machine). */
function checkTime(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.valueOf())) return "";
  return format.date(date.toISOString(), "month-day-time");
}

/** Whether the provider answers, from its health and its last real check: never verified, verified, or why not, with when. */
function reachability(health: ModelProviderHealth | undefined, _p: ModelSettingsPrimitives): string {
  const mark = (label: string, state: StateRingState, tone: MwStatusTone) => renderStatusMark({ label, state, tone, plain: true });
  if (!health || health.status === "disabled") return mark(uiText.text("workbench.settings-models.switched-off"), "disabled", "quiet");
  if (health.status === "needs-credential") return mark(uiText.text("workbench.settings-models.no-key-yet"), "reauth", "attention");
  if (health.status === "credential-unavailable") return mark(uiText.text("workbench.settings-models.cant-read-key"), "unavailable", "blocked");
  const last: ModelProviderCheck | undefined = health.last_check;
  if (!last) return mark(uiText.text("workbench.settings-models.unchecked"), "idle", "quiet");
  const time = checkTime(last.at);
  if (last.outcome === "connected") return last.current ? mark(uiText.text("workbench.settings-models.reachable-checked-time", { time }), "connected", "done")
    : mark(uiText.text("workbench.settings-models.not-checked-since-change-reachable-time", { time }), "idle", "quiet");
  const [words, state, tone] = CHECK_FAILURES[last.code ?? ""] ?? [() => uiText.text("workbench.settings-models.check-incomplete"), "failed", "attention"] as const;
  const retry = last.retry_at ? ` · ${uiText.text("workbench.settings-models.checks-again-after-time", { time: checkTime(last.retry_at) })}` : "";
  return mark(`${words()} · ${time}${retry}`, state, tone);
}

/**
 * A saved provider in four plain rows (§13.1): whose key it uses, whether it answers, what it can do, who uses it. The default
 * provider is the one a run that names no model goes to (`usableTextModels`); while platform credits are on none of them is, since the
 * platform's model is used there.
 */
function renderFacts(provider: ModelProviderRecord, health: ModelProviderHealth | undefined, model: ModelSettingsModel): string {
  const { primitives: p } = model;
  const row = (name: string, hint: string, control: string) => renderSettingRow({ name, hint, control });
  const connections = model.connections ?? [], keys = model.selected_connection_ids ?? {};
  const key = connections.find((connection) => connection.connection_id === keys[provider.provider_id]);
  const enabled = provider.models.filter((entry) => entry.enabled).map((entry) => entry.model_id);
  const named = listArg(enabled.slice(0, 2));
  const models = enabled.length === 0 ? uiText.text("workbench.settings-models.no-model-turned") : enabled.length <= 2 ? uiText.text("workbench.settings-models.uses-list", { list: named })
    : uiText.text("workbench.settings-models.uses-list-more-count-count", { list: named, count: enabled.length });
  const ready = (one: ModelProviderRecord) => model.health.find((entry) => entry.provider_id === one.provider_id)?.status === "ready";
  const sharing = model.providers.filter((one) => one.provider_id !== provider.provider_id && key && keys[one.provider_id] === key.connection_id).map((one) => one.display_name);
  const users = !ready(provider) ? uiText.text("workbench.settings-models.nothing-can-use-right-now")
    : model.managed?.active_track !== "managed" && usableTextModels(model)[0]?.provider === provider ? uiText.text("workbench.settings-models.default-used-wherever-no-model-chosen")
    : model.image_model?.current?.provider_id === provider.provider_id ? uiText.text("workbench.settings-models.default-used-for-images") : uiText.text("workbench.settings-models.used-only-where-chosen");
  return renderCard({ className: "model-facts", body: [
    row(uiText.text("workbench.settings-models.key"), uiText.text("workbench.settings-models.encrypted-computer-neither-page-nor-assistant-sees"), `<strong>${provider.auth_mode === "none" ? uiText("workbench.settings-models.no-key-needed")
      : key ? p.escape(key.display_name) : uiText("workbench.settings-models.no-key-yet")}</strong>`),
    row(uiText.text("workbench.settings-models.reachable"), uiText.text("workbench.settings-models.verify-on-request"), reachability(health, p)),
    row(uiText.text("workbench.settings-models.what-can-do"), uiText.text("workbench.settings-models.each-call-billed-account-service"), `<span>${p.escape(models)}</span>`),
    row(uiText.text("workbench.settings-models.used"), sharing.length ? uiText.text("workbench.settings-models.same-key-also-serves-names", { names: listArg(sharing) }) : uiText.text("workbench.settings-models.changing-key-turning-off-affects-these"), `<span>${users}</span>`),
  ].join("") });
}

/** The raw facts behind the four rows, for whoever needs them: the last check as recorded, the key's connection, the ids. */
function renderDiagnostics(provider: ModelProviderRecord, health: ModelProviderHealth | undefined, model: ModelSettingsModel, p: ModelSettingsPrimitives): string {
  const last = health?.last_check;
  const lines = [
    [uiText.text("workbench.settings-models.provider-id"), provider.provider_id],
    [uiText.text("workbench.settings-models.last-check"), last ? `${last.at}  ${last.outcome}${last.code ? `  ${last.code}` : ""}${last.current ? "" : `  (${uiText.text("workbench.settings-models.changed-since")})`}` : "—"],
    ...(last?.retry_at ? [[uiText.text("workbench.settings-models.wait-until"), last.retry_at]] : []),
    [uiText.text("workbench.settings-models.key-connection"), model.selected_connection_ids?.[provider.provider_id] || "—"],
  ];
  return `<div class="model-field"><span class="model-field-label">${uiText("workbench.settings-models.diagnostics")}</span><pre class="model-diagnostics">${lines.map(([label, value]) => `${p.escape(label)}  ${p.escape(value)}`).join("\n")}</pre></div>`;
}

/**
 * The prompt cache field.
 *
 * On a format with no breakpoint we can set, "要求缓存支持" is not offered at all —
 * rather than offered and refused on save. An option that exists but can never
 * be chosen teaches the user nothing; its absence plus one sentence does.
 */
function renderPromptCacheField(
  provider: ModelProviderRecord,
  p: ModelSettingsPrimitives,
): string {
  const controllable = promptCacheIsClientControlled(provider.api_format);
  const current = provider.prompt_cache ?? DEFAULT_PROMPT_CACHE_MODE;
  const options = PROMPT_CACHE_MODES
    .filter((mode) => controllable || mode.value !== "required")
    .map((mode) => `<option value="${mode.value}"${mode.value === current ? " selected" : ""}>${p.escape(mode.label)}</option>`)
    .join("");
  const note = controllable
    ? uiText.text("workbench.settings-models.requesting-cache-does-not-guarantee-hit-provider-reported")
    : uiText.text("workbench.settings-models.provider-manages-prefix-caching-format-required-cache-mode");
  return `<div class="model-field">
      <label for="model-prompt-cache">${uiText("workbench.settings-models.prompt-cache")}</label>
      <select class="mw-select" id="model-prompt-cache" data-model-prompt-cache="${p.escape(provider.provider_id)}">${options}</select>
      <p class="model-field-note">${p.escape(note)}</p>
    </div>`;
}

/**
 * Whether the model thinks before answering. It costs more tokens and time, so it is off until the user turns it on: adaptive (the
 * model decides how much) or within a budget the person sets (BLIND-19). The budget box starts from a suggestion, not a limit; the
 * protocol's own floor is the model runtime's to meet. A format with no thinking field shows why instead of an option that could
 * never be saved.
 */
/** Where the budget box starts when thinking within a budget is first chosen: a suggestion the person changes, not a limit. */
const SUGGESTED_THINKING_BUDGET = 8_192;

function renderThinkingField(provider: ModelProviderRecord, p: ModelSettingsPrimitives): string {
  const current: ModelThinkingMode = provider.thinking ?? "off";
  if (!TEXT_MODEL_API_FORMATS.includes(provider.api_format)) return `<div class="model-field">
      <label for="model-thinking">${uiText("workbench.settings-models.thinking")}</label>
      <select class="mw-select" id="model-thinking" data-model-thinking="${p.escape(provider.provider_id)}" disabled><option value="off" selected>${p.escape(uiText.text("workbench.settings-models.thinking-none"))}</option></select>
      <p class="model-field-note">${p.escape(uiText.text("workbench.settings-models.format-has-no-thinking-level-turn"))}</p>
    </div>`;
  const chosen = typeof current === "object" ? "budget" : current;
  const options = ([["off", uiText.text("workbench.settings-models.thinking-none")], ["adaptive", uiText.text("workbench.settings-models.thinking-adaptive")], ["budget", uiText.text("workbench.settings-models.thinking-budget")]] as const)
    .map(([value, label]) => `<option value="${value}"${value === chosen ? " selected" : ""}>${p.escape(label)}</option>`).join("");
  const tokens = typeof current === "object" ? current.budget_tokens : SUGGESTED_THINKING_BUDGET;
  return `<div class="model-field">
      <label for="model-thinking">${uiText("workbench.settings-models.thinking")}</label>
      <select class="mw-select" id="model-thinking" data-model-thinking="${p.escape(provider.provider_id)}">${options}</select>
      <p class="model-field-note">${p.escape(uiText.text("workbench.settings-models.when-model-thinks-before-answering-usage-waiting-time"))}</p>
    </div>
    <div class="model-field" data-model-thinking-budget-field${chosen === "budget" ? "" : " hidden"}>
      <label for="model-thinking-budget">${uiText("workbench.settings-models.thinking-budget-tokens")}</label>
      <input class="mw-input" id="model-thinking-budget" type="number" inputmode="numeric" min="1" step="1" value="${tokens}" data-model-thinking-budget>
      <p class="model-field-note">${p.escape(uiText.text("workbench.settings-models.thinking-budget-note"))}</p>
    </div>`;
}

/**
 * The one key the default path asks for (§13.1), said where to get it; a saved connection can stand in for it. Changing the key
 * of a saved provider takes effect on save. Only the explicit check-and-save action checks the new key first. A key is
 * never rendered back.
 */
function renderCredentialField(provider: ModelProviderRecord, hasCredential: boolean, model: ModelSettingsModel): string {
  const { primitives: p } = model;
  const connections = model.connections ?? [], selectedId = model.selected_connection_ids?.[provider.provider_id];
  const usable = connections.filter((row) => row.service_id === "model-api" && (row.state === "connected" || row.connection_id === selectedId));
  const missing = selectedId && !connections.some(row => row.service_id === "model-api" && row.connection_id === selectedId);
  const replacing = hasCredential || Boolean(selectedId);
  const where = model.key_hint ?? uiText.text("workbench.settings-models.find-api-key-services-console");
  // A model served on this machine is reached without a key (D-30): the switch hides the key and nothing is sent or stored.
  const keyless = provider.auth_mode === "none";
  const keyField = `<div class="model-field" data-model-key-field${selectedId ? " hidden" : ""}>
      <label for="model-api-key">${replacing ? uiText("workbench.settings-models.new-api-key") : uiText("workbench.settings-models.name-api-key", { name: provider.display_name })}</label>
      <input class="mw-input" id="model-api-key" type="password" autocomplete="off" spellcheck="false" placeholder="sk-…" aria-describedby="model-key-tip" data-model-api-key>
      <p class="model-field-note" id="model-key-tip">${replacing ? uiText("workbench.settings-models.replacement-key-hint") : uiText("workbench.settings-models.encrypted-computer-never-shown-again-after-saving", { where })}</p>
    </div>`;
  if (!usable.length && !missing) return `<div data-model-key-area${keyless ? " hidden" : ""}>${keyField}</div>`;
  return `<div data-model-key-area${keyless ? " hidden" : ""}><div class="model-field"><label for="model-connection">${uiText("workbench.settings-models.which-key")}</label>
    <select class="mw-select" id="model-connection" data-model-connection>
      <option value="">${uiText(replacing ? "workbench.settings-models.use-new-key" : "workbench.settings-models.enter-new-key")}</option>
      ${usable.map((row) => `<option value="${p.escape(row.connection_id)}"${row.connection_id === selectedId ? " selected" : ""}${row.state !== "connected" ? " disabled" : ""}${model.connection_updated_at?.[row.connection_id] ? ` data-connection-updated="${p.escape(model.connection_updated_at[row.connection_id])}"` : ""}>${p.escape(row.display_name)}${row.state !== "connected" ? ` · ${uiText.text("workbench.settings-models.connection-unavailable")}` : ""}</option>`).join("")}
      ${missing ? `<option value="${p.escape(selectedId)}" selected disabled>${uiText("workbench.settings-models.previous-connection-unavailable-choose-another")}</option>` : ""}
    </select><a class="mw-btn mw-btn--link" href="/settings/connectors?connector=model-api">${uiText("workbench.settings-models.manage-keys-service-connections")}</a>
  </div>
    ${keyField}</div>`;
}

function renderModelList(provider: ModelProviderRecord, p: ModelSettingsPrimitives, draft: boolean, template?: string): string {
  const empty = { model_id: "", enabled: true };
  // The Host supplies a blank row for templates that need an ID. Manual setup can legitimately save no models.
  const rows = provider.models.map((model) => renderModelRow(provider.provider_id, model, p, draft, template)).join("");
  return `<section class="model-list" aria-label="${uiText("workbench.settings-models.models-2")}">
    <h3>${draft ? uiText("workbench.settings-models.model-id") : uiText("workbench.settings-models.models-2")}</h3>
    <div class="model-list-body">
      <div data-model-rows>${rows}</div>
      <p class="model-field-hint">${uiText("workbench.settings-models.no-models-added-yet")}</p>
      <div class="model-list-actions">
        ${renderButton({ variant: "link", icon: "plus", label: uiText.text("workbench.settings-models.add-model"), attrs: { "data-model-add": provider.provider_id } })}
        ${renderButton({ variant: "link", icon: "download", label: uiText.text("workbench.settings-models.fetch-models"), attrs: { "data-model-fetch": provider.provider_id } })}
      </div>
      ${renderModelPicker(provider.provider_id, p)}
    </div>
    <template data-model-row-template>${renderModelRow(provider.provider_id, empty, p, draft)}</template>
  </section>`;
}

/**
 * The models the service offers, fetched on request with the Base URL, format and key on the form (§13.2): typing filters,
 * choosing one adds it as a row (or fills the empty one). Typing a name into a row by hand still works; nothing here is saved
 * until the form is.
 */
function renderModelPicker(providerId: string, p: ModelSettingsPrimitives): string {
  const label = `model-picker-label-${providerId}`;
  return `<div class="model-field model-picker" data-model-picker hidden>
    <p class="model-field-note" id="${p.escape(label)}" data-model-picker-note>${uiText("workbench.settings-models.pick-one-add-can-keep-picking-anything-not")}</p>
    ${renderCombobox({ labelledBy: label, placeholder: uiText.text("workbench.settings-models.filter-models"), items: "", attrs: { "data-model-picker-box": "" } })}
  </div>`;
}

function renderModelRow(providerId: string, model: ModelRecord, p: ModelSettingsPrimitives, draft: boolean, template?: string): string {
  const parameters = `
    <label class="model-row-flag">${uiText("workbench.settings-models.max-window")}<input class="mw-input model-row-number" data-model-window value="${model.context_tokens === undefined ? "" : p.escape(formatContext(model.context_tokens))}" placeholder="${formatContext(ASSUMED_MODEL_WINDOW_TOKENS)}" autocomplete="off" spellcheck="false"></label>
    <label class="model-row-flag">${uiText("workbench.settings-models.max-output")}<input class="mw-input model-row-number" data-model-max-output value="${model.max_output_tokens === undefined ? "" : p.escape(formatContext(model.max_output_tokens))}" placeholder="${uiText("workbench.settings-models.max-output-automatic")}" autocomplete="off" spellcheck="false"></label>
    <label class="model-row-flag">${uiText("workbench.settings-models.compaction-rate")}<input class="mw-input model-row-number" type="number" min="${COMPACT_AT_PERCENT.minimum}" max="${COMPACT_AT_PERCENT.maximum}" step="1" data-model-compact value="${model.compact_at_percent ?? ""}" placeholder="${uiText("workbench.settings-models.compaction-rate-automatic")}">%</label>
    <label class="model-row-flag">${uiText("workbench.settings-models.image-input")}<select class="mw-select" data-model-vision>
      <option value="">${uiText("workbench.settings-models.vision-unsure")}</option>
      <option value="true"${model.vision === true ? " selected" : ""}>${uiText("workbench.settings-models.can-read-images")}</option>
      <option value="false"${model.vision === false ? " selected" : ""}>${uiText("workbench.settings-models.cannot-read-images")}</option>
    </select></label>
    <label class="model-row-flag" title="${uiText("workbench.settings-models.tick-only-when-model-accepts-reasoning-effort-quick")}"><input type="checkbox" data-model-effort${model.reasoning_effort === true ? " checked" : ""}>${uiText("workbench.settings-models.reasoning-effort")}</label>
    <label class="model-row-flag" title="${uiText("workbench.settings-models.thinking-off-hint")}"><input type="checkbox" data-model-no-thinking${model.thinking_off === true ? " checked" : ""}>${uiText("workbench.settings-models.thinking-off")}</label>`;
  const options = uiText.text("workbench.settings-models.model-options");
  const actions = [
    renderButton({ variant: "ghost", icon: "link", iconOnly: !draft, label: uiText.text("workbench.settings-models.test-model"),
      attrs: { "data-model-test": model.model_id, title: uiText.text("workbench.settings-models.test-model") } }),
    renderButton({ variant: "ghost", icon: "trash", iconOnly: !draft, label: uiText.text("workbench.settings-models.remove-model"),
      attrs: { "data-model-remove": model.model_id, title: uiText.text("workbench.settings-models.remove-model") } }),
  ].join("");
  return `<div class="model-row" data-model-row="${p.escape(model.model_id)}" data-model-record="${p.escape(JSON.stringify(model))}">
    <input class="mw-input model-row-id" data-model-id value="${p.escape(model.model_id)}" aria-label="${uiText("workbench.settings-models.model-id")}" placeholder="${uiText("workbench.settings-models.model-id")}">
    ${model.vision === true ? `<span class="model-badge">${uiText("workbench.settings-models.vision")}</span>` : ""}
    ${renderButton({ variant: "ghost", icon: "tune", label: options,
      attrs: { "data-model-options-toggle": "", "aria-expanded": "false", title: options } })}
    ${draft ? "" : actions}
    ${renderSwitch({ checked: model.enabled, attrs: { "data-model-enabled": `${providerId}:${model.model_id}`, "aria-label": uiText.text("workbench.settings-models.enable-model") } })}
    <div class="model-options" hidden>
      <div class="model-parameters">${parameters}</div>
      <p class="model-field-note">${uiText("workbench.settings-models.window-note", { tokens: formatContext(ASSUMED_MODEL_WINDOW_TOKENS) })}</p>
      ${draft ? `<div class="model-row-actions">${actions}</div>` : ""}
      ${renderPriceEditor(model.price, template)}
    </div>
  </div>`;
}

/** A window as the person reads and types it: 1M, 256K, or the plain number when the short form would not say it exactly. */
export function formatContext(tokens: number): string {
  if (tokens % 10_000 === 0 && tokens >= 1_000_000) return `${tokens / 1_000_000}M`;
  if (tokens % 100 === 0 && tokens >= 1_000) return `${tokens / 1_000}K`;
  return String(tokens);
}
