import path from "node:path";
import { pathToFileURL } from "node:url";
import { transform } from "esbuild";

const exportName = process.argv[2];
if (!exportName) {
  throw new Error("Usage: node minify-styles.mjs <EXPORT_NAME> [styles-module-path]");
}
const stylesPath = path.resolve(process.cwd(), process.argv[3] ?? "dist/styles.js");
const stylesModule = await import(pathToFileURL(stylesPath).href);
const source = stylesModule[exportName];
if (typeof source !== "string") {
  throw new Error(`Expected string export ${exportName} in ${stylesPath}`);
}

// Prints the style sheet, minified, as the JSON string the client bundle is built with (`--define:<NAME>_CSS=…` in the
// package's build script). esbuild is the workspace's existing browser build tool; no runtime dependency is added.
const css = await transform(source, { loader: "css", minify: true, target: "es2022" });
process.stdout.write(JSON.stringify(css.code.trim()));
