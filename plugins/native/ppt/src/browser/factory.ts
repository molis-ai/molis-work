import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { installCommands } from "./commands.js";
import { installEditor } from "./editor.js";
import { installEvents } from "./events.js";
import { installList } from "./list.js";
import { installOutline } from "./outline.js";
import { createPage } from "./page.js";
import { installPresent } from "./present.js";
import { installSlides } from "./slides.js";
import { installStatus } from "./status.js";
import { mountPptWorkbench } from "./workbench.js";
import type { PptHost } from "./types.js";

/** PPT's page: slides, theme colors, preview, presenting, PowerPoint/PDF export. The decks themselves belong to the local host. */
export default function mountPpt(host: PptHost): void {
  const { root: bench } = host;
  mountPptWorkbench(bench);
  const page = createPage(host, bench);
  installStatus(page);
  installSlides(page);
  installList(page);
  installEditor(page);
  installOutline(page);
  installPresent(page);
  installCommands(page);
  installEvents(page);
  void page.loadList().catch((error: unknown) => { page.showNote(messageOf(error), true); page.listFailed(error); });
}
