'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSafeExternalUrl } = require('../safe-url');

test('safe external URL parser rejects private hosts, credentials, and unsupported protocols', () => {
  for (const value of [
    'http://127.0.0.1/', 'https://[::1]/', 'https://localhost./',
    'https://host.local/', 'https://host.internal/', 'https://host.lan/',
    'https://user:secret@example.invalid/', 'file:///etc/passwd', 'javascript:alert(1)',
  ]) assert.equal(parseSafeExternalUrl(value), null, value);
});

test('safe external URL parser supports explicit HTTPS-only policy and preserves signed URLs', () => {
  assert.equal(parseSafeExternalUrl('http://public.example.invalid/a').toString(), 'http://public.example.invalid/a');
  assert.equal(parseSafeExternalUrl('http://public.example.invalid/a', ['https:']), null);
  assert.equal(parseSafeExternalUrl('https://public.example.invalid/a?signature=kept', ['https:']).toString(), 'https://public.example.invalid/a?signature=kept');
});
