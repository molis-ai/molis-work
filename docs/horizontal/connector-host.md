# Service connections

The package [`horizontal/connectors`](../../horizontal/connectors/README.md) runs inside the Host. It keeps the service records, accounts, authorizations and the plugin connection-slot bindings, and handles sign-in, connectivity checks, token refresh and revocation. The Host holds the credentials. When a plugin that brings a service is uninstalled, a service that already has accounts stays.

A plugin declares the services it brings in the Manifest's `connection_services`, and declares sources and reading capabilities in `integrations`. Which account a caller uses is authorized by the person. The Host finds the running instance by partition. The isolated process provides account checks per `service_id` in `start`, and provides the implementations of sources, documents, recent mail, websites and web search per `integration_id`. For the interface see [plugin-readers](../../packages/contracts/src/platform/plugin-readers.ts).

When pulling a source, the Host checks the caller, the authorization and the address. The plugin requests account data through `control.account.request` of this call; the Host attaches the credentials when it sends the request, and then hands the response to the plugin to parse. The Host reuses the caller's cancel signal and returns a standard receipt. Source configuration, signals and Feed progress are kept by their own modules.

The build generates the catalog and the isolated entry from the workspace plugin package's `./registration`. At runtime, only the declarations and resources in the catalog are read. To add a service, [declare and implement it](../platform/PLUGIN-DEVELOPMENT.md#writing-actions-for-a-service) in the plugin.
