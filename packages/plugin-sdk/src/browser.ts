/// <reference lib="dom" />

/**
 * Self-contained browser leaf (`@molis-ai/molis-work-plugin-sdk/browser`), bundled in-place by
 * `tooling/bundle-parsers.mjs` so `dist/browser.js` stays a zero-import ESM module with zero Node dependencies.
 */
export {
  FLOATING_GAP,
  FLOATING_MARGIN,
  afterPress,
  bindDialogDismiss,
  clampTo,
  composerKey,
  composing,
  createImeGuard,
  durationMs,
  followScroll,
  isCraftStill,
  motionCurve,
  motionDuration,
  pickSide,
  pinAt,
  placeFloating,
  placeOverlay,
  placeStacked,
  pressOver,
  reflow,
  scrollShouldFollow,
  waitForMotion,
  type DialogDismissOptions,
  type FloatingAnchor,
  type FloatingMode,
  type FloatingSize,
  type ImeGuard,
  type ImeGuardKeyEvent,
} from "./browser/floating-and-ime.js";

export { followPen, inkPath, inkPoint, inkSheet } from "./browser/ink.js";
export { lettersOf, setLetters } from "./browser/letters.js";
export { bindKanban } from "./browser/kanban.js";
export { toolPage, type ToolPageManifest } from "./browser/tool-page.js";

export {
  CONTENT_TAGS,
  NON_TEXT_TAGS,
  appendMoreButton,
  bindDiffFolds,
  codeOf,
  collectPages,
  contentHtml,
  createElement,
  createFailureToast,
  fixedVersionCell,
  isAbort,
  isAbortError,
  jsonComparisonText,
  openAgentWork,
  parseClockTime,
  pluginRequest,
  readFileAsDataUrl,
  requiredQuery,
  revealDiffFold,
  setContentHtml,
  setHtmlIfChanged,
  statusOf,
  stepOf,
  svgIcon,
  textCell,
  toastText,
  type BrowserPage,
  type CollectPagesOptions,
  type PluginRequestMethod,
  type PluginRequestOptions,
} from "./browser/content-and-dom.js";

export { createRecordList, showListFailure, showModelReason, type RecordListOptions, type RecordListRow } from "./browser/record-list.js";

export {
  INTERACTION_CLAIM_PREFIX,
  INTERACTION_CREDENTIAL_TTL_MS,
  compareTupleKeys,
  createDirectoryState,
  createInteractionCredentialIssuer,
  createInteractionCredentialWallet,
  readStoredJson,
  readStoredText,
  writeStoredJson,
  writeStoredText,
  type BrowserStorage,
  type DirectoryState,
  type DirectoryStateOptions,
  type InteractionCredential,
  type InteractionCredentialIssuer,
  type InteractionCredentialIssuerOptions,
  type InteractionCredentialWallet,
} from "./browser/interaction-credential.js";
