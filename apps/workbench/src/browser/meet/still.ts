/** The product's curve for things that move (`--ease-quint`). */
export const EASE = "cubic-bezier(.22,1,.36,1)";
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
/** Reduced motion, a browser under automation and the explicit still flag all show where each act ends. */
export const still = () => reduced.matches || navigator.webdriver === true || document.documentElement.hasAttribute("data-still");
