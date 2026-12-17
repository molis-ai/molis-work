import { escapeHtml } from "./html.js";
import { t as uiText } from "./text.js";

export function renderList(values: string[], empty: string): string {
  if (values.length === 0) return `<p class="empty-row">${escapeHtml(uiText.text(empty))}</p>`;
  return `<ul class="doc-list">${values.map((value) => `<li>${escapeHtml(value)}</li>`).join("")}</ul>`;
}

export function prefixLocalLinks(html: string, routePrefix: string): string {
  // Global assets, settings, capabilities and onboarding keep their root URLs. Project settings use the __PROJECT_SETTINGS__ token.
  // Only href itself is rewritten. Data attributes retain their own values.
  const prefixed = routePrefix
    ? html.replace(/(\s)href="\/(?!assets\/|locale(?:\?|")|projects\/|onboarding(?:[/?#"])|settings(?:[/?#"])|capabilities(?:[/?#"]))/g, `$1href="${routePrefix}/`)
    : html;
  return prefixed
    .replaceAll('href="__PROJECT_INDEX__"', 'href="/"')
    .replaceAll('href="__SYSTEM_CAPABILITIES__"', `href="/settings/kit${routePrefix ? `?project=${encodeURIComponent(routePrefix.split("/")[2]!)}` : ""}"`)
    .replaceAll('href="__WORKBENCH_CSS__"', 'href="/assets/molis-work-workbench.css"')
    .replaceAll('href="__PROJECT_SETTINGS__"', `href="${routePrefix ? `${routePrefix}/settings` : "/settings/projects"}"`)
    .replaceAll('href="__PROJECT_RULES_SETTINGS__"', `href="/settings/authorizations?view=project-rules${routePrefix ? `&amp;project=${encodeURIComponent(decodeURIComponent(routePrefix.split("/")[2]!))}` : ""}"`)
    .replaceAll('href="__SYSTEM_SETTINGS__"', `href="/settings/appearance${routePrefix ? `?project=${encodeURIComponent(routePrefix.split("/")[2]!)}` : ""}"`);
}
