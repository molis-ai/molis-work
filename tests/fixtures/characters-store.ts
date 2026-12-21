import { createCharactersOwner } from "@molis-ai/molis-work-module-characters";
import { openOwnPromptTexts, PROMPT_HOME_TABLES } from "@molis-ai/molis-work-service-prompts";
import { registerHomeTables } from "@molis-ai/molis-work-storage";

/** The Characters store as the Host makes it, for a test that opens it without the Host's assembly. */
const owner = createCharactersOwner(openOwnPromptTexts);
registerHomeTables(PROMPT_HOME_TABLES);
export const CHARACTERS_HOME_TABLES = owner.tables, openCharacters = owner.open, openCharacterRuns = owner.openRuns, createCharactersReplicationBinding = owner.replication;
