import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SettingsPageContext, TextRef, UiSettingsOverview } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ManifestSettingsViewDescriptor, WebSettingsProject } from "@molis-ai/molis-work-app-workbench";
import { pluginTextOwner, resolveManifestText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { manifestWordResolver } from "./ui-text-provider.js";
import { readText } from "@molis-ai/molis-work-host-base";

type Project = Pick<WebSettingsProject, "project_id" | "display_name">;

/** Public display fields only. A disabled page has no project, account list or page grant. */
export function pluginSettingsContext(manifest: PluginManifest, view: ManifestSettingsViewDescriptor,
  words: Parameters<typeof manifestWordResolver>[0], projects: readonly Project[],
  current: Project | null, runtimes: SettingsPageContext["runtimes"]): SettingsPageContext {
  const context: SettingsPageContext = {
    projects: projects.map(({ project_id, display_name }) => ({ project_id, name: display_name })),
    project: current ? { project_id: current.project_id, name: current.display_name, href: "/projects/" + encodeURIComponent(current.project_id) + "/" } : null,
    runtimes,
  };
  const definition = manifest.ui.views?.find(item => item.slot === "settings" && item.view_id === view.view_id)?.settings_overview;
  if (!definition) return context;
  const owner = pluginTextOwner(manifest), resolve = manifestWordResolver(words);
  const text = (ref: TextRef) => resolveManifestText(owner, "", ref, resolve);
  const sections: UiSettingsOverview["sections"][number][] = definition.sections.map(section => ({
    title: text(section.title),
    ...(section.label ? { label: text(section.label) } : {}),
    ...(section.note ? { note: text(section.note) } : {}),
    rows: section.rows.map(row => ({ name: text(row.name), hint: text(row.hint) })),
  }));
  if (view.settings_runtimes) sections.push({
    title: readText("workbench.plugin-settings.runtimes"),
    ...(runtimes.length ? {} : { note: readText("workbench.plugin-settings.no-runtimes") }),
    rows: runtimes.map(({ display_name, capabilities }) => {
      const execution = capabilities["text-edit"] === "unsupported" ? readText("workbench.plugin-settings.runtime.read-only")
        : capabilities.command === "unsupported" ? readText("workbench.plugin-settings.runtime.write")
        : readText("workbench.plugin-settings.runtime.write-command");
      const skills = capabilities.skills === "partial" ? readText("workbench.plugin-settings.runtime.methods-partial")
        : capabilities.skills === "supported" ? readText("workbench.plugin-settings.runtime.methods-supported")
        : readText("workbench.plugin-settings.runtime.methods-none");
      return { name: display_name, hint: execution + " " + skills };
    }),
  });
  return { ...context, overview: {
    section_id: view.section_id, title: view.label, description: text(definition.description), sections,
    ...(definition.projects ? { projects: { title: text(definition.projects.title), hint: text(definition.projects.hint) } } : {}),
  } };
}
