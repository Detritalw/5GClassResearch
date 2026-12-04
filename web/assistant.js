// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { randomUUID } = require('node:crypto');
const { ApiError } = require('../api');
const { BOOK_ASSISTANT_IDS, UNSUPPORTED_ASSISTANT_IDS } = require('../ai-stream');
const { id } = require('./classroom');

async function beginAssistant(a, input) {
  const assistantId = id(input.assistantId);
  if (UNSUPPORTED_ASSISTANT_IDS.has(assistantId)) throw new ApiError('该助手没有可验证的对话协议');
  const groups = await a.features.loadAssistantGroups();
  if (!groups.some(g => g.assistant_list.some(item => item.assistant_id === assistantId))) throw new ApiError('请选择当前账号可用的 AI 助手');
  if (typeof input.content !== 'string' || !input.content.trim() || input.content.length > 12000) throw new ApiError('请输入 1 至 12000 字的内容');
  const chatId = input.chatId ? id(input.chatId) : 0;
  const history = chatId ? await a.features.loadAssistantHistoryMessages(chatId) : [];
  const previous = [...history].reverse().find(h => h.previous_response_id);
  let resources = [], attachedBook = null;
  if (a.aiAttachments) ({ resources, bookInfo: attachedBook } = a.aiAttachments(input.resourceIds, input.contextToken));
  const historyBook = BOOK_ASSISTANT_IDS.has(assistantId) ? [...history].reverse().find(h => h.extra_info?.book_info)?.extra_info.book_info : null;
  const bookInfo = attachedBook || historyBook || null;
  if (BOOK_ASSISTANT_IDS.has(assistantId) && !bookInfo) throw new ApiError('此教辅助手需要教材上下文，请选择教材章节或已有教材会话');
  return { assistantId, bookInfo, resources, chatId, previousResponseId: previous?.previous_response_id || '', content: input.content.trim(), deep: input.deep === true, webSearch: input.webSearch === true };
}

async function streamAssistant(a, input, res) {
  const abort = new AbortController();
  const stop = () => abort.abort();
  res.once('close', stop);
  const timer = setTimeout(stop, 240000);
  timer.unref();
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const send = data => { if (!res.destroyed) res.write('data: ' + JSON.stringify(data) + '\n\n'); };
  const heartbeat = setInterval(() => { if (!res.destroyed) res.write(': working\n\n'); }, 15000);
  heartbeat.unref();
  let content = '', reasoningContent = '', chatId = input.chatId, previousResponseId = '', complete = false;
  try {
    await a.features.streamAssistantCompletion({ ...input, signal: abort.signal, onEvent: e => {
      if (e.event === 'error') throw new ApiError('AI 服务返回错误，回复未保存');
      if (e.data === '[DONE]') { complete = true; return; }
      const v = JSON.parse(e.data);
      if (typeof v.content === 'string') content += v.content;
      if (typeof v.reasoning_content === 'string') reasoningContent += v.reasoning_content;
      if (content.length + reasoningContent.length > 250000) throw new ApiError('回复超过网页可保存的长度');
      if (Number(v.chat_id) > 0) chatId = Number(v.chat_id);
      if (typeof v.p_r_id === 'string') previousResponseId = v.p_r_id;
      send({ content: v.content, reasoning: v.reasoning_content });
    } });
    if (!complete || !chatId || !content.trim()) throw new ApiError('回复未完整生成或缺少会话 ID，回复未保存');
    const key = randomUUID(), drafts = a.assistantDrafts ||= new Map();
    while (drafts.size >= 10) drafts.delete(drafts.keys().next().value);
    drafts.set(key, { assistantId: input.assistantId, bookInfo: input.bookInfo, chatId, content, reasoningContent, previousResponseId, expires: Date.now() + 1800000 });
    send({ draft: key, chatId });
  } catch (error) { send({ error: abort.signal.aborted ? '生成已停止，回复未保存' : error instanceof ApiError ? error.message : '生成失败，回复未保存' }); }
  finally { clearTimeout(timer); clearInterval(heartbeat); res.off('close', stop); if (!res.destroyed) res.end(); }
}
module.exports = { beginAssistant, streamAssistant };
