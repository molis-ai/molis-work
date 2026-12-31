/** Where a link says what to open beside a page: in the fragment, out of request logs and referrers. */
export const MATTER_HASH = "#matter=";
export const WORK_HASH = "#assistant-work=";
/** `round`: which of its rounds to show. */
export const workHash = (id: string, round?: string): string => WORK_HASH + encodeURIComponent(id) + (round ? "&round=" + encodeURIComponent(round) : "");
/** A place that no address of its own opens (the message of a discussion, the plugins' news): opened there once that page is up. */
export const PLACE_HASH = "#notification-open=";
export const placeHash = (surface: string, id: string | null | undefined): string => PLACE_HASH + encodeURIComponent(JSON.stringify([surface, id ?? ""]));
