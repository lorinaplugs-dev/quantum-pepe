const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../lib/features');

const W = 'WaLLet1111111111111111111111111111111111111';
const MINT = 'Mint1111111111111111111111111111111111111111';
const tb = (mint, owner, amt) => ({ mint, owner, uiTokenAmount: { uiAmountString: String(amt) } });
const tx = ({ pre, post, preT = [], postT = [], fee = 5000, err = null, signerIdx = 0 }) => ({
  meta: { err, fee, preBalances: pre, postBalances: post, preTokenBalances: preT, postTokenBalances: postT },
  transaction: { message: { accountKeys: signerIdx === 0 ? [{ pubkey: W }, { pubkey: 'Other' }] : [{ pubkey: 'Other' }, { pubkey: W }] } }
});

test('normalizeSession migrates legacy copy wallets (paused) and alerts', () => {
  const s = { copyTradeWallets: ['Addr1'], priceAlerts: [{ token: MINT, price: 0.5, createdAt: 1 }] };
  assert.equal(F.normalizeSession(s), true);
  assert.deepEqual(s.copyTradeWallets[0].enabled, false);
  assert.equal(s.copyTradeWallets[0].amountSol, 0.1);
  assert.equal(s.priceAlerts[0].type, 'cross');
  assert.equal(s.safety.mode, 'warn');
  assert.equal(s.launch.maxPerHour, 3);
  assert.equal(s.copyTrade.maxBuysPerHour, 10);
  assert.equal(F.normalizeSession(s), false, 'idempotent');
});

test('detectSwap: SOL -> token is a BUY', () => {
  const r = F.detectSwap(tx({ pre: [2e9, 0], post: [1.5e9 - 5000, 0], postT: [tb(MINT, W, 1000)] }), W);
  assert.equal(r.side, 'BUY'); assert.equal(r.mint, MINT); assert.ok(Math.abs(r.solDelta + 0.5) < 1e-9);
});

test('detectSwap: token -> SOL partial sell gives percentage', () => {
  const r = F.detectSwap(tx({ pre: [1e9, 0], post: [1.3e9, 0], preT: [tb(MINT, W, 1000)], postT: [tb(MINT, W, 750)] }), W);
  assert.equal(r.side, 'SELL'); assert.equal(r.pct, 25);
});

test('detectSwap: WSOL counts as SOL; wallet not fee payer', () => {
  const W2 = 'So11111111111111111111111111111111111111112';
  const r = F.detectSwap(tx({ signerIdx: 1, pre: [5e9, 1e9], post: [5e9, 1e9],
    preT: [tb(W2, W, 2), tb(MINT, W, 0)], postT: [tb(W2, W, 0.5), tb(MINT, W, 99)] }), W);
  assert.equal(r.side, 'BUY'); assert.ok(Math.abs(r.solDelta + 1.5) < 1e-9);
});

test('detectSwap ignores plain transfers, failed tx, missing wallet', () => {
  assert.equal(F.detectSwap(tx({ pre: [1e9, 0], post: [1e9 - 5000, 0], postT: [tb(MINT, W, 5)] }), W), null);
  assert.equal(F.detectSwap(tx({ pre: [2e9, 0], post: [1e9, 0], postT: [tb(MINT, W, 5)], err: { x: 1 } }), W), null);
  assert.equal(F.detectSwap(tx({ pre: [2e9, 0], post: [1e9, 0], postT: [tb(MINT, W, 5)] }), 'Nobody'), null);
  assert.equal(F.detectSwap(null, W), null);
});

test('parseLaunchFilters + launchPassesFilters', () => {
  const { filters, errors } = F.parseLaunchFilters('mindev=0.5 maxmcap=60 kw=Dog,ai');
  assert.deepEqual(errors, []);
  assert.equal(filters.minDevBuy, 0.5); assert.equal(filters.maxMcap, 60); assert.deepEqual(filters.keywords, ['dog', 'ai']);
  assert.equal(F.launchPassesFilters({ solAmount: 1, marketCapSol: 30, name: 'Doggo', symbol: 'DOG' }, filters), true);
  assert.equal(F.launchPassesFilters({ solAmount: 0.1, marketCapSol: 30, name: 'Doggo' }, filters), false);
  assert.equal(F.launchPassesFilters({ solAmount: 1, marketCapSol: 90, name: 'Doggo' }, filters), false);
  assert.equal(F.launchPassesFilters({ solAmount: 1, marketCapSol: 30, name: 'Cat', symbol: 'CAT' }, filters), false);
  assert.ok(F.parseLaunchFilters('foo=1 bar').errors.length === 2);
  assert.ok(F.parseLaunchFilters('mindev=5 maxdev=1').errors.length === 1);
  assert.equal(F.launchPassesFilters({ solAmount: 0 }, {}), true);
});

test('checkHourlyLimit sliding window', () => {
  const now = 10_000_000;
  let r = F.checkHourlyLimit([now - 3700000, now - 100], 2, now);
  assert.equal(r.allowed, true); assert.equal(r.log.length, 2);
  r = F.checkHourlyLimit(r.log, 2, now);
  assert.equal(r.allowed, false);
});

test('computeRiskScore: clean token is LOW risk', () => {
  const r = F.computeRiskScore({ mintAuthority: null, freezeAuthority: null, topHolderPct: 3, top10Pct: 20, liquidityUsd: 500000,
    buyRoute: true, sellRoute: true, roundTripLossPct: 1.2, rugcheck: { risks: [] } });
  assert.equal(r.level, 'LOW'); assert.equal(r.hardFail, false); assert.equal(r.score, 100);
});

test('computeRiskScore: freeze authority / honeypot are hard fails', () => {
  const a = F.computeRiskScore({ mintAuthority: null, freezeAuthority: 'X', liquidityUsd: 1e6 });
  assert.equal(a.hardFail, true); assert.ok(a.score <= 25); assert.equal(a.level, 'CRITICAL');
  const b = F.computeRiskScore({ mintAuthority: null, freezeAuthority: null, buyRoute: true, sellRoute: false, liquidityUsd: 1e6 });
  assert.equal(b.hardFail, true); assert.ok(b.risks.some(x => x.includes('HONEYPOT')));
  const c = F.computeRiskScore({ mintAuthority: null, freezeAuthority: null, buyRoute: true, sellRoute: true, roundTripLossPct: 75 });
  assert.equal(c.hardFail, true);
});

test('computeRiskScore: bonding curve skips liquidity/route penalties', () => {
  const r = F.computeRiskScore({ mintAuthority: null, freezeAuthority: null, onBondingCurve: true, buyRoute: false, liquidityUsd: 10, topHolderPct: 5, top10Pct: 10 });
  assert.equal(r.score, 100);
});

test('safetyVerdict modes', () => {
  const risky = { score: 40, hardFail: false }, ok = { score: 80, hardFail: false };
  assert.equal(F.safetyVerdict(risky, { mode: 'warn', minScore: 50 }), 'warn');
  assert.equal(F.safetyVerdict(risky, { mode: 'block', minScore: 50 }), 'block');
  assert.equal(F.safetyVerdict(risky, { mode: 'off', minScore: 50 }), 'ok');
  assert.equal(F.safetyVerdict(ok, { mode: 'block', minScore: 50 }), 'ok');
  assert.equal(F.safetyVerdict({ score: 90, hardFail: true }, { mode: 'block', minScore: 50 }), 'block');
});

test('parseAlertSpec', () => {
  assert.deepEqual(F.parseAlertSpec('above 0.002'), { type: 'above', target: 0.002, rearm: null });
  assert.deepEqual(F.parseAlertSpec('<0.001 rearm'), { type: 'below', target: 0.001, rearm: true });
  assert.deepEqual(F.parseAlertSpec('+20%'), { type: 'pct_up', target: 20, rearm: null });
  assert.deepEqual(F.parseAlertSpec('-15% once'), { type: 'pct_down', target: 15, rearm: false });
  assert.equal(F.parseAlertSpec('0.5', 1).type, 'below');
  assert.equal(F.parseAlertSpec('2', 1).type, 'above');
  assert.ok(F.parseAlertSpec('0.5').error);
  assert.ok(F.parseAlertSpec('moon').error);
  assert.equal(F.parseAlertSpec('$1.5e-6', 1).target, 1.5e-6);
});

test('evaluatePriceAlert: once vs rearm (with hysteresis)', () => {
  let a = { type: 'above', target: 1, rearm: false, active: true, armed: true };
  let r = F.evaluatePriceAlert(a, 0.9); assert.equal(r.trigger, false);
  r = F.evaluatePriceAlert(r.alert, 1.01); assert.equal(r.trigger, true); assert.equal(r.alert.active, false);
  assert.equal(F.evaluatePriceAlert(r.alert, 2).trigger, false);

  a = { type: 'above', target: 1, rearm: true, active: true, armed: true };
  r = F.evaluatePriceAlert(a, 1.05); assert.equal(r.trigger, true); assert.equal(r.alert.armed, false);
  r = F.evaluatePriceAlert(r.alert, 1.2); assert.equal(r.trigger, false, 'no repeat while above');
  r = F.evaluatePriceAlert(r.alert, 0.99); assert.equal(r.alert.armed, false, 'needs 2% below to re-arm');
  r = F.evaluatePriceAlert(r.alert, 0.95); assert.equal(r.alert.armed, true);
  r = F.evaluatePriceAlert(r.alert, 1.0); assert.equal(r.trigger, true);
});

test('evaluatePriceAlert: percentage alerts', () => {
  let r = F.evaluatePriceAlert({ type: 'pct_up', target: 20, basePrice: null, active: true, rearm: true }, 1);
  assert.equal(r.trigger, false); assert.equal(r.alert.basePrice, 1);
  r = F.evaluatePriceAlert(r.alert, 1.19); assert.equal(r.trigger, false);
  r = F.evaluatePriceAlert(r.alert, 1.2);  assert.equal(r.trigger, true); assert.equal(r.alert.basePrice, 1.2);
  const d = F.evaluatePriceAlert({ type: 'pct_down', target: 10, basePrice: 2, active: true }, 1.79);
  assert.equal(d.trigger, true); assert.equal(d.alert.active, false);
});

test('legacy cross alert picks direction from first price', () => {
  const r = F.evaluatePriceAlert({ type: 'cross', target: 1, active: true }, 0.5);
  assert.equal(r.alert.type, 'above'); assert.equal(r.trigger, false);
});

test('mdSafe strips markdown control chars', () => {
  assert.equal(F.mdSafe('a_b*c`d[e]'), 'abcde');
});

test('computeRiskScore: unverifiable authorities are penalised, not treated as clean', () => {
  const r = F.computeRiskScore({ authorityUnknown: true, liquidityUsd: 1e6, buyRoute: true, sellRoute: true, roundTripLossPct: 1 });
  assert.ok(r.score <= 85); assert.ok(r.risks.some(x => x.includes('Could not verify')));
});

test('detectSwap works on raw jsonParsed RPC shape (string pubkeys)', () => {
  const raw = { meta: { err: null, fee: 5000, preBalances: [1e9], postBalances: [0.5e9 - 5000], preTokenBalances: [], postTokenBalances: [tb(MINT, W, 10)] },
    transaction: { message: { accountKeys: [{ pubkey: W, signer: true, writable: true, source: 'transaction' }] } }, version: 1 };
  assert.equal(F.detectSwap(raw, W).side, 'BUY');
});

test('rewards: defaultRewards + normalizeSession seeds rewards', () => {
  const d = F.defaultRewards();
  assert.equal(d.points, 0);
  assert.equal(d.streak, 0);
  const s = {};
  assert.equal(F.normalizeSession(s), true);
  assert.ok(s.rewards);
  assert.equal(s.rewards.points, 0);
  assert.equal(F.normalizeSession(s), false);
});

test('rewards: tiers progress with points', () => {
  assert.equal(F.rewardTier(0).name, 'Bronze');
  assert.equal(F.rewardTier(100).name, 'Silver');
  assert.equal(F.rewardTier(500).name, 'Gold');
  assert.equal(F.rewardTier(1500).name, 'Platinum');
  assert.equal(F.rewardTier(5000).name, 'Diamond');
  assert.equal(F.rewardTier(99).pointsToNext, 1);
});

test('rewards: daily check-in awards points once per day with streak', () => {
  const t0 = Date.parse('2026-12-11T12:00:00Z');
  let r = F.defaultRewards();
  let res = F.claimDailyCheckIn(r, t0);
  assert.equal(res.ok, true);
  assert.equal(res.streak, 1);
  assert.ok(res.awarded >= F.CHECKIN_BASE_POINTS);
  r = res.rewards;
  res = F.claimDailyCheckIn(r, t0 + 1000);
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'already_claimed');
  const t1 = Date.parse('2026-12-12T12:00:00Z');
  res = F.claimDailyCheckIn(r, t1);
  assert.equal(res.ok, true);
  assert.equal(res.streak, 2);
  assert.ok(res.rewards.points > r.points);
});

test('rewards: trade points scale with SOL amount', () => {
  assert.equal(F.tradeRewardPoints(0), 1);
  assert.equal(F.tradeRewardPoints(0.5), 10);
  assert.equal(F.tradeRewardPoints(1), 20);
  const a = F.awardRewardPoints(F.defaultRewards(), 20, 'trade', 'BUY TEST');
  assert.equal(a.ok, true);
  assert.equal(a.rewards.tradePoints, 20);
  assert.equal(a.rewards.history[0].type, 'trade');
});

test('rewards: redeem deducts points and blocks duplicate badges', () => {
  let r = F.awardRewardPoints(F.defaultRewards(), 200, 'admin', 'seed').rewards;
  const first = F.redeemReward(r, 'fee_badge_1d');
  assert.equal(first.ok, true);
  assert.equal(first.rewards.points, 100);
  const again = F.redeemReward(first.rewards, 'fee_badge_1d');
  assert.equal(again.ok, false);
  assert.equal(again.reason, 'owned');
  const poor = F.redeemReward(F.defaultRewards(), 'vip_badge_7d');
  assert.equal(poor.ok, false);
  assert.equal(poor.reason, 'insufficient');
});

test('rewards: adminAdjustRewardPoints can grant and clamp at zero', () => {
  let r = F.defaultRewards();
  let res = F.adminAdjustRewardPoints(r, 40, 'grant');
  assert.equal(res.ok, true);
  assert.equal(res.rewards.points, 40);
  res = F.adminAdjustRewardPoints(res.rewards, -100, 'penalty');
  assert.equal(res.rewards.points, 0);
});

test('rewards: formatRewardsSummary includes tier and referral count', () => {
  const r = F.awardRewardPoints(F.defaultRewards(), 120, 'checkin', 'x').rewards;
  const { text, tier } = F.formatRewardsSummary(r, 3);
  assert.equal(tier.name, 'Silver');
  assert.match(text, /Quantum Pepe Rewards/);
  assert.match(text, /Referrals invited: 3/);
});
