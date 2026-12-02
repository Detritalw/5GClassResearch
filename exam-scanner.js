'use strict';

const DEFAULT_URL = 'ws://127.0.0.1:38999/';
const DEFAULT_TIMEOUT = 15000;
const ALLOWED_RET_ZERO = new Set(['is_device_init', 'get_curr_device_name', 'is_device_scanning']);
const IMAGE_LIMIT = 20 * 1024 * 1024;

function decodeScanImage(event, index) {
  const path = require('node:path');
  const imagePath = event?.image_path;
  const name = typeof imagePath === 'string' ? imagePath.split(/[\\/]/).pop() : '';
  if (!name || name === '.' || name === '..' || /[\u0000-\u001f:]/.test(name) || !Number.isInteger(index) || index < 0) throw new Error('扫描回调缺少有效图片文件名');
  if (typeof event.image_base64 !== 'string' || !event.image_base64.trim()) throw new Error('扫描回调缺少图片内容，请确认扫描服务支持 Base64');
  const encoded = event.image_base64.replace(/^data:[^,]*;base64,/i, '').replace(/\s/g, '');
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw new Error('扫描图片 Base64 无效');
  const buffer = Buffer.from(encoded, 'base64');
  if (!buffer.length || buffer.length > IMAGE_LIMIT) throw new Error('扫描图片为空或超过 20MB');
  const extension = path.extname(name).toLowerCase();
  const valid = extension === '.png' ? buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : ['.jpg', '.jpeg'].includes(extension) ? buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer.at(-2) === 0xff && buffer.at(-1) === 0xd9
      : extension === '.bmp' ? buffer.length >= 2 && buffer.subarray(0, 2).toString() === 'BM'
        : ['.tif', '.tiff'].includes(extension) && buffer.length >= 4 && (buffer.subarray(0, 4).equals(Buffer.from([0x49, 0x49, 0x2a, 0])) || buffer.subarray(0, 4).equals(Buffer.from([0x4d, 0x4d, 0, 0x2a])));
  if (!valid) throw new Error('扫描图片格式无效，仅支持有效 PNG/JPG/BMP/TIF');
  return { index, name, path: imagePath, extension: extension === '.jpeg' ? '.jpg' : extension, buffer };
}

class ExamScannerClient {
  constructor({ WebSocketImpl, url = DEFAULT_URL, timeout = DEFAULT_TIMEOUT, onEvent = () => {} } = {}) {
    if (typeof WebSocketImpl !== 'function') throw new Error('Exam scanner WebSocket implementation is required');
    this.WebSocketImpl = WebSocketImpl;
    this.url = url;
    this.timeout = timeout;
    this.onEvent = onEvent;
    this.socket = null;
    this.pending = new Map();
    this.sequence = 0;
    this.prefix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    this.activeScanId = null;
    this.scanning = false;
    this.deviceName = '';
    this.deviceNames = [];
    this.closed = false;
  }

  async connect(preferredName = '') {
    if (this.socket) this.close();
    this.closed = false;
    const socket = new this.WebSocketImpl(this.url);
    this.socket = socket;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连接 HGWebService 超时，请确认 WebSDK 已启动')), this.timeout);
      socket.once('open', () => { clearTimeout(timer); resolve(); });
      socket.once('error', error => { clearTimeout(timer); reject(error); });
      socket.once('close', () => { clearTimeout(timer); reject(new Error('HGWebService 连接已关闭')); });
    });
    socket.on('message', raw => this.receive(raw));
    socket.on('error', error => this.fail(error));
    socket.on('close', () => this.fail(new Error('扫描服务连接已断开')));
    return this.checkDevice(preferredName);
  }

  async checkDevice(preferredName = '') {
    const initialized = await this.request('is_device_init');
    if (initialized.ret !== 0) await this.request('init_device');
    const current = await this.request('get_curr_device_name');
    const available = await this.request('get_device_name_list');
    this.deviceNames = Array.isArray(available.device_name_list) ? available.device_name_list.filter(name => typeof name === 'string') : [];
    this.deviceName = '';
    if (!preferredName || !this.deviceNames.includes(preferredName)) return '';
    if (current.ret !== 0 || current.device_name !== preferredName) {
      if (current.ret === 0 && current.device_name) await this.request('close_device');
      await this.request('open_device', { device_name: preferredName });
    }
    this.deviceName = preferredName;
    return this.deviceName;
  }

  nextId() { return `${this.prefix}-${++this.sequence}`; }

  request(func, params = {}) {
    const socket = this.socket;
    if (!socket || socket.readyState !== this.WebSocketImpl.OPEN) return Promise.reject(new Error('扫描服务未连接'));
    if (this.pending.has(func)) return Promise.reject(new Error('扫描命令正在执行，请稍候'));
    const iden = this.nextId();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new Error(`扫描服务响应超时（${func}）`)), this.timeout);
      this.pending.set(func, { iden, resolve, reject, timer });
      if (func === 'start_scan') this.activeScanId = iden;
      try { socket.send(JSON.stringify({ ...params, func, iden })); }
      catch (error) { this.fail(error); }
    });
  }

  receive(raw) {
    let event;
    try { event = JSON.parse(String(raw)); } catch { return this.fail(new Error('HGWebService 返回了无效 JSON')); }
    if (!event || typeof event.func !== 'string') return this.fail(new Error('HGWebService 返回了无效消息'));
    const pending = this.pending.get(event.func);
    if (pending && pending.iden === event.iden) {
      clearTimeout(pending.timer);
      this.pending.delete(event.func);
      if (typeof event.ret !== 'number' || !Number.isFinite(event.ret)) return pending.reject(new Error(`扫描服务响应格式错误（${event.func}）`));
      if (event.ret === 0 || ALLOWED_RET_ZERO.has(event.func)) return pending.resolve(event);
      return pending.reject(Object.assign(new Error(event.err_info || `扫描命令失败（${event.func}）`), { scannerErrorInfo: event.err_info }));
    }
    if (event.func === 'device_remove') {
      if (!this.deviceName || !event.device_name || event.device_name === this.deviceName) this.fail(new Error('扫描仪已断开，请检查连接'));
      return;
    }
    if (this.scanning && this.activeScanId && event.iden === this.activeScanId && ['scan_begin', 'scan_image', 'scan_info', 'scan_end'].includes(event.func)) {
      if (event.func === 'scan_end') { this.scanning = false; this.activeScanId = null; }
      else if ((event.ret != null && event.ret !== 0) || event.func === 'scan_info' && event.is_error) { this.activeScanId = null; }
      this.onEvent(event);
    }
  }

  async startScan() {
    if (!this.deviceName) throw new Error('尚未选择扫描仪');
    if (this.scanning) throw new Error('扫描尚未结束');
    this.scanning = true;
    try {
      const config = await this.request('get_global_config');
      for (const key of ['func', 'iden', 'ret', 'err_info']) delete config[key];
      await this.request('set_global_config', { ...config, file_name_prefix: '', file_name_mode: 'folder_time_img_order' });
      await this.request('set_device_param', { device_param: [{ name: '镜头脏污检测', value: true }] });
      await this.request('start_scan', { local_save: true, get_base64: true });
    } catch (error) {
      this.scanning = false;
      this.activeScanId = null;
      throw error;
    }
  }

  async makeScanZip(imagePaths) {
    if (!Array.isArray(imagePaths) || !imagePaths.length || imagePaths.some(item => typeof item !== 'string' || !item.trim())) throw new Error('未收到有效扫描图片，无法生成 ZIP');
    const normalized = imagePaths.map(item => item.replace(/\\/g, '/').toLowerCase());
    if (new Set(normalized).size !== normalized.length) throw new Error('扫描图片路径重复，无法生成 ZIP');
    const created = await this.request('new_batch');
    if (typeof created.batch_id !== 'string' || !created.batch_id.trim()) throw new Error('扫描服务未返回有效图像批次');
    const initial = await this.request('get_image_count');
    if (initial.image_count !== 0) throw new Error('扫描图像批次不是空批次，无法生成 ZIP');
    for (const imagePath of imagePaths) await this.request('insert_local_image', { image_path: imagePath, insert_pos: -1, image_tag: '' });
    const current = await this.request('get_curr_batch_id');
    if (current.batch_id !== created.batch_id) throw new Error('扫描图像批次已切换，请重新生成 ZIP');
    const count = await this.request('get_image_count');
    if (count.image_count !== imagePaths.length) throw new Error('扫描图像批次数量不一致，无法生成 ZIP');
    const archive = await this.request('make_zip_file', { image_index_list: imagePaths.map((_, index) => index), local_save: true, get_base64: true });
    if (typeof archive.zip_path !== 'string' || !archive.zip_path.trim() || typeof archive.zip_base64 !== 'string' || !archive.zip_base64.trim()) throw new Error('扫描服务未返回有效 ZIP 文件');
    if (normalized.includes(archive.zip_path.replace(/\\/g, '/').toLowerCase())) throw new Error('压缩包路径与原图路径相同，请核对扫描服务配置');
    return { path: archive.zip_path, base64: archive.zip_base64, batchId: created.batch_id };
  }

  fail(error) {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
    const socket = this.socket;
    this.socket = null;
    this.scanning = false;
    this.activeScanId = null;
    this.deviceName = '';
    if (socket && socket.readyState < this.WebSocketImpl.CLOSING) socket.close();
    this.onEvent({ func: 'disconnected', err_info: error.message });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState < this.WebSocketImpl.CLOSING) {
      if (this.scanning && socket.readyState === this.WebSocketImpl.OPEN) {
        try { socket.send(JSON.stringify({ func: 'stop_scan', iden: this.nextId() })); } catch {}
      }
      socket.close();
    }
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('扫描连接已关闭')); }
    this.pending.clear();
    this.scanning = false;
    this.activeScanId = null;
    this.deviceName = '';
  }
}

module.exports = { ExamScannerClient, DEFAULT_URL, decodeScanImage };
