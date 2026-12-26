import type { NotificationChannelDeclaration, PluginNotificationClient, PluginNotificationPost } from "@molis-ai/molis-work-contracts/platform/notifications";
import { type ActionCallContext, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors, type PluginInstanceRecord, type PluginManifest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OwnedTextRef, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { assertCapturedPluginActionCurrent, awaitPluginEffect, currentPluginInvocation, pluginInvocationReadOnly } from "@molis-ai/molis-work-plugin-runtime";
import { ownedTextRef, pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { InstallationDirectoryClient } from "../installed-stage-identity.js";
import { NOTIFICATIONS_WRITE_PERMISSION } from "../plugin-callers.js";
import { withPersonNotices } from "./person-notices.js";

/** The kind a plugin says something under: only one its own Manifest declares (S-notification-source). */
export function declaredChannel(manifest: Pick<PluginManifest, "notifications" | "name">, channelId: unknown): NotificationChannelDeclaration {
  const channel = manifest.notifications?.channels.find(one => one.channel_id === channelId);
  if (!channel) throw pluginErrors.notification_channel_not_declared(`${manifest.name} does not declare notification kind ${String(channelId)} in notifications.channels`, { key: "common.error.invalid" });
  return channel;
}

/** What a plugin says itself is kept apart by its key from what the Host says for it. */
const OWN_KEY = "own:";
const invalid = (field: string) => new ActionError("actions.input_invalid", `Invalid notification field: ${field}`, { text_key: "common.error.invalid" });
const filled = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/**
 * `services.notifications`: a plugin tells the person something, straight into their notifications. Its identity, where it is said and that
 * the level is the person's are the Host's stamp; the plugin names only one of its own kinds, the occurrence, the words and what to open.
 * Asked again right before each write: the plugin still runs in this generation, and the call it is in can write. Telling also takes the
 * permission, held by the plugin and declared by a concurrent action or job. Taking down does not: like `services.due.cancel`, it only ends
 * what this plugin said here itself, so whatever deletes the object can do it.
 */
export function pluginNotificationsFor(manifest: PluginManifest, context: PluginStartContext, home: string | undefined, projectId: string,
  assertActive: () => void, record: () => PluginInstanceRecord | null, installations?: InstallationDirectoryClient): PluginNotificationClient | undefined {
  if (home === undefined) return undefined;
  const generation = record()?.installation_generation, owner = pluginTextOwner(manifest);
  const check = (scope: ReturnType<typeof currentPluginInvocation>, tells: boolean) => {
    assertActive(); if (tells) context.requireGrant(NOTIFICATIONS_WRITE_PERMISSION);
    const current = record();
    if (!generation || current?.installation_generation !== generation || current.state !== "running") {
      throw new ActionError("actions.forbidden", "Notification sender stopped or lost permission", { text_key: "common.error.forbidden" });
    }
    if (!scope || scope.caller.project_id !== projectId || pluginInvocationReadOnly(scope)) {
      throw new ActionError("actions.forbidden", "Notifications require a writable call in the current project", { text_key: "common.error.forbidden" });
    }
    assertCapturedPluginActionCurrent(scope, context);
    if (tells && ("definition" in scope && (scope.definition.action.scheduling !== "concurrent" || !scope.definition.action.permissions.includes(NOTIFICATIONS_WRITE_PERMISSION))
      || "job" in scope && !(scope.caller as ActionCallContext).permissions.includes(NOTIFICATIONS_WRITE_PERMISSION))) throw new ActionError("actions.forbidden", "Notification sender lacks a concurrent action or job with write permission", { text_key: "common.error.forbidden" });
  };
  /** The person's own words as they are; the plugin's sentence bound to its own dictionary. */
  const words = (value: string | TextRef, field: string): OwnedTextRef => {
    if (typeof value !== "string") return ownedTextRef(value, owner);
    if (!filled(value)) throw invalid(field);
    return { literal: value };
  };
  const target = (open: PluginNotificationPost["open"]) => {
    if (open === undefined) return {};
    if (!filled(open.id)) throw invalid("open.id");
    if (!filled(open.title)) throw invalid("open.title");
    if (open.surface !== manifest.plugin_uuid && !installations?.list().some(item => item.plugin_id === open.surface)) {
      throw new ActionError("actions.input_invalid", "Notification target is not installed in this project", { text_key: "workbench.plugin-notification.error.target-missing" });
    }
    return { open: { surface: open.surface, id: open.id, title: open.title, project_id: projectId } };
  };
  // Each call waits for its own caller's check, so a later one may write first. What counts is the order they were asked in: taking down
  // reaches what was asked to be told before it, though not written yet, and nothing that was asked after it.
  const telling = new Set<{ readonly about: string | undefined; readonly key: string; over?: true }>(), taking = new Set<{ readonly about: string; readonly keep: string[] }>();
  /** Writes once the call's effect is allowed; everything is asked again after the wait. */
  const write = async <T>(tells: boolean, run: () => T): Promise<T> => {
    const scope = currentPluginInvocation();
    check(scope, tells);
    await awaitPluginEffect();
    check(scope, tells);
    return run();
  };
  return Object.freeze<PluginNotificationClient>({
    async send(input) {
      check(currentPluginInvocation(), true);
      if (!filled(input.key)) throw invalid("key");
      const channel = declaredChannel(manifest, input.channel_id);
      // Only what is about an object can be taken down, and what waits stands until it is.
      if (input.waits !== undefined && (input.waits !== true || input.open === undefined)) throw invalid("waits");
      const content = { text: words(input.title, "title"), ...(input.body === undefined ? {} : { detail: words(input.body, "body") }), ...target(input.open) };
      const one: { readonly about: string | undefined; readonly key: string; over?: true } = { about: input.open?.id, key: input.key }, earlier = [...taking].filter(({ about }) => about === one.about);
      telling.add(one);
      try {
        const { notification_id, outcome } = await write(true, () => withPersonNotices(home, true, notices => {
          const receipt = notices.say({ plugin_id: manifest.plugin_uuid, install_id: context.install_id, partition_id: projectId }, channel, content, OWN_KEY + input.key, input.waits);
          if (one.over) notices.all.close({ notification_id: receipt.notification_id }, "over");
          // The same said again is not news: it goes with what was said before.
          if (receipt.outcome !== "same") for (const { keep } of earlier) keep.push(receipt.notification_id);
          return receipt;
        })!);
        return Object.freeze({ notification_id, outcome });
      } finally { telling.delete(one); }
    },
    async settle({ id, key_prefix }) {
      if (!filled(id)) throw invalid("id");
      if (key_prefix !== undefined && !filled(key_prefix)) throw invalid("key_prefix");
      const one = { about: id, keep: [] as string[] }, earlier = [...telling].filter(({ about, key }) => about === id && key.startsWith(key_prefix ?? ""));
      taking.add(one);
      try {
        await write(false, () => {
          withPersonNotices(home, false, notices => notices.all.close({ owner_id: manifest.plugin_uuid, partition_id: projectId, object_id: id, ...(key_prefix === undefined ? {} : { key_prefix: OWN_KEY + key_prefix }), keep: one.keep }, "over"));
          for (const told of earlier) told.over = true;
        });
      } finally { taking.delete(one); }
    },
  });
}
