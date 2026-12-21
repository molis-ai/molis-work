interface Grant {
  kind: string;
  project_id: string | null;
  every_space?: boolean;
  owner: string;
  status: string;
  source?: { kind: string } | null;
}

export const isUninstalled = (entry: Pick<Grant, "owner" | "status">) =>
  entry.owner === "uninstalled-plugin" || entry.status === "uninstalled";

export const scopeKindOf = (entry: Grant) => {
  if (entry.kind === "directory-grant") return entry.project_id ? "space" : entry.every_space ? "home" : "device";
  if (entry.project_id) return "space";
  if (
    entry.owner === "desktop-app" ||
    entry.owner === "computer" ||
    entry.owner === "browser" ||
    entry.owner === "local-directory" ||
    entry.owner === "unsandboxed-commands"
  )
    return "device";
  return "home";
};

const isBlockedEntry = (entry: Grant) =>
  entry.status === "denied" ||
  entry.status === "blocked" ||
  ((entry.owner === "desktop-app" || entry.owner === "browser") && entry.status === "restricted");

export const originKindOf = (entry: Grant) => {
  if (isBlockedEntry(entry)) return "deny";
  if (entry.kind === "directory-grant") return "hand";
  if (entry.owner === "plugin" || entry.owner === "uninstalled-plugin") return "install";
  if (
    entry.source?.kind === "approval" ||
    entry.owner === "work-delegation" ||
    entry.owner === "agent-review" ||
    entry.owner === "desktop-app" ||
    entry.owner === "command" ||
    entry.owner === "browser"
  )
    return "approve";
  return "hand";
};

export const groupKindOf = (entry: Grant) => {
  if (isBlockedEntry(entry)) return "deny";
  if (entry.kind === "directory-grant" || entry.owner === "local-directory" || entry.owner === "workspace")
    return "folders";
  if (entry.owner === "plugin" || entry.owner === "uninstalled-plugin") return "plugins";
  if (
    entry.owner === "work-delegation" ||
    entry.owner === "assistant-policy" ||
    entry.owner === "command" ||
    entry.owner === "unsandboxed-commands" ||
    entry.owner === "assistant" ||
    entry.owner === "agent"
  )
    return "ai";
  if (entry.owner === "cross-space" || entry.owner === "reference" || entry.owner === "automation") return "time";
  return "ext";
};

export const groupIconOf = (group: ReturnType<typeof groupKindOf>) =>
  ({ folders: "folder", ai: "zap", plugins: "package", ext: "link", time: "clock", deny: "blocked" })[group] || "lock";
