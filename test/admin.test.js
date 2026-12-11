const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

test('default admins are 7689513854 and 6484892531 and env aliases are supported', () => {
  for (const file of ['bot.js', 'snipe.js']) {
    const src = fs.readFileSync(path.join(root, file), 'utf8');
    assert.match(src, /HARDCODED_ADMINS\s*=\s*\[\s*'7689513854'\s*,\s*'6484892531'\s*\]/, file);
    assert.match(src, /process\.env\.ADMIN_ID/, file);
    assert.match(src, /process\.env\.ADMIN_CHAT_IDS/, file);
    assert.doesNotMatch(src, /agamemnon/i, file);
  }
});

// Evaluate just the admin-resolution block from bot.js with a given env.
function resolveAdmins(env) {
  const src = fs.readFileSync(path.join(root, 'bot.js'), 'utf8');
  const start = src.indexOf('const HARDCODED_ADMINS');
  const end = src.indexOf(';', src.indexOf('const ADMIN_CHAT_IDS')) + 1;
  assert.ok(start > 0 && end > start);
  const block = src.slice(start, end);
  return new Function('process', `${block}\nreturn ADMIN_CHAT_IDS;`)({ env });
}

test('both default admins are active with no admin env vars', () => {
  assert.deepEqual(resolveAdmins({}), ['7689513854', '6484892531']);
});

test('both default admins are active when ADMIN_ID is set to one admin', () => {
  assert.deepEqual(resolveAdmins({ ADMIN_ID: '7689513854' }), ['7689513854', '6484892531']);
  assert.deepEqual(resolveAdmins({ ADMIN_ID: '6484892531' }), ['7689513854', '6484892531']);
});

test('ADMIN_CHAT_IDS with both admins yields both, no duplicates', () => {
  assert.deepEqual(resolveAdmins({ ADMIN_CHAT_IDS: '7689513854,6484892531', ADMIN_ID: '7689513854' }), ['7689513854', '6484892531']);
});

test('extra admins from any alias are added without dropping defaults', () => {
  assert.deepEqual(resolveAdmins({ ADMIN_ID: '111', ADMIN_CHAT_ID: '222' }), ['7689513854', '6484892531', '222', '111']);
});

test('bot token is only read from process.env.BOT_TOKEN', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'bot.js'), 'utf8');
  assert.match(src, /const BOT_TOKEN\s*=\s*process\.env\.BOT_TOKEN/);
  // No hardcoded Telegram bot token shape in source
  assert.doesNotMatch(src, /\b\d{8,}:[A-Za-z0-9_-]{30,}\b/);
});

test('.env is gitignored and .env.example has placeholders only', () => {
  const gi = fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8');
  assert.ok(gi.split(/\r?\n/).some(l => l.trim() === '.env'));
  const ex = fs.readFileSync(path.join(__dirname, '..', '.env.example'), 'utf8');
  assert.match(ex, /BOT_TOKEN=your_telegram_bot_token/);
  assert.match(ex, /ADMIN_ID=/);
  assert.match(ex, /6484892531/);
  assert.doesNotMatch(ex, /\b\d{8,}:[A-Za-z0-9_-]{30,}\b/);
  assert.doesNotMatch(ex, /COMMISSION_WALLET=[1-9A-HJ-NP-Za-km-z]{32,44}/);
});
