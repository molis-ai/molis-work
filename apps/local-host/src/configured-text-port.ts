import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path, { resolve } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials, type PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentConversationAskResult } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { PROMPT_COMMAND_LIMITS, PROMPT_COMMAND_LOCATIONS, type PromptCommandFile } from "@molis-ai/molis-work-contracts/services/prompt-commands";
import { readPromptCommand } from "@molis-ai/molis-work-plugin-sdk";
import type { AsideMaterial, PrologueSavedHistoryPort } from "@molis-ai/molis-work-service-agent-host";
import { materialPrompt, preparePrompt, promptRequest } from "./agent-definitions/instructions.js";
import { ONBOARDING_OWNER } from "./agent-definitions/system-prompts.js";
import { openConfiguredModels, selectConfiguredTextModel } from "./configured-models.js";
import { hostTextGeneration, textModelRequired, type HostTextCommitResult, type HostTextOptions, type HostTextRequestOptions } from "./host-complete-text.js";
import { hostTextOrigin, observeHostTextUsage, type HostTextObservationOrigin } from "./host-complete-text.js";
import { draftMaterials } from "./model-draft.js";
import { CONVERSATION_ASIDE } from "./prologue-inference-host.js";
import { readWorkbenchText } from "./ui-error-words.js";

// ---- Onboarding configured text model port ----

export const onboardingTextModelMissing = () => readWorkbenchText("workbench.context-onboarding.text-model-missing");

export type OnboardingModelAnswer = HostTextCommitResult;

export interface TextModelPort {
  runtimeLabel?: string;
  unavailableReason?: string;
  completeText?: (prompt: PromptCall, options?: Pick<HostTextRequestOptions, "signal" | "beforeDispatch" | "structured">) => Promise<OnboardingModelAnswer>;
}

export async function onboardingTextModel(homeDirectory: string, injected?: (home: string) => Promise<TextModelPort>): Promise<TextModelPort> {
  if (injected) return injected(homeDirectory);
  const catalog = openConfiguredModels(homeDirectory);
  try {
    const selected = catalog && selectConfiguredTextModel(homeDirectory, catalog.store);
    if (!selected) return { unavailableReason: onboardingTextModelMissing() };
    const complete = hostTextGeneration({ homeDirectory, selection: { provider_id: selected.provider.provider_id, model_id: selected.model.model_id } });
    return { runtimeLabel: `Prologue · ${selected.provider.display_name} · ${selected.model.model_id}`,
      ...(complete ? { completeText: (prompt, request) => {
        const sent = preparePrompt(homeDirectory, { material_notice_offsets: [0], owner_id: ONBOARDING_OWNER, prompt_id: prompt.prompt_id, data: prompt.data, caller: ONBOARDING_OWNER });
        const onReceipt = observeHostTextUsage(homeDirectory, hostTextOrigin(), prompt.prompt_id);
        return complete(sent.user, promptRequest(sent, { ...request, ...(onReceipt ? { onReceipt } : {}) }));
      } } : {}),
    };
  } finally { catalog?.storage.close(); }
}

// ---- Conversation aside single-shot text call ----

export async function answerAside(options: HostTextOptions & { homeDirectory: string }, { conversation, ...aside }: AsideMaterial,
  execution: Pick<HostTextRequestOptions, "signal" | "beforeDispatch"> & { readonly origin?: HostTextObservationOrigin }): Promise<AgentConversationAskResult> {
  const generate = hostTextGeneration(options);
  if (!generate) throw textModelRequired();
  const { materials, deliver } = draftMaterials();
  const prompt = materialPrompt(options.homeDirectory, CONVERSATION_ASIDE,
    fencedMaterials({ source: "conversation", conversation: deliver(conversation, "Conversation so far"), ...aside }, "ASIDE_" + randomUUID()));
  const { origin, ...requestExecution } = execution;
  const onReceipt = observeHostTextUsage(options.homeDirectory, origin ?? hostTextOrigin(), CONVERSATION_ASIDE.prompt_id);
  const result = await generate(prompt.user, promptRequest(prompt, { ...requestExecution, ...(materials.length ? { text_materials: materials } : {}), ...(onReceipt ? { onReceipt } : {}) }));
  return { answer: result.value, kept: result.kept === "truncated" ? "truncated" : "complete" };
}

// ---- Local prompt command readers (S-prompt-commands) ----

export function personalPromptCommands(home = homedir()): Promise<PromptCommandFile[]> {
  return promptCommandsIn(home, null);
}

export async function projectPromptCommands(folder: string): Promise<PromptCommandFile[]> {
  return promptCommandsIn(folder, await realpath(folder));
}

async function promptCommandsIn(base: string, within: string | null): Promise<PromptCommandFile[]> {
  const found: PromptCommandFile[] = [];
  for (const location of PROMPT_COMMAND_LOCATIONS) {
    const root = path.join(base, location);
    if (!(await stat(root).catch(() => null))?.isDirectory()) continue;
    const real = await realpath(root).catch(() => null);
    if (!real || (within !== null && !real.startsWith(within + path.sep))) continue;
    const files: string[] = [];
    const walk = async (relative: string, depth: number) => {
      const entries = await readdir(path.join(root, relative), { withFileTypes: true }).catch(() => []);
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (files.length >= PROMPT_COMMAND_LIMITS.files || entry.name.startsWith(".")) continue;
        const at = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isDirectory() && depth === 0) await walk(at, 1);
        else if (/\.md$/iu.test(entry.name) && (entry.isFile() || entry.isSymbolicLink())) files.push(at);
      }
    };
    await walk("", 0);
    for (const file of files) {
      const read = await readPromptCommandFile(path.join(root, file), path.join(real, file));
      const command = read === "link" ? readPromptCommand({ location, path: file, text: "", bytes: 0 }) : readPromptCommand({ location, path: file, ...read });
      if (!command) continue;
      found.push(read === "link" ? { name: command.name, location, path: file, unreadable: "link" } : command);
    }
  }
  return found;
}

async function readPromptCommandFile(absolute: string, expected: string): Promise<"link" | { text: string | null; bytes: number }> {
  if ((await lstat(absolute).catch(() => null))?.isSymbolicLink()) return "link";
  const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch((error: NodeJS.ErrnoException) => error.code === "ELOOP" ? "link" as const : null);
  if (handle === "link") return "link";
  if (!handle) return { text: null, bytes: 0 };
  try {
    const info = await handle.stat();
    const there = await realpath(absolute).catch(() => null) === expected ? await stat(expected).catch(() => null) : null;
    if (!there || there.dev !== info.dev || there.ino !== info.ino) return "link";
    if (!info.isFile()) return { text: null, bytes: 0 };
    if (info.size > PROMPT_COMMAND_LIMITS.bytes) return { text: "", bytes: info.size };
    const bytes = await handle.readFile();
    try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), bytes: bytes.byteLength }; } catch { return { text: null, bytes: bytes.byteLength }; }
  } finally { await handle.close(); }
}

// ---- Saved history port registry ----

const savedHistoryReaders = new Map<string, PrologueSavedHistoryPort>();

export function bindSavedHistory(home: string, port: PrologueSavedHistoryPort): () => void {
  const key = resolve(home);
  if (savedHistoryReaders.has(key) && savedHistoryReaders.get(key) !== port) {
    throw new ActionError("actions.home_mismatch", "Session history Home already bound", { text_key: "common.error.forbidden" });
  }
  savedHistoryReaders.set(key, port);
  return () => { if (savedHistoryReaders.get(key) === port) savedHistoryReaders.delete(key); };
}

export function savedHistoryFor(home: string): PrologueSavedHistoryPort {
  const value = savedHistoryReaders.get(resolve(home));
  if (!value) throw new ActionError("actions.plugin_unavailable", "Session history service not configured", { text_key: "common.error.unavailable" });
  return value;
}
