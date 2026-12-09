/** The maturity of a contract subpath: how complete its public types and implementation are. */
export type ContractMaturity = "contract-only" | "partial" | "implemented";

export interface ContractDescriptor {
  readonly contractId: string;
  readonly kind: "module" | "service" | "platform";
  readonly schemaVersion: number;
  readonly maturity: ContractMaturity;
  readonly ssot: string;
}
