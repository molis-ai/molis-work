import fs from "node:fs";
import path from "node:path";

/**
 * C-06's block list for the places that start a local program through this package (terminals, local and declared stdio MCP servers,
 * external-session CLIs; the full list and what is not on it yet is in `docs/horizontal/runtime-host.md`). Each place keeps its own base
 * environment; this only says which names never reach the child.
 *
 * 判据：不经程序自己要求、解释器或加载器一启动就会执行或加载指定代码的变量。
 *
 * So a search path or a setting a runtime only reads when the program asks (`NODE_PATH`, `JAVA_HOME`, `CLASSPATH`, `NODE_EXTRA_CA_CERTS`,
 * `PERL5LIB`) is not on it; a terminal's clean table and a local MCP declaration's runtime families still drop some of those, which are
 * their own rules (`terminal-pty-env.ts`, `connector-local-mcp.ts`), not this list. A search path the interpreter itself imports from
 * before the script (`PYTHONPATH`, `PYTHONHOME`, `PYTHONUSERBASE`, `RUBYLIB`) is. A variable a program reads only when it decides to
 * (`EDITOR`, `GIT_SSH_COMMAND`) is not on it either. A terminal's login environment is the person's own and does not go through it; what a
 * caller adds to a terminal does.
 */
const STARTUP_CODE_PREFIXES = [
  "LD_", // the dynamic linker (`LD_PRELOAD`, `LD_LIBRARY_PATH`, `LD_AUDIT`)
  "DYLD_", // macOS's dynamic linker (`DYLD_INSERT_LIBRARIES`, `DYLD_LIBRARY_PATH`)
  "LUA_INIT", // Lua runs `LUA_INIT` and `LUA_INIT_5_x` before the script
  "BASH_FUNC_", // bash imports `BASH_FUNC_<name>%%` as a function that replaces the command `<name>` the script runs
] as const;
const STARTUP_CODE_NAMES = new Set([
  "NODE_OPTIONS", // `--require` / `--import` code before the entry
  "NODE_REPL_EXTERNAL_MODULE", // runs the module in place of the REPL
  "ELECTRON_RUN_AS_NODE", // turns an Electron app into a Node that runs the given script
  "BASH_ENV", // bash sources it in every non-interactive shell
  "ENV", // sh and interactive bash source it
  "ZDOTDIR", // zsh reads its start-up files from there
  "SHELLOPTS", // bash and sh turn on the listed options at start; `xtrace` expands `PS4`, command substitutions included
  "PS4", // expanded before every traced command
  "GCONV_PATH", // glibc loads conversion modules from there
  "JAVA_TOOL_OPTIONS", // the JVM reads options (`-javaagent`) from it
  "_JAVA_OPTIONS",
  "JDK_JAVA_OPTIONS",
  "JAVA_OPTS", // JVM options the Gradle wrapper and other launch scripts pass to `java`
  "GRADLE_OPTS",
  "MAVEN_OPTS", // JVM options `mvn` passes to `java`
  "MAVEN_DEBUG_OPTS",
  "MAVEN_ARGS", // arguments (goals included) `mvn` puts before its own
  "PERL5OPT", // `-M` modules before the script
  "RUBYOPT", // `-r` libraries before the script
  "RUBYLIB", // RubyGems loads `rubygems/defaults/operating_system.rb` from it at every start
  "PYTHONSTARTUP", // run at an interactive start
  "PYTHONPATH", // Python imports `sitecustomize` from it at every start
  "PYTHONHOME", // the standard library (`encodings`, `site`) is imported from it at every start
  "PYTHONUSERBASE", // `usercustomize` and `.pth` lines in its site-packages run at every start
  "PYTHONWARNINGS", // a `module.Category` filter imports `module` at every start
  "PYTHONPYCACHEPREFIX", // compiled modules are loaded from there instead of next to their source
  "DOTNET_STARTUP_HOOKS", // assemblies run before `Main`
  "DOTNET_ROOT", // a .NET app's launcher loads the host library (`hostfxr`) from there
  "CORECLR_ENABLE_PROFILING", // loads the profiler library `CORECLR_PROFILER_PATH` names
  "COR_ENABLE_PROFILING",
  "PHPRC", // php.ini, whose `auto_prepend_file` runs before the script
  "PHP_INI_SCAN_DIR",
  "OPENSSL_CONF", // OpenSSL (Node's included) reads it at start and loads the providers and engines it names
  "OPENSSL_MODULES", // where OpenSSL loads providers from
  "OPENSSL_ENGINES", // where OpenSSL loads engines from
  "NPM_CONFIG_SCRIPT_SHELL", // the shell npm runs every script with
  "NPM_CONFIG_NODE_OPTIONS", // npm hands it to every script as `NODE_OPTIONS`
  "NPM_CONFIG_USERCONFIG", // an npmrc npm reads at start, which can set the two above
  "NPM_CONFIG_GLOBALCONFIG",
  "NPM_CONFIG_PREFIX", // the global npmrc is `<prefix>/etc/npmrc`
  "NPM_CONFIG_GIT", // the git npm runs to fetch a git dependency (`npx` installs on the way)
  "NPM_CONFIG_NODE_GYP", // the node-gyp npm runs to build a native dependency
  "PNPM_CONFIG_SCRIPT_SHELL", // the shell pnpm runs every script with
  "PNPM_CONFIG_NODE_OPTIONS", // pnpm hands it to every script as `NODE_OPTIONS`
  "PNPM_CONFIG_PNPMFILE", // a `.pnpmfile.cjs` pnpm loads and runs at every install
  "PNPM_CONFIG_GLOBAL_PNPMFILE",
  "PNPM_CONFIG_NPM_PATH", // the npm pnpm runs for the commands it passes on
]);

/**
 * Whether `name` is on C-06's block list. npm and pnpm read their settings whatever their case and with `-` or `_` between words, so
 * `npm_config_script-shell` is matched as `NPM_CONFIG_SCRIPT_SHELL` and `pnpm_config_script_shell` as `PNPM_CONFIG_SCRIPT_SHELL`.
 */
export function isStartupCodeVariable(name: string): boolean {
  const normalized = name.toUpperCase().replaceAll("-", "_");
  const key = normalized.startsWith("NPM_CONFIG_") || normalized.startsWith("PNPM_CONFIG_") ? normalized : name;
  return STARTUP_CODE_NAMES.has(key) || STARTUP_CODE_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/** A secret the Host's own environment carries (`*_SECRET`): it is not passed on by inheritance; one a person declares for a program is. */
function isInheritedSecretVariable(name: string): boolean {
  return name.toUpperCase().endsWith("_SECRET");
}

/** `searchPath` without `.`, empty or relative entries, which would find programs in whatever directory the child happens to start in. */
export function absoluteSearchPath(searchPath: string): string {
  return searchPath.split(path.delimiter).filter((directory) => path.isAbsolute(directory)).join(path.delimiter);
}

/**
 * An inherited environment as a child may receive it: no block-list name, no `*_SECRET`, and an absolute-only `PATH`. Declared variables
 * are not passed through here; they are checked one by one with {@link isStartupCodeVariable}, and a refused one is reported by name.
 */
export function inheritableEnvironment(source: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined || isStartupCodeVariable(name) || isInheritedSecretVariable(name)) continue;
    env[name] = name === "PATH" ? absoluteSearchPath(value) : value;
  }
  return env;
}

export function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/**
 * How a program name becomes a file to run for the places that use this package (C-06): an absolute path names itself; a bare name is looked up on
 * `searchPath` (usually `localSearchPath()`), skipping `.`, empty and relative entries. Anything else (a relative path, a separator or
 * NUL inside a name) finds nothing, as does a name with no regular executable file behind it.
 */
export function resolveLocalExecutable(name: string, searchPath: string): string | null {
  const command = name.trim();
  if (!command || command.includes("\0")) return null;
  if (path.isAbsolute(command)) return isExecutableFile(command) ? command : null;
  if (command.includes("/") || command.includes("\\") || command === "." || command === "..") return null;
  for (const directory of absoluteSearchPath(searchPath).split(path.delimiter)) {
    if (!directory) continue;
    const candidate = path.join(directory, command);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}
