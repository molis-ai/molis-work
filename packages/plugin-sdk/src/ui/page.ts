import { escapeHtml } from "./html.js";
import { t as uiText } from "./text.js";

export function renderList(values: string[], empty: string): string {
  if (values.length === 0) return `<p class="empty-row">${escapeHtml(uiText.text(empty))}</p>`;
  return `<ul class="doc-list">${values.map((value) => `<li>${escapeHtml(value)}</li>`).join("")}</ul>`;
}

function safeDecodeSegment(segment: string): string {
  try { return decodeURIComponent(segment); } catch { return segment; }
}

export function prefixLocalLinks(html: string, routePrefix: string): string {
  // Global assets, settings, capabilities and onboarding keep their root URLs. Project settings use the __PROJECT_SETTINGS__ token.
  // Only href itself is rewritten. Data attributes retain their own values.
  const prefixed = routePrefix
    ? html.replace(/(\s)href="\/(?!assets\/|locale(?:\?|")|projects\/|onboarding(?:[/?#"])|settings(?:[/?#"])|capabilities(?:[/?#"]))/g, `$1href="${routePrefix}/`)
    : html;
  const project = routePrefix ? encodeURIComponent(safeDecodeSegment(routePrefix.split("/")[2]!)) : "";
  return prefixed
    .replaceAll('href="__PROJECT_INDEX__"', 'href="/"')
    .replaceAll('href="__SYSTEM_CAPABILITIES__"', `href="/settings/kit${project ? `?project=${project}` : ""}"`)
    .replaceAll('href="__WORKBENCH_CSS__"', 'href="/assets/molis-work-workbench.css"')
    .replaceAll('href="__PROJECT_SETTINGS__"', `href="${routePrefix ? `${routePrefix}/settings` : "/settings/projects"}"`)
    .replaceAll('href="__PROJECT_RULES_SETTINGS__"', `href="/settings/authorizations?view=project-rules${project ? `&amp;project=${project}` : ""}"`)
    .replaceAll('href="__SYSTEM_SETTINGS__"', `href="/settings/appearance${project ? `?project=${project}` : ""}"`);
}
