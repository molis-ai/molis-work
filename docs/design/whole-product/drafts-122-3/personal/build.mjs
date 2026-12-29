import { readFileSync, writeFileSync } from "node:fs";
const D = new URL(".", import.meta.url).pathname, read = f => readFileSync(D + f, "utf8");
writeFileSync(D + "app.html", read("base.html").replace("</head>", () => `<style>${read("links.css")}${read("personal.css")}</style></head>`).replace("</body>", () => `<script>${read("personal.js")}</script></body>`));
