import path from "node:path";
import { fetchFixedBrowser, type FixedBrowserArchive, type FixedBrowserRelease, type LocatedBrowser, locateBrowser, locateFixedBrowser } from "@molis-ai/molis-work-service-browser";

/**
 * The browser the platform fetches when this computer has none it can drive: Chrome for Testing, one version, from Google's own storage.
 * Checksums are of the archives as published; raise the version only together with them.
 */
const VERSION = "159.0.8154.112";
const archive = (platform: string, sha256: string, bytes: number, program: string): FixedBrowserArchive => ({
  url: `https://storage.googleapis.com/chrome-for-testing-public/${VERSION}/${platform}/chrome-${platform}.zip`, sha256, bytes, executable: `chrome-${platform}/${program}` });

export const FIXED_BROWSER: FixedBrowserRelease = { name: "Chrome for Testing", version: VERSION, archives: {
  "darwin-arm64": archive("mac-arm64", "5e17989f49537c43cc79c976d395f59fdae24d3e5c819922fd7ead662d9ad743", 201_509_367, "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
  "darwin-x64": archive("mac-x64", "01d22a50096e9d46979845ec0b71ae54c2bc13334a474575ef7c7bd3f6c3a2dd", 213_195_981, "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
  "linux-x64": archive("linux64", "6b10f4a9d82f26bff4c2ad4884f3ff955245de7cd8c9ec0745eee485fdd2f4eb", 209_036_698, "chrome"),
  "win32-x64": archive("win64", "15213afbf51b58d415731ad42d53fac7e2151b534c4325c2b14c5899e9ca9f31", 218_390_088, "chrome.exe"),
} };

const kept = (home: string) => path.join(home, "browser", "programs");

/** The browser the side panel and QA drive: the person's own, else the one that was fetched. */
export const homeBrowser = (home: string): LocatedBrowser | null => locateBrowser() ?? locateFixedBrowser(kept(home), FIXED_BROWSER);

export const fetchHomeBrowser = (home: string, signal?: AbortSignal): Promise<LocatedBrowser> => fetchFixedBrowser(kept(home), FIXED_BROWSER, signal ? { signal } : {});
