// Chat turns of a Claude Code transcript line, shared by the server (chat history) and the search
// worker (session index, text search), so both follow the same rules for what counts as chat.
'use strict';

const CHAT_TEXT_CHARS = 2000; // per turn returned to the chat dialog

// Text of the visible blocks of a message (tool calls, tool results and thinking are skipped).
function messageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(b => b && b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n\n');
}

// Lines Claude Code writes for the user that are not something the user typed.
const NOT_TYPED = /^\s*(<command-|<local-command-|<system-reminder>|<bash-|<task-notification>|Caveat:|\[Request interrupted)/;

// One transcript line -> { role, text, t, id } when it is a user or assistant text turn of the main
// conversation, else null. maxChars cuts the text (the search reads it whole: Infinity).
function chatTurn(line, maxChars = CHAT_TEXT_CHARS) {
  if (!line || !(line.includes('"type":"user"') || line.includes('"type":"assistant"'))) return null;
  let obj;
  try { obj = JSON.parse(line); } catch { return null; }
  if (!obj || (obj.type !== 'user' && obj.type !== 'assistant') || obj.isSidechain || obj.isMeta || obj.isCompactSummary) return null;
  const m = obj.message || {};
  if (obj.type === 'assistant' && m.model === '<synthetic>') return null;
  if (obj.type === 'user' && Array.isArray(m.content) && m.content.some(b => b && b.type === 'tool_result')) return null;
  const text = messageText(m.content).trim();
  if (!text || (obj.type === 'user' && NOT_TYPED.test(text))) return null;
  return { role: obj.type, text: text.slice(0, maxChars), t: Date.parse(obj.timestamp) || null, id: obj.type === 'assistant' ? m.id : null };
}

module.exports = { messageText, chatTurn, NOT_TYPED, CHAT_TEXT_CHARS };
