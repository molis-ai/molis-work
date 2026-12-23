// 把样稿合成一个能直接打开的网页：node docs/design/conversation-reading/build.mjs [输出文件]
// 样式取自产品自己的样式表（工作台和 Coding），不另抄一份，所以先 pnpm build。
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as ds from "../../../packages/design-system/dist/index.js";
import { renderMolisWorkWorkbenchStylesheet } from "../../../apps/workbench/dist/page-assets.js";
import { CODING_STYLES } from "../../../plugins/native/coding/dist/styles.js";
const here = dirname(fileURLToPath(import.meta.url)), out = resolve(process.argv[2] ?? join(here, "conversation.html")), read = name => readFileSync(join(here, name), "utf8");
const chevron = ink => `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' fill='none' stroke='%23${ink}' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m4 6 4 4 4-4'/%3E%3C/svg%3E`;
const base = renderMolisWorkWorkbenchStylesheet().replace(/@font-face\s*\{[^}]*\}/g, "").replaceAll("/assets/mw-chevron.svg", chevron("6d6d76")).replaceAll("/assets/mw-chevron-dark.svg", chevron("969ba8")).replaceAll("/assets/mw-chevron-mask.svg", chevron("000"));
const bundle = await build({ entryPoints: [join(here, "page.js")], bundle: true, format: "iife", minify: true, write: false, charset: "utf8" });
const script = code => `<script>${code.replaceAll("</script", "<\\/script")}</script>`, fill = (text, parts) => Object.entries(parts).reduce((t, [k, v]) => t.replace(`<!--${k}-->`, () => v), text);
const page = fill(read("page.html"), { css: `<style>${base}\n${ds.DIFF_VIEW_STYLES}\n${CODING_STYLES}\n${read("page.css")}</style>`, sprite: ds.renderIconSprite(), js: script(ds.STATE_RING_CLIENT_SCRIPT) + script(bundle.outputFiles[0].text) });
writeFileSync(out, fill(read("frame.html"), { doc: JSON.stringify(page).replaceAll("<", "\\u003c") }));
console.log(out, Math.round(readFileSync(out).length / 1024) + " KB");
