// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { randomInt, randomUUID } = require('node:crypto');
const QRCode = require('qrcode');
const { ApiError, ApiClient, RealStore } = require('../api');
const { FeatureStore } = require('../features');

const phone = raw => {
  const value = String(raw || '').trim();
  if (!/^1[13-9][0-9]{9}$/.test(value)) throw new ApiError('请输入有效手机号');
  return value;
};
const secret = (value, max = 8192) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

async function prepareAccount(client) {
  const store = new RealStore(client);
  await store.initialize();
  return { client, store, features: new FeatureStore(client), finishedHandouts: new Set(), queue: Promise.resolve(), revision: 0, uncertain: new Set(), materials: [] };
}

async function login(b, fetchImpl) {
  const client = new ApiClient({ fetchImpl, uuid: b.uuid });
  if (b.mode === 'password') {
    const username = phone(b.username);
    if (!secret(b.password, 128)) throw new ApiError('请输入密码');
    const check = await client.request('/base/account/check/', { publicApi: true, params: { username, user_type: 2 } });
    if (Number(check?.status) === 2) throw new ApiError('该手机号尚未注册');
    await client.login({ username, password: b.password });
  } else if (b.mode === 'link') {
    let url;
    if (secret(b.link)) try { url = new URL(b.link); } catch {}
    if (url?.origin !== 'https://tea.5gzhike.com' || url.username || url.password) throw new ApiError('请使用 tea.5gzhike.com 的 HTTPS 入口链接');
    client.uid = url.searchParams.get('uid');
    const sessionid = url.searchParams.get('sessionid');
    if (!secret(client.uid, 128) || !secret(sessionid)) throw new ApiError('入口链接缺少 UID 或会话');
    await client.login({ sessionid });
  } else if (b.mode === 'session') {
    if (!secret(b.uid, 128) || !secret(b.sessionid)) throw new ApiError('请输入教师 UID 和业务会话');
    client.uid = b.uid.trim(); client.sessionid = b.sessionid.trim();
  } else throw new ApiError('未知登录方式');
  return prepareAccount(client);
}

async function createScan() {
  const alphabet = 'ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678';
  const token = Array.from({ length: 32 }, () => alphabet[randomInt(alphabet.length)]).join('') + '2';
  return { token, generation: randomUUID(), image: await QRCode.toDataURL(token, { errorCorrectionLevel: 'L', width: 240 }), expires: Date.now() + 175000, next: 0 };
}

async function classroomOptions(account) {
  const options = await account.features.loadClassroomClasses();
  return options.map(row => ({
    classId: Number(row.class_id),
    className: String(row.class_name || ''),
    subjectId: Number(row.subject_id),
    subjectName: String(row.subject_name || ''),
    lessonId: Number(row.lesson_id) || 0,
    date: String(row.date || ''),
    studyType: Number(row.study_type) || 0,
    objectId: Number(row.object_id) || 0,
    ipAds: String(row.ip_ads || 'null'),
    teaClientId: String(row.tea_client_id || ''),
  })).filter(row => row.classId > 0 && row.subjectId > 0);
}

async function pollScan(scan, fetchImpl) {
  if (!scan || scan.expires <= Date.now()) throw new ApiError('二维码已过期，请刷新');
  if (scan.next > Date.now()) return null;
  scan.next = Date.now() + 2000;
  const client = new ApiClient({ fetchImpl });
  const result = await client.request('/tea/account/auth/scan/code/check/', { params: { token: scan.token } });
  if (!result?.uid || !result?.sessionid || scan.expires <= Date.now()) return null;
  client.uid = result.uid; client.sessionid = result.sessionid;
  if (result.uuid) client.uuid = result.uuid;
  return prepareAccount(client);
}

async function recover(b, fetchImpl, state, registration = false) {
  const username = phone(b.phone);
  const client = new ApiClient({ fetchImpl });
  const key = (registration ? 'register:' : 'recover:') + username;
  const entry = state.get(key) || { cooldown: 0, uncertainCode: false, uncertainSubmit: false };
  state.set(key, entry);
  if (b.action === 'code') {
    if (entry.uncertainCode || entry.cooldown > Date.now()) throw new ApiError('验证码请求尚在冷却，或上次结果未知');
    const check = await client.request('/base/account/check/', { publicApi: true, params: { username, user_type: registration ? 0 : 2 } });
    if (registration ? Number(check?.status) === 1 : Number(check?.status) === 2) throw new ApiError(registration ? '该手机号已注册' : '该手机号尚未注册');
    try { await client.request('/base/account/get_check_code/', { publicApi: true, params: { phone: username }, writeIntent: true }); }
    catch (error) { if (error.uncertain) entry.uncertainCode = true; throw error; }
    entry.cooldown = Date.now() + 60000;
    return { cooldown: 60 };
  }
  if (b.action !== 'submit' || entry.uncertainSubmit || !/^[0-9]{1,16}$/.test(String(b.code)) || typeof b.password !== 'string' || b.password.length < 6 || b.password.length > 16) throw new ApiError('请核对验证码、密码与此前提交结果');
  try {
    if (registration) {
      const name = typeof b.name === 'string' ? b.name.trim() : '';
      if (!/^\p{Script=Han}{1,5}$/u.test(name) || !/^[0-9]{6}$/.test(b.code) || !/^[!-~]{6,16}$/.test(b.password)) throw new ApiError('请检查中文姓名、验证码和密码');
      const options = await registrationOptions(fetchImpl);
      const option = options.find(o => o.subjectId === Number(b.subjectId) && o.gradeId === Number(b.gradeId));
      if (!option) throw new ApiError('请选择有效的学科与年级');
      await client.request('/base/account/register_new/', { publicApi: true, body: { name, grade_id: option.gradeId, subject_id: option.subjectId, phone: username, code: String(b.code), psw: b.password, subject_name: option.subjectName }, writeIntent: true });
    } else {
      const result = await client.request('/base/account/reset_psw/', { publicApi: true, body: { username, password: b.password, code: String(b.code) }, writeIntent: true });
      if (Number(result?.status) === 2) throw new ApiError('验证码错误');
    }
    return { done: true };
  } catch (error) { if (error.uncertain) entry.uncertainSubmit = true; throw error; }
}

async function registrationOptions(fetchImpl) {
  const data = await new ApiClient({ fetchImpl }).request('/base/account/get_grade_subject/', { publicApi: true });
  return (Array.isArray(data?.subject_list) ? data.subject_list : []).flatMap(s => (Array.isArray(s.children) ? s.children : []).map(g => ({ subjectId: Number(s.id), subjectName: s.name, gradeId: Number(g.id), gradeName: g.name })));
}
module.exports = { login, createScan, pollScan, classroomOptions, recover, registrationOptions };
