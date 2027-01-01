import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import { constants, existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { hostChildEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";
import { browserErrors } from "./errors.js";
import { locateBrowser, type LocatedBrowser } from "./locate.js";

/** One archive of the fixed browser: where the program is in it, how large it is and what its bytes must hash to. */
export interface FixedBrowserArchive { readonly url: string; readonly sha256: string; readonly bytes: number; readonly executable: string }
export interface FixedBrowserRelease { readonly name: string; readonly version: string; readonly archives: Readonly<Record<string, FixedBrowserArchive>> }

const at = (root: string, release: FixedBrowserRelease) => path.join(root, release.version);
const archiveFor = (release: FixedBrowserRelease, platform: string, arch: string) => release.archives[`${platform}-${arch}`];

/** The fixed browser kept under `root`, once it was fetched whole. */
export function locateFixedBrowser(root: string, release: FixedBrowserRelease, platform: string = process.platform, arch: string = process.arch): LocatedBrowser | null {
  const archive = archiveFor(release, platform, arch), file = archive && path.join(at(root, release), archive.executable);
  return file && existsSync(file) ? { path: file, name: release.name } : null;
}

export interface FetchFixedBrowserOptions {
  readonly signal?: AbortSignal;
  readonly platform?: string;
  readonly arch?: string;
  readonly fetch?: typeof globalThis.fetch;
}

/**
 * Fetches the one version the platform names, for a computer without a browser it can drive, and only when the person asked. The bytes are
 * written beside where they go and hashed on the way: what differs from the published checksum is deleted and never unpacked. What is
 * unpacked takes its place in one move, so half a browser is never found. Asked again, it is there already.
 */
export async function fetchFixedBrowser(root: string, release: FixedBrowserRelease, options: FetchFixedBrowserOptions = {}): Promise<LocatedBrowser> {
  const { signal, platform = process.platform, arch = process.arch } = options, archive = archiveFor(release, platform, arch);
  if (!archive) throw browserErrors.not_found(`No fixed browser for ${platform}-${arch}`, { key: "workbench.side-panel-browser.problem-not-found" });
  const kept = locateFixedBrowser(root, release, platform, arch);
  if (kept) return kept;
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const part = path.join(root, `.${randomUUID()}`), zip = `${part}.zip`;
  try {
    const response = await (options.fetch ?? fetch)(archive.url, { redirect: "error", ...(signal ? { signal } : {}) });
    if (!response.ok || !response.body) throw browserErrors.fetch_failed(`The browser's publisher answered ${response.status}`, { key: "workbench.side-panel-browser.problem-download" });
    const hash = createHash("sha256");
    let read = 0;
    const measured = new Transform({ transform(chunk: Buffer, _encoding, done) {
      read += chunk.length; hash.update(chunk);
      done(read > archive.bytes ? mismatch() : null, chunk);
    } });
    await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), measured, createWriteStream(zip, { mode: 0o600, flags: "wx" }), ...(signal ? [{ signal }] : []));
    if (read !== archive.bytes || hash.digest("hex") !== archive.sha256) throw mismatch();
    await fs.mkdir(part, { mode: 0o700 });
    await unpack(zip, part, platform, signal);
    if (!(await fs.stat(path.join(part, archive.executable)).catch(() => null))?.isFile()) throw mismatch();
    signal?.throwIfAborted();
    await fs.rename(part, at(root, release)).catch(error => { if (!locateFixedBrowser(root, release, platform, arch)) throw error; });
    return locateFixedBrowser(root, release, platform, arch)!;
  } finally {
    await fs.rm(zip, { force: true });
    await fs.rm(part, { recursive: true, force: true });
  }
}

const mismatch = () => browserErrors.fetch_failed("The downloaded browser is not the one its publisher published", { key: "workbench.side-panel-browser.problem-download" });

/** With the system's own unpacker: an app bundle holds links and program bits, which must come out as they were packed. */
async function unpack(zip: string, into: string, platform: string, signal?: AbortSignal): Promise<void> {
  const [program, args] = platform === "darwin" ? ["/usr/bin/ditto", ["-x", "-k", zip, into]] as const
    : platform === "win32" ? [path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", zip, "-C", into]] as const
      : [resolveLocalExecutable("unzip", process.env.PATH ?? ""), ["-q", zip, "-d", into]] as const;
  if (!program) throw browserErrors.fetch_failed("This computer has no unzip to unpack the browser with", { key: "workbench.side-panel-browser.problem-download" });
  await promisify(execFile)(program, [...args], { env: hostChildEnvironment(process.env), shell: false, ...(signal ? { signal } : {}) });
}

/**
 * The browser the platform fetches when this computer has none it can drive: Chrome for Testing, one version, from Google's own storage.
 * Checksums are of the archives as published; raise the version only together with them.
 */
const FIXED_BROWSER_VERSION = "159.0.8154.112";
const fixedArchive = (platform: string, sha256: string, bytes: number, program: string): FixedBrowserArchive => ({
  url: `https://storage.googleapis.com/chrome-for-testing-public/${FIXED_BROWSER_VERSION}/${platform}/chrome-${platform}.zip`, sha256, bytes, executable: `chrome-${platform}/${program}` });

export const FIXED_BROWSER: FixedBrowserRelease = { name: "Chrome for Testing", version: FIXED_BROWSER_VERSION, archives: {
  "darwin-arm64": fixedArchive("mac-arm64", "5e17989f49537c43cc79c976d395f59fdae24d3e5c819922fd7ead662d9ad743", 201_509_367, "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
  "darwin-x64": fixedArchive("mac-x64", "01d22a50096e9d46979845ec0b71ae54c2bc13334a474575ef7c7bd3f6c3a2dd", 213_195_981, "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
  "linux-x64": fixedArchive("linux64", "6b10f4a9d82f26bff4c2ad4884f3ff955245de7cd8c9ec0745eee485fdd2f4eb", 209_036_698, "chrome"),
  "win32-x64": fixedArchive("win64", "15213afbf51b58d415731ad42d53fac7e2151b534c4325c2b14c5899e9ca9f31", 218_390_088, "chrome.exe"),
} };

const homeBrowserPrograms = (home: string) => path.join(home, "browser", "programs");

/** The browser the side panel and QA drive: the person's own, else the one that was fetched. */
export const homeBrowser = (home: string): LocatedBrowser | null => locateBrowser() ?? locateFixedBrowser(homeBrowserPrograms(home), FIXED_BROWSER);

function realOrResolved(target: string): string {
  const resolved = path.resolve(target);
  try { return realpathSync(resolved); } catch {
    const parent = path.dirname(resolved);
    return parent === resolved ? resolved : path.join(realOrResolved(parent), path.basename(resolved));
  }
}

/**
 * The browser this Home drives, for a program that must not be told of this Home: the person's own is where it is; one this Home fetched is copied
 * into `folder`, which the caller made and deletes. Null when there is none.
 */
export async function lendHomeBrowser(home: string, folder: string, found: LocatedBrowser | null = homeBrowser(home)): Promise<LocatedBrowser | null> {
  if (!found) return null;
  const fetched = realOrResolved(homeBrowserPrograms(home)), located = realOrResolved(found.path);
  const relative = path.relative(fetched, located);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return found;
  const lent = path.join(folder, "browser-programs");
  await fs.cp(fetched, lent, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  return { ...found, path: path.join(lent, relative) };
}

export const fetchHomeBrowser = (home: string, signal?: AbortSignal): Promise<LocatedBrowser> => fetchFixedBrowser(homeBrowserPrograms(home), FIXED_BROWSER, signal ? { signal } : {});
