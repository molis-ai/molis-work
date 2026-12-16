import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { installCommands } from "./commands.js";
import { installEditor } from "./editor.js";
import { installEvents } from "./events.js";
import { installFileImport } from "./file-import.js";
import { installList } from "./list.js";
import { createPage } from "./page.js";
import { installStatus } from "./status.js";
import { installTable } from "./table.js";
import { mountDatasetWorkbench } from "./workbench.js";
import type { DatasetHost } from "./types.js";

/** Dataset's page: tables, their columns and rows, CSV, versions. The tables themselves belong to the local host. */
export default function mountDataset(host: DatasetHost): void {
  const { root: bench } = host;
  const scope = host.mountPluginClient(bench);
  if (!scope) return;
  mountDatasetWorkbench(bench);
  const page = createPage(host, scope, bench);
  installStatus(page);
  installTable(page);
  installList(page);
  installEditor(page);
  installCommands(page);
  installFileImport(page);
  installEvents(page);
  void page.loadList().catch((error: unknown) => { page.showNote(messageOf(error), true); page.listFailed(error); });
}
