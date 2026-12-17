import type { CodingHost } from "./host.js";
import { mountBoard } from "./board.js";
import { mountRecords } from "./records.js";
import { mountComposerParts } from "./mount-composer.js";
import { createPage, mountFoundations } from "./mount-core.js";
import { mountControlEvents, mountSessionEvents } from "./mount-events.js";
import { mountForms } from "./mount-forms.js";
import { mountComposer, mountRefresh } from "./mount-submit.js";
import { mountWork } from "./mount-work.js";
import { mountFilesFace } from "./files-face.js";

/**
 * Mounts Coding's page on the root the workbench made: the markup is found, the page's memory made, then its parts built in the
 * order they lean on each other (the draft first, as the others save through it) and its events, forms and reading started last.
 */
export function mountCoding(host: CodingHost): void {
  const page = createPage(host);
  if (!page) return;
  mountFoundations(page);
  page.refs.filesFace = mountFilesFace(page);
  mountComposerParts(page);
  mountBoard(page);
  mountRecords(page);
  mountWork(page);
  mountSessionEvents(page);
  mountControlEvents(page);
  mountForms(page);
  mountComposer(page);
  mountRefresh(page);
}
