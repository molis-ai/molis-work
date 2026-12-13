import { lstatOrNull } from "../file-reads.js";
import { readdir } from "node:fs/promises";
import path from "node:path";

/** Source-side distribution assets, copied and fingerprinted by the same release owner. */
export async function releaseAssetPaths(sourceDirectory: string): Promise<string[]> {
  const assets = await vendorReleaseAssetPaths(sourceDirectory);
  for (const entry of ["LICENSE", "README.md", "README.zh.md"]) {
    if (await lstatOrNull(path.join(sourceDirectory, entry))) assets.push(entry);
  }
  return assets;
}

/** Vendored packages already installed as runtime dependencies; their `.tgz` source archives are not runtime assets. */
const BUNDLED_VENDOR_PACKAGES = new Set([
  "prologue-sdk",
  "intelligence-client",
  "search-evidence-layer",
]);

/** SDK and vendored packages are bundled as runtime dependencies; their source archives are not runtime assets. */
export async function vendorReleaseAssetPaths(sourceDirectory: string): Promise<string[]> {
  if (!(await lstatOrNull(path.join(sourceDirectory, "vendor")))) return [];
  const assets: string[] = [];
  const visitBundledVendor = async (relative: string): Promise<void> => {
    for (const entry of await readdir(path.join(sourceDirectory, relative), { withFileTypes: true })) {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) await visitBundledVendor(child);
      else if (!entry.name.endsWith(".tgz")) assets.push(child);
    }
  };
  for (const entry of await readdir(path.join(sourceDirectory, "vendor"), { withFileTypes: true })) {
    const relative = path.join("vendor", entry.name);
    if (BUNDLED_VENDOR_PACKAGES.has(entry.name) && entry.isDirectory()) await visitBundledVendor(relative);
    else assets.push(relative);
  }
  return assets.sort();
}
