'use strict';

const net = require('node:net');

function parseSafeExternalUrl(value, protocols = ['http:', 'https:']) {
  try {
    const url = new URL(String(value));
    const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
    const localHostname = hostname === 'localhost' || ['.localhost', '.local', '.internal', '.lan', '.home.arpa'].some(suffix => hostname.endsWith(suffix));
    if (!protocols.includes(url.protocol) || url.username || url.password || !hostname || net.isIP(hostname) || localHostname) return null;
    return url;
  } catch { return null; }
}

module.exports = { parseSafeExternalUrl };
