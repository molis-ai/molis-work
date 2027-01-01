// build-locales.mjs writes the data module after TypeScript emits its declaration. Each owner of words has its own export, its files keyed
// `locales/<lang>.json`, so a plugin's bundle carries only the words its code reads.
type LocaleFiles = Readonly<Record<string, string>>;

/** The package's own words (`locales/`). */
export declare const catalogLocales: LocaleFiles;
/** Service words (`providers/<service>/locales/`) read directly by their workers. */
export declare const feishuLocales: LocaleFiles;
export declare const githubLocales: LocaleFiles;
export declare const gmailLocales: LocaleFiles;
export declare const rssLocales: LocaleFiles;
export declare const wechatLocales: LocaleFiles;
/** Every service's words by service id, for the registration the build reads. */
export declare const providerLocales: Readonly<Record<string, LocaleFiles>>;
