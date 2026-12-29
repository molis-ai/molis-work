import { assistantCitedMaterials } from "@molis-ai/molis-work-app-workbench";
import { agentContinuationStarts } from "../agent-continuation-starts.js";
import { replyLanguage } from "../product-home.js";
import { AssistantService, type AssistantServicePorts, type AssistantHostParts, type AssistantStore } from "@molis-ai/molis-work-service-assistant";

const HOST_PARTS: AssistantHostParts = {
  replyLanguage,
  serveStarts: (host, owner, start) => agentContinuationStarts(host).serve(owner, start),
  citedMaterials: assistantCitedMaterials,
};

/** The Assistant as this Host runs it. */
export class HostAssistantService extends AssistantService {
  constructor(store: AssistantStore, ports: AssistantServicePorts, actorId: string, now?: () => Date) { super(store, ports, actorId, HOST_PARTS, now); }
}
