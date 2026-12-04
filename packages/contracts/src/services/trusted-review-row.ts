/** The sandbox writer compares this declared owner row with the frozen review target at BEGIN IMMEDIATE. */
export interface TrustedReviewRow {
  readonly table: string;
  readonly id_column: string;
  readonly version_column: string;
}
