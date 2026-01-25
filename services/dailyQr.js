const crypto = require('crypto');
const base64url = (buf) => buf.toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');

function todayStr(tzOffsetMin=0) {
  const now = new Date(Date.now() + tzOffsetMin*60000);
  const y = now.getFullYear();
  const m = String(now.getMonth()+1).padStart(2,'0');
  const d = String(now.getDate()).padStart(2,'0');
  return `${y}-${m}-${d}`;
}

function signDaily(dateStr, secret) {
  const h = crypto.createHmac('sha256', String(secret)).update('ENTRY|'+dateStr).digest();
  return base64url(h).slice(0, 32); // 32 символи достатньо
}

function buildDailyUrl(baseUrl, dateStr, signature) {
  const u = new URL('/queue/enter', baseUrl);
  u.searchParams.set('d', dateStr);
  u.searchParams.set('t', signature);
  return u.toString();
}

function verifyDaily(dateStr, token, secret) {
  return token === signDaily(dateStr, secret);
}

module.exports = { todayStr, signDaily, buildDailyUrl, verifyDaily };