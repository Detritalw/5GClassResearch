'use strict';

const V2_ASSISTANT_IDS = new Set([8, 9, 18, 49]);
const BOOK_ASSISTANT_IDS = new Set([12, 51, 52]);
const UNSUPPORTED_ASSISTANT_IDS = new Set([55]);

function buildAssistantCompletionRequest({ sessionid, uuid, assistantId, chatId = 0, content, resources = [], deep = 0, webSearch = 0, previousResponseId = '', bookInfo = null } = {}) {
  const id = Number(assistantId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('请选择有效的 AI 助手');
  if (UNSUPPORTED_ASSISTANT_IDS.has(id)) throw new Error('该助手不是通用对话入口，当前没有可验证的生成协议');
  if (!String(sessionid || '').trim() || !String(uuid || '').trim()) throw new Error('AI 对话缺少会话凭据');
  if (typeof content !== 'string' || !content.trim()) throw new Error('请输入对话内容');
  if (!Array.isArray(resources)) throw new Error('AI 对话资源列表格式错误');
  const bookMode = BOOK_ASSISTANT_IDS.has(id);
  if (bookMode && (!bookInfo || typeof bookInfo !== 'object' || Array.isArray(bookInfo))) throw new Error('该助手需要网页教材上下文');
  const host = bookMode ? 'https://aiapi.5gzhike.com' : 'https://aiapiv2.5gzhike.com';
  const path = bookMode ? '/tea/ai/get_completion_v3/' : '/tea/ai/get_completion_v2_openai/';
  const url = new URL(path, host);
  url.search = new URLSearchParams({ sessionid: String(sessionid), uuid: String(uuid), login_client: '6' }).toString();
  const body = {
    chat_id: Number(chatId) || 0,
    assistant_id: id,
    deep: bookMode ? Number(bookInfo.modelType) || 0 : (deep ? 1 : 0),
    web_search: bookMode ? 0 : (webSearch ? 1 : 0),
    content,
    res_list: resources,
    previous_response_id: String(previousResponseId || ''),
  };
  if (bookMode) body.extra_info = { book_info: bookInfo };
  return { url, body };
}

function parseSseFrame(frame) {
  let event = 'message';
  const data = [];
  for (const line of frame.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) continue;
    const separator = line.indexOf(':');
    const field = separator < 0 ? line : line.slice(0, separator);
    const value = separator < 0 ? '' : line.slice(separator + 1).replace(/^ /, '');
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  }
  return data.length ? { event, data: data.join('\n') } : null;
}

async function streamAssistantCompletion({ fetchImpl = fetch, sessionid, uuid, assistantId, signal, onEvent, ...input } = {}) {
  const { url, body } = buildAssistantCompletionRequest({ sessionid, uuid, assistantId, ...input });
  const response = await fetchImpl(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body), signal, redirect: 'error',
  });
  if (!response.ok) throw new Error(`AI 流式请求失败（HTTP ${response.status}）`);
  if (!response.body?.getReader) throw new Error('运行环境不支持读取 AI 流响应');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const cancelReader = () => { reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancelReader, { once: true });
  try {
    while (true) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const { value, done } = await reader.read();
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      let boundary;
      while ((boundary = buffer.match(/\r?\n\r?\n/))) {
        const index = boundary.index;
        const event = parseSseFrame(buffer.slice(0, index));
        buffer = buffer.slice(index + boundary[0].length);
        if (event) await onEvent?.(event);
      }
      if (done) break;
    }
    if (buffer.trim()) {
      const event = parseSseFrame(buffer);
      if (event) await onEvent?.(event);
    }
  } finally {
    signal?.removeEventListener('abort', cancelReader);
    if (signal?.aborted) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

module.exports = { buildAssistantCompletionRequest, parseSseFrame, streamAssistantCompletion, V2_ASSISTANT_IDS, BOOK_ASSISTANT_IDS, UNSUPPORTED_ASSISTANT_IDS };
