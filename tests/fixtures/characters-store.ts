import { createCharactersStore } from "@molis-ai/molis-work-module-characters";
import { openOwnPromptTexts, PROMPT_HOME_TABLES } from "@molis-ai/molis-work-service-prompts";
import { registerHomeTables } from "@molis-ai/molis-work-storage";

/** The Characters store as the Host makes it, for a test that opens it without the Host's assembly. */
const store = createCharactersStore(openOwnPromptTexts);
registerHomeTables(PROMPT_HOME_TABLES);
export const CHARACTERS_HOME_TABLES = store.tables, openCharacters = store.open, openCharacterRuns = store.openRuns, createCharactersReplicationBinding = store.replication;
