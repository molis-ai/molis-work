import { readFile, realpath } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { build, transform } from "esbuild";

// Workers and native modules keep their package layout. The two boards are development-only
// dynamic imports, deliberately absent in a distribution.
const external = [
  "node-pty", "ws", "esbuild", "lucide",
  "@molis-ai/molis-work-app-workbench/board", "@molis-ai/molis-work-design-board",
];

/** Resolve the server's dependency graph in the staged package, once at build time. */
export async function bundleDesktopWeb(stagedRuntime) {
  // esbuild resolves symlinks before onLoad. Use the same root for entry
  // identity and relative URLs, including macOS /var -> /private/var.
  const runtime = await realpath(stagedRuntime);
  const entry = join(runtime, "dist/web/server.js");
  await build({
    // Keep dynamic imports as ESM. In a single file esbuild wraps even the
    // statically shared graph in thousands of per-module initialization calls.
    // All chunks stay beside the entry so relative resource URLs still resolve.
    absWorkingDir: runtime, entryPoints: [entry], outdir: dirname(entry), allowOverwrite: true,
    platform: "node", target: "node24", format: "esm", charset: "utf8", bundle: true, splitting: true,
    external, minifyWhitespace: true,
    // CommonJS dependencies still need Node's require for their built-in modules.
    banner: { js: "import { createRequire as __nodeRequire } from 'node:module'; const require = __nodeRequire(import.meta.url);" },
    plugins: [{
      name: "desktop-resource-urls",
      setup(api) {
        api.onLoad({ filter: /\.m?js$/ }, async ({ path }) => {
          if (path === entry) return;
          const source = await readFile(path, "utf8");
          if (!source.includes("import.meta.url")) return { contents: source, loader: "js" };
          // Resolve resources relative to the original module in both the App and its
          // independently installed copy. Let the parser substitute expressions only.
          const location = JSON.stringify(relative(dirname(entry), path));
          const result = await transform(source, {
            target: "node24", format: "esm", define: { "import.meta.url": "__desktopModuleUrl" },
            banner: `const __desktopModuleUrl = new URL(${location}, import.meta.url).href;`,
          });
          return { contents: result.code, loader: "js" };
        });
      },
    }],
  });
}
