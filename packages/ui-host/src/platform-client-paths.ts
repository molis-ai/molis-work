/** Platform-owned script URLs shared by the server directory and the deferred browser loaders. */
export const PLATFORM_SURFACE_CLIENT_PATHS = {
  characters: "/assets/platform/characters.js",
  sessions: "/assets/platform/sessions.js",
  memory: "/assets/platform/memory.js",
} as const;

/** The shell needs only the row locator, without the provider's service definitions or HTTP authority. */
export const PLATFORM_SURFACE_SEARCH_ROWS = {
  characters: { selector: "[data-character-id]", attribute: "characterId" },
  sessions: { selector: "[data-session-key]", attribute: "sessionKey" },
} as const;
