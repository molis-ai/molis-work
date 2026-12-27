import type { TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID, PAGES_SUBJECT_KIND, pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { openTestHome } from "./test-home.js";

/** Pages in the personal space and two projects, each as the person uses it. */
export async function pagesSpaces(t: TestContext) {
  const { home, host, createProject } = await openTestHome(t);
  const [one, two] = [await createProject("One", [PAGES_PLUGIN_ID]), await createProject("Two", [PAGES_PLUGIN_ID])];
  const space = await host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home }, async catalog => {
    const personal = await catalog.ensurePersonalSpace();
    catalog.addProjectPlugin({ project_id: personal.project_id, plugin_id: PAGES_PLUGIN_ID, actor_id: LOCAL_PERSON_ACTOR_ID });
    return personal;
  });
  const personalRef = molisWorkHostProjectReference({ databasePath: space.database_path, projectId: space.project_id });
  const person = await host.localPersonContext(one.reference);
  const as = (ref: typeof personalRef, more: Partial<ActionCallContext> = {}) => bindActionClient(host.actionClient(ref), () => ({ ...person, project_id: ref.project_id,
    permissions: [...new Set([...person.permissions, ...PAGES_ACTION_PERMISSIONS])], ...more }));
  const placement = bindActionClient(host.homeActionClient(), () => ({ ...person, project_id: null,
    permissions: [...new Set([...person.permissions, PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, ...PAGES_ACTION_PERMISSIONS])] }));
  const publish = (id: string, to = [one.reference.project_id]) => placement.invoke(publishingActions.publish, { subject: { kind: PAGES_SUBJECT_KIND, id }, to_partition_ids: to });
  return { home, as, placement, publish, personalRef, one: one.reference, two: two.reference, personal: as(personalRef), a: as(one.reference), b: as(two.reference) };
}

/** The templates a space offers besides the built-in ones. */
export const offeredTemplates = async (client: Awaited<ReturnType<typeof pagesSpaces>>["a"]) =>
  (await client.invoke(pagesActions.templates, {})).items.filter(item => item.source !== "builtin");
