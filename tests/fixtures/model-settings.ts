import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import { MODEL_SETTINGS_HOME_TABLES } from "../../apps/local-host/dist/model-settings.js";

/** The person's own model setting as this Home already has it, without going through their settings page. */
export function keepModelSetting(home: string, key: string, value: unknown): void {
  withHomeDatabase<void>(home, MODEL_SETTINGS_HOME_TABLES, ({ writer }) => {
    writer.prepare(`INSERT INTO model_settings (actor_id, key, revision, chosen, value) VALUES (?, ?, 1, 1, ?)
      ON CONFLICT (actor_id, key) DO UPDATE SET revision=model_settings.revision+1, chosen=1, value=excluded.value`).run(LOCAL_PERSON_ACTOR_ID, key, JSON.stringify(value));
  });
}
