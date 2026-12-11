// Integration harness: loads snipe.js with Telegram stubbed out, drives fake updates through the
// new menus, and runs READ-ONLY live checks against mainnet APIs. Never signs or sends a transaction.
// Run: BOT_TOKEN=1:x PORT=0 node test/integration.js
const { Telegraf } = require('telegraf');
Telegraf.prototype.launch = async function () { console.log('[stub] launch skipped'); };
const calls = [];
const { Keypair, VersionedTransaction, Connection, PublicKey } = require('@solana/web3.js');
const fetch = require('node-fetch');

const M = require('../snipe.js');
M.bot.botInfo = { id: 1, is_bot: true, username: 'test_bot', first_name: 'T' };
require('telegraf').Telegram.prototype.callApi = async function (method, payload) {
  calls.push({ method, payload });
  if (method === 'sendMessage' || method === 'editMessageText') return { message_id: calls.length, chat: { id: payload.chat_id }, text: payload.text };
  return true;
};
const UID = 4242;
let uid = 1;
const msgUpdate = (text) => ({ update_id: uid++, message: { message_id: uid, date: 0, chat: { id: UID, type: 'private' }, from: { id: UID, is_bot: false, first_name: 'G', username: 'g' }, text,
  entities: text.startsWith('/') ? [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] : undefined } });
const cbUpdate = (data) => ({ update_id: uid++, callback_query: { id: String(uid), from: { id: UID, is_bot: false, first_name: 'G' }, chat_instance: '1', data,
  message: { message_id: 99, date: 0, chat: { id: UID, type: 'private' }, text: 'x' } } });
const lastText = () => { const c = [...calls].reverse().find(c => c.payload?.text); return c ? c.payload.text : ''; };
const lastButtons = () => { const c = [...calls].reverse().find(c => c.payload?.reply_markup); return JSON.stringify(c?.payload?.reply_markup || {}); };
let failures = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); if (!cond) failures++; };
const send = (u) => M.bot.handleUpdate(u);

const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

(async () => {
  await M.storage.addSubscriber(UID);
  // ---- Telegram flows (stubbed API) ----
  await send(msgUpdate('/start'));
  check('/start main menu has new buttons', /menu_copytrade/.test(lastButtons()) && /menu_launches/.test(lastButtons()) && /menu_alerts/.test(lastButtons()) && /menu_safety/.test(lastButtons()));

  await send(msgUpdate('/copy'));
  check('/copy shows copy menu', lastText().includes('Copy Trading'), lastText());
  await send(cbUpdate('copytrade_add'));
  await send(msgUpdate('7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU 0.25 whale1'));
  let s = await M.getSession(UID);
  check('add followed wallet with amount+label', s.copyTradeWallets.length === 1 && s.copyTradeWallets[0].amountSol === 0.25 && s.copyTradeWallets[0].label === 'whale1', JSON.stringify(s.copyTradeWallets));
  await send(cbUpdate('ct_amt_0_0.5'));
  await send(cbUpdate('ct_tog_0'));
  s = await M.getSession(UID);
  check('set amount + pause wallet', s.copyTradeWallets[0].amountSol === 0.5 && s.copyTradeWallets[0].enabled === false);
  await send(cbUpdate('ct_tog_0'));
  await send(cbUpdate('ct_toggle')); s = await M.getSession(UID);
  check('global copy toggle', s.copyTrade.enabled === false);
  await send(cbUpdate('ct_toggle'));
  await new Promise(r => setTimeout(r, 1500));
  check('copy-trade onLogs subscription registered', M.copyTrade.subs.has('7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU') || process.env.COPYTRADE_MODE === 'poll', [...M.copyTrade.subs.keys()].join(','));

  await send(msgUpdate('/launches'));
  check('/launches menu', lastText().includes('pump.fun Launches'), lastText());
  await send(cbUpdate('ln_filters'));
  await send(msgUpdate('mindev=0.5 maxmcap=60 kw=dog'));
  s = await M.getSession(UID);
  check('launch filters saved', s.launch.filters.minDevBuy === 0.5 && s.launch.filters.maxMcap === 60 && s.launch.filters.keywords[0] === 'dog');
  await send(cbUpdate('ln_snipe'));
  check('auto-snipe asks for confirmation', lastText().includes('Enable auto-snipe'), lastText());
  await send(cbUpdate('ln_snipe_yes')); s = await M.getSession(UID);
  check('auto-snipe refused without wallet', s.launch.autoSnipe === false);
  await send(cbUpdate('ln_fclear'));
  await send(cbUpdate('ln_alerts')); s = await M.getSession(UID);
  check('launch alerts ON', s.launch.alerts === true);

  // Real PumpPortal stream → alert delivered to our stubbed user
  const before = calls.length;
  await new Promise(r => setTimeout(r, 20000));
  const launchAlerts = calls.slice(before).filter(c => c.method === 'sendMessage' && String(c.payload.text).includes('New pump.fun launch'));
  check('live PumpPortal launch alert(s) delivered', launchAlerts.length > 0, `stream connected=${M.launchMon.connected}`);
  check('launch alert throttled to <= LAUNCH_ALERTS_PER_MINUTE', launchAlerts.length <= 10, String(launchAlerts.length));
  const liveMint = launchAlerts[0]?.payload.text.match(/<code>(\w+)<\/code>/)?.[1];
  await send(cbUpdate('ln_alerts_off'));

  await send(msgUpdate('/safety'));
  check('/safety menu', lastText().includes('Safety Checks'));
  await send(cbUpdate('sf_mode_block')); await send(cbUpdate('sf_min_70')); s = await M.getSession(UID);
  check('safety mode/min saved', s.safety.mode === 'block' && s.safety.minScore === 70);
  await send(cbUpdate('sf_mode_warn')); await send(cbUpdate('sf_min_50'));

  await send(msgUpdate('/alerts'));
  check('/alerts menu', lastText().includes('Price Alerts'));
  await send(cbUpdate('pa_add'));
  await send(msgUpdate(`${BONK} above 1`));
  await send(cbUpdate('pa_add'));
  await send(msgUpdate(`${BONK} below 1 rearm`));
  await send(cbUpdate('pa_add'));
  await send(msgUpdate(`${BONK} moon`));
  check('bad alert spec rejected', lastText().startsWith('❌'), lastText());
  s = await M.getSession(UID);
  check('two alerts stored', s.priceAlerts.length === 2 && s.priceAlerts[1].rearm === true, JSON.stringify(s.priceAlerts));
  const b2 = calls.length;
  await M.checkPriceAlerts();
  const fired = calls.slice(b2).filter(c => String(c.payload?.text).includes('PRICE ALERT'));
  s = await M.getSession(UID);
  check('alert checker fired only the "below 1" alert', fired.length === 1, String(fired.length));
  check('rearm alert stays active but disarmed', s.priceAlerts[1].active === true && s.priceAlerts[1].armed === false);
  const b3 = calls.length; await M.checkPriceAlerts();
  check('no duplicate fire on next check', calls.slice(b3).filter(c => String(c.payload?.text).includes('PRICE ALERT')).length === 0);

  // ---- Live read-only safety checks ----
  const rb = await M.runSafetyCheck(BONK, { fresh: true });
  console.log('BONK:', rb.score, rb.level, rb.risks, rb.facts.roundTripLossPct);
  check('BONK: authorities revoked, sell route ok', rb.facts.mintAuthority === null && rb.facts.freezeAuthority === null && rb.facts.sellRoute === true);
  const ru = await M.runSafetyCheck(USDC, { fresh: true });
  console.log('USDC:', ru.score, ru.level, ru.risks);
  check('USDC: freeze authority flagged (hard fail)', ru.hardFail === true);
  if (liveMint) {
    const rp = await M.runSafetyCheck(liveMint, { onBondingCurve: true, skipJupiter: true, skipRugcheck: true, pair: null, fresh: true });
    console.log('live pump token', liveMint, rp.score, rp.level, rp.risks, rp.positives, rp.details?.notes);
    check('fresh pump.fun token: mint+freeze revoked', rp.facts.mintAuthority === null && rp.facts.freezeAuthority === null);
    // PumpPortal trade-local: build (NOT sign/send) a tx for a random empty wallet to confirm the API shape
    const kp = Keypair.generate();
    const res = await fetch(process.env.PUMPPORTAL_TRADE_API || 'https://pumpportal.fun/api/trade-local', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ publicKey: kp.publicKey.toBase58(), action: 'buy', mint: liveMint, amount: 0.01, denominatedInSol: 'true', slippage: 15, priorityFee: 0.0005, pool: 'pump' }) });
    let ok = false, info = `status ${res.status}`;
    if (res.status === 200) { try { const tx = VersionedTransaction.deserialize(new Uint8Array(await res.arrayBuffer())); ok = tx.message.staticAccountKeys.some(k => k.equals(kp.publicKey)); } catch (e) { info = e.message; } }
    else info += ' ' + (await res.text()).slice(0, 200);
    check('PumpPortal trade-local returns a deserializable VersionedTransaction', ok, info);
  }
  await send(msgUpdate(`/safety ${BONK}`));
  check('/safety <mint> report', calls.slice(-3).some(c => String(c.payload?.text).includes('RUG / HONEYPOT CHECK')), lastText());

  // ---- Copy-trade swap detection on a real mainnet tx ----
  try {
    const conn = new Connection(process.env.SOLANA_RPC || 'https://api.mainnet-beta.solana.com', 'confirmed');
    const { detectSwap } = require('../lib/features');
    const PUMP = new PublicKey('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P');
    const sigs = await conn.getSignaturesForAddress(PUMP, { limit: 40 });
    let found = null;
    for (const sg of sigs.filter(x => !x.err)) {
      const r0 = await fetch(process.env.SOLANA_RPC || 'https://api.mainnet-beta.solana.com', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [sg.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }] }) });
      const tx = (await r0.json()).result;
      const signer = tx?.transaction.message.accountKeys.find(k => k.signer)?.pubkey;
      const r = signer && detectSwap(tx, signer);
      if (r) { found = { sig: sg.signature, signer, ...r }; break; }
      await new Promise(r => setTimeout(r, 300));
    }
    console.log('detectSwap on live pump.fun tx:', found);
    check('detectSwap recognises a real pump.fun trade', !!found);
  } catch (e) { console.log('live detectSwap skipped:', e.message); }

  console.log(`\n${failures ? failures + ' FAILURE(S)' : 'ALL CHECKS PASSED'}`);
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(2); });
