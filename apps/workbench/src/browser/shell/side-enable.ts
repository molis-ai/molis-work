export function bindEnable(space: string, id: string) {
  const button = document.querySelector<HTMLButtonElement>("[data-side-enable-confirm]")!,
    problem = document.querySelector<HTMLButtonElement>("[data-side-enable-error]")!;
  button.addEventListener("click", async () => {
    button.disabled = true;
    problem.hidden = true;
    try {
      const { projects } = await molisWorkRequest<{ projects: { project_id: string; revision: string }[] }>(
        "/api/settings/project-plugins",
      );
      const revision = projects.find((project) => project.project_id === space)?.revision;
      await molisWorkRequest("/api/settings/projects/" + encodeURIComponent(space) + "/plugins", {
        method: "POST",
        body: { plugin_id: id, expected_revision: revision },
        fallback: globalThis.t.text("workbench.plugin-membership.could-not-add-plugin"),
      });
      location.replace(location.pathname + location.search);
    } catch (error) {
      problem.textContent = molisWorkRequest.text(error, globalThis.t.text("workbench.plugin-membership.could-not-add-plugin"));
      problem.hidden = false;
      button.disabled = false;
    }
  });
  addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented) parent.postMessage({ type: "molis:side-close" }, location.origin);
  });
}
