import path from "node:path";
import { fetchFixedBrowser, type FixedBrowserRelease, type LocatedBrowser, locateBrowser, locateFixedBrowser } from "@molis-ai/molis-work-service-browser";

/**
 * The browser the platform fetches when this computer has none it can drive: Chrome for Testing, one version, from Google's own storage.
 * Checksums are of the archives as published; raise the version only together with them.
 */
export const FIXED_BROWSER: FixedBrowserRelease = { name: "Chrome for Testing", version: "0.0.0.0", archives: {} };

const kept = (home: string) => path.join(home, "browser", "programs");

/** The browser the side panel and QA drive: the person's own, else the one that was fetched. */
export const homeBrowser = (home: string): LocatedBrowser | null => locateBrowser() ?? locateFixedBrowser(kept(home), FIXED_BROWSER);

export const fetchHomeBrowser = (home: string, signal?: AbortSignal): Promise<LocatedBrowser> => fetchFixedBrowser(kept(home), FIXED_BROWSER, signal ? { signal } : {});
