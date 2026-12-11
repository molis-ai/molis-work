/**
 * The one product version the Host's code announces: the app version Feed and the search runtime hand to the Search
 * Evidence Layer, Feed's User-Agent, the MCP client version, and the client version the Codex session transport sends.
 * Nothing else in code spells it out; each of those takes it from here.
 *
 * It equals the root package.json version. See docs/releases/POLICY.md section 1: scripts/verify-release-versions.mjs rejects
 * drift, so the release pull request changes this one line along with the package files.
 */
export const PRODUCT_VERSION = "0.1.0";

/** R8: registered Prologue application identity used by the Host and its memory authorization policy. */
export const PROLOGUE_APP_ID = "io.molis.work";
