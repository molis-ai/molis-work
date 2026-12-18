import { agentConversationActions as actions } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import type { AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentCallPorts, Call, Register } from "./capability-ports.js";
import { conversationText } from "./conversation-text.js";
import { agentErrors } from "./errors.js";

/** A conversation's goal, step pause and sessions, for the plugin that owns it (agent-conversations). */
export function registerConversationActions<C extends Call>(register: Register<C>, ports: AgentCallPorts<C>): Array<() => void> {
  const own = async (call: C, session: AgentSessionRef) => {
    if (!ports.pluginFor(call)) throw ports.denied();
    const capability = ports.agentHost(call).adapter(session.runtime_id).conversation;
    if (!capability) throw agentErrors.capability_unavailable("Runtime keeps no conversation state", { key: "common.error.invalid" });
    await ports.readScopedSession(call, session);
    return capability;
  };
  return [
    register(actions.read, async (call, { session }) => (await own(call, session)).read(session)),
    register(actions.setGoal, async (call, { session, goal }) => {
      const conversation = await own(call, session);
      await conversation.setGoal(session, goal);
      return conversation.read(session);
    }),
    register(actions.closeGoal, async (call, { session }) => {
      const conversation = await own(call, session);
      await conversation.closeGoal(session);
      return conversation.read(session);
    }),
    register(actions.setStepPause, async (call, { session, mode }) => {
      const conversation = await own(call, session);
      await conversation.setStepPause(session, mode);
      return conversation.read(session);
    }),
    register(actions.continue, async (call, { session }) => (await own(call, session)).continue(session)),
    register(actions.fork, async (call, { session, run_id }) => (await own(call, session)).fork(session, run_id)),
    register(actions.ask, async (call, { session, question, earlier = [] }) => {
      const adapter = ports.agentHost(call).adapter(session.runtime_id);
      if (!ports.pluginFor(call)) throw ports.denied();
      await ports.readScopedSession(call, session);
      const tasks = (await adapter.conversationBoard?.read(session))?.tasks.map(({ title, state }) => ({ title, state })) ?? [];
      return { answer: await ports.answerAside(call, { question, earlier, tasks, conversation: await conversationText(adapter, session) }) };
    }),
  ];
}
