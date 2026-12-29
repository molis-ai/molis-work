import { readFileSync, writeFileSync } from "node:fs";
const D = new URL(".", import.meta.url).pathname, base = readFileSync(D + "base.html", "utf8");
writeFileSync(D + "app.html", base.replace("</head>", () => `<style>${readFileSync(D + "links.css", "utf8")}</style></head>`).replace("</body>", () => `<script>${readFileSync(D + "links.js", "utf8")}</script></body>`));
