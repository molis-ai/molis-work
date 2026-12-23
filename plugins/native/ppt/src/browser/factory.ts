import { installCommands, installEvents } from "./commands.js";
import { installEditor, installList } from "./editor.js";
import { installOutline } from "./outline.js";
import { createPage, installStatus, type PptHost } from "./page.js";
import { installPresent, installSlides } from "./slides.js";
import { installVisuals } from "./visuals.js";
import { mountPptWorkbench } from "./workbench.js";

/** PPT's page: slides, theme colors, preview, presenting, PowerPoint/PDF export. The decks themselves belong to the local host. */
export default function mountPpt(host: PptHost): void {
  const { root: bench } = host;
  mountPptWorkbench(bench);
  const page = createPage(host, bench);
  installStatus(page);
  installSlides(page);
  installVisuals(page);
  installList(page);
  installEditor(page);
  installOutline(page);
  installPresent(page);
  installCommands(page);
  installEvents(page);
  void page.loadList().catch(page.listFailed);
}
