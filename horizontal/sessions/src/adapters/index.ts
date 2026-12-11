import { EXTERNAL_TOOLS, type ExternalSessionAdapterName, type ExternalToolId } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type { ExternalSessionSourceAdapter } from "../ports.js";
import { claudeCodeAdapter } from "./claude-code.js";
import { codexAdapter } from "./codex.js";
import { copilotCodingAgentAdapter } from "./copilot-coding-agent.js";
import { droidAdapter } from "./droid.js";
import { geminiCliAdapter } from "./gemini-cli.js";
import { kimiCodeAdapter } from "./kimi-code.js";
import { minimaxCodeAdapter } from "./minimax-code.js";
import { piAgentAdapter } from "./pi-agent.js";
import { qoderCnAdapter } from "./qoder-cn.js";
import { qwenCodeAdapter } from "./qwen-code.js";

// R8 catalog data: the implementations of the reader protocols named by the tool register.
const readers = {
  claudeCodeAdapter,
  codexAdapter,
  copilotCodingAgentAdapter,
  droidAdapter,
  geminiCliAdapter,
  kimiCodeAdapter,
  minimaxCodeAdapter,
  piAgentAdapter,
  qoderCnAdapter,
  qwenCodeAdapter,
} satisfies Record<ExternalSessionAdapterName, ExternalSessionSourceAdapter>;

const adapters = new Map<ExternalToolId, ExternalSessionSourceAdapter>();
for (const tool of EXTERNAL_TOOLS) {
  if (tool.session_adapter) adapters.set(tool.id, readers[tool.session_adapter]);
}

export function getSessionAdapter(entryId: ExternalToolId): ExternalSessionSourceAdapter | undefined {
  return adapters.get(entryId);
}

export function hasSessionAdapter(entryId: ExternalToolId): boolean {
  return adapters.has(entryId);
}
