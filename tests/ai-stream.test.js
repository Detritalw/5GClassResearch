'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildAssistantCompletionRequest, parseSseFrame, streamAssistantCompletion } = require('../ai-stream');

test('completion request follows captured V2 and book-assistant contracts', () => {
  const base = { sessionid: 's id', uuid: 'u/1', assistantId: 4, chatId: 0, content: '问题', resources: [{ id: 2 }], deep: true, webSearch: true };
  const v2 = buildAssistantCompletionRequest(base);
  assert.equal(v2.url.origin, 'https://aiapiv2.5gzhike.com');
  assert.equal(v2.url.pathname, '/tea/ai/get_completion_v2_openai/');
  assert.deepEqual(Object.fromEntries(v2.url.searchParams), { sessionid: 's id', uuid: 'u/1', login_client: '6' });
  assert.deepEqual(v2.body, { chat_id: 0, assistant_id: 4, deep: 1, web_search: 1, content: '问题', res_list: [{ id: 2 }], previous_response_id: '' });
  for (const assistantId of [8, 9, 18, 49]) {
    const generic = buildAssistantCompletionRequest({ ...base, assistantId });
    assert.equal(generic.url.pathname, '/tea/ai/get_completion_v2_openai/');
    assert.equal('extra_info' in generic.body, false);
  }
  for (const assistantId of [12, 51, 52]) {
    assert.throws(() => buildAssistantCompletionRequest({ ...base, assistantId }), /教材上下文/);
    const bookInfo = { modelType: 3, book_id: 9 };
    const book = buildAssistantCompletionRequest({ ...base, assistantId, bookInfo });
    assert.equal(book.url.origin, 'https://aiapi.5gzhike.com');
    assert.equal(book.url.pathname, '/tea/ai/get_completion_v3/');
    assert.equal(book.body.web_search, 0);
    assert.equal(book.body.deep, 3);
    assert.deepEqual(book.body.extra_info, { book_info: bookInfo });
  }
  assert.throws(() => buildAssistantCompletionRequest({ ...base, assistantId: 55 }), /没有可验证的生成协议/);
});

test('SSE frames preserve named events, multiline data, and comments', () => {
  assert.deepEqual(parseSseFrame(': ping\nevent: step\ndata: {"status":\ndata: "active"}'), { event: 'step', data: '{"status":\n"active"}' });
  assert.deepEqual(parseSseFrame('data: [DONE]'), { event: 'message', data: '[DONE]' });
  assert.equal(parseSseFrame(': keepalive'), null);
});

test('stream client sends exact JSON and incrementally emits decoded frames', async () => {
  const chunks = ['event: message\ndata: {"content":"你', '好","references":[]}\n\n', 'data: [DONE]\n\n'];
  const encoder = new TextEncoder();
  let request;
  const events = [];
  await streamAssistantCompletion({
    sessionid: 's', uuid: 'u', assistantId: 4, content: '你好', fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, status: 200, body: new ReadableStream({ start(controller) { chunks.forEach(chunk => controller.enqueue(encoder.encode(chunk))); controller.close(); } }) };
    },
    onEvent: event => events.push(event),
  });
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.headers.Accept, 'text/event-stream');
  assert.deepEqual(JSON.parse(request.options.body), { chat_id: 0, assistant_id: 4, deep: 0, web_search: 0, content: '你好', res_list: [], previous_response_id: '' });
  assert.deepEqual(events, [{ event: 'message', data: '{"content":"你好","references":[]}' }, { event: 'message', data: '[DONE]' }]);
});

test('stream rejects HTTP failures and cancels an aborted reader', async () => {
  await assert.rejects(streamAssistantCompletion({
    sessionid: 's', uuid: 'u', assistantId: 4, content: 'x',
    fetchImpl: async () => ({ ok: false, status: 503 }),
  }), /HTTP 503/);

  const controller = new AbortController();
  let cancelled = false;
  await assert.rejects(streamAssistantCompletion({
    sessionid: 's', uuid: 'u', assistantId: 4, content: 'x', signal: controller.signal,
    fetchImpl: async () => ({ ok: true, status: 200, body: new ReadableStream({
      pull() { controller.abort(); },
      cancel() { cancelled = true; },
    }) }),
  }), error => error.name === 'AbortError');
  assert.equal(cancelled, true);
});
