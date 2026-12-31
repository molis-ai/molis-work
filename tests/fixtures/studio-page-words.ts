/** The page reads its words from the frame around it as it loads. In a test each stands for itself, so what is checked is what is said and not how it is put. */
Object.assign(globalThis, { t: (key: string) => `[${key}]` });
