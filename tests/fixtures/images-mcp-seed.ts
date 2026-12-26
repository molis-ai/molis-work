import { saveImageService } from "./image-services.js";

// The person saves an image service with its key in the model settings before any MCP client runs. Prints how a generation names it, as JSON on stdout.
const [home, baseUrl] = process.argv.slice(2);
if (!home || !baseUrl) throw new Error("Missing fixture identity");
process.stdout.write(JSON.stringify((await saveImageService(home, { name: "MCP provider", base_url: baseUrl, key: "fixture-image-key" })).model));
