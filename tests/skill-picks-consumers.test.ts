import assert from "node:assert/strict";
import test from "node:test";
import { browserModule } from "./fixtures/workbench-browser-module.js";

// P1-18 / SKL-11: the plugin frame IPC entry (`pageSkillPicks`) accepts the round's consumer from
// the Assistant, a plugin Agent, and any plugin's declared scene (via `isPluginSceneName`), and
// rejects reserved platform names (`both`, `common`), malformed strings, and non-strings.
test("SKL-11: pageSkillPicks accepts assistant, agent, and valid plugin scene names and rejects every other consumer", () => {
  const doc = new EventTarget();
  const opened: Array<{ reply: string; consumer: string; box: { x: number; y: number; width: number; height: number } }> = [];
  doc.addEventListener("molis:skill-pick-open", event => {
    opened.push((event as CustomEvent).detail);
  });
  const posted: unknown[] = [];
  const port = { postMessage(message: unknown) { posted.push(message); } };
  const scope = {
    alive: true,
    visible: true,
    listen(target: EventTarget, type: string, listener: EventListener) {
      target.addEventListener(type, listener);
    },
    own() {},
  };
  const frame = { getBoundingClientRect: () => ({ left: 100, top: 50 }) };

  const { pageSkillPicks } = browserModule("plugin-frame/pickers", {
    document: doc,
    CustomEvent,
    EventTarget,
  }) as {
    pageSkillPicks: (
      port: unknown,
      scope: unknown,
      frame: unknown,
      pageId: string,
      consumeGesture: () => boolean,
    ) => (message: Record<string, unknown>) => void;
  };

  const receive = pageSkillPicks(port, scope, frame, "page-1", () => true);
  const baseMessage = {
    type: "skill-pick",
    reply: "r-1",
    picks: [{ name: "Skill A", picked: "auto", ref: { install_id: "i", skill_id: "s" } }],
    index: 0,
    box: { x: 10, y: 20, width: 80, height: 30 },
  };

  // 4 accepted consumers: assistant, agent, and valid plugin scene names.
  for (const consumer of ["assistant", "agent", "coding", "writing-room"]) {
    opened.length = 0;
    receive({ ...baseMessage, consumer });
    assert.equal(opened.length, 1, `consumer ${consumer} must open skill-pick panel`);
    assert.equal(opened[0]!.consumer, consumer);
    assert.deepEqual({ ...opened[0]!.box }, { x: 110, y: 70, width: 80, height: 30 });
    // Verify skill-redo routes back to the frame port for the opened reply token.
    posted.length = 0;
    doc.dispatchEvent(new CustomEvent("molis:skill-redo", {
      detail: { reply: opened[0]!.reply, named: [{ ref: { install_id: "i", skill_id: "s" }, name: "Skill A" }] },
    }));
    assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{
      type: "skill-redo",
      reply: "r-1",
      named: [{ ref: { install_id: "i", skill_id: "s" }, name: "Skill A" }],
    }]);
  }

  // 9 rejected consumers: reserved platform words ("both", "common"), malformed strings, and non-strings.
  for (const consumer of ["both", "common", "Coding", "1abc", "has space", "", 1, null, undefined]) {
    opened.length = 0;
    receive({ ...baseMessage, consumer });
    assert.equal(opened.length, 0, `consumer ${String(consumer)} must be rejected`);
  }
});
