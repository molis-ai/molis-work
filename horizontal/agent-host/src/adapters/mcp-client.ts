import { mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { homeKey, type HomeStoreDeclaration } from "@molis-ai/molis-work-storage";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import {
  type McpClient, McpClientError, type McpLocalProgram, type McpRemoteServer, type McpSession, type McpSessionOptions,
} from "@molis-ai/molis-work-contracts/services/mcp-client";
import { type ExactRef, isPrologueError, type McpHttpPort, openMcpHttp, openMcpStdio } from "@prologue/sdk";
import { createNodeHost } from "@prologue/sdk/node";
import { inheritedNetworkNames } from "@molis-ai/molis-work-host-base/pinned-http";
import { commandCaches } from "./prologue-write-checks.js";

type LiveSession = Awaited<ReturnType<typeof openMcpStdio>> | Awaited<ReturnType<typeof openMcpHttp>>;
type NodeHost = ReturnType<typeof createNodeHost>;

const CLIENT_NAME = "molis-work";
/** The machine's plain basics a program inherits. Everything else of the Host's own environment stays with it. */
const INHERITED = ["HOME", "LANG", "LOGNAME", "PATH", "SHELL", "TERM", "TMPDIR", "TZ", "USER"];
/** Where the person keeps their settings, unless the program has a home of its own. */
const SETTINGS_FOLDERS = ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR"];
/** What a local program inherits of this computer, whether the person or a project added it: the basics and its way to the network. */
export const inheritedByPrograms = (ownHome = false): string[] => [...INHERITED, ...(ownHome ? [] : SETTINGS_FOLDERS), ...inheritedNetworkNames()];
/** A server that no longer answers does not hold up what the caller has already given up. */
const PARTING_MS = 5_000;

/** Why a request failed, without the server's own words. */
function failureOf(error: unknown, ended: boolean): unknown {
  if (!isPrologueError(error)) return error;
  const failure = error.reason === "message-too-large" ? "too_large" : ended || error.code === "MCP_NOT_CONNECTED" ? "ended"
    : error.rpcCode !== undefined || error.status !== undefined ? "refused" : "unanswered";
  return new McpClientError(failure, error.rpcCode, error.status, { cause: error });
}

/** What the caller's own checks or sign-in threw during the request under way: it reaches the caller as it was. */
interface Raised { error?: unknown }

function sessionOf(live: LiveSession, ended: () => boolean, raised: Raised, close: () => Promise<void>): McpSession {
  const { tools, resources, toolListChanged } = live.capabilities;
  return {
    offers: { tools: tools === true, resources, announces_tools: toolListChanged === true },
    async request(method, params, { signal } = {}) {
      signal?.throwIfAborted();
      raised.error = undefined;
      // The caller hears of its own cancel at once; telling the server goes on by itself.
      let stop: () => void = () => {};
      const stopped = new Promise<never>((_, reject) => { stop = () => reject(signal!.reason); });
      signal?.addEventListener("abort", stop, { once: true });
      try {
        const answer = live.request(id => ({ jsonrpc: "2.0", id, method,
          // Progress it reports counts as an answer: a long call is not taken for a silent one.
          params: method === "tools/call" ? { ...params, _meta: { progressToken: id } } : params }), signal ? { signal } : undefined);
        answer.catch(() => {});
        return await Promise.race([answer, stopped]);
      }
      catch (error) { signal?.throwIfAborted(); throw raised.error ?? failureOf(error, ended()); }
      finally { signal?.removeEventListener("abort", stop); }
    },
    hearing: () => live.hearing(),
    close,
  };
}

/** Prologue's network port over the caller's own `fetch`: which addresses may be reached, and with what sign-in, stays the caller's. */
function networkOf(send: typeof fetch, raised: Raised) {
  interface Call { readonly url: string; readonly init: RequestInit; readonly abort: AbortController; /** It takes leave of the server. */ readonly parting: boolean; /** The caller waits for its answer. */ readonly asks: boolean; sent: boolean }
  const calls = new Map<string, Call>();
  let next = 1;
  const port: McpHttpPort = {
    async prepareModelNetwork({ endpoint, body, method = "POST", extraHeaders }) {
      const id = `mcp-${next++}`, text = new TextDecoder().decode(body);
      const parting = method === "DELETE", asks = method === "POST" && (JSON.parse(text) as { id?: unknown }).id !== undefined;
      calls.set(id, { url: endpoint, abort: new AbortController(), parting, asks, sent: false,
        init: { method, headers: { ...extraHeaders, ...(method === "POST" ? { "content-type": "application/json" } : {}) }, ...(method === "POST" ? { body: text } : {}) } });
      return { id };
    },
    async executeModelNetwork({ handle, beforeDispatch, onResponse, onFrame }) {
      const call = calls.get(handle.id)!, { abort } = call;
      const signal = call.parting ? AbortSignal.any([abort.signal, AbortSignal.timeout(PARTING_MS)]) : abort.signal;
      try {
        (await beforeDispatch?.())?.();
        if (abort.signal.aborted) return "cancelled";
        call.sent = true;
        const response = await send(call.url, { ...call.init, signal });
        onResponse?.({ status: response.status, contentType: response.headers.get("content-type") ?? undefined,
          mcpSessionId: response.headers.get("mcp-session-id") ?? undefined });
        const decoder = new TextDecoder();
        const reader = response.body?.getReader();
        for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) onFrame(decoder.decode(part.value, { stream: true }));
        const rest = decoder.decode();
        if (rest) onFrame(rest);
        return "completed";
      } catch (error) {
        if (abort.signal.aborted) return "cancelled";
        if (call.asks && !isPrologueError(error)) raised.error = error;
        throw error;
      } finally { abort.abort(); calls.delete(handle.id); }
    },
    async cancelModelNetwork(handle) { calls.get(handle.id)?.abort.abort(); },
    async inspectModelNetwork(handle) { return { dispatched: calls.get(handle.id)?.sent ?? true }; },
  };
  return { port,
    /** Everything still under way ends now; taking leave of the server may finish by itself. */
    stop: () => { for (const call of calls.values()) if (!call.parting) call.abort.abort(); } };
}

const specOf = (options: McpSessionOptions) => ({
  listTools: false as const, maxMessageChars: options.max_message_chars, requestTimeoutMs: options.idle_timeout_ms ?? MAX_TIMER_MS,
  onNotification: (method: string) => options.onNotification?.(method),
});

async function openRemote(server: McpRemoteServer): Promise<McpSession> {
  const raised: Raised = {}, network = networkOf(server.fetch, raised);
  let ended = false, closed = false;
  try {
    const live = await openMcpHttp({ port: network.port, clientName: CLIENT_NAME, spec: { ...specOf(server), endpoint: server.endpoint },
      ...(server.signal ? { signal: server.signal } : {}), onInvalidated: () => { ended = true; if (!closed) server.onEnded?.(); } });
    return sessionOf(live, () => ended, raised, async () => { closed = true; void live.close().catch(() => {}); network.stop(); });
  } catch (error) { server.signal?.throwIfAborted(); throw raised.error ?? failureOf(error, ended); }
}

/** What a Home keeps for the MCP programs it starts: their own folders (what they download), and their Host's own state. */
export const MCP_PROGRAMS_HOME_STORE: HomeStoreDeclaration = { path: "mcp-programs" };
/** The folders of a Home kept for single programs between their runs. */
export interface McpProgramFolders {
  /** Made when it is first asked for. */
  folder(name: string): Promise<string>;
  forget(name: string): Promise<void>;
}
export function mcpProgramFolders(home: string): McpProgramFolders {
  const at = (name: string) => join(home, MCP_PROGRAMS_HOME_STORE.path, "own", name);
  return {
    async folder(name) {
      await mkdir(at(name), { recursive: true, mode: 0o700 });
      return realpath(at(name));
    },
    forget: name => rm(at(name), { recursive: true, force: true }),
  };
}

/** One Host for a Home's programs: it isolates them, and ends them however this process ends. */
function programsOf(home: string, privatePaths: () => readonly string[]) {
  const storageRoot = join(home, MCP_PROGRAMS_HOME_STORE.path, "host");
  let host: Promise<NodeHost> | undefined;
  const start = async () => {
    await mkdir(storageRoot, { recursive: true, mode: 0o700 });
    const opened = createNodeHost({ storageRoot, privatePaths, processOutputWindowBytes: 32 * 1024 * 1024, ...commandCaches({ path: process.env.PATH, storageRoot }) });
    await opened.declareSandbox({ posture: "workspace-write" });
    return opened;
  };
  return {
    host: () => host ??= start().catch(error => { host = undefined; throw error; }),
    ...mcpProgramFolders(home),
    close: async () => { await (await host?.catch(() => undefined))?.closeStorage(); },
  };
}

/** Where the runners that download a server first (`npx`, `uvx`) keep it: in the program's own folder, as the person's caches are closed to it. */
export const runnerCaches = (folder: string) => ({
  npm_config_cache: join(folder, "npm"), UV_CACHE_DIR: join(folder, "uv"), UV_TOOL_DIR: join(folder, "uv-tools"),
  UV_PYTHON_INSTALL_DIR: join(folder, "uv-python"), XDG_CACHE_HOME: join(folder, "cache"),
});

async function openProgram(programs: ReturnType<typeof programsOf>, program: McpLocalProgram): Promise<McpSession> {
  const host = await programs.host(), isolated = (await host.handshake({ app: { appId: "molis-work.programs", appVersion: "0.0.0" } })).manifest.capabilities.sandbox === "present";
  if (!isolated && program.isolation === "on") throw new McpClientError("no_isolation");
  const off = program.isolation === "off" || !isolated;
  const folder = !program.own_folder || off && !program.own_home ? undefined : await programs.folder(program.own_folder);
  const root = program.cwd === null ? undefined : (await host.authorizeRoot({ path: program.cwd })).ref;
  const credentials: ExactRef<"credential">[] = [];
  const raised: Raised = {};
  let ended = false, live: LiveSession;
  try {
    const env: Record<string, string | ExactRef<"credential">> = folder ? { ...runnerCaches(folder), ...(program.own_home ? { HOME: folder } : {}) } : {};
    for (const [name, value] of Object.entries(program.environment)) {
      const { ref } = await host.writeCredential({ label: `mcp:program:${name}`, secret: { plaintext: new TextEncoder().encode(value) } });
      credentials.push(ref);
      env[name] = ref;
    }
    program.signal?.throwIfAborted();
    live = await openMcpStdio({ port: host, clientName: CLIENT_NAME, now: async () => performance.now(),
      ...(program.signal ? { signal: program.signal } : {}), onClosed: () => { if (ended) return; ended = true; program.onEnded?.(); },
      spec: { ...specOf(program), ...(root ? { rootRef: root } : {}), executable: program.executable, argv: program.args, envAllowlist: inheritedByPrograms(program.own_home),
        program: { env, network: "open", ...(folder ? { directory: folder } : {}), ...(off ? { isolation: "off" as const } : {}) },
        guard: { async authorizeRequest({ method }) {
          try {
            const permit = await program.authorize(method);
            return { assertCurrent: () => { try { permit.assertCurrent(); } catch (error) { raised.error = error; throw error; } },
              ...(permit.sent ? { onDispatched: () => permit.sent!() } : {}) };
          } catch (error) { raised.error = error; throw error; }
        } } } });
  } catch (error) {
    program.signal?.throwIfAborted();
    if (raised.error !== undefined) throw raised.error;
    throw isPrologueError(error) && !["MCP_CALL_FAILED", "MCP_PROTOCOL_UNSUPPORTED", "EFFECT_RECONCILE_REQUIRED"].includes(error.code)
      ? new McpClientError("not_started", undefined, undefined, { cause: error }) : failureOf(error, ended);
  } finally { for (const ref of credentials) await host.deleteCredential({ ref }).catch(() => {}); }
  return sessionOf(live, () => ended, raised, async () => { ended = true; await live.close(); });
}

/** The one MCP client of this machine, for the connections of every Home (`packages/contracts/src/services/mcp-client.ts`). */
export function createMcpClient(options: { readonly privatePaths: (home: string) => readonly string[] }): McpClient {
  const homes = new Map<string, ReturnType<typeof programsOf>>();
  const programs = (home: string) => {
    let held = homes.get(homeKey(home));
    if (!held) homes.set(homeKey(home), held = programsOf(home, () => options.privatePaths(home)));
    return held;
  };
  return {
    openRemote: (_home, server) => openRemote(server),
    openProgram: (home, program) => openProgram(programs(home), program),
    forgetProgram: (home, folder) => programs(home).forget(folder),
    async closeHome(home) {
      const held = homes.get(homeKey(home));
      homes.delete(homeKey(home));
      await held?.close();
    },
  };
}
