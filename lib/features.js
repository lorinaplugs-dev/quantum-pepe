// ============================================
// PURE HELPERS for copy-trading, pump.fun launches, safety checks and price alerts.
// No network / Telegram / Solana side effects here, so everything is unit-testable
// (see test/features.test.js).
// ============================================

const WSOL_MINT = 'So11111111111111111111111111111111111111112';
const MIN_SOL_SWAP = 0.001; // SOL moved below this is treated as fees/rent, not a swap

// ---------- session defaults / migration ----------
const DEFAULT_COPY_AMOUNT = 0.1;

function defaultLaunchSettings() {
  return {
    alerts: false, autoSnipe: false, amountSol: 0.05, maxPerHour: 3,
    filters: { minDevBuy: null, maxDevBuy: null, minMcap: null, maxMcap: null, keywords: [] },
    snipeLog: []
  };
}

// Adds any missing feature fields to an (old or new) session. Returns true if it changed anything.
function normalizeSession(session) {
  let changed = false;
  const set = (obj, key, val) => { if (obj[key] === undefined || (obj[key] === null && val !== null)) { obj[key] = val; changed = true; } };

  set(session, 'copyTradeWallets', []);
  // Old format stored bare address strings; convert to objects.
  session.copyTradeWallets = session.copyTradeWallets.map(w => {
    // Legacy wallets start PAUSED: the old feature never traded, so don't start spending SOL silently.
    if (typeof w === 'string') { changed = true; return { address: w, amountSol: DEFAULT_COPY_AMOUNT, enabled: false, label: '', addedAt: Date.now() }; }
    return w;
  });
  set(session, 'copyTrade', {});
  set(session.copyTrade, 'enabled', true);
  set(session.copyTrade, 'mirrorSells', true);
  set(session.copyTrade, 'rebuyIfHolding', false);
  set(session.copyTrade, 'maxBuysPerHour', 10);
  set(session.copyTrade, 'buyLog', []);

  set(session, 'launch', defaultLaunchSettings());
  const d = defaultLaunchSettings();
  for (const k of Object.keys(d)) set(session.launch, k, d[k]);
  for (const k of Object.keys(d.filters)) set(session.launch.filters, k, d.filters[k]);

  set(session, 'safety', {});
  set(session.safety, 'mode', 'warn');
  set(session.safety, 'minScore', 50);

  set(session, 'priceAlerts', []);
  set(session, 'alertRearmDefault', false);
  set(session, 'rewards', defaultRewards());
  const rd = defaultRewards();
  for (const k of Object.keys(rd)) set(session.rewards, k, rd[k]);
  // Old alerts were { token, price, createdAt } with no direction.
  session.priceAlerts = session.priceAlerts.map((a, i) => {
    if (a && a.type) return a;
    changed = true;
    return { id: (a.createdAt || Date.now()).toString(36) + i, token: a.token, symbol: '', type: 'cross', target: a.price,
             basePrice: null, rearm: false, active: true, armed: true, createdAt: a.createdAt || Date.now() };
  }).filter(a => a && a.token);
  return changed;
}

// ---------- copy-trading: detect a swap in a parsed transaction ----------
// parsedTx: result of connection.getParsedTransaction(sig, { maxSupportedTransactionVersion: 0 })
// Returns null or { side:'BUY'|'SELL', mint, tokenDelta, preAmount, postAmount, solDelta, pct }
function detectSwap(parsedTx, wallet) {
  if (!parsedTx?.meta || parsedTx.meta.err) return null;
  const keys = (parsedTx.transaction?.message?.accountKeys || []).map(k => (typeof k === 'string' ? k : (k.pubkey?.toString?.() || String(k.pubkey))));
  const idx = keys.indexOf(wallet);
  if (idx < 0) return null;

  // SOL delta: native lamports (+fee added back) + change in WSOL owned by wallet
  const fee = (idx === 0 ? (parsedTx.meta.fee || 0) : 0);
  let solDelta = ((parsedTx.meta.postBalances[idx] - parsedTx.meta.preBalances[idx]) + fee) / 1e9;

  const tokenMap = new Map(); // mint -> { pre, post }
  const add = (list, field) => {
    for (const b of list || []) {
      if (b.owner !== wallet) continue;
      const amt = parseFloat(b.uiTokenAmount?.uiAmountString ?? b.uiTokenAmount?.uiAmount ?? 0) || 0;
      const e = tokenMap.get(b.mint) || { pre: 0, post: 0 };
      e[field] += amt;
      tokenMap.set(b.mint, e);
    }
  };
  add(parsedTx.meta.preTokenBalances, 'pre');
  add(parsedTx.meta.postTokenBalances, 'post');

  const wsol = tokenMap.get(WSOL_MINT);
  if (wsol) { solDelta += wsol.post - wsol.pre; tokenMap.delete(WSOL_MINT); }

  let best = null;
  for (const [mint, { pre, post }] of tokenMap) {
    const delta = post - pre;
    if (delta === 0) continue;
    const rel = pre > 0 ? Math.abs(delta) / pre : Infinity;
    if (!best || rel > best.rel || (rel === best.rel && Math.abs(delta) > Math.abs(best.delta))) best = { mint, pre, post, delta, rel };
  }
  if (!best) return null;

  if (best.delta > 0 && solDelta <= -MIN_SOL_SWAP) {
    return { side: 'BUY', mint: best.mint, tokenDelta: best.delta, preAmount: best.pre, postAmount: best.post, solDelta, pct: null };
  }
  if (best.delta < 0 && solDelta >= MIN_SOL_SWAP) {
    const pct = best.pre > 0 ? Math.min(100, (Math.abs(best.delta) / best.pre) * 100) : 100;
    return { side: 'SELL', mint: best.mint, tokenDelta: best.delta, preAmount: best.pre, postAmount: best.post, solDelta, pct: Math.round(pct * 100) / 100 };
  }
  return null; // plain transfer, token->token swap, LP add, etc.
}

// ---------- pump.fun launch filters ----------
// Accepts "mindev=0.5 maxdev=5 minmcap=25 maxmcap=80 kw=dog,cat" (any subset, any order).
// Returns { filters, errors }.
function parseLaunchFilters(text) {
  const filters = { minDevBuy: null, maxDevBuy: null, minMcap: null, maxMcap: null, keywords: [] };
  const errors = [];
  const map = { mindev: 'minDevBuy', maxdev: 'maxDevBuy', minmcap: 'minMcap', maxmcap: 'maxMcap' };
  for (const part of String(text || '').trim().split(/\s+/).filter(Boolean)) {
    const m = part.match(/^([a-z]+)=(.+)$/i);
    if (!m) { errors.push(`Unrecognised: ${part}`); continue; }
    const key = m[1].toLowerCase(), val = m[2];
    if (map[key]) {
      const n = parseFloat(val);
      if (isNaN(n) || n < 0) errors.push(`Bad number for ${key}`); else filters[map[key]] = n;
    } else if (key === 'kw' || key === 'keywords') {
      filters.keywords = val.split(',').map(s => s.trim().toLowerCase()).filter(Boolean).slice(0, 10);
    } else errors.push(`Unknown filter: ${key}`);
  }
  if (filters.minDevBuy !== null && filters.maxDevBuy !== null && filters.minDevBuy > filters.maxDevBuy) errors.push('mindev > maxdev');
  if (filters.minMcap !== null && filters.maxMcap !== null && filters.minMcap > filters.maxMcap) errors.push('minmcap > maxmcap');
  return { filters, errors };
}

// evt: PumpPortal subscribeNewToken message
function launchPassesFilters(evt, filters = {}) {
  const dev  = Number(evt.solAmount) || 0;
  const mcap = Number(evt.marketCapSol) || 0;
  if (filters.minDevBuy != null && dev  < filters.minDevBuy) return false;
  if (filters.maxDevBuy != null && dev  > filters.maxDevBuy) return false;
  if (filters.minMcap   != null && mcap < filters.minMcap)   return false;
  if (filters.maxMcap   != null && mcap > filters.maxMcap)   return false;
  if (filters.keywords?.length) {
    const hay = `${evt.name || ''} ${evt.symbol || ''}`.toLowerCase();
    if (!filters.keywords.some(k => hay.includes(k))) return false;
  }
  return true;
}

function describeFilters(f = {}) {
  const parts = [];
  if (f.minDevBuy != null || f.maxDevBuy != null) parts.push(`dev buy ${f.minDevBuy ?? 0}–${f.maxDevBuy ?? '∞'} SOL`);
  if (f.minMcap   != null || f.maxMcap   != null) parts.push(`mcap ${f.minMcap ?? 0}–${f.maxMcap ?? '∞'} SOL`);
  if (f.keywords?.length) parts.push(`keywords: ${f.keywords.join(', ')}`);
  return parts.length ? parts.join(' | ') : 'none';
}

// Sliding one-hour window. Returns { allowed, log } (log already pruned and, if allowed, appended).
function checkHourlyLimit(log = [], max, now = Date.now()) {
  const pruned = log.filter(t => now - t < 3600000);
  if (pruned.length >= max) return { allowed: false, log: pruned };
  return { allowed: true, log: [...pruned, now] };
}

// ---------- safety / risk score ----------
// facts: {
//   mintAuthority, freezeAuthority (string|null), dangerousExtensions: string[],
//   topHolderPct, top10Pct (excluding program-owned accounts; null if unknown),
//   liquidityUsd (null if unknown), onBondingCurve (bool),
//   buyRoute (bool|null), sellRoute (bool|null), roundTripLossPct (number|null),
//   rugcheck: { score_normalised, risks:[{name,level}] } | null
// }
// Returns { score (0-100, higher = safer), level, risks:[], positives:[], hardFail }
function computeRiskScore(facts) {
  let score = 100; const risks = [], positives = []; let hardFail = false;

  if (facts.authorityUnknown) { score -= 15; risks.push('⚠️ Could not verify mint/freeze authority (RPC error)'); }

  if (facts.mintAuthority) { score -= 25; risks.push('🚨 Mint authority NOT revoked (dev can mint more)'); }
  else if (facts.mintAuthority === null) positives.push('✅ Mint authority revoked');

  if (facts.freezeAuthority) { score -= 35; hardFail = true; risks.push('🚨 Freeze authority active (dev can freeze your tokens)'); }
  else if (facts.freezeAuthority === null) positives.push('✅ Freeze authority revoked');

  if (facts.dangerousExtensions?.length) { score -= 30; hardFail = true; risks.push(`🚨 Token-2022 extensions: ${facts.dangerousExtensions.join(', ')}`); }

  if (facts.topHolderPct != null) {
    if (facts.topHolderPct > 50)      { score -= 30; risks.push(`🚨 Top holder owns ${facts.topHolderPct.toFixed(1)}%`); }
    else if (facts.topHolderPct > 20) { score -= 15; risks.push(`⚠️ Top holder owns ${facts.topHolderPct.toFixed(1)}%`); }
    else positives.push(`✅ Top holder ${facts.topHolderPct.toFixed(1)}%`);
  }
  if (facts.top10Pct != null) {
    if (facts.top10Pct > 80)      { score -= 20; risks.push(`🚨 Top 10 holders own ${facts.top10Pct.toFixed(1)}%`); }
    else if (facts.top10Pct > 50) { score -= 10; risks.push(`⚠️ Top 10 holders own ${facts.top10Pct.toFixed(1)}%`); }
    else positives.push(`✅ Top 10 hold ${facts.top10Pct.toFixed(1)}%`);
  }

  if (facts.onBondingCurve) {
    positives.push('ℹ️ On pump.fun bonding curve (no LP yet)');
  } else {
    if (facts.liquidityUsd != null) {
      if (facts.liquidityUsd < 5000)       { score -= 20; risks.push(`⚠️ Very low liquidity ($${Math.round(facts.liquidityUsd)})`); }
      else if (facts.liquidityUsd < 20000) { score -= 10; risks.push(`⚠️ Low liquidity ($${Math.round(facts.liquidityUsd)})`); }
      else positives.push('✅ Liquidity OK');
    }
    if (facts.buyRoute && facts.sellRoute === false) {
      score -= 40; hardFail = true; risks.push('🚨 HONEYPOT: buy route exists but no sell route');
    } else if (facts.roundTripLossPct != null) {
      if (facts.roundTripLossPct > 60)      { score -= 40; hardFail = true; risks.push(`🚨 HONEYPOT-like: buy→sell loses ${facts.roundTripLossPct.toFixed(1)}%`); }
      else if (facts.roundTripLossPct > 25) { score -= 20; risks.push(`⚠️ High round-trip loss ${facts.roundTripLossPct.toFixed(1)}% (tax/impact)`); }
      else positives.push(`✅ Sell simulation OK (round trip −${Math.max(0, facts.roundTripLossPct).toFixed(1)}%)`);
    } else if (facts.buyRoute === false) {
      score -= 10; risks.push('⚠️ No Jupiter route (cannot simulate sell)');
    }
  }

  if (facts.rugcheck) {
    const danger = (facts.rugcheck.risks || []).filter(r => r.level === 'danger');
    if (danger.length) {
      score -= Math.min(30, danger.length * 10);
      risks.push(`🚨 RugCheck: ${danger.slice(0, 3).map(r => r.name).join(', ')}`);
    } else positives.push('✅ RugCheck: no danger flags');
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  if (hardFail) score = Math.min(score, 25);
  const level = score >= 70 ? 'LOW' : score >= 50 ? 'MEDIUM' : score >= 30 ? 'HIGH' : 'CRITICAL';
  return { score, level, risks, positives, hardFail };
}

// settings: { mode: 'off'|'warn'|'block', minScore }
// Returns 'ok' | 'warn' | 'block'
function safetyVerdict(report, settings = {}) {
  if (!report || settings.mode === 'off') return 'ok';
  const risky = report.hardFail || report.score < (settings.minScore ?? 50);
  if (!risky) return 'ok';
  return settings.mode === 'block' ? 'block' : 'warn';
}

function riskEmoji(level) {
  return { LOW: '🟢', MEDIUM: '🟡', HIGH: '🟠', CRITICAL: '🔴' }[level] || '⚪';
}

// ---------- price alerts ----------
// Parses "above 0.002", ">0.002", "below 0.001", "<0.001", "+20%", "-15%", "0.002" (direction from current price)
// Optional trailing word "rearm"/"once". Returns { type, target, rearm } or { error }.
function parseAlertSpec(text, currentPrice = null) {
  let t = String(text || '').trim().toLowerCase();
  let rearm = null;
  const rm = t.match(/\s+(rearm|repeat|once)$/);
  if (rm) { rearm = rm[1] !== 'once'; t = t.slice(0, rm.index).trim(); }
  let m;
  if ((m = t.match(/^([+-])\s*(\d+(?:\.\d+)?)\s*%$/))) {
    const pct = parseFloat(m[2]);
    if (!(pct > 0)) return { error: 'Percentage must be > 0' };
    return { type: m[1] === '+' ? 'pct_up' : 'pct_down', target: pct, rearm };
  }
  if ((m = t.match(/^(above|>|>=|below|<|<=)?\s*\$?(\d*\.?\d+(?:e-?\d+)?)$/))) {
    const price = parseFloat(m[2]);
    if (!(price > 0)) return { error: 'Price must be > 0' };
    let dir = m[1];
    if (!dir) {
      if (!(currentPrice > 0)) return { error: 'Say "above" or "below" (current price unknown)' };
      dir = price >= currentPrice ? 'above' : 'below';
    }
    return { type: (dir === 'above' || dir.startsWith('>')) ? 'above' : 'below', target: price, rearm };
  }
  return { error: 'Format: above 0.002 | below 0.001 | +20% | -15%' };
}

// Evaluate one alert against a price. Returns { trigger, alert } where alert is the updated copy.
// Non-rearm alerts deactivate after firing. Rearm alerts disarm until price moves back 2% past the
// target (above/below) or reset their base price (pct alerts).
function evaluatePriceAlert(alert, price, now = Date.now()) {
  const a = { ...alert };
  if (!a.active || !(price > 0)) return { trigger: false, alert: a };
  if ((a.type === 'pct_up' || a.type === 'pct_down') && !(a.basePrice > 0)) { a.basePrice = price; return { trigger: false, alert: a }; }
  if (a.type === 'cross') { a.type = price < a.target ? 'above' : 'below'; } // migrated legacy alert

  if (a.armed === false) {
    if ((a.type === 'above' && price < a.target * 0.98) || (a.type === 'below' && price > a.target * 1.02)) a.armed = true;
    a.lastPrice = price;
    return { trigger: false, alert: a };
  }

  let hit = false;
  if (a.type === 'above')    hit = price >= a.target;
  if (a.type === 'below')    hit = price <= a.target;
  if (a.type === 'pct_up')   hit = price >= a.basePrice * (1 + a.target / 100);
  if (a.type === 'pct_down') hit = price <= a.basePrice * (1 - a.target / 100);
  a.lastPrice = price;
  if (!hit) return { trigger: false, alert: a };

  a.triggeredAt = now;
  a.triggerCount = (a.triggerCount || 0) + 1;
  if (!a.rearm) a.active = false;
  else if (a.type === 'pct_up' || a.type === 'pct_down') a.basePrice = price;
  else a.armed = false;
  return { trigger: true, alert: a };
}

function describeAlert(a) {
  if (a.type === 'above')    return `≥ $${a.target}`;
  if (a.type === 'below')    return `≤ $${a.target}`;
  if (a.type === 'pct_up')   return `+${a.target}% from $${a.basePrice ? Number(a.basePrice).toPrecision(4) : '…'}`;
  if (a.type === 'pct_down') return `−${a.target}% from $${a.basePrice ? Number(a.basePrice).toPrecision(4) : '…'}`;
  return `cross $${a.target}`;
}

// Legacy Markdown (parse_mode:'Markdown') breaks on stray _ * ` [ — strip them from untrusted text.
function mdSafe(s) { return String(s ?? '').replace(/[_*`\[\]]/g, ''); }


// ---------- rewards / loyalty ----------
const REWARD_TIERS = [
  { name: 'Bronze',   min: 0 },
  { name: 'Silver',   min: 100 },
  { name: 'Gold',     min: 500 },
  { name: 'Platinum', min: 1500 },
  { name: 'Diamond',  min: 5000 }
];

const REWARD_CATALOG = [
  { id: 'fee_badge_1d',  name: '1-day fee-boost badge', cost: 100, kind: 'badge' },
  { id: 'vip_badge_7d',  name: 'VIP badge (7 days)',    cost: 500, kind: 'badge' },
  { id: 'streak_shield', name: 'Streak shield',         cost: 250, kind: 'consumable' },
  { id: 'priority_tip',  name: 'Priority tip credit',   cost: 750, kind: 'credit' }
];

const CHECKIN_BASE_POINTS = 10;
const CHECKIN_STREAK_BONUS = 2; // extra points per streak day (capped)
const CHECKIN_STREAK_CAP = 7;
const TRADE_POINTS_PER_SOL = 20; // points per 1 SOL traded
const REFERRAL_BONUS_POINTS = 50;

function defaultRewards() {
  return {
    points: 0,
    streak: 0,
    lastCheckIn: null,
    history: [],
    claimed: [],
    tradePoints: 0,
    checkInPoints: 0,
    referralPoints: 0
  };
}

function rewardDayKey(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 10);
}

function rewardTier(points) {
  let tier = REWARD_TIERS[0];
  for (const t of REWARD_TIERS) {
    if ((points || 0) >= t.min) tier = t;
  }
  const idx = REWARD_TIERS.indexOf(tier);
  const next = REWARD_TIERS[idx + 1] || null;
  return {
    name: tier.name,
    min: tier.min,
    nextName: next ? next.name : null,
    nextMin: next ? next.min : null,
    pointsToNext: next ? Math.max(0, next.min - (points || 0)) : 0
  };
}

function pushRewardHistory(rewards, entry) {
  rewards.history.unshift(entry);
  if (rewards.history.length > 50) rewards.history = rewards.history.slice(0, 50);
  return rewards;
}

function awardRewardPoints(rewards, points, type, note, ts = Date.now()) {
  const r = { ...defaultRewards(), ...rewards };
  const amt = Math.floor(Number(points) || 0);
  if (!amt) return { ok: false, reason: 'zero', rewards: r, awarded: 0 };
  r.points = (r.points || 0) + amt;
  if (type === 'trade') r.tradePoints = (r.tradePoints || 0) + amt;
  if (type === 'checkin') r.checkInPoints = (r.checkInPoints || 0) + amt;
  if (type === 'referral') r.referralPoints = (r.referralPoints || 0) + amt;
  pushRewardHistory(r, { at: ts, type, points: amt, note: note || type });
  return { ok: true, rewards: r, awarded: amt, tier: rewardTier(r.points) };
}

function claimDailyCheckIn(rewards, ts = Date.now()) {
  const r = { ...defaultRewards(), ...rewards };
  const today = rewardDayKey(ts);
  if (r.lastCheckIn === today) {
    return { ok: false, reason: 'already_claimed', rewards: r, awarded: 0, message: 'Already checked in today. Come back tomorrow!' };
  }
  const yesterday = rewardDayKey(ts - 86400000);
  const streak = r.lastCheckIn === yesterday ? (r.streak || 0) + 1 : 1;
  const bonus = Math.min(CHECKIN_STREAK_CAP, streak) * CHECKIN_STREAK_BONUS;
  const awarded = CHECKIN_BASE_POINTS + bonus;
  r.streak = streak;
  r.lastCheckIn = today;
  const res = awardRewardPoints(r, awarded, 'checkin', `Daily check-in (streak ${streak})`, ts);
  return { ok: true, reason: 'claimed', rewards: res.rewards, awarded, streak, message: `+${awarded} pts (streak ${streak})` };
}

function tradeRewardPoints(amountSol) {
  const sol = Math.max(0, Number(amountSol) || 0);
  return Math.max(1, Math.floor(sol * TRADE_POINTS_PER_SOL));
}

function listClaimableRewards(rewards) {
  const pts = (rewards && rewards.points) || 0;
  return REWARD_CATALOG.map(item => ({
    ...item,
    affordable: pts >= item.cost,
    alreadyOwned: !!(rewards && rewards.claimed || []).find(c => c.id === item.id && item.kind === 'badge')
  }));
}

function redeemReward(rewards, rewardId, ts = Date.now()) {
  const r = { ...defaultRewards(), ...rewards };
  const item = REWARD_CATALOG.find(x => x.id === rewardId);
  if (!item) return { ok: false, reason: 'unknown', rewards: r, message: 'Unknown reward.' };
  if ((r.points || 0) < item.cost) return { ok: false, reason: 'insufficient', rewards: r, message: `Need ${item.cost} pts (you have ${r.points}).` };
  if (item.kind === 'badge' && (r.claimed || []).some(c => c.id === item.id)) {
    return { ok: false, reason: 'owned', rewards: r, message: 'You already own this badge.' };
  }
  r.points -= item.cost;
  r.claimed = r.claimed || [];
  r.claimed.unshift({ id: item.id, name: item.name, cost: item.cost, at: ts });
  if (r.claimed.length > 30) r.claimed = r.claimed.slice(0, 30);
  pushRewardHistory(r, { at: ts, type: 'redeem', points: -item.cost, note: `Redeemed ${item.name}` });
  return { ok: true, rewards: r, item, message: `Claimed ${item.name} (−${item.cost} pts)` };
}

function adminAdjustRewardPoints(rewards, delta, note = 'admin adjust', ts = Date.now()) {
  const r = { ...defaultRewards(), ...rewards };
  const amt = Math.floor(Number(delta) || 0);
  if (!amt) return { ok: false, reason: 'zero', rewards: r };
  r.points = Math.max(0, (r.points || 0) + amt);
  pushRewardHistory(r, { at: ts, type: 'admin', points: amt, note });
  return { ok: true, rewards: r, awarded: amt, tier: rewardTier(r.points) };
}

function formatRewardsSummary(rewards, referralCount = 0) {
  const r = { ...defaultRewards(), ...rewards };
  const tier = rewardTier(r.points);
  const nextLine = tier.nextName ? `Next: *${tier.nextName}* (${tier.pointsToNext} pts)` : 'Max tier reached 💎';
  const hist = (r.history || []).slice(0, 5).map((h, i) => {
    const sign = h.points >= 0 ? '+' : '';
    return `${i + 1}. ${sign}${h.points} — ${h.note || h.type}`;
  }).join('\n') || '_No activity yet._';
  return {
    text: `🎁 *Quantum Pepe Rewards*\n\n⭐ Points: *${r.points}*\n🏅 Tier: *${tier.name}*\n${nextLine}\n🔥 Check-in streak: *${r.streak}*\n\n📊 Breakdown\n• Check-ins: ${r.checkInPoints} pts\n• Trading: ${r.tradePoints} pts\n• Referrals: ${r.referralPoints} pts\n• Referrals invited: ${referralCount}\n\n🧾 Recent\n${hist}`,
    tier
  };
}

// ---------- Main menu layout (6 rows, matches the Quantum Pepe menu design) ----------
const MAIN_MENU_LAYOUT = [
  [['Buy', 'menu_buy'], ['Sell', 'menu_sell']],
  [['Positions', 'menu_positions'], ['Limit Orders', 'menu_limit'], ['DCA Orders', 'menu_dca']],
  [['Copy Trade', 'menu_copytrade'], ['Sniper 🆕', 'menu_sniper']],
  [['Trenches', 'menu_trenches'], ['💰 Rewards', 'menu_rewards'], ['⭐ Watchlist', 'menu_watchlist']],
  [['Withdraw', 'menu_withdraw'], ['Settings', 'menu_settings']],
  [['Help', 'menu_help'], ['↻ Refresh', 'refresh_main']]
];

// ---------- Watchlist ----------
const WATCHLIST_MAX = 20;
function addToWatchlist(list, address, symbol = '') {
  const wl = Array.isArray(list) ? list : [];
  if (wl.some(w => w.address === address)) return { ok: false, error: 'Already on your watchlist.', watchlist: wl };
  if (wl.length >= WATCHLIST_MAX) return { ok: false, error: `Watchlist is full (max ${WATCHLIST_MAX}).`, watchlist: wl };
  return { ok: true, watchlist: [...wl, { address, symbol: symbol || '', addedAt: Date.now() }] };
}
function removeFromWatchlist(list, index) {
  const wl = Array.isArray(list) ? [...list] : [];
  if (!(index >= 0 && index < wl.length)) return { ok: false, watchlist: wl, removed: null };
  const [removed] = wl.splice(index, 1);
  return { ok: true, watchlist: wl, removed };
}

// ---------- Trenches (DexScreener trending / new Solana tokens) ----------
function pickSolanaMints(entries, limit = 10) {
  const out = [];
  for (const e of Array.isArray(entries) ? entries : []) {
    if (e && e.chainId === 'solana' && typeof e.tokenAddress === 'string' && !out.includes(e.tokenAddress)) out.push(e.tokenAddress);
    if (out.length >= limit) break;
  }
  return out;
}
// Keep the best (most liquid) pair per base token, in the order the mints were given.
function bestPairsByMint(pairs, mints) {
  const best = new Map();
  for (const p of Array.isArray(pairs) ? pairs : []) {
    const m = p?.baseToken?.address;
    if (!m || p.chainId !== 'solana') continue;
    const prev = best.get(m);
    if (!prev || (p.liquidity?.usd || 0) > (prev.liquidity?.usd || 0)) best.set(m, p);
  }
  return mints.map(m => best.get(m)).filter(Boolean);
}
function compactUsd(n) {
  n = Number(n);
  if (!isFinite(n) || n <= 0) return '—';
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + n.toFixed(0);
}

module.exports = {
  WSOL_MINT, DEFAULT_COPY_AMOUNT,
  defaultLaunchSettings, normalizeSession, detectSwap,
  parseLaunchFilters, launchPassesFilters, describeFilters, checkHourlyLimit,
  computeRiskScore, safetyVerdict, riskEmoji,
  parseAlertSpec, evaluatePriceAlert, describeAlert, mdSafe,
  REWARD_TIERS, REWARD_CATALOG, CHECKIN_BASE_POINTS, REFERRAL_BONUS_POINTS,
  defaultRewards, rewardDayKey, rewardTier, awardRewardPoints, claimDailyCheckIn,
  tradeRewardPoints, listClaimableRewards, redeemReward, adminAdjustRewardPoints,
  formatRewardsSummary,
  MAIN_MENU_LAYOUT, WATCHLIST_MAX, addToWatchlist, removeFromWatchlist,
  pickSolanaMints, bestPairsByMint, compactUsd
};
