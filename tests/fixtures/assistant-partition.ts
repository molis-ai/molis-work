import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";

export const personalPartition = { project_id: PERSONAL_SPACE_PROJECT_ID, storage_key: ":memory:" };
export const personalSpace = async () => personalPartition;
