const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('hardcoded admin id is 7689513854 and env aliases are supported', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'bot.js'), 'utf8');
  assert.match(src, /HARDCODED_ADMIN\s*=\s*'7689513854'/);
  assert.match(src, /process\.env\.ADMIN_ID/);
  assert.match(src, /process\.env\.ADMIN_CHAT_IDS/);
  assert.doesNotMatch(src, /6484892531/);
  assert.doesNotMatch(src, /agamemnon/i);
});

test('bot token is only read from process.env.BOT_TOKEN', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'bot.js'), 'utf8');
  assert.match(src, /const BOT_TOKEN\s*=\s*process\.env\.BOT_TOKEN/);
  assert.doesNotMatch(src, /9290482250/);
  assert.doesNotMatch(src, /AAHNym/);
});

test('.env is gitignored and .env.example has placeholders only', () => {
  const gi = fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8');
  assert.ok(gi.split(/\r?\n/).some(l => l.trim() === '.env'));
  const ex = fs.readFileSync(path.join(__dirname, '..', '.env.example'), 'utf8');
  assert.match(ex, /BOT_TOKEN=your_telegram_bot_token/);
  assert.match(ex, /ADMIN_ID=/);
  assert.doesNotMatch(ex, /9290482250/);
  assert.doesNotMatch(ex, /AAHNym/);
  assert.doesNotMatch(ex, /8Gbk6DG2uw7wh1Hm4reWJsyc83LJnVDRQGaG7QArUEmp/);
});
