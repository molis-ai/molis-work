/**
 * The Host's door for the release's preinstalled list (129-6 ②): it marks a listed Manifest as one the application's build already digested
 * and checked (`freezeReleaseManifest`). It is not on the package's public entry, so code that merely depends on the Runtime cannot mark any
 * other Manifest as checked with a digest of its choosing; only the Host's reader of that list imports it (`preinstalled-packages.ts`).
 */
export { freezeReleaseManifest } from "./runtime-rules.js";
