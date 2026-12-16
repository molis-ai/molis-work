import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginOwnerFilesDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ownerFilePaths } from "./plugin-owner-files-paths.js";

/** The trusted shell receives paths only after checking the current owner's declaration, grants and filesystem. */
export function pluginPageFiles(base: string, declaration: PluginOwnerFilesDeclaration, authorize: (permission: string) => void) {
  const files = ownerFilePaths(base, declaration);
  return (paths: readonly string[]): readonly string[] => {
    authorize("storage:private"); authorize(declaration.read_permission);
    if (!Array.isArray(paths) || !paths.length) throw new ActionError("actions.input_invalid", "No files selected for copy or drag", { text_key: "workbench.plugin-page.error.choose-files" });
    return paths.map(relative => {
      const file = files.inspect(relative, "file");
      if (!file.stat) throw new ActionError("actions.input_invalid", "Selected file no longer exists", { text_key: "workbench.native-files.file-no-longer-exists" });
      return file.path;
    });
  };
}
