/**
 * Shared table-driven synthetic secret token fixture (C-02 / sweep-09).
 * Constructed dynamically from harmless fragments at runtime so repository secret scans never trip on source literals.
 */
const join = (...parts: string[]) => parts.join("");

const BODY_ALNUM = "q7Zk3Rm9Xa2Vb8Lc4Nd6Pe1Sf5Tg0Uh8Wj2Yk4Zm6Bn";
const BODY_HEX = "0123456789abcdef0123456789abcdef";

export interface SecretTokenSample {
  readonly id: string;
  readonly label: string;
  readonly token: string;
}

export const SECRET_TOKEN_SAMPLES: readonly SecretTokenSample[] = Object.freeze([
  { id: "github-pat", label: "GITHUB_PAT", token: join("github", "_pat_", "11AA", BODY_ALNUM.slice(0, 26)) },
  { id: "github-ghp", label: "GITHUB_TOKEN", token: join("gh", "p_", BODY_ALNUM.slice(0, 24)) },
  { id: "github-ghs", label: "GITHUB_TOKEN", token: join("gh", "s_", BODY_ALNUM.slice(0, 24)) },
  { id: "huggingface", label: "HUGGINGFACE_TOKEN", token: join("hf", "_", BODY_ALNUM.slice(0, 30)) },
  { id: "slack-bot", label: "SLACK_TOKEN", token: join("xox", "b-", "1234567890-abcdef1234567890") },
  { id: "google-oauth", label: "GOOGLE_OAUTH_TOKEN", token: join("ya", "29.", "a0AfH6SM", BODY_ALNUM.slice(0, 24)) },
  { id: "openai-proj", label: "API_TOKEN", token: join("sk", "-proj-", BODY_ALNUM.slice(0, 24)) },
  { id: "anthropic", label: "API_TOKEN", token: join("sk", "-ant-", BODY_ALNUM.slice(0, 24)) },
  { id: "openai-legacy", label: "API_TOKEN", token: join("sk", "-", BODY_ALNUM.slice(0, 28)) },
  { id: "aws-akia", label: "AWS_ACCESS_KEY_ID", token: join("AK", "IA", "QWERTYUIOP123456") },
  { id: "aws-asia", label: "AWS_ACCESS_KEY_ID", token: join("AS", "IA", "QWERTYUIOP123456") },
  { id: "google-api-key", label: "GOOGLE_API_KEY", token: join("AI", "zaSy", BODY_ALNUM.slice(0, 33)) },
  { id: "stripe-secret-live", label: "STRIPE_LIVE_KEY", token: join("sk", "_live_", BODY_ALNUM.slice(0, 28)) },
  { id: "stripe-restricted-live", label: "STRIPE_LIVE_KEY", token: join("rk", "_live_", BODY_ALNUM.slice(0, 28)) },
  { id: "stripe-publishable-live", label: "STRIPE_LIVE_KEY", token: join("pk", "_live_", BODY_ALNUM.slice(0, 28)) },
  { id: "npm-token", label: "NPM_TOKEN", token: join("npm", "_", BODY_ALNUM.slice(0, 28)) },
  { id: "notion-secret", label: "NOTION_SECRET", token: join("secret", "_", BODY_ALNUM.slice(0, 43)) },
  { id: "api-key-hex", label: "API_KEY_HEX", token: join("key", "-", BODY_HEX) },
]);
