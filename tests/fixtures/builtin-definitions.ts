import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createCogniaPlugin } from "@molis-ai/molis-work-plugin-cognia";
import { createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import { createDatasetPlugin } from "@molis-ai/molis-work-plugin-dataset";
import { createDiffPlugin } from "@molis-ai/molis-work-plugin-diff";
import { createFeedPlugin } from "@molis-ai/molis-work-plugin-feed";
import { createFormPlugin } from "@molis-ai/molis-work-plugin-form";
import { createGitPlugin } from "@molis-ai/molis-work-plugin-git";
import { createGoalsPlugin } from "@molis-ai/molis-work-plugin-goals";
import { createImagesPlugin } from "@molis-ai/molis-work-plugin-images";
import { createInboxPlugin } from "@molis-ai/molis-work-plugin-inbox";
import { createIssuesPlugin } from "@molis-ai/molis-work-plugin-issues";
import { createJellyPlugin } from "@molis-ai/molis-work-plugin-jelly";
import { createLingguangPlugin } from "@molis-ai/molis-work-plugin-lingguang";
import { createPagesPlugin } from "@molis-ai/molis-work-plugin-pages";
import { createPptPlugin } from "@molis-ai/molis-work-plugin-ppt";
import { createRiskPlugin } from "@molis-ai/molis-work-plugin-risk";
import { createWorkBriefPlugin } from "@molis-ai/molis-work-plugin-work-brief";
import { createSchedulePlugin } from "@molis-ai/molis-work-plugin-schedule";
import { createShelfPart } from "@molis-ai/molis-work-module-shelf/surface";
import { createTodoPlugin } from "@molis-ai/molis-work-plugin-todo";
import { createWorkflowsPlugin } from "@molis-ai/molis-work-plugin-workflows";

/**
 * Every built-in plugin's runtime definition, and the platform part Shelf's. Since PG-051 a definition carries its own prompts and
 * methods, which the Host registers while it runs; tests that check those texts read them here, one list for all of them.
 */
export const BUILTIN_DEFINITIONS: readonly PluginDefinition[] = [createCogniaPlugin(), createCodingPlugin(), createDatasetPlugin(), createDiffPlugin(), createFeedPlugin(),
  createFormPlugin(), createGitPlugin(), createGoalsPlugin(), createImagesPlugin(), createInboxPlugin(), createIssuesPlugin(), createJellyPlugin(), createLingguangPlugin(),
  createPagesPlugin(), createPptPlugin(), createRiskPlugin(), createSchedulePlugin(), createShelfPart(), createTodoPlugin(), createWorkBriefPlugin(),
  createWorkflowsPlugin()];
