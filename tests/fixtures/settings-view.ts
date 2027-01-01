const project = { project_id: "project-1", display_name: "工作台" };
export const projectView = { project, projects: [project], route_prefix: "/projects/project-1", demo: false };
export const guidance = { entries: [], inactive_entries: [], proposals: [], revisions: [] };

const webService = {
  provider: "macos-launchagent" as const,
  state: "absent" as const,
  supported: true,
  owned: false,
  running: false,
  label: "Web",
  plist_path: "",
  command: [] as string[],
  stdout_log: "",
  stderr_log: "",
  message: "",
};

const diagnostics = {
  home_directory: "/tmp",
  installation_state: "ready" as const,
  version: "0.2.0",
  release_directory: "/tmp",
  project_count: 1,
  launchers: [],
};

export const settingsView = { runtimes: [], projects: [], web_service: webService, diagnostics };
