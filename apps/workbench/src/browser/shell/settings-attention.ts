import { mountAttention } from "./attention.js";

if (window.top === window)
  mountAttention({
    translate: globalThis.t.text,
    route: (path) => path,
    projectId: null,
    home: true,
    openItem: () => {},
  });
