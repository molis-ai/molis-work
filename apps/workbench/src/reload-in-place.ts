/**
 * Set in this window's sessionStorage right before a language switch reloads it (总规范第 93 条); the tab workspace reads it once
 * on the next load and comes back to this window's own layout instead of the layout every window of the project shares.
 */
export const RELOAD_IN_PLACE_KEY = "molis-work:reload-in-place";
