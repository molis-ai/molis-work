import { createCharactersStore } from "@molis-ai/molis-work-module-characters";
import { openOwnPromptTexts } from "@molis-ai/molis-work-service-prompts";

/** The Home's Characters, with the prompt register's tables keeping what the roles are told. */
export const charactersStore = createCharactersStore(openOwnPromptTexts);
