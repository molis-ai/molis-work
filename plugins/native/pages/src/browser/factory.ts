import * as Editor from "../editor-browser.js";
import { pagesClient } from "./client.js";
import type { PagesHost } from "./dom.js";

export default function mountPages(host: PagesHost) {
  return pagesClient(host, Editor);
}
