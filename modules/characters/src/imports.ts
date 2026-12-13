import type { CharacterContent, CharacterImportCandidate, CharacterImportRuntimeId, CharacterImportSnapshot } from "@molis-ai/molis-work-contracts/modules/characters";
import type { CharacterImportFileInput, CharacterLaunchInput } from "./action-schema.js";
import type { CharacterNativeRun } from "./runs.js";
import type { PluginFolderBusyNotice } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";

/** How the page reaches a run's terminal: its panel, attached only, so reopening never starts the task again. */
export interface CharacterTerminalAttach { panelId: string; attachOnly: true }
export interface CharacterLaunchControl { beforeStart(): Promise<void>; assert_current(): void }
export interface CharactersImportPorts {
  previewFile(input: CharacterImportFileInput): unknown;
  discover(input: { runtime_id?: CharacterImportRuntimeId; config_root?: string; project_root?: string }): CharacterImportCandidate[];
  source(candidateId: string): CharacterImportSnapshot;
  execution(content: CharacterContent): Promise<{ executable: string | null; workspaces: Array<{ workspace_id: string; canonical_path: string }>; notice: string }>;
  launch(content: CharacterContent, input: Omit<CharacterLaunchInput, "character_id">, control?: CharacterLaunchControl): Promise<{ run: CharacterNativeRun; spawn: CharacterTerminalAttach; folder_busy?: PluginFolderBusyNotice }>;
  runs(characterId: string): Promise<CharacterNativeRun[]>;
}
