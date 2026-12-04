// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// 课堂录播上传任务状态机，对应网页 RecordedUploadTask（class ke）。
// 网页把任务存入 localStorage 以支持刷新后续传；终端写入配置目录的单个 JSON。
const fs = require('node:fs/promises');
const path = require('node:path');
const { inspectVideoFile, readVideoDuration, multipartUpload, UploadAbortedError } = require('./recorded-upload');
const { sessionPath } = require('./session-store');

const RESUMABLE = [0, 1, 3, 4];
const ACTIVE = [0, 1, 3, 4];
const STATUS_SYNC_INTERVAL = 5000;

function uploadStatePath(env = process.env, home = require('node:os').homedir()) {
  return path.join(path.dirname(sessionPath(env, home)), 'recorded-upload.json');
}

function normalizeCheckpoint(value) {
  if (!value || typeof value !== 'object') return null;
  return {
    name: String(value.name || ''),
    fileSize: Number(value.fileSize) || 0,
    partSize: Number(value.partSize) || 0,
    uploadId: String(value.uploadId || ''),
    doneParts: Array.isArray(value.doneParts)
      ? value.doneParts.map((part) => ({ number: Number(part.number) || 0, etag: String(part.etag || '') })).filter((part) => part.number > 0)
      : [],
  };
}

function taskPhase(task) {
  if (!task) return '';
  if (task.phase) return task.phase;
  return { 4: 'delete-failed', 3: 'failed' }[Number(task.status)] || 'paused';
}

class RecordedUploadTask {
  constructor({ features, stateFile = null, sleepImpl = null, fetchImpl = null } = {}) {
    if (!features) throw new Error('缺少 FeatureStore');
    this.features = features;
    this.stateFile = stateFile || uploadStatePath();
    this.sleep = sleepImpl || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.fetchImpl = fetchImpl;
    this.task = null;
    this.file = null;
    this.listeners = new Set();
    this.uploadPromise = null;
    this.pauseRequested = false;
    this.cancelRequested = false;
    this.abort = null;
    this.lastStatusSync = 0;
    this.statusSyncPromise = Promise.resolve();
    this.cancelPromise = null;
    this.persistQueue = null;
    this.persistSeq = 0;
  }

  async load() {
    let raw = null;
    try { raw = await fs.readFile(this.stateFile, 'utf8'); } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    let data = null;
    try { data = JSON.parse(raw); } catch { data = null; }
    if (!data || !RESUMABLE.includes(Number(data.status))) {
      await this.clear();
      return null;
    }
    this.task = {
      ...data,
      status: Number(data.status) || 0,
      progress: Number(data.progress) || 0,
      checkpoint: normalizeCheckpoint(data.checkpoint),
      phase: taskPhase(data),
    };
    return this.snapshot();
  }

  async persist() {
    const task = this.task;
    if (!task || !RESUMABLE.includes(Number(task.status))) { await this.clear(); return; }
    const snapshot = `${JSON.stringify(task, null, 2)}\n`;
    // 串行写入，并用唯一临时文件做原子替换：读者不会看到半截 JSON，崩溃时保留上一份完整断点。
    const write = async () => {
      await fs.mkdir(path.dirname(this.stateFile), { recursive: true, mode: 0o700 });
      const temp = `${this.stateFile}.${process.pid}.${++this.persistSeq}.tmp`;
      await fs.writeFile(temp, snapshot, { encoding: 'utf8', mode: 0o600 });
      await fs.rename(temp, this.stateFile);
    };
    const queued = (this.persistQueue || Promise.resolve()).then(write);
    this.persistQueue = queued.catch(() => {});
    return queued;
  }

  async clear() {
    // 与持久化共用队列，避免已排队的写入在清理之后重新创建状态文件。
    const queued = (this.persistQueue || Promise.resolve()).then(() => fs.rm(this.stateFile, { force: true })).catch(() => {});
    this.persistQueue = queued;
    return queued;
  }

  subscribe(listener) {
    this.listeners.add(listener);
    listener(this.snapshot(), 'init');
    return () => this.listeners.delete(listener);
  }

  snapshot() {
    if (!this.task) return null;
    const task = JSON.parse(JSON.stringify(this.task));
    task.active = ACTIVE.includes(Number(task.status)) && !['cancelled', 'complete'].includes(task.phase);
    task.needsFile = RESUMABLE.includes(Number(task.status)) && task.active && !task.objectUploaded && !this.file;
    task.canPause = ['preparing', 'uploading'].includes(task.phase);
    task.canResume = ['paused', 'failed'].includes(task.phase);
    // 完成或已取消的任务只用于展示结果，取消按钮必须消失。
    task.canCancel = Boolean(task.taskId) && !['verifying', 'cancelling', 'deleting', 'complete', 'cancelled'].includes(task.phase);
    task.phaseLabel = this.phaseLabel(task);
    return task;
  }

  phaseLabel(task) {
    return {
      creating: '正在创建任务', preparing: '正在获取上传凭证', uploading: '正在上传',
      pausing: '正在暂停', paused: task && task.needsFile && !this.file ? '等待选择原文件' : '已暂停，可继续',
      failed: '上传失败，可继续', verifying: '正在校验文件', cancelling: '正在取消',
      deleting: '正在删除录播文件', 'delete-failed': '文件清理失败，请重试取消', complete: '上传完成',
    }[task && task.phase] || '等待上传';
  }

  emit(event = 'change') { const snapshot = this.snapshot(); for (const listener of this.listeners) listener(snapshot, event); }

  async start({ filePath, title, gradeId, gradeName = '', subjectId, subjectName = '', courseType, courseTypeName = '', teachingConcept = '' } = {}) {
    if (this.uploadPromise) throw new Error('当前上传任务尚未结束，请稍后重试');
    if (this.task && RESUMABLE.includes(Number(this.task.status))) throw new Error('已有未完成的上传任务，请先继续或取消原任务');
    const info = await inspectVideoFile(filePath);
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) throw new Error('请输入课堂名称');
    if (!Number(gradeId)) throw new Error('请选择年级');
    if (!Number(subjectId)) throw new Error('请选择学科');
    if (!Number(courseType)) throw new Error('请选择课堂类型');
    this.file = info;
    this.pauseRequested = false;
    this.cancelRequested = false;
    this.lastStatusSync = 0;
    this.statusSyncPromise = Promise.resolve();
    this.task = {
      phase: 'creating', status: 0, progress: 0, checkpoint: null, objectUploaded: false,
      title: cleanTitle, gradeName, subjectName, courseTypeName, teachingConcept,
      fileName: info.name, fileSize: info.size, fileLastModified: info.fileLastModified,
      filePath: info.path, error: '',
    };
    this.emit();
    try {
      const duration = await readVideoDuration(info.path);
      const created = await this.features.createRecordedUpload({
        title: cleanTitle, gradeId, subjectId, courseType, teachingConcept,
        originalFilename: info.name, originalFileSize: info.size,
        duration, fileLastModified: info.fileLastModified,
      });
      this.task = {
        ...this.task, videoId: created.videoId, taskId: created.taskId, objectKey: created.objectKey,
        partSize: created.partSize, status: created.status, progress: created.progress,
        checkpoint: normalizeCheckpoint(created.checkpoint), phase: 'preparing', duration,
      };
      await this.persist();
      this.emit();
      return this.upload();
    } catch (error) {
      if (this.task && !this.task.taskId) { this.task = null; this.file = null; this.emit('create-failed'); }
      throw error;
    }
  }

  async resume(filePath = null) {
    if (!this.task || !RESUMABLE.includes(Number(this.task.status))) throw new Error('没有可继续的上传任务');
    if (this.task.objectUploaded) {
      this.pauseRequested = false; this.cancelRequested = false;
      return this.upload();
    }
    if (filePath) {
      const info = await inspectVideoFile(filePath);
      if (info.name !== this.task.fileName || info.size !== this.task.fileSize || info.fileLastModified !== Number(this.task.fileLastModified)) {
        throw new Error('所选文件与原上传任务不一致，请选择原视频文件');
      }
      this.file = info;
    }
    if (!this.file) throw new Error('请重新选择原视频文件后继续上传');
    this.pauseRequested = false;
    this.cancelRequested = false;
    return this.upload();
  }

  upload() {
    if (!this.uploadPromise) {
      this.uploadPromise = this.performUpload().finally(() => {
        this.uploadPromise = null;
        this.abort = null;
      });
    }
    return this.uploadPromise;
  }

  async refreshCredentials() {
    const credentials = await this.features.fetchRecordedUploadCredentials(this.task.taskId);
    const checkpoint = normalizeCheckpoint(credentials.checkpoint);
    if (checkpoint && checkpoint.doneParts.length >= (this.task.checkpoint?.doneParts.length || 0)) this.task.checkpoint = checkpoint;
    this.task.objectKey = credentials.objectKey || this.task.objectKey;
    this.task.videoId = credentials.videoId || this.task.videoId;
    this.task.partSize = credentials.partSize || this.task.partSize;
    this.task.progress = Math.max(Number(this.task.progress) || 0, Number(credentials.progress) || 0);
    this.task.status = Number(credentials.status);
    await this.persist();
    this.emit();
    return credentials;
  }

  async performUpload() {
    this.task.phase = 'preparing';
    this.task.error = '';
    this.emit();
    try {
      if (this.task.objectUploaded) { await this.finishUpload(); return; }
      const credentials = await this.refreshCredentials();
      // 控制器要在进入上传前就绪：暂停可能发生在获取凭证与首个分片之间。
      this.abort = new AbortController();
      if (this.pauseRequested || this.cancelRequested) throw new UploadAbortedError();
      this.task.phase = 'uploading';
      this.task.status = 1;
      await this.persist();
      this.emit();
      if (this.abort.signal.aborted) throw new UploadAbortedError();
      const checkpoint = this.task.checkpoint
        ? { ...this.task.checkpoint, name: this.file.name, fileSize: this.file.size }
        : null;
      await multipartUpload({
        credentials,
        objectKey: this.task.objectKey,
        filePath: this.file.path,
        fileSize: this.file.size,
        partSize: this.task.partSize,
        checkpoint,
        parallel: 4,
        signal: this.abort.signal,
        fetchImpl: this.fetchImpl || undefined,
        onProgress: (uploaded) => {
          if (this.cancelRequested) return;
          this.task.progress = Math.max(0, Math.min(100, (uploaded / this.file.size) * 100));
          this.task.status = 1;
          this.emit('progress');
          this.queueStatusSync(1).catch(() => {});
        },
        onCheckpoint: (value) => {
          this.task.checkpoint = normalizeCheckpoint(value);
          this.persist().catch(() => {});
        },
      });
      if (this.cancelRequested) return;
      this.task.objectUploaded = true;
      this.task.progress = 100;
      await this.persist();
      await this.finishUpload();
    } catch (error) {
      if (this.cancelRequested) return;
      if (this.pauseRequested || error?.aborted) {
        this.task.status = 1;
        this.task.phase = 'paused';
        await this.persist();
        await this.queueStatusSync(1, '', true).catch(() => {});
        this.emit('paused');
        return;
      }
      const message = this.fileMessage(error);
      this.task.status = 3;
      this.task.phase = 'failed';
      this.task.error = message;
      await this.persist();
      await this.queueStatusSync(3, message, true).catch(() => {});
      this.emit('failed');
      throw error;
    }
  }

  fileMessage(error) {
    const message = String(error?.message || '上传失败，请稍后继续');
    return /NotFoundError|requested file or directory could not be found/i.test(`${error?.name || ''} ${message}`)
      ? '未找到相关文件，请取消任务后重新上传'
      : message;
  }

  async finishUpload() {
    this.task.progress = 100;
    this.task.phase = 'verifying';
    await this.persist();
    this.emit();
    await this.queueStatusSync(2, '', true);
    this.task.status = 2;
    this.task.phase = 'complete';
    this.task.objectUploaded = true;
    await this.clear();
    this.file = null;
    // 先广播完成快照供界面展示，再清空任务；网页此时也已移除 localStorage 记录。
    this.emit('complete');
    this.task = null;
  }

  async queueStatusSync(status, errorMessage = '', force = false) {
    if (!this.task) return this.statusSyncPromise;
    if (this.cancelRequested && Number(status) !== 4) return this.statusSyncPromise;
    const now = Date.now();
    if (!force && now - this.lastStatusSync < STATUS_SYNC_INTERVAL) return this.statusSyncPromise;
    this.lastStatusSync = now;
    const checkpoint = normalizeCheckpoint(this.task.checkpoint);
    const uploadedSize = Number(status) === 2
      ? this.task.fileSize
      : Math.min(this.task.fileSize, Math.round(((Number(this.task.progress) || 0) * this.task.fileSize) / 100));
    const body = {
      taskId: this.task.taskId,
      status: Number(status),
      uploadedSize,
      uploadId: checkpoint ? checkpoint.uploadId : '',
      checkpoint,
      errorMessage,
    };
    this.statusSyncPromise = this.statusSyncPromise.catch(() => {}).then(() => this.features.syncRecordedUploadStatus(body));
    return this.statusSyncPromise;
  }

  async pause() {
    if (!this.task || !this.uploadPromise) return;
    this.pauseRequested = true;
    this.task.phase = 'pausing';
    this.emit();
    if (this.abort) this.abort.abort();
  }

  cancel() {
    if (this.cancelPromise) return this.cancelPromise;
    this.cancelPromise = this.performCancel().finally(() => { this.cancelPromise = null; });
    return this.cancelPromise;
  }

  async performCancel() {
    if (!this.task || !RESUMABLE.includes(Number(this.task.status))) return;
    if (!this.task.taskId) throw new Error('上传任务正在创建，请稍后再取消');
    if (this.task.phase === 'verifying') throw new Error('文件已上传完成，正在校验，暂时无法取消');
    const previousStatus = this.task.status;
    const inflight = this.uploadPromise;
    this.cancelRequested = true;
    this.pauseRequested = false;
    this.task.phase = 'cancelling';
    this.emit();
    if (this.abort) this.abort.abort();
    let result = null;
    try {
      if (Number(previousStatus) !== 4) result = await this.queueStatusSync(4, '', true);
    } catch (error) {
      this.cancelRequested = false;
      this.task.status = previousStatus;
      this.task.phase = Number(previousStatus) === 3 ? 'failed' : 'paused';
      this.task.error = error.message || '取消上传失败';
      await this.persist();
      this.emit('cancel-failed');
      throw error;
    }
    if (inflight) await inflight.catch(() => {});
    this.task.status = 4;
    this.task.videoId = result?.video_id || this.task.videoId;
    this.task.phase = 'deleting';
    this.task.error = '';
    await this.persist();
    this.emit();
    try {
      if (!this.task.videoId) throw new Error('录播文件删除失败，请重试取消任务');
      await this.features.deleteRecordedCourse(this.task.videoId);
    } catch (error) {
      this.cancelRequested = false;
      this.task.phase = 'delete-failed';
      this.task.error = error.message || '上传已取消，但文件清理失败，请重试取消任务';
      await this.persist();
      this.emit('cancel-failed');
      throw error;
    }
    this.task.phase = 'cancelled';
    this.file = null;
    await this.clear();
    this.task = null;
    this.cancelRequested = false;
    this.emit('cancelled');
  }
}

module.exports = { RecordedUploadTask, uploadStatePath };
