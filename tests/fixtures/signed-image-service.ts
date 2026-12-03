import { IMAGE_GENERATION_ROLES, IMAGE_GENERATION_SCHEMAS } from "@molis-ai/molis-work-contracts/platform/actions";
import { SANDBOX_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SandboxPluginContract, SandboxOperationExample } from "@molis-ai/molis-work-contracts/platform/plugin-sandbox";
import { effectsFromContract, sandboxPluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { fixturePublisher, signedPackage } from "./sandbox-package.js";
import { testPluginUuid } from "./plugin-uuids.js";

/** Real fixed-signer packages with deterministic in-package image responses. No account or paid service participates. */
export function signedImageService(key: string, version: string, incomplete: boolean, reply?: { mime_type: string; base64: string }) {
  const publisher = fixturePublisher('44c-images-' + key);
  const pluginId = testPluginUuid('com.example.image-' + key);
  const connection = key.padEnd(222, 'x');
  const png = key === 'cobalt' ? 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwTF0NAAIMAUINYmEuAAAAAElFTkSuQmCC'
    : 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4dvUIAAUkAoCtYlyAAAAAAElFTkSuQmCC';
  const imageReply = reply ?? { mime_type: 'image/png', base64: png };
  const bundle = signedPackage(publisher, (files, manifest) => {
    const contract = JSON.parse(files[SANDBOX_PACKAGE_FILES.contract]!) as SandboxPluginContract;
    const job = { id: key.padEnd(220, 'j'), connection_id: connection, status: 'running', images: [], error: '' };
    const image = { id: key.padEnd(245, 'i') };
    for (const role of IMAGE_GENERATION_ROLES.filter(role => !incomplete || role !== 'image.read')) {
      const schema = IMAGE_GENERATION_SCHEMAS[role];
      const example: SandboxOperationExample = role === 'services.list' ? { input: {}, output: { connections: [{ id: connection, available: true }] } }
        : role === 'image.read' ? { input: { id: job.id, image_id: image.id }, output: imageReply }
        : { input: role === 'generate' ? { connection_id: connection, request_id: 'one', prompt: 'test' } : { id: job.id }, output: { job } };
      contract.operations.push({ id: 'picture.' + role, ...(role === 'generate' ? { kind: 'command' as const, effect: 'local_write' as const } : { kind: 'query' as const }),
        action_protocol: { kind: 'image_generation', role }, input: { ...schema.input }, output: { ...schema.output },
        effects: { storage: role === 'generate' ? ['read', 'write'] : ['read'] }, errors: [], examples: [example] });
    }
    files[SANDBOX_PACKAGE_FILES.contract] = JSON.stringify(contract);
    const body = `const connection = ${JSON.stringify(connection)}, job = ${JSON.stringify(job)}, image = ${JSON.stringify(image)};
      Object.assign(operations, {
        'picture.services.list': async () => ({ connections: [{ id: connection, available: true }] }),
        'picture.generate': async (input, sdk) => { if (input.connection_id !== connection) throw Error('wrong connection');
          await sdk.storage.set('issued-' + input.request_id, input.prompt); await sdk.storage.set('job', job.id); return { job }; },
        'picture.generations.get': async (input, sdk) => { if (input.id !== await sdk.storage.get('job')) throw Error('unknown job'); return { job: { ...job, status: 'succeeded', images: [image] } }; },
        'picture.image.read': async (input, sdk) => { if (input.id !== await sdk.storage.get('job') || input.image_id !== image.id) throw Error('unknown image'); return ${JSON.stringify(imageReply)}; }
      });
      ${incomplete ? "delete operations['picture.image.read'];" : ''}`;
    files[SANDBOX_PACKAGE_FILES.entrypoint] += '\n' + body;
    return sandboxPluginManifest({
      pluginId, version, name: key, publisher: manifest.publisher, presentation: false,
      upgradesFrom: version === "1.0.0" ? [] : ["1.0.0"], effects: effectsFromContract(contract), contract,
    });
  }, { pluginId, version });
  return { key, publisher: publisher.identity, pluginId, connection, png, bundle };
}
