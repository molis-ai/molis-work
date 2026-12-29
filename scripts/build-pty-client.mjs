import { readFile } from "node:fs/promises";
import { TERMINAL_SURFACE_STYLES } from "@molis-ai/molis-work-design-system";
import { mkdirSync, writeFileSync } from "node:fs";
import { build, transform } from "esbuild";
import { poolClientLiterals } from "./client-literals.mjs";

// Pool repeated strings and property names as in the Workbench clients, retaining xterm's attribution.
const minify = { target: "es2022", charset: "utf8", minify: true, legalComments: "inline" };
const { outputFiles: [script] } = await build({
  ...minify, entryPoints: ["apps/workbench/src/terminal-client.ts"], platform: "browser",
  // The renderer and fit addon share this bundle. No Terminal instance crosses its public view/connection interface.
  // Shorten private fields together, preserving public names, event payloads and double-underscore platform keys.
  mangleProps: /^_[a-zA-Z]/,
  // The renderer already installs xterm's CSS once in its document. Include the
  // skin's fixed-mode colors there instead of loading them in every plugin frame.
  plugins: [{ name: "terminal-surface", setup(builder) {
    builder.onLoad({ filter: /[\\/]xterm\.css$/ }, async ({ path }) => ({
      contents: await readFile(path, "utf8") + "\n" + TERMINAL_SURFACE_STYLES, loader: "text",
    }));
  } }],
  bundle: true, format: "iife", loader: { ".css": "text" }, write: false,
});
const { code } = await transform(poolClientLiterals(script.text, { byBytes: true, members: true }), minify);
mkdirSync("dist/web", { recursive: true });
writeFileSync("dist/web/pty-client.js", code);
