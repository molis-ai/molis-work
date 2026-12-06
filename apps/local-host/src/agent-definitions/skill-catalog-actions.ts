import { bindActionHandler, type ActionHandlerBinding, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineKitReportAction } from "@molis-ai/molis-work-contracts/platform/kit-report";
import { SKILLS_PROVIDER_ID, SKILLS_READ_PERMISSION, skillAuthoringActions, skillCatalogActions, skillWorkshopActions } from "@molis-ai/molis-work-contracts/services/skills";
import { SkillCatalog, type SkillCatalogPorts } from "./skill-catalog.js";
import type { SkillWorkshop } from "./skill-workshop.js";

/** The catalog's Skills as AI kit entries (specs/capability-pack/contract-design.md §4.8): only this provider reports Skills. */
const skillsKitReport = defineKitReportAction("skills.kit.report", 1, "技能的能力包条目", [SKILLS_READ_PERMISSION], { title_text: { key: "workbench.kit-report.skills.title" } });

export function skillCatalogProvider(ports: SkillCatalogPorts, workshop?: SkillWorkshop): ActionProviderRegistration {
  const catalog = new SkillCatalog(workshop ? { ...ports, decorate: (caller, skills, entries) => workshop.decorate(caller, skills, entries) } : ports);
  return { provider: { provider_id: SKILLS_PROVIDER_ID, title: "技能", title_text: { owner: "workbench", key: "workbench.provider.skills" }, kind: "system" },
    definitions: [...Object.values(skillCatalogActions), skillAuthoringActions.read, skillsKitReport, ...workshop ? Object.values(skillWorkshopActions) : []], handlers: [
    // The person's own read for the settings form (batch 41); saving and removing are the install provider's.
    bindActionHandler(skillAuthoringActions.read, (input, caller) => catalog.readSource(caller, input.ref)),
    bindActionHandler(skillsKitReport, (_input, caller) => catalog.kitReport(caller)),
    bindActionHandler(skillCatalogActions.list, (input, caller) => catalog.list(caller, input)),
    bindActionHandler(skillCatalogActions.readBodies, (input, caller) => catalog.readBodies(caller, input.refs)),
    bindActionHandler(skillCatalogActions.readResource, (input, caller) => catalog.readResource(caller, input.ref, input.path)),
    bindActionHandler(skillCatalogActions.setState, (input, caller) => catalog.setState(caller, input)),
    ...workshop ? workshopHandlers(workshop) : [],
  ] };
}

function workshopHandlers(workshop: SkillWorkshop): ActionHandlerBinding[] {
  return [
    bindActionHandler(skillWorkshopActions.listCases, (input, caller) => workshop.listCases(caller, input)),
    bindActionHandler(skillWorkshopActions.putCase, (input, caller) => workshop.putCase(caller, input)),
    bindActionHandler(skillWorkshopActions.removeCase, (input, caller) => workshop.removeCase(caller, input)),
    { ...bindActionHandler(skillWorkshopActions.revise, (input, caller) => workshop.revise(caller, input)), availability: () => workshop.modelAvailability("改技能") },
    // A try is the Host's own trial: its action.call is kept apart from real work even though the kernel's exit runs after the
    // handler's `withObservationSource("trial")` scope closes. Only a `system` provider's binding is honored.
    { ...bindActionHandler(skillWorkshopActions.runTrial, (input, caller) => workshop.runTrial(caller, input)), observation_source: "trial" as const,
      availability: () => workshop.modelAvailability("试用技能") },
    bindActionHandler(skillWorkshopActions.readSource, (input, caller) => workshop.readSource(caller, input)),
    bindActionHandler(skillWorkshopActions.dismissSource, (input, caller) => workshop.dismissSource(caller, input.scope, input.skill_id, input.source_version)),
  ];
}
