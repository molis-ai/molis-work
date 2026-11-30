/**
 * Secrets a person saves for one signed package's network requests. The plugin only names a secret (its `secretRefs`); the value lives in
 * the Home's sealed secret store, and the host puts it in the header the person chose when the plugin sends a request. A plugin never
 * reads a value, and one plugin cannot use another's.
 *
 * Kept per installation at the Home level (specs/unified-partition-plugins §4.2 第 6 条, batch 109-3): an installation is one row of the
 * Home's install table whichever partitions run it, so its secrets are one set, keyed by `install_id`, never by a project. Deleting a
 * partition leaves them for the installation's other partitions; uninstalling takes them off (`remove`), so installing again
 * starts with none. The index of names and headers sits beside the values in the same sealed store.
 */
import { createFileSecretStore, runWithMolisWorkHome, type SecretStore } from '@molis-ai/molis-work-storage';

/** Headers a secret may not go in: the host owns them. */
const RESERVED = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'upgrade', 'keep-alive', 'te', 'trailer', 'cookie', 'expect', 'proxy-authorization', 'proxy-connection']);
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/, HEADER = /^[a-zA-Z0-9!#$%&'*+.^_`|~-]{1,64}$/, INSTALL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

export interface PluginSecrets {
  /** The secrets saved for an installation: name and header, never the value. */
  list(installId: string): Array<{ name: string; header: string }>;
  save(installId: string, input: { name: string; header: string; value: string }): void;
  remove(installId: string, name?: string): void;
  resolve(installId: string, name: string): Promise<{ header: string; value: string } | null>;
  /** Validate and capture only the keys changed by this version switch. Values stay inside the sealed-store adapter. */
  stage?(installId: string, inputs: Array<{ name: string; header: string; value: string }>): { apply(): void; restore(): void };
}

function validate(input: { name: string; header: string; value: string }): void {
  if (!NAME.test(input.name)) throw new Error('密钥名称只能用字母、数字、点、下划线和连字符');
  if (!HEADER.test(input.header) || RESERVED.has(input.header.toLowerCase())) throw new Error('这个请求头不能用来放密钥：' + input.header);
  if (!input.value || input.value.length > 8192 || /[\r\n]/.test(input.value)) throw new Error('密钥内容不能为空、不能换行，也不能超过 8KB');
}

const installation = (installId: string): string => {
  if (!INSTALL.test(installId)) throw new Error('安装编号无效');
  return installId;
};

/** The Home's plugin secrets, one set per installation. `store` is a test's stand-in for the sealed store. */
export function pluginSecrets(home: string | undefined, store?: SecretStore): PluginSecrets {
  let sealed = store;
  const secrets = () => { if (sealed) return sealed; if (!home) throw new Error('这里没有可用的密钥存储'); return sealed = runWithMolisWorkHome(home, () => createFileSecretStore()); };
  const reference = (installId: string, name: string) => 'plugin-secret:' + installation(installId) + ':' + name;
  const indexReference = (installId: string) => 'plugin-secret-index:' + installation(installId);
  const index = (installId: string): Record<string, string> => { const raw = secrets().get(indexReference(installId)); return raw ? JSON.parse(raw) as Record<string, string> : {}; };
  const writeIndex = (installId: string, saved: Record<string, string>) => {
    if (Object.keys(saved).length) secrets().put(indexReference(installId), JSON.stringify(saved)); else secrets().delete(indexReference(installId));
  };
  const api: PluginSecrets = {
    list: installId => Object.entries(index(installId)).map(([name, header]) => ({ name, header })),
    save(installId, input) {
      validate(input);
      secrets().put(reference(installId, input.name), input.value);
      writeIndex(installId, { ...index(installId), [input.name]: input.header });
    },
    remove(installId, name) {
      const saved = index(installId);
      for (const item of name ? [name] : Object.keys(saved)) { if (!(item in saved)) continue; secrets().delete(reference(installId, item)); delete saved[item]; }
      writeIndex(installId, saved);
    },
    async resolve(installId, name) {
      const header = index(installId)[name];
      if (!header) return null;
      const value = secrets().get(reference(installId, name));
      return value ? { header, value } : null;
    },
    stage(installId, inputs) {
      inputs.forEach(validate);
      if (new Set(inputs.map(input => input.name)).size !== inputs.length) throw new Error('同一个密钥不能重复填写');
      const before = index(installId), previous = inputs.map(input => ({ input: { ...input }, header: before[input.name], value: secrets().get(reference(installId, input.name)) }));
      const applied: typeof previous = [];
      return { apply() { for (const item of previous) { applied.push(item); api.save(installId, item.input); } }, restore() {
        const current = index(installId);
        for (const item of applied) {
          // A later direct edit owns its value; a failed switch restores only the value this attempt put there.
          if (secrets().get(reference(installId, item.input.name)) !== item.input.value) continue;
          if (current[item.input.name] !== item.input.header && current[item.input.name] !== item.header) continue;
          if (item.value === null) secrets().delete(reference(installId, item.input.name)); else secrets().put(reference(installId, item.input.name), item.value);
          if (item.header === undefined) delete current[item.input.name]; else current[item.input.name] = item.header;
        }
        writeIndex(installId, current);
      } };
    },
  };
  return api;
}
