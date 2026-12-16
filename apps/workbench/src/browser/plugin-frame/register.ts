export function register(id: string, factory: (typeof globalThis.molisWorkbenchPluginFactories)[string]) {
  globalThis.molisWorkbenchPluginFactories ||= {};
  globalThis.molisWorkbenchPluginFactories[id] = factory;
}
