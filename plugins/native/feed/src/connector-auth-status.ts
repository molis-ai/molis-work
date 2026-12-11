import type { ConnectorSourceCatalogEntry } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
/** Whether the Home has a connected account for a service the Feed page sends people to Connectors for. Never a token. */
export interface ConnectorAuthStatus {
  github: { bound: boolean };
  gmail: { bound: boolean };
  /** Every other service an account source can be added for and the Home can pull (BL-917), by the name the person reads. */
  others?: readonly ConnectorAccountService[];
}

export interface ConnectorAccountService extends Pick<ConnectorSourceCatalogEntry, "service_id" | "integration_id" | "plugin_id" | "label_ref"> { readonly bound?: boolean }
