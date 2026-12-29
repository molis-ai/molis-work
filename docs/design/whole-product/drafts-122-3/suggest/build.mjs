import { readFileSync, writeFileSync } from "node:fs";
const D = new URL(".", import.meta.url).pathname, read = f => readFileSync(D + f, "utf8");
for (const [from, to] of [["base.html", "app.html"], ["base-chat.html", "chat.html"]])
  writeFileSync(D + to, read(from).replace("</head>", () => `<style>${read("suggest.css")}</style></head>`).replace("</body>", () => `<script>${read("suggest.js")}</script></body>`));
