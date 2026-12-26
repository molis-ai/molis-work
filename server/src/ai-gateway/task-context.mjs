// Display-only metadata. Prompt selection and pricing always use the original request.
const kinds = new Set(['CHAT', 'TASK', 'DOCUMENT', 'SUMMARY', 'TITLE', 'MEMORY', 'REVIEW', 'SYSTEM', 'OTHER']);
const actions = new Map([
  ['assistant.work-title', 'TITLE'], ['memory.extractor', 'MEMORY'], ['memory.compactor', 'MEMORY'],
  ['computer.action-risk', 'SYSTEM'], ['ending.review', 'REVIEW'], ['date.parse', 'SYSTEM'],
]);

// Team invocations originate in team chat. A standalone helper has its own type.
export function teamChatTask({ taskId, promptId }) {
  const callType = actions.get(promptId) ?? 'CHAT';
  return { taskId, taskType: taskId ? 'CHAT' : callType, callType };
}

function personalTitle(value) {
  if (!value || value.length > 960) return undefined;
  try {
    const title = decodeURIComponent(value).trim();
    if (title && [...title].length <= 80 && !/[\u0000-\u001f\u007f-\u009f]/u.test(title)) return title;
  } catch {
    // Ignore malformed metadata without failing a valid model request.
  }
  return undefined;
}

export function billingTaskContext(headers, taskId, purpose, ownerKind) {
  const root = headers.get('X-Molis-Task-Type');
  const call = headers.get('X-Molis-Call-Type');
  const action = actions.get(purpose);
  if (!taskId && !action && !kinds.has(root)) return undefined;
  const taskType = kinds.has(root) ? root : taskId ? 'OTHER' : action;
  const callType = action ?? (kinds.has(call) ? call : taskType);
  const taskDetail = ownerKind === 'USER' && taskId && kinds.has(root)
    ? personalTitle(headers.get('X-Molis-Task-Detail')) : undefined;
  return { taskId, taskType, callType, ...(taskDetail ? { taskDetail } : {}) };
}
