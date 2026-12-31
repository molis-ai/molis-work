import { mountBrowser } from "./browser/entry.js";
import { mountComputer } from "./computer/entry.js";

// Both panels handle approval requests even when hidden. Share the review UI in one bundle.
mountBrowser();
mountComputer();
