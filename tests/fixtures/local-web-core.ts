import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createDesktopHomeCore, createDesktopWebCore } from "@molis-ai/molis-work-app-desktop";

const assets = { ptyClientFilePath() {
  const candidates = [new URL("../../apps/desktop/launchers/web/pty-client.js", import.meta.url), new URL("../../dist/web/pty-client.js", import.meta.url)].map(url => fileURLToPath(url));
  return candidates.find(candidate => fs.existsSync(candidate)) ?? candidates[0]!;
} };

/** One Home's web core on the same desktop platform, HTTP guards, routes and resource owners as production, for the installation's listener to drive. */
export const createSingleHomeTestCore = createDesktopHomeCore(assets);

/** Single-Home business fixture: that core on a listener of its own. */
export const createSingleHomeTestWebServer = createDesktopWebCore(assets);
