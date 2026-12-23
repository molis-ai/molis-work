// 把样稿合成一个能直接打开的网页：node docs/design/git-changes/build.mjs <输出文件> [现在的截图目录]
// 页面的样子取自平台给插件页的样式表，不另抄一份，所以先 pnpm build。
import { build } from "esbuild";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as ds from "../../../packages/design-system/dist/index.js";
import { renderMolisWorkPluginBaseStylesheet } from "../../../apps/workbench/dist/page-assets.js";
import { AGENT_REVIEW_STYLES } from "../../../apps/workbench/dist/agent-review-surface.js";
const here = dirname(fileURLToPath(import.meta.url)), out = resolve(process.argv[2] ?? join(here, "git.html")), shots = process.argv[3];
const read = name => readFileSync(join(here, name), "utf8"), chevron = ink => `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' fill='none' stroke='%23${ink}' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m4 6 4 4 4-4'/%3E%3C/svg%3E`;
const base = renderMolisWorkPluginBaseStylesheet().replaceAll("/assets/mw-chevron.svg", chevron("6d6d76")).replaceAll("/assets/mw-chevron-dark.svg", chevron("969ba8")).replaceAll("/assets/mw-chevron-mask.svg", chevron("000"));
const bundle = await build({ entryPoints: [join(here, "page.js")], bundle: true, format: "iife", minify: true, write: false, charset: "utf8" });
const script = code => `<script>${code.replaceAll("</script", "<\\/script")}</script>`, fill = (text, parts) => Object.entries(parts).reduce((t, [k, v]) => t.replace(`<!--${k}-->`, () => v), text);
const page = fill(read("page.html"), {
  css: `<style>${base}\n${ds.LIST_STAGE_STYLES}\n${ds.SELECT_MENU_STYLES ?? ""}\n${AGENT_REVIEW_STYLES}\n${read("page.css")}</style>`, sprite: ds.renderIconSprite(),
  js: [ds.SELECT_MENU_CLIENT_SCRIPT, ds.ROVING_FOCUS_CLIENT_SCRIPT, ds.STATE_RING_CLIENT_SCRIPT].map(script).join("") + script(bundle.outputFiles[0].text),
});
const before = Object.fromEntries(Object.entries({ diff: "x-git-diff", conflict: "x-git-conflict" }).filter(([, f]) => shots && existsSync(join(shots, f + ".jpg"))).map(([k, f]) => [k, `data:image/jpeg;base64,${readFileSync(join(shots, f + ".jpg")).toString("base64")}`]));
const json = v => JSON.stringify(v).replaceAll("<", "\\u003c");
writeFileSync(out, fill(read("frame.html"), { tokens: `<style>${[...base.matchAll(/(?:^|[\s{}]):root(?:\[data-resolved-theme="dark"\])?\s*\{[^{}]*\}/g)].map(m => m[0].replace(/^[{}]/, "")).join("\n")}</style>`, sprite: ds.renderIconSprite(), doc: json(page), before: json(before) }));
console.log(out, Math.round(readFileSync(out).length / 1024) + " KB");
