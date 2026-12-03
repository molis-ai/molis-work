import { IMAGE_GENERATION_PROTOCOL, IMAGE_GENERATION_ROLES, IMAGE_GENERATION_SCHEMAS, type ImageGenerationRole } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { fixturePublisher, signedPackage } from "./code-package.js";
import { testPluginUuid } from "./plugin-uuids.js";

/**
 * A fixed-signer code package that answers the four image generation roles (`IMAGE_GENERATION_ROLES`) from its own code, with deterministic
 * pictures: no account or paid service participates. Each role is an action whose `input_type`/`output_type` name it; `incomplete` leaves
 * out `image.read`, so the four are not all there.
 */
export function signedImageService(key: string, incomplete: boolean, reply?: { mime_type: string; base64: string }) {
  const publisher = fixturePublisher('44c-images-' + key);
  const pluginId = testPluginUuid('com.example.image-' + key);
  const connection = key.padEnd(222, 'x');
  const png = key === 'cobalt' ? 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwTF0NAAIMAUINYmEuAAAAAElFTkSuQmCC'
    : 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4dvUIAAUkAoCtYlyAAAAAAElFTkSuQmCC';
  const imageReply = reply ?? { mime_type: 'image/png', base64: png };
  const job = { id: key.padEnd(220, 'j'), connection_id: connection, status: 'running', images: [], error: '' };
  const image = { id: key.padEnd(245, 'i') };
  const roles = IMAGE_GENERATION_ROLES.filter(role => !incomplete || role !== 'image.read');
  const capability = (role: ImageGenerationRole) => 'picture.' + role;
  const actions = roles.map(role => ({ capability_id: capability(role), version: 1, operation: role === 'generate' ? 'command' : 'query',
    action: { title: role, description: `Image generation role ${role}.`, kind: role === 'generate' ? 'operation' : 'query', effect: role === 'generate' ? 'local_write' : 'read',
      scope: 'home', audiences: ['user', 'agent', 'workflow', 'mcp'], permissions: ['storage:private'], subject_kinds: [],
      input_type: IMAGE_GENERATION_PROTOCOL[role].input_type, output_type: IMAGE_GENERATION_PROTOCOL[role].output_type,
      input_schema: IMAGE_GENERATION_SCHEMAS[role].input, output_schema: IMAGE_GENERATION_SCHEMAS[role].output } }));
  const handlers: Record<ImageGenerationRole, string> = {
    'services.list': `() => ({ connections: [{ id: connection, available: true }] })`,
    generate: `async (caller, input) => { if (input.connection_id !== connection) throw Error('wrong connection');
      await caller.beforeEffect(); storage.set('issued-' + input.request_id, input.prompt); storage.set('job', job.id); return { job }; }`,
    'generations.get': `(_caller, input) => { if (input.id !== storage.get('job')) throw Error('unknown job'); return { job: { ...job, status: 'succeeded', images: [image] } }; }`,
    'image.read': `(_caller, input) => { if (input.id !== storage.get('job') || input.image_id !== image.id) throw Error('unknown image'); return ${JSON.stringify(imageReply)}; }`,
  };
  const code = `const connection = ${JSON.stringify(connection)}, job = ${JSON.stringify(job)}, image = ${JSON.stringify(image)};
export default {
  start(context) {
    const storage = context.services.storage;
    return { kind: 'app', views: [], actions: [
${roles.map(role => `      { capability_id: ${JSON.stringify(capability(role))}, version: 1, handle: ${handlers[role]} },`).join('\n')}
    ] };
  },
};
`;
  const bundle = signedPackage(publisher, (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = code;
    return { ...manifest, name: key, runtime: { scope: 'home' }, actions: actions as unknown as PluginManifest['actions'] } as PluginManifest;
  }, { pluginId, scope: 'home' });
  return { key, publisher: publisher.identity, pluginId, connection, png, bundle };
}
