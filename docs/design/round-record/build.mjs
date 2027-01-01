// 把样稿合成一个能直接打开的网页：node docs/design/round-record/build.mjs [输出文件]
// 样式、行和过程都由产品自己的代码画，所以先 pnpm build。
import { build } from "esbuild";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as ds from "../../../packages/design-system/dist/index.js";
import { renderMolisWorkWorkbenchStylesheet } from "../../../apps/workbench/dist/page-assets.js";
import { CODING_STYLES } from "../../../plugins/native/coding/dist/styles.js";
const here = dirname(fileURLToPath(import.meta.url)), root = join(here, "../../.."), out = resolve(process.argv[2] ?? join(here, "round-record.html"));
const read = name => readFileSync(join(here, name), "utf8"), made = join(root, "tests/fixtures", `.round-record-${process.pid}.mjs`);
// 在夹具旁边跑，样例用的夹具才找得到产品的词典。
await build({ entryPoints: [join(here, "scenes.ts")], bundle: true, platform: "node", format: "esm", outfile: made, packages: "external", charset: "utf8", logLevel: "error" });
let scenes;
try { scenes = (await import(pathToFileURL(made).href)).scenes(); } finally { rmSync(made, { force: true }); }
const css = renderMolisWorkWorkbenchStylesheet().replace(/@font-face\s*\{[^}]*\}/g, "");
const chevron = ink => `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' fill='none' stroke='%23${ink}' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m4 6 4 4 4-4'/%3E%3C/svg%3E`;
const base = css.replaceAll("/assets/mw-chevron.svg", chevron("6d6d76")).replaceAll("/assets/mw-chevron-dark.svg", chevron("969ba8"));
const fill = { css: `<style>${base}\n${ds.DIFF_VIEW_STYLES}\n${CODING_STYLES}\n${read("page.css")}</style>`, sprite: ds.renderIconSprite(), scenes: `<script>const SCENES=${JSON.stringify(scenes).replaceAll("<", "\\u003c")}</script>`, js: `<script>${ds.STATE_RING_CLIENT_SCRIPT}</script><script>${read("page.js")}</script>` };
writeFileSync(out, Object.entries(fill).reduce((page, [key, value]) => page.replace(`<!--${key}-->`, () => value), read("page.html")));
console.log(out, Math.round(readFileSync(out).length / 1024) + " KB");
