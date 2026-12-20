/**
 * What a local program the Host starts may inherit, and which variables a caller may not hand it: C-06's list, written once. The places
 * that start a program (terminals, local and declared stdio MCP servers, command-line connectors, external-session CLIs, version control,
 * language servers, the browser) all ask it. It has no dependencies and no effects; finding a program on disk stays with `horizontal/runtime-host`.
 * The lists are the platform's judgment and change as C-06 tightens: not a stable promise to plugins (a change is recorded in CONTRACT-CHANGES).
 *
 * Two groups, one judgment each (`startupCodeGroup`):
 *
 * - `launch` — an interpreter or loader runs or loads the code it names as soon as it starts, before the program asks for anything
 *   (`LD_PRELOAD`, `NODE_OPTIONS`, `BASH_ENV`, `PYTHONSTARTUP`…). A caller may not hand one in, and one in the inherited environment is
 *   dropped.
 * - `redirect` — it points a toolchain at another configuration, home or wrapper (`GIT_CONFIG_GLOBAL`, `CARGO_HOME`, `RUSTC_WRAPPER`,
 *   `NPM_CONFIG_USERCONFIG`…), or every toolchain at once at another home or configuration directory (`HOME`, `USERPROFILE`, `APPDATA`,
 *   `XDG_CONFIG_HOME`…, where git, npm, cargo, ssh and the rest find their settings). A caller may not hand one in; one in the inherited environment is the person's own setting and is kept,
 *   because dropping it breaks their builds (another target directory, no company wrapper, no mirror or credentials) and protects against
 *   no one.
 *
 * So a search path or a setting a runtime only reads when the program asks (`NODE_PATH`, `JAVA_HOME`, `CLASSPATH`, `NODE_EXTRA_CA_CERTS`,
 * `PERL5LIB`) is in neither; a terminal's clean table and a local MCP declaration's runtime families still drop some of those, which are
 * their own rules (`terminal-pty-env.ts`, `connector-local-mcp.ts`), not this list. A search path the interpreter itself imports from
 * before the script (`PYTHONPATH`, `PYTHONHOME`, `PYTHONUSERBASE`, `RUBYLIB`) is `launch`. A variable a program reads only when it decides
 * to (`EDITOR`, `GIT_SSH_COMMAND`) is in neither.
 *
 * Names are compared upper-cased (Windows reads them in any case; elsewhere this only refuses more). npm and pnpm also read their settings
 * with `-` or `_` between words, so `npm_config_script-shell` is `NPM_CONFIG_SCRIPT_SHELL`.
 */
export type StartupVariableGroup = "launch" | "redirect";

const LAUNCH_PREFIXES = [
  "LD_", // the dynamic linker (`LD_PRELOAD`, `LD_LIBRARY_PATH`, `LD_AUDIT`)
  "DYLD_", // macOS's dynamic linker (`DYLD_INSERT_LIBRARIES`, `DYLD_LIBRARY_PATH`)
  "LUA_INIT", // Lua runs `LUA_INIT` and `LUA_INIT_5_x` before the script
  "BASH_FUNC_", // bash imports `BASH_FUNC_<name>%%` as a function that replaces the command `<name>` the script runs
] as const;
const LAUNCH_NAMES: ReadonlySet<string> = new Set([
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
  "PNPM_CONFIG_SCRIPT_SHELL", // the shell pnpm runs every script with
  "PNPM_CONFIG_NODE_OPTIONS", // pnpm hands it to every script as `NODE_OPTIONS`
  "PNPM_CONFIG_PNPMFILE", // a `.pnpmfile.cjs` pnpm loads and runs at every install
  "PNPM_CONFIG_GLOBAL_PNPMFILE",
  "YARN_PLUGINS", // Yarn Berry requires every plugin it lists (`;`-separated) at every start
  "YARN_INJECT_ENVIRONMENT_FILES", // `.env` files Yarn loads into every script it runs, so one can set `NODE_OPTIONS` there
  "BUN_OPTIONS", // arguments Bun puts before its own at every start (`--preload`, `--require`), standalone executables included
  "BUN_BE_BUN", // turns a Bun standalone executable into the `bun` CLI that runs the given script
  "BUN_RUNTIME_TRANSPILER_CACHE_PATH", // transpiled modules are loaded from there instead of from their source
]);

const REDIRECT_PREFIXES = [
  "GIT_CONFIG_KEY_", // `GIT_CONFIG_COUNT` / `KEY_n` / `VALUE_n` set any git setting (`core.hooksPath`, `core.sshCommand`)
  "GIT_CONFIG_VALUE_",
] as const;
const REDIRECT_NAMES: ReadonlySet<string> = new Set([
  "NPM_CONFIG_USERCONFIG", // the npmrc npm reads (mirror, proxy, private registry token); 2026-12-03 user ruling (pre-release log, distinct from roadmap Decision 95)
  "NPM_CONFIG_GLOBALCONFIG",
  "NPM_CONFIG_PREFIX", // the global npmrc is `<prefix>/etc/npmrc`, and global installs go there
  "NPM_CONFIG_GIT", // the git npm runs to fetch a git dependency
  "NPM_CONFIG_NODE_GYP", // the node-gyp npm runs to build a native dependency
  "PNPM_CONFIG_NPM_PATH", // the npm pnpm runs for the commands it passes on
  "GIT_CONFIG_GLOBAL", // the gitconfig git reads (identity, credential helper, `safe.directory`); 2026-12-03 user ruling (pre-release log, distinct from roadmap Decision 96)
  "GIT_CONFIG_SYSTEM",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  "GIT_EXEC_PATH", // where git finds its subcommands
  "RUSTFLAGS", // flags cargo passes to every `rustc`
  "RUSTC_WRAPPER", // the program cargo runs in place of `rustc` (sccache, a company wrapper)
  "RUSTC_WORKSPACE_WRAPPER",
  "CARGO_BUILD_RUSTC_WRAPPER",
  "CARGO_HOME", // cargo's `config.toml` (target directory, mirrors, `offline`, credentials) and installed tools
  "COREPACK_HOME", // where corepack keeps and runs the package managers it fetched
  "COREPACK_NPM_REGISTRY", // where corepack fetches them from
  "YARN_YARN_PATH", // the yarn release Yarn Berry hands over to
  "YARN_RC_FILENAME", // the rc file name Yarn Berry looks for in every folder up to the root and in the home
  "YARN_GLOBAL_FOLDER", // Yarn Berry's global folder (`~/.yarn/berry`): the shared package cache and global metadata
  "YARN_CACHE_FOLDER", // where Yarn keeps the package archives Plug'n'Play loads code from
  "YARN_PNP_UNPLUGGED_FOLDER", // where Yarn unpacks the packages that run from disk
  // Bun has no variable naming a bunfig; its global one follows `XDG_CONFIG_HOME` and `HOME` below.
  "BUN_INSTALL", // Bun's home (`~/.bun`): the global packages, their bin directory and the install cache
  "BUN_INSTALL_CACHE_DIR",
  "BUN_INSTALL_GLOBAL_DIR",
  "BUN_INSTALL_BIN",
  "GOFLAGS", // flags every `go` command takes (`-mod=vendor`)
  "GOENV", // the go env file (`GOPROXY`, `GOPRIVATE`, `GOTOOLCHAIN`)
  "GOTOOLCHAIN", // which Go toolchain `go` fetches and runs
  "GRADLE_USER_HOME", // Gradle's `init.d` scripts, `gradle.properties` and caches
  "PROMPT_COMMAND", // an interactive bash runs it before every prompt
  // The home and configuration directories every toolchain reads its settings from (`.gitconfig`, `.npmrc`, `.cargo/`, `.ssh/config`,
  // `git/config` under `XDG_CONFIG_HOME`, `%APPDATA%\npm`…): one of them moves all of those at once.
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "XDG_CONFIG_HOME",
  "XDG_CONFIG_DIRS",
  "XDG_DATA_HOME",
  "XDG_DATA_DIRS",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
]);

function normalizedName(name: string): string {
  const upper = name.toUpperCase();
  return upper.startsWith("NPM_CONFIG_") || upper.startsWith("PNPM_CONFIG_") ? upper.replaceAll("-", "_") : upper;
}

/** Which group of C-06's list `name` is in, or `null` when it is in neither. */
export function startupCodeGroup(name: string): StartupVariableGroup | null {
  const key = normalizedName(name);
  if (LAUNCH_NAMES.has(key) || LAUNCH_PREFIXES.some((prefix) => key.startsWith(prefix))) return "launch";
  if (REDIRECT_NAMES.has(key) || REDIRECT_PREFIXES.some((prefix) => key.startsWith(prefix))) return "redirect";
  return null;
}

/** Whether a caller (a plugin, the assistant, a declaration) may not hand `name` to a local program: either group. */
export function isStartupCodeVariable(name: string): boolean {
  return startupCodeGroup(name) !== null;
}

/**
 * Whether a plugin declaration (CLI or stdio MCP) is forbidden from setting `name` in a child environment (`C-06` / `C-02`).
 * Unlike inherited user settings in {@link startupCodeGroup}, declarations may never override proxies, CA/TLS trust, `SHELL`, or `MOLIS_WORK_*`.
 */
export function isForbiddenDeclaredEnvKey(name: string): boolean {
  if (isStartupCodeVariable(name)) return true;
  const upper = name.toUpperCase();
  return upper.endsWith("_PROXY")
    || upper.startsWith("SSL_CERT_")
    || upper.endsWith("_CA_BUNDLE")
    || upper === "NODE_EXTRA_CA_CERTS"
    || upper === "NODE_TLS_REJECT_UNAUTHORIZED"
    || upper === "SHELL"
    || upper.startsWith("MOLIS_WORK_");
}

/** How the search path is written on the machine the program starts on. */
export interface SearchPathSyntax {
  /** `:` on macOS and Linux, `;` on Windows (`path.delimiter`). */
  readonly delimiter: string;
}

function isAbsoluteDirectory(directory: string, syntax: SearchPathSyntax): boolean {
  return syntax.delimiter === ";" ? /^(?:[A-Za-z]:[\\/]|\\\\)/.test(directory) : directory.startsWith("/");
}

/** `searchPath` without `.`, empty or relative entries, which would find programs in whatever directory the child happens to start in. */
export function absoluteSearchPath(searchPath: string, syntax: SearchPathSyntax): string {
  return searchPath.split(syntax.delimiter).filter((directory) => isAbsoluteDirectory(directory, syntax)).join(syntax.delimiter);
}

// R8 (C-02): strip both development/test provider keys from child processes in every release profile.
const HOST_CREDENTIAL_NAMES: ReadonlySet<string> = new Set(["MINIMAX_API_KEY", "TYPESAFE_API_KEY"]);

/**
 * The Host's own environment as any program it starts receives it: without the Host's own `MOLIS_WORK_*` variables, the `*_SECRET`s it
 * carries and the provider keys it reads itself ({@link HOST_CREDENTIAL_NAMES}), everything else as the person set it. A program the
 * platform starts with a command and arguments it fixes itself (a language server, the npm that installs one, the browser, `open`, the
 * folder window, the material helper, and the system programs the Host queries such as `ps`, `plutil`, `otool`, `launchctl`, `security`) gets this.
 */
export function hostChildEnvironment(source: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    const upper = name.toUpperCase();
    if (value === undefined || upper.startsWith("MOLIS_WORK_") || upper.endsWith("_SECRET") || HOST_CREDENTIAL_NAMES.has(upper)) continue;
    env[name] = value;
  }
  return env;
}

/**
 * The inherited environment of a program whose command or added variables a plugin, the assistant or a caller can decide: {@link
 * hostChildEnvironment} without the `launch` group, and an absolute-only `PATH` (`Path` on Windows is the same variable). The `redirect`
 * group is the person's own and is kept. Added variables are not passed through here; they are checked one by one with {@link
 * isStartupCodeVariable}, and a refused one is reported by name.
 */
export function inheritableEnvironment(source: Readonly<Record<string, string | undefined>>, syntax: SearchPathSyntax): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(hostChildEnvironment(source))) {
    if (startupCodeGroup(name) === "launch") continue;
    env[name] = name.toUpperCase() === "PATH" ? absoluteSearchPath(value, syntax) : value;
  }
  return env;
}
