interface Membership {
  project_id: string;
  revision: string;
  plugins: string[];
}

/** The plugins a space has on now, and the revision a change to them is made against. */
export async function spacePlugins(space: string, signal?: AbortSignal): Promise<Membership | undefined> {
  const { projects } = await molisWorkRequest<{ projects: Membership[] }>("/api/settings/project-plugins", { signal });
  return projects.find((project) => project.project_id === space);
}

/**
 * Turns a plugin on in a space named by the page: the market's own request, made against what that space has now, so a change made
 * elsewhere meanwhile is refused instead of overwritten. The person's catalog decides.
 */
export async function enablePlugin(space: string, id: string): Promise<void> {
  await molisWorkRequest("/api/settings/projects/" + encodeURIComponent(space) + "/plugins", {
    method: "POST",
    body: { plugin_id: id, expected_revision: (await spacePlugins(space))?.revision },
    fallback: globalThis.t.text("workbench.plugin-membership.could-not-add-plugin"),
  });
}
