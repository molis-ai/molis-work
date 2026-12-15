import { readEventStream } from "../event-stream.js";
import { sceneReviewPage, renderSceneReview } from "../scene-review-view.js";
import { sceneSettingValues } from "../scene-setting-values.js";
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
