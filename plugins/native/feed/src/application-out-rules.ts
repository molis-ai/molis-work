import type { FeedOutRulePatch } from "./out-rules.js";
import { feedErrors } from "./contract/feed.js";
import type { FeedOutRuleRecord } from "./projection.js";
import type { FeedApplicationPorts } from "./application-ports.js";
import type { FeedOutRuleWrite } from "./action-schema.js";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";

/** The capture rules a person keeps for this project's Feed; a host without the rule store lists none and refuses writes. */
export class FeedOutRules {
  constructor(private readonly ports: Pick<FeedApplicationPorts, "outRules">) {}

  get(projectId: string, ruleId: string): FeedOutRuleRecord {
    return this.store().get(projectId, ruleId);
  }

  list(projectId: string): FeedOutRuleRecord[] {
    return this.ports.outRules?.list(projectId) ?? [];
  }

  page(projectId: string, request: PageRequest) {
    return this.ports.outRules?.page(projectId, request) ?? { items: [], next_cursor: null };
  }

  forSource(projectId: string, sourceId: string) {
    return this.ports.outRules?.forSource(projectId, sourceId) ?? [];
  }

  prepareCreate(projectId: string, input: FeedOutRuleWrite): FeedOutRuleRecord {
    return this.store().prepareCreate(projectId, input);
  }

  saveCreate(rule: FeedOutRuleRecord): FeedOutRuleRecord {
    return this.store().saveCreate(rule);
  }

  create(projectId: string, input: FeedOutRuleWrite, copyId?: string): FeedOutRuleRecord {
    return this.saveCreate(this.store().prepareCreate(projectId, input, copyId));
  }

  prepareUpdate(projectId: string, ruleId: string, patch: FeedOutRulePatch): FeedOutRuleRecord {
    return this.store().prepareUpdate(projectId, ruleId, patch);
  }

  saveUpdate(rule: FeedOutRuleRecord, expectedRevision?: string): FeedOutRuleRecord {
    return this.store().saveUpdate(rule, expectedRevision);
  }

  update(projectId: string, ruleId: string, patch: FeedOutRulePatch): FeedOutRuleRecord {
    return this.saveUpdate(this.prepareUpdate(projectId, ruleId, patch));
  }

  delete(projectId: string, ruleId: string): FeedOutRuleRecord {
    return this.store().delete(projectId, ruleId);
  }

  private store() {
    if (!this.ports.outRules) {
      throw feedErrors.out_rule_not_found("Capture rule store is not initialized", { key: "common.error.not-found" });
    }
    return this.ports.outRules;
  }
}
