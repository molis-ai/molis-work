import { t as uiText, escapeHtml, renderList, prefixLocalLinks } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { createWorkbenchLocale, WebLocale } from "./i18n.js";

/** The words and formats of the request being rendered; the Host binds them, the workbench only reads them. */
export type RendererLocale = Pick<ReturnType<typeof createWorkbenchLocale>, "htmlLang" | "dateTimeLocale" | "localeSwitchHref"> & { currentLocale(): WebLocale; readText: typeof uiText.text };

export function controlTokenMeta(controlToken: string): string {
  return `<meta name="molis-work-page-session" content="${escapeHtml(controlToken)}">`;
}

/** The small string helpers every page of the workbench shares: a date in the request's locale, an empty-aware list, and the page's local links. */
export function createRendererHelpers(ports: {
  readText: RendererLocale["readText"];
  dateTimeLocale: RendererLocale["dateTimeLocale"];
}) {
  const { dateTimeLocale } = ports;

  function formatDate(value: string | null | undefined): string {
    if (!value) return uiText.text("workbench.renderer-helpers.not-recorded");
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return new Intl.DateTimeFormat(dateTimeLocale(), {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  }

  return { formatDate, renderList, prefixLocalLinks };
}
