import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { definePublishedKind } from "@molis-ai/molis-work-plugin-sdk";
import { RISK_READ } from "./actions.js";
import { RISK_KIND } from "./identity.js";
import type { RiskRecord } from "./model.js";

type Snapshot = Pick<RiskRecord, "title" | "statement" | "impact" | "likelihood" | "treatment" | "owner_name" | "status">
  & { notes: string[]; links: ActionSubject[] };

export const riskPublication = definePublishedKind<Snapshot>({
  kind: RISK_KIND, artifact_type_id: "risk.record", title: "风险", title_text: { key: "risk.record.artifact" },
  read: RISK_READ, write: ["risk:write"],
});
