import {
  type ModelChoice,
  type ModelProviderHealth,
  type ModelProviderRecord,
  type ModelProviderStatus,
  type ModelRecord,
  type ModelTemplateChoice,
  TEXT_MODEL_API_FORMATS,
} from "@molis-ai/molis-work-contracts/services/models";
import {
  escapeHtml,
  format,
  t as uiText,
  renderButton,
  renderChoice,
  renderSettingRow,
  renderSettingsSection,
  renderStatusMark,
  renderSwitch,
  type MwStatusTone,
  type PluginIconName,
  type StateRingState,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderDialog } from "@molis-ai/molis-work-design-system";
import type { JudgmentModelOption } from "@molis-ai/molis-work-contracts/modules/functions";
import type { ConnectorConnectionView, ConnectorSetupLink } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { JudgmentSettingsView } from "./settings-view.js";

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
  /** A model key still in use by a plugin cannot be offered as an unused key. */
  readonly plugin_key_ids?: readonly string[];
  /** Where to get a key for the provider shown (a Chinese key the page translates), from the Host's template catalog. */
  readonly key_hint?: string;
  readonly key_page?: ConnectorSetupLink;
  /** Whether that provider's address is the one its template fills in; a custom or proxy address is not said to be the template's. */
  readonly address_from_template?: boolean;
  readonly primitives: ModelSettingsPrimitives;
}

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
export const CHECK_FAILURES: Readonly<Record<string, readonly [() => string, StateRingState, MwStatusTone]>> = {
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

const MANAGED_UNITS_PER_CREDIT = 100_000_000n;

/** Canonical minimum-unit amounts render as two-decimal Credits; the integer string itself never passes through Number. */
function managedCreditText(value: string): string | null {
  if (!/^(?:0|[1-9][0-9]*)$/u.test(value)) return null;
  const units = BigInt(value);
  const whole = units / MANAGED_UNITS_PER_CREDIT;
  const cents = ((units % MANAGED_UNITS_PER_CREDIT) * 100n + MANAGED_UNITS_PER_CREDIT / 2n) / MANAGED_UNITS_PER_CREDIT;
  return cents === 100n ? (whole + 1n).toString() : `${whole}.${cents.toString().padStart(2, "0")}`;
}

export function renderManagedTrack(managed: ModelSettingsManaged, p: ModelSettingsPrimitives): string {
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
    : managed.cache_hit_ratio === null
      ? uiText("workbench.settings-models.managed-monthly-count", { count: managed.monthly_request_count })
      : uiText("workbench.settings-models.managed-monthly-usage", {
        count: managed.monthly_request_count, ratio: Math.round(managed.cache_hit_ratio * 100),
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
      ${renderSettingRow({ name: uiText.text("workbench.settings-models.managed-enable"), hint: managed.space_kind === "local" ? uiText.text("workbench.settings-models.managed-enable-local-hint") : uiText.text("workbench.settings-models.managed-enable-hint"), label: true, control: renderSwitch({ checked: enabled, attrs: { "data-managed-enabled": "", "aria-label": uiText.text("workbench.settings-models.managed-enable") } }) })}
      ${renderSettingRow({ name: uiText.text("workbench.settings-models.managed-default-model"), className: enabled ? undefined : "model-managed-row--dim", control: `<select class="mw-select" data-managed-model aria-label="${uiText("workbench.settings-models.managed-default-model")}">${options}</select>` })}
      <div data-managed-warning>${warning}</div>
      <div data-managed-downgrade>${downgradeNote}</div>
      <div data-managed-notice>${notice}</div>
    `,
  });
}

/** Usable text models in the order the Host takes its default from (`textModelCandidates`): the first is what a call that names no model uses. */
export function usableTextModels(model: ModelSettingsModel): Array<{ provider: ModelProviderRecord; model: ModelRecord }> {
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
export function renderUses(model: ModelSettingsModel): string {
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
const renderNamesake = ({ function_key, own_id, name }: JudgmentSettingsView["namesakes"][number], ambiguous: boolean) => {
  const answer = (own: boolean, label: string) => renderButton({ label, size: "sm", variant: own ? "secondary" : "ghost", attrs: { "data-judgment-namesake": function_key, "data-own": own_id, "data-use-own": String(own) } });
  return renderSettingRow({ name: uiText.text("workbench.connection-lines.judgment-same-name", { name }),
    hint: ambiguous ? uiText.text("workbench.connection-lines.judgment-rule-key", { key: function_key }) : undefined,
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
    ${view.namesakes.filter((one) => one.choice === "undecided").map((row, _, rows) => renderNamesake(row,
      rows.some(other => other !== row && other.name === row.name))).join("")}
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

export function renderProviderStatus(health: ModelProviderHealth | undefined): string {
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

export function renderProviderList(model: ModelSettingsModel): string {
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
export function renderTemplateChoices(model: ModelSettingsModel): string {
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
