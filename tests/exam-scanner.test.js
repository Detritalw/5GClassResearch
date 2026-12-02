'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { ExamScannerClient, DEFAULT_URL, decodeScanImage } = require('../exam-scanner');

class MockSocket extends EventEmitter {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  constructor(url, responder = () => ({})) {
    super();
    this.url = url;
    this.readyState = MockSocket.OPEN;
    this.responder = responder;
    this.sent = [];
    queueMicrotask(() => this.emit('open'));
  }

  send(raw) {
    const message = JSON.parse(raw);
    this.sent.push(message);
    queueMicrotask(() => {
      const reply = this.responder(message, this.sent.length);
      if (reply !== null) this.emit('message', Buffer.from(JSON.stringify({ ...reply, func: message.func, iden: message.iden, ret: reply.ret ?? 0 })));
    });
  }

  close() { this.readyState = MockSocket.CLOSED; this.emit('close'); }
}

function factory(responder) {
  const sockets = [];
  const WebSocketImpl = class extends MockSocket {
    constructor(url) { super(url, responder); sockets.push(this); }
  };
  Object.assign(WebSocketImpl, { OPEN: MockSocket.OPEN, CLOSING: MockSocket.CLOSING });
  return { WebSocketImpl, sockets };
}

test('exam scanner connects to HGWebService, initializes and selects the requested device', async () => {
  const mock = factory(message => {
    if (message.func === 'is_device_init') return { ret: 0 };
    if (message.func === 'get_curr_device_name') return { ret: 0, device_name: 'Old' };
    if (message.func === 'get_device_name_list') return { device_name_list: ['Old', 'ADF'] };
    return {};
  });
  const scanner = new ExamScannerClient({ WebSocketImpl: mock.WebSocketImpl });
  assert.equal(await scanner.connect('ADF'), 'ADF');
  assert.equal(mock.sockets[0].url, DEFAULT_URL);
  assert.deepEqual(mock.sockets[0].sent.map(item => item.func), ['is_device_init', 'get_curr_device_name', 'get_device_name_list', 'close_device', 'open_device']);
  assert.deepEqual(mock.sockets[0].sent.at(-1), { device_name: 'ADF', func: 'open_device', iden: mock.sockets[0].sent.at(-1).iden });
  scanner.close();
});

test('exam scan configures the device and captures start_scan id for events', async () => {
  let onEvent;
  const mock = factory(message => {
    if (message.func === 'get_global_config') return { dpi: 300, func: 'ignored', ret: 0 };
    if (message.func === 'get_device_name_list') return { device_name_list: ['ADF'] };
    return {};
  });
  const scanner = new ExamScannerClient({ WebSocketImpl: mock.WebSocketImpl, onEvent: event => { onEvent = event; } });
  await scanner.connect('ADF');
  await scanner.startScan();
  const messages = mock.sockets[0].sent;
  assert.deepEqual(messages.slice(-4).map(item => item.func), ['get_global_config', 'set_global_config', 'set_device_param', 'start_scan']);
  assert.deepEqual(messages.at(-3), { dpi: 300, file_name_prefix: '', file_name_mode: 'folder_time_img_order', func: 'set_global_config', iden: messages.at(-3).iden });
  assert.deepEqual(messages.at(-2).device_param, [{ name: '镜头脏污检测', value: true }]);
  assert.equal(messages.at(-1).local_save, true);
  const scanId = messages.at(-1).iden;
  mock.sockets[0].emit('message', Buffer.from(JSON.stringify({ func: 'scan_begin', iden: scanId, ret: 0 })));
  mock.sockets[0].emit('message', Buffer.from(JSON.stringify({ func: 'scan_end', iden: scanId, ret: 0 })));
  assert.equal(onEvent.func, 'scan_end');
  assert.equal(scanner.scanning, false);
  scanner.close();
});

test('exam scan ZIP creates an isolated image batch and verifies its final contents', async () => {
  let counts = 0;
  const mock = factory(message => {
    if (message.func === 'new_batch') return { batch_id: 'batch-7' };
    if (message.func === 'get_curr_batch_id') return { batch_id: 'batch-7' };
    if (message.func === 'get_image_count') return { image_count: counts++ === 0 ? 0 : 2 };
    if (message.func === 'make_zip_file') return { zip_path: '/tmp/output.zip', zip_base64: 'UEsDBA==' };
    return {};
  });
  const scanner = new ExamScannerClient({ WebSocketImpl: mock.WebSocketImpl });
  await scanner.connect('ADF');
  const result = await scanner.makeScanZip(['/scan/0.jpg', '/scan/1.png']);
  assert.deepEqual(result, { path: '/tmp/output.zip', base64: 'UEsDBA==', batchId: 'batch-7' });
  const commands = mock.sockets[0].sent.slice(3);
  assert.deepEqual(commands.map(item => item.func), ['new_batch', 'get_image_count', 'insert_local_image', 'insert_local_image', 'get_curr_batch_id', 'get_image_count', 'make_zip_file']);
  assert.deepEqual(commands[2], { image_path: '/scan/0.jpg', insert_pos: -1, image_tag: '', func: 'insert_local_image', iden: commands[2].iden });
  assert.deepEqual(commands.at(-1).image_index_list, [0, 1]);
  scanner.close();
});

test('exam scan ZIP refuses a changed batch, non-empty batch and duplicate image paths', async () => {
  const mock = factory(message => {
    if (message.func === 'new_batch') return { batch_id: 'batch-7' };
    if (message.func === 'get_curr_batch_id') return { batch_id: 'other' };
    if (message.func === 'get_image_count') return { image_count: 0 };
    return {};
  });
  const scanner = new ExamScannerClient({ WebSocketImpl: mock.WebSocketImpl });
  await scanner.connect('ADF');
  await assert.rejects(scanner.makeScanZip(['/scan/a.jpg', '/scan/a.jpg']), /路径重复/);
  await assert.rejects(scanner.makeScanZip(['/scan/a.jpg']), /批次已切换/);
  scanner.close();
  const occupied = factory(message => message.func === 'get_image_count' ? { image_count: 1 } : { batch_id: 'batch-8' });
  const other = new ExamScannerClient({ WebSocketImpl: occupied.WebSocketImpl });
  await other.connect('ADF');
  await assert.rejects(other.makeScanZip(['/scan/a.jpg']), /不是空批次/);
  other.close();
});

test('exam scanner ignores mismatched replies and rejects command failures', async () => {
  let ignore = false;
  const mock = factory(message => {
    if (ignore) return null;
    if (message.func === 'is_device_init') return { ret: 0 };
    if (message.func === 'get_curr_device_name') return { ret: 1 };
    if (message.func === 'get_device_name_list') return { device_name_list: [] };
    return { ret: 9, err_info: 'device busy' };
  });
  const scanner = new ExamScannerClient({ WebSocketImpl: mock.WebSocketImpl, timeout: 20 });
  const events = [];
  scanner.onEvent = event => events.push(event);
  await scanner.connect('');
  await assert.rejects(scanner.request('probe'), /device busy/);
  ignore = true;
  await assert.rejects(scanner.request('stuck'), /响应超时/);
  assert.equal(scanner.socket, null);
  assert.equal(events.at(-1).func, 'disconnected');
});

test('exam scanner image callback validates base64, extension and image magic', () => {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2]);
  const image = decodeScanImage({ image_path: 'C:\\scan\\page.png', image_base64: png.toString('base64') }, 0);
  assert.equal(image.name, 'page.png');
  assert.deepEqual(image.buffer, png);
  assert.throws(() => decodeScanImage({ image_path: '/scan/page.exe', image_base64: png.toString('base64') }, 0), /格式无效/);
  assert.throws(() => decodeScanImage({ image_path: '/scan/page.png', image_base64: 'not base64!' }, 0), /Base64 无效/);
});
