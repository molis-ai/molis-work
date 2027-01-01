/**
 * A page expression for the selector of the key that folds the floating conversation. Where the work line's input has its
 * own key the sheet does not repeat it; maximized, on a page without the work line and while a recording holds the input's
 * keys, the sheet's own key is the one.
 */
export const ASSISTANT_FOLD_KEY = `(document.querySelector(".work-expand[data-dialog-open]")?.checkVisibility() ? ".work-expand[data-dialog-open]" : "[data-assistant-panel-close]")`;
