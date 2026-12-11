const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('hardcoded admin id is 7689513854 and env aliases are supported', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'bot.js'), 'utf8');
  assert.match(src, /HARDCODED_ADMIN\s*=\s*'7689513854'/);
  assert.match(src, /process\.env\.ADMIN_ID/);
  assert.match(src, /process\.env\.ADMIN_CHAT_IDS/);
  assert.doesNotMatch(src, /agamemnon/i);
  // Old Bot- admin must not remain
  assert.doesNotMatch(src, /HARDCODED_ADMIN\s*=\s*'6484892531'/);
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
  assert.doesNotMatch(ex, /\b\d{8,}:[A-Za-z0-9_-]{30,}\b/);
  assert.doesNotMatch(ex, /COMMISSION_WALLET=[1-9A-HJ-NP-Za-km-z]{32,44}/);
});
