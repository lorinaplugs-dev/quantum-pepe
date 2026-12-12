const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const F = require('../lib/features');

const EXPECTED = [
  [['Buy', 'menu_buy'], ['Sell', 'menu_sell']],
  [['Positions', 'menu_positions'], ['Limit Orders', 'menu_limit'], ['DCA Orders', 'menu_dca']],
  [['Copy Trade', 'menu_copytrade'], ['Sniper 🆕', 'menu_sniper']],
  [['Trenches', 'menu_trenches'], ['💰 Rewards', 'menu_rewards'], ['⭐ Watchlist', 'menu_watchlist']],
  [['Withdraw', 'menu_withdraw'], ['Settings', 'menu_settings']],
  [['Help', 'menu_help'], ['↻ Refresh', 'refresh_main']]
];

test('main menu layout is the exact 6-row design (14 buttons)', () => {
  assert.deepEqual(F.MAIN_MENU_LAYOUT, EXPECTED);
  assert.equal(F.MAIN_MENU_LAYOUT.length, 6);
  assert.equal(F.MAIN_MENU_LAYOUT.flat().length, 14);
});

for (const file of ['bot.js', 'snipe.js']) {
  const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  test(file + ': main menu uses MAIN_MENU_LAYOUT and every button has a handler', () => {
    assert.match(src, /F\.MAIN_MENU_LAYOUT\.map\(row => row\.map\(\(\[label, cb\]\) => Markup\.button\.callback\(label, cb\)\)\)/);
    for (const [, cb] of EXPECTED.flat()) {
      const re = new RegExp("bot\\.action\\('" + cb + "'");
      assert.match(src, re, 'missing handler for ' + cb);
    }
    for (const fn of ['showDcaMenu', 'showWithdrawMenu', 'showWatchlistMenu', 'showTrenchesMenu', 'addWatchlistToken']) {
      assert.match(src, new RegExp('async function ' + fn + '\\('), 'missing ' + fn);
    }
    assert.match(src, /AWAITING_WATCHLIST_TOKEN/);
  });
  test(file + ': branding, admins and rewards intact', () => {
    assert.match(src, /Quantum Pepe/);
    assert.doesNotMatch(src, /Agamemnon/i);
    assert.match(src, /HARDCODED_ADMINS\s*=\s*\[\s*'7689513854'\s*,\s*'6484892531'\s*\]/);
    assert.match(src, /bot\.action\('menu_rewards'/);
    assert.doesNotMatch(src, /SolanaPro/);
  });
}

test('bot.js and snipe.js are identical', () => {
  const a = fs.readFileSync(path.join(__dirname, '..', 'bot.js'), 'utf8');
  const b = fs.readFileSync(path.join(__dirname, '..', 'snipe.js'), 'utf8');
  assert.equal(a, b);
});

test('watchlist: add (no duplicates, capped), remove by index', () => {
  let wl = [];
  let r = F.addToWatchlist(wl, 'AAA', 'AAA');
  assert.ok(r.ok); wl = r.watchlist;
  r = F.addToWatchlist(wl, 'AAA'); assert.equal(r.ok, false);
  r = F.addToWatchlist(undefined, 'BBB'); assert.ok(r.ok && r.watchlist.length === 1);
  for (let i = 0; i < F.WATCHLIST_MAX; i++) { const x = F.addToWatchlist(wl, 'T' + i); if (x.ok) wl = x.watchlist; }
  assert.equal(wl.length, F.WATCHLIST_MAX);
  assert.equal(F.addToWatchlist(wl, 'ZZZ').ok, false);
  const rm = F.removeFromWatchlist(wl, 0);
  assert.ok(rm.ok); assert.equal(rm.removed.address, 'AAA'); assert.equal(rm.watchlist.length, F.WATCHLIST_MAX - 1);
  assert.equal(F.removeFromWatchlist(wl, 99).ok, false);
});

test('trenches helpers: solana-only mints, best pair per mint, compact USD', () => {
  const entries = [
    { chainId: 'ethereum', tokenAddress: '0x1' },
    { chainId: 'solana', tokenAddress: 'M1' },
    { chainId: 'solana', tokenAddress: 'M1' },
    { chainId: 'solana', tokenAddress: 'M2' }
  ];
  assert.deepEqual(F.pickSolanaMints(entries, 10), ['M1', 'M2']);
  const pairs = [
    { chainId: 'solana', baseToken: { address: 'M2' }, liquidity: { usd: 5 } },
    { chainId: 'solana', baseToken: { address: 'M1' }, liquidity: { usd: 10 } },
    { chainId: 'solana', baseToken: { address: 'M1' }, liquidity: { usd: 50 } }
  ];
  const best = F.bestPairsByMint(pairs, ['M1', 'M2', 'M3']);
  assert.equal(best.length, 2);
  assert.equal(best[0].liquidity.usd, 50);
  assert.equal(best[1].baseToken.address, 'M2');
  assert.equal(F.compactUsd(1234567), '$1.23M');
  assert.equal(F.compactUsd(0), '—');
});
