import { createLookFade } from "../browser-helpers.js";

declare global {
  var molisWorkLookFade: ReturnType<typeof createLookFade>;
}

globalThis.molisWorkLookFade = createLookFade();
