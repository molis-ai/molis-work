import { readEventStream } from "../browser-utils.js";
import { sceneReviewPage, renderSceneReview } from "../scene-onboarding.js";
import { sceneSettingValues } from "../scene-onboarding.js";
import { sceneOnboarding } from "../scene-onboarding.js";

sceneOnboarding(
  molisWorkRequest,
  readEventStream,
  (key, args) => globalThis.t.text(key, args),
  (ref) => globalThis.say.text(ref),
  sceneReviewPage,
  renderSceneReview,
  sceneSettingValues,
);
