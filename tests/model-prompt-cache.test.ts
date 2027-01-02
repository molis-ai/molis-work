import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { DatabaseSync } from "node:sqlite";
import {
  inspectPromptCacheChoice,
  promptCacheIsClientControlled,
  type ModelProviderRecord,
} from "@molis-ai/molis-work-contracts/services/models";
import { ModelProviderStore, createModelProviderTables } from "@molis-ai/molis-work-service-models";
import { prologueModelConfiguration } from "@molis-ai/molis-work-service-agent-host";
import {
  formatContext,
  renderModelSettingsDocument,
  type ModelSettingsPrimitives,
} from "@molis-ai/molis-work-app-workbench";
import { withPageText } from "./fixtures/page-text.js";

/**
 * 提示缓存是一个**选择**，不是我们替用户做的优化。
 *
 * 三件事在这里立住：没选过就是上游默认的「尽力缓存」（`best-effort`，D-53，BLIND-16），用户可以关掉；
 * 打不开断点的格式上给不了「要求缓存支持」，而且在**保存的时候**就说清楚；
 * 关着的时候一个字段都不往外发。
 */

const p: ModelSettingsPrimitives = {
  readText: (text) => text,
  escape: (value) => String(value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
  icon: (name) => `<i data-icon="${name}"></i>`,
};

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "model-prompt-cache-"));
  const db = new DatabaseSync(join(directory, "catalog.db"));
  createModelProviderTables(db as never);
  const store = new ModelProviderStore({ db: db as never, secrets: { get: () => null } });
  return { directory, db, store };
}

function record(overrides: Partial<ModelProviderRecord> = {}): ModelProviderRecord {
  return {
    provider_id: "minimax",
    display_name: "minimax",
    base_url: "https://api.minimaxi.com/anthropic",
    api_format: "anthropic-messages",
    credential_ref: "connector-connection:fixture:token",
    enabled: true,
    models: [{ model_id: "MiniMax-M3", enabled: true }],
    created_at: "2026-09-20T00:00:00Z",
    updated_at: "2026-09-20T00:00:00Z",
    ...overrides,
  };
}

test("BLIND-16 D-53 没选过就是上游默认的尽力缓存，不是关着", () => {
  const item = fixture();
  try {
    const saved = item.store.upsert({
      credential_ref: "connector-connection:fixture:token",
      provider_id: "minimax", display_name: "minimax",
      base_url: "https://api.minimaxi.com/anthropic", api_format: "anthropic-messages",
    });
    assert.equal(saved.prompt_cache, "best-effort");
    assert.equal(item.store.get("minimax")?.prompt_cache, "best-effort");
  } finally {
    item.db.close();
    rmSync(item.directory, { recursive: true, force: true });
  }
});

test("打不开断点的格式上，「要求缓存支持」在保存时就被拒", () => {
  const item = fixture();
  try {
    assert.throws(
      () => item.store.upsert({
      credential_ref: "connector-connection:fixture:token",
        provider_id: "openai", display_name: "openai",
        base_url: "https://api.openai.com/v1", api_format: "openai-chat-completions",
        prompt_cache: "required",
      }),
      { code: "model_provider.invalid", text_key: "workbench.model-provider-setup.error.cache-unsupported" },
      "等到某次 Run 才失败，用户已经离开那个字段很久了",
    );
    assert.equal(item.store.get("openai"), null, "被拒的配置不能留下半条记录");

    // 「尽量使用缓存」在两种格式上都是合法选择——对面自己做前缀缓存不等于不能选。
    const best = item.store.upsert({
      credential_ref: "connector-connection:fixture:token",
      provider_id: "openai", display_name: "openai",
      base_url: "https://api.openai.com/v1", api_format: "openai-chat-completions",
      prompt_cache: "best-effort",
    });
    assert.equal(best.prompt_cache, "best-effort");
  } finally {
    item.db.close();
    rmSync(item.directory, { recursive: true, force: true });
  }
});

test("换了格式之后，原来合法的档位会重新判一次", () => {
  const item = fixture();
  try {
    item.store.upsert({
      credential_ref: "connector-connection:fixture:token",
      provider_id: "p", display_name: "p", base_url: "https://x.test",
      api_format: "anthropic-messages", prompt_cache: "required",
    });
    assert.throws(
      () => item.store.upsert({
      credential_ref: "connector-connection:fixture:token",
        provider_id: "p", display_name: "p", base_url: "https://x.test",
        api_format: "openai-chat-completions",
      }),
      { code: "model_provider.invalid", text_key: "workbench.model-provider-setup.error.cache-unsupported" },
      "改格式不该让一个已经存着的档位偷偷变成做不到的承诺",
    );
  } finally {
    item.db.close();
    rmSync(item.directory, { recursive: true, force: true });
  }
});

test("关着的时候，启动配置里一个缓存字段都没有", () => {
  const off = prologueModelConfiguration({
    provider: record({ prompt_cache: "off" }),
    model: { model_id: "m", enabled: true },
    api_key: "k",
  });
  assert.equal("prompt_cache" in (off ?? {}), false,
    "关着就该和「没有缓存这回事」完全一样，不多发一个字段");

  const absent = prologueModelConfiguration({
    provider: record(),
    model: { model_id: "m", enabled: true },
    api_key: "k",
  });
  assert.equal(absent?.prompt_cache, "best-effort", "D-53：没写就是默认的尽力缓存");

  const on = prologueModelConfiguration({
    provider: record({ prompt_cache: "best-effort" }),
    model: { model_id: "m", enabled: true },
    api_key: "k",
  });
  assert.equal(on?.prompt_cache, "best-effort");
});

test("设置页在给不了「要求缓存支持」的格式上不摆这个选项", () => {
  const openai = record({
    provider_id: "openai", api_format: "openai-chat-completions", base_url: "https://api.openai.com/v1",
  });
  const html = withPageText("zh", [], () => renderModelSettingsDocument({
    templates: [],
    providers: [openai], health: [], selected_provider_id: "openai", primitives: p,
  }));
  assert.equal(html.includes('data-model-prompt-cache="openai"'), true);
  assert.equal(html.includes('value="required"'), false,
    "摆一个永远选不了的选项，用户学不到任何东西");
  assert.match(html, /这种接口由供应商自动管理前缀缓存，无法选择「要求缓存支持」/);

  const anthropic = withPageText("en", [], () => renderModelSettingsDocument({
    templates: [],
    providers: [record()], health: [], selected_provider_id: "minimax", primitives: p,
  }));
  assert.match(anthropic, /<option value="required">Required \(fail if unsupported\)<\/option>/);
});

test("能不能打开断点是按格式判的，不是按供应商名字", () => {
  assert.equal(promptCacheIsClientControlled("anthropic-messages"), true);
  assert.equal(promptCacheIsClientControlled("openai-chat-completions"), false);
  assert.equal(inspectPromptCacheChoice({ api_format: "anthropic-messages", prompt_cache: "required" }), null);
  assert.equal(inspectPromptCacheChoice({ api_format: "openai-chat-completions", prompt_cache: "off" }), null);
  assert.match(
    inspectPromptCacheChoice({ api_format: "openai-chat-completions", prompt_cache: "required" }) ?? "",
    /prompt cache breakpoints/i,
  );
  // 这一行只是确认上面那个渲染测试用的辅助还在，不是这条的重点。
  assert.equal(typeof formatContext, "function");
});
