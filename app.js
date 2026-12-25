'use strict';
/* Family Stock Game: phone web app. Talks to the Apps Script backend in Code.gs.
   With an empty scriptUrl it runs in preview mode: the same Code.gs runs in a hidden frame
   (tools/preview-backend.html) on an imitation of Google Sheets, with pretend prices. */

const CFG = window.CFG || {};
const LIVE = !!(CFG.scriptUrl && CFG.scriptUrl.trim());
const META = {};
(window.STOCK_LIST || []).forEach(r => { META[r[0]] = { t: r[0], tv: r[1], name: r[2], group: r[3], blurb: r[4], kind: r[5] || '' }; });
const SECTORS = window.SECTORS || [...new Set((window.STOCK_LIST || []).map(r => r[3]))];
const SECTOR_INFO = window.SECTOR_INFO || {};
// Holding and player colors: no reds or oranges, so they never look like losses or bad grades.
const COLORS = ['#0f7b5f', '#1971c2', '#9c36b5', '#0b7285', '#5f3dc4', '#795548', '#364fc7', '#862e9c', '#5c6f0a', '#1864ab'];
const GHOST_COLOR = '#495057';
const REFRESH_MS = 120000;   // the server's prices change at most every 2 minutes
const REDUCED = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------------- helpers ---------------- */
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { } },
};
const $ = (s, el) => (el || document).querySelector(s);
const $$ = (s, el) => [...(el || document).querySelectorAll(s)];
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ok = x => x != null && isFinite(x);
const MINUS = '−';

function money(x) {
  if (!ok(x)) return '—';
  return (x < 0 ? MINUS : '') + '$' + Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function money0(x) {
  if (!ok(x)) return '—';
  return (x < 0 ? MINUS : '') + '$' + Math.round(Math.abs(x)).toLocaleString('en-US');
}
function big(x) {
  if (!ok(x)) return '—';
  const a = Math.abs(x), s = x < 0 ? MINUS : '';
  if (a >= 1e12) return s + '$' + (a / 1e12).toFixed(2) + 'T';
  if (a >= 1e9) return s + '$' + (a / 1e9).toFixed(1) + 'B';
  if (a >= 1e6) return s + '$' + (a / 1e6).toFixed(0) + 'M';
  return s + '$' + Math.round(a).toLocaleString('en-US');
}
function sMoney(x) { if (!ok(x)) return '—'; x = Math.round(x * 100) / 100; return (x > 0 ? '+' : x < 0 ? MINUS : '') + money(Math.abs(x)); }
function pct(x, d) { if (!ok(x)) return '—'; const s = Math.abs(x * 100).toFixed(d == null ? 1 : d); return (+s === 0 ? '' : x > 0 ? '+' : MINUS) + s + '%'; }
function pctU(x, d) { if (!ok(x)) return '—'; const s = Math.abs(x * 100).toFixed(d == null ? 1 : d); return (x < 0 && +s !== 0 ? MINUS : '') + s + '%'; }
function shareFmt(n) { return (+n || 0).toLocaleString('en-US', { maximumFractionDigits: 4 }); }
function upDown(x) { return !ok(x) || Math.abs(x) < 1e-9 ? 'flat' : x > 0 ? 'up' : 'down'; }
// A change with an arrow, so gains and losses don't rely on color alone.
function chg(text, x) { const c = text[0] === '+' || text[0] === MINUS ? upDown(x) : 'flat'; return '<span class="chg ' + c + '">' + text + '</span>'; }
function r2(x) { return Math.round(x * 100) / 100; }
function r6(x) { return Math.round(x * 1e6) / 1e6; }
function initial(name) { return esc((String(name || '?').trim()[0] || '?').toUpperCase()); }
function parseDay(d) { const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd); }
function fmtDay(d) { return parseDay(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); }
function fmtLong(d) { return parseDay(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); }
// The server's date while its answer is fresh; otherwise this phone's clock (saved numbers may be days old).
function todayNY() { return (fresh() && S.data.today) || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date()); }
function fresh() { return !!(S.data && Date.now() - (S.data.receivedAt || 0) < 5 * 60000); }
function daysBetween(a, b) { return Math.round((parseDay(b) - parseDay(a)) / 86400000); }
function addDays(d, n) { const x = parseDay(d); x.setDate(x.getDate() + n); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); }
function timeStr(ms) { return new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); }

function toast(msg, ms) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('top', !$('#sheet-wrap').hidden);   // over a sheet, show it at the top so it doesn't cover the sheet's text
  t.classList.remove('show'); void t.offsetWidth; t.classList.add('show');
  clearTimeout(toast.h);
  toast.h = setTimeout(() => t.classList.remove('show'), ms || 3000);
}

// NYSE full-day holidays and 1 pm early closes (same lists as Code.gs; update yearly). Used only until the server answers.
const MARKET_HOLIDAYS = ['2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24'];
const EARLY_CLOSES = ['2026-11-27', '2026-12-24', '2027-11-26'];
const TRADE_FROM = 595;   // trades go through at once from 9:55 am Eastern (the game's prices are up to 20 minutes behind)
// The market's state: open (9:30 to the close), trading (9:55 to the close), closeAt (minutes after midnight, Eastern).
function market() {
  if (fresh() && typeof S.data.marketOpen === 'boolean') {
    const d = S.data;
    return { open: d.marketOpen, trading: typeof d.tradingOpen === 'boolean' ? d.tradingOpen : d.marketOpen, day: d.tradingDay !== false, closeAt: d.closeAt || 960 };
  }
  const p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
    .formatToParts(new Date()).forEach(x => { p[x.type] = x.value; });
  const mins = (+p.hour % 24) * 60 + (+p.minute), day = todayNY();
  const tday = !['Sat', 'Sun'].includes(p.weekday) && !MARKET_HOLIDAYS.includes(day);
  const closeAt = EARLY_CLOSES.includes(day) ? 780 : 960;
  const open = tday && mins >= 570 && mins < closeAt;
  return { open, trading: open && mins >= TRADE_FROM, day: tday, closeAt };
}
function marketOpen() { return market().open; }
function tradingOpen() { return market().trading; }

/* ---------------- server (or preview) ---------------- */
function fetchT(url, opts, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms || 30000);
  return fetch(url, Object.assign({ signal: ctl.signal }, opts)).finally(() => clearTimeout(t));
}
let previewWin = null;
function previewBackend() {
  if (!previewWin) previewWin = new Promise((res, rej) => {
    const f = document.createElement('iframe');
    f.src = 'tools/preview-backend.html'; f.hidden = true; f.title = 'Preview backend';
    f.onload = () => f.contentWindow.ready.then(() => res(f.contentWindow), rej);
    document.body.appendChild(f);
  });
  return previewWin;
}
async function api(action, body) {
  body = Object.assign({ action }, body || {});
  if (!LIVE) {
    const w = await previewBackend();
    return JSON.parse(w.doPost({ postData: { contents: JSON.stringify(body) } }).content);
  }
  const r = await fetchT(CFG.scriptUrl.trim(), {
    method: 'POST', redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  try { return JSON.parse(text); } catch (e) { throw new Error('The game server sent an unexpected answer. Try again in a minute.'); }
}

/* ---------------- app state ---------------- */
const S = {
  session: LS.get('sg.session', null),
  data: LS.get('sg.state', null),
  serverFund: LS.get('sg.fund', { at: '', data: {} }),
  staticFund: {},
  view: 'market', stock: null, prevView: 'market',
  filter: 'All', sort: 'name', search: '', famMode: 'season',
  open: new Set(),
  trade: null,
  loading: false, seq: 0, offline: false,
  lastPrices: {},
  sound: LS.get('sg.sound', true),
};
if (S.data && S.session && S.data.me && S.data.me.name.toLowerCase() !== S.session.name.toLowerCase()) S.data = null;
const userKey = () => (S.session ? S.session.name.toLowerCase() : '');
const uLS = { get: (k, d) => LS.get('sg.' + k + '.' + userKey(), d), set: (k, v) => LS.set('sg.' + k + '.' + userKey(), v) };

function fundFor(t) {
  const f = (S.serverFund.data && S.serverFund.data[t]) || S.staticFund[t] || null;
  if (f && META[t] && META[t].kind === 'brk') { const g = Object.assign({}, f); delete g.shares; delete g.eps; delete g.dps; return g; }
  return f;
}
function quote(t) { return S.data && S.data.quotes ? S.data.quotes[t] : null; }
function startCash() { return (S.data && S.data.startCash) || CFG.startCash || 10000; }
function tickers() {
  const q = (S.data && S.data.quotes) || {};
  const list = Object.keys(META).filter(t => q[t] || !S.data);
  Object.keys(q).forEach(t => { if (!META[t]) { META[t] = { t, tv: t, name: q[t].name || t, group: 'Other', blurb: '', kind: '' }; list.push(t); } });
  return list;
}

async function loadStaticFund() {
  try {
    const r = await fetch('fundamentals.json', { cache: 'no-cache' });
    S.staticFund = (await r.json()).data || {};
  } catch (e) { }
}

async function refresh(showErrors) {
  if (!S.session || S.loading) return;
  S.loading = true;
  const seq = ++S.seq;   // a newer request (or a trade) makes this answer out of date
  try {
    const res = await api('state', { name: S.session.name, token: S.session.token, fundAt: S.serverFund.at || '', earned: newBadgeIds() });
    if (seq !== S.seq) return;
    if (!res.ok) {
      if (/sign in/i.test(res.error || '')) { signOut(); toast(res.error); return; }
      throw new Error(res.error || 'Something went wrong');
    }
    S.offline = false;
    acceptState(res);
  } catch (e) {
    if (seq !== S.seq) return;
    S.offline = true;
    if (showErrors) toast('Could not reach the game server. Showing saved numbers.');
    if (S.view === 'market' && $('#mstatus')) marketList();
  } finally { S.loading = false; }
}
function acceptState(res) {
  if (res.fund) { S.serverFund = { at: res.fundAt, data: res.fund }; LS.set('sg.fund', S.serverFund); }
  delete res.fund;
  res.receivedAt = Date.now();
  if (S.data && S.data.quotes) Object.keys(S.data.quotes).forEach(t => { S.lastPrices[t] = S.data.quotes[t].price; });
  S.data = res;
  LS.set('sg.state', res);
  checkBadges();
  render();
  if (S.trade && $('#tgo')) tradePreview();
}

function signOut() {
  LS.del('sg.session'); LS.del('sg.state');
  S.session = null; S.data = null; S.view = 'market'; S.stock = null;
  closeSheet();
  render();
}

/* ---------------- report card ---------------- */
const LEARN = {
  pe: { title: 'Price ÷ earnings (P/E)', what: 'How many dollars investors pay for each $1 of yearly profit. A P/E of 20 means the stock price equals 20 years of today\'s earnings per share.', rule: 'Under 20: reasonable. 20 to 35: expensive, so investors expect fast growth. Over 35: very expensive. A company losing money has no P/E.', also: 'Flip it and you get the earnings yield (E/P): a P/E of 20 is a 5% earnings yield, which you can compare with what a savings account pays.' },
  pb: { title: 'Price ÷ book value', what: 'The price compared with the company\'s net worth on its balance sheet (assets minus liabilities), per share.', rule: 'Under 3 is low. Software and brand-name companies often trade far higher, because their most valuable assets (code, brands, customers) are not on the balance sheet.' },
  div: { title: 'Dividend yield', what: 'Cash the company pays shareholders each year, as a percent of the share price. $2 a year on a $100 stock is a 2% yield. In this game you receive pretend dividends every trading day.', rule: '0% is normal for growing companies that reinvest their profits. 2% to 4% is a solid payer. A very high yield can be a warning that the price has dropped.' },
  range: { title: '52-week range', what: 'The lowest and highest prices over the past year, and where today\'s price sits between them.', rule: 'Near the low can be a bargain, or a sign of trouble. Near the high means investors have been buying.' },
  growth: { title: 'Revenue growth', what: 'How much more the company sold in the last 12 months than in the 12 months before.', rule: '10% or more: growing fast. 0% to 10%: steady. Below 0%: shrinking.' },
  margin: { title: 'Profit margin', what: 'Net income ÷ revenue: out of every $1 of sales, how many cents are left as profit after every cost, interest payment, and tax.', rule: '15% or more: very profitable. 5% to 15%: okay. Under 5%: thin. Grocery and discount stores run thin margins but sell enormous amounts.' },
  roe: { title: 'Return on equity (ROE)', what: 'Yearly profit ÷ shareholders\' equity. It shows how well management turns the owners\' money into more money.', rule: '15% or more: strong. 5% to 15%: okay. Under 5%: weak. A very high ROE can come from heavy borrowing, so check debt too.' },
  fcf: { title: 'Free cash flow', what: 'Cash from operations minus capital spending (buildings, factories, equipment). This spare cash pays down debt, funds dividends and buybacks, or pays for growth.', rule: 'Positive is good. Negative means the company is spending more than its business brings in, which is fine for a while if it is investing for growth.' },
  cash: { title: 'Cash on hand', what: 'Cash plus short-term investments the company could sell quickly.', rule: 'More cash than debt is very safe. Cash covering at least a quarter of the debt is okay.' },
  de: { title: 'Debt ÷ equity', what: 'Borrowed money compared with shareholders\' equity. Like comparing a mortgage with how much of the house you actually own.', rule: 'Under 0.5: low. 0.5 to 1.5: moderate. Over 1.5: high. "Negative equity" means liabilities exceed assets on paper, often because the company bought back a lot of its own stock.' },
  payoff: { title: 'Years to pay off debt', what: '(Debt − cash) ÷ yearly free cash flow. This is the company version of debt-to-income: how many years of spare cash it would take to repay everything it owes.', rule: 'Under 3 years: comfortable. 3 to 6: okay. Over 6, or no spare cash at all: watch out.' },
  current: { title: 'Current ratio', what: 'Current assets (cash, inventory, and money customers owe, all within a year) ÷ current liabilities (bills due within a year).', rule: '1.5 or more: comfortable. 1 to 1.5: okay. Under 1: tight. Some big retailers run tight on purpose because shoppers pay them before they pay suppliers.' },
  cap: { title: 'Market capitalization', what: 'Share price × shares outstanding: what the stock market says the whole company is worth.', rule: 'Over $200 billion: mega-cap. $10 to $200 billion: large-cap. $2 to $10 billion: mid-cap. Smaller companies can grow faster but are usually riskier.' },
  beta: { title: 'Volatility (beta)', what: 'How much the price swings compared with the whole market. A beta of 1 moves about like the S&P 500; 2 swings about twice as much, up and down.', rule: 'Under 0.8: defensive. 0.8 to 1.3: average. Over 1.3: volatile. Higher volatility means bigger possible gains and bigger possible losses.' },
};
const CARD_GROUPS = [
  { title: 'Is the price fair?', ids: ['pe', 'pb', 'div', 'range'] },
  { title: 'Is it growing and profitable?', ids: ['growth', 'margin', 'roe', 'fcf'] },
  { title: 'Is it financially strong?', ids: ['cash', 'de', 'payoff', 'current'] },
  { title: 'Size and volatility', ids: ['cap', 'beta'] },
];
const RATED = ['pe', 'growth', 'margin', 'roe', 'fcf', 'cash', 'de', 'payoff', 'current'];
const KIND_NOTE = {
  reit: 'REITs subtract large depreciation costs on their buildings, which makes profit (and so P/E) look worse than the cash they bring in. REIT investors usually use "funds from operations" (FFO) instead.',
  utility: 'Utilities borrow heavily to build power plants and lines. Their regulated, steady income lets them carry more debt than most companies, and spending on new plants often makes free cash flow negative.',
};

function analyze(t) {
  const m = META[t] || { t, name: t, kind: '' };
  const q = quote(t) || {};
  const f = fundFor(t) || {};
  const price = q.price;
  const shares = f.shares || (q.cap && price ? q.cap / price : null);
  const eps = ok(q.eps) ? q.eps : f.eps;
  const cap = q.cap || (price && shares ? price * shares : null);
  const bank = m.kind === 'bank' || m.kind === 'brk';
  const note = KIND_NOTE[m.kind] ? ' ' + KIND_NOTE[m.kind] : '';
  const it = {};
  const na = (why) => ({ v: '—', r: 'na', word: 'No data', math: why || 'This number is not available for this company.' });
  const R = (r, v, word, math) => ({ r, v, word, math });

  // price
  if (!ok(eps)) it.pe = na('P/E comes with live prices.');
  else if (eps <= 0) it.pe = R('bad', 'Losing money', 'Losing money', 'Earnings per share over the last year: ' + money(eps) + '. With no profit there is no P/E.' + (m.kind === 'reit' ? note : ''));
  else {
    const pe = ok(q.pe) && q.pe > 0 ? q.pe : price / eps;
    it.pe = R(pe <= 20 ? 'good' : pe <= 35 ? 'ok' : 'bad', pe.toFixed(1), pe <= 20 ? 'Reasonable' : pe <= 35 ? 'Expensive' : 'Very expensive',
      money(price) + ' price ÷ ' + money(eps) + ' earnings per share = ' + pe.toFixed(1) + '. Earnings yield: ' + pctU(1 / pe) + '.' + (m.kind === 'reit' ? note : ''));
  }
  if (ok(f.equity) && f.equity > 0 && shares && price) {
    const bv = f.equity / shares, pb = price / bv;
    it.pb = R('info', pb.toFixed(1), pb <= 3 ? 'Low' : pb <= 10 ? 'Medium' : 'High', money(price) + ' price ÷ ' + money(bv) + ' book value per share = ' + pb.toFixed(1) + '.');
  } else if (ok(f.equity) && f.equity <= 0) it.pb = R('info', 'Negative', 'Negative equity', 'Liabilities are larger than assets on paper, so price ÷ book does not work.');
  else it.pb = na();
  const dps = f.dps;
  if (ok(dps) && price) {
    const y = dps / price;
    it.div = R('info', y > 0 ? pctU(y, 2) : 'None', y > 0 ? (y >= 0.02 ? 'Solid payer' : 'Small payer') : 'Reinvests profits',
      y > 0 ? money(dps) + ' a year per share ÷ ' + money(price) + ' price = ' + pctU(y, 2) + '. $1,000 of this stock pays about ' + money(1000 * y) + ' a year (' + money(1000 * y / 252) + ' a trading day in the game).' : 'This company does not pay a dividend right now.');
  } else it.div = na();
  if (ok(q.hi) && ok(q.lo) && q.hi > q.lo && price) {
    const p = Math.max(0, Math.min(1, (price - q.lo) / (q.hi - q.lo)));
    it.range = R('info', Math.round(p * 100) + '% of the way up', p < 0.25 ? 'Near the low' : p > 0.75 ? 'Near the high' : 'Middle', 'Low ' + money(q.lo) + ', high ' + money(q.hi) + ', now ' + money(price) + '.');
    it.range.pos = p;
  } else it.range = na('The 52-week range comes with live prices.');

  // growth and profit
  if (ok(f.revenue) && ok(f.revenuePrev) && f.revenuePrev > 0) {
    const g = f.revenue / f.revenuePrev - 1;
    it.growth = R(g >= 0.10 ? 'good' : g >= 0 ? 'ok' : 'bad', pct(g), g >= 0.10 ? 'Growing fast' : g >= 0 ? 'Steady' : 'Shrinking', 'Revenue ' + big(f.revenue) + ' in the last 12 months, compared with ' + big(f.revenuePrev) + ' the year before.');
  } else it.growth = na();
  if (ok(f.netIncome) && ok(f.revenue) && f.revenue > 0) {
    const mg = f.netIncome / f.revenue;
    it.margin = R(mg >= 0.15 ? 'good' : mg >= 0.05 ? 'ok' : 'bad', pctU(mg), mg >= 0.15 ? 'Very profitable' : mg >= 0.05 ? 'Okay' : mg >= 0 ? 'Thin' : 'Losing money',
      big(f.netIncome) + ' net income ÷ ' + big(f.revenue) + ' revenue = ' + pctU(mg) + '. That is ' + Math.round(mg * 100) + '¢ of profit from each $1 of sales.');
  } else it.margin = na();
  if (ok(f.netIncome) && ok(f.equity)) {
    if (f.equity <= 0) it.roe = R('na', 'n/a', 'Negative equity', 'Shareholders\' equity is negative on paper, so ROE does not work for this company.');
    else {
      const roe = f.netIncome / f.equity;
      it.roe = R(roe >= 0.15 ? 'good' : roe >= 0.05 ? 'ok' : 'bad', pctU(roe), roe >= 0.15 ? 'Strong' : roe >= 0.05 ? 'Okay' : 'Weak', big(f.netIncome) + ' net income ÷ ' + big(f.equity) + ' equity = ' + pctU(roe) + '.');
    }
  } else it.roe = na();
  if (bank) it.fcf = R('na', 'n/a', 'Not for banks', 'A bank\'s or insurer\'s cash flow swings with loans, deposits, and investments, so free cash flow does not mean much for them.');
  else if (ok(f.fcf)) {
    it.fcf = R(f.fcf > 0 ? 'good' : 'bad', big(f.fcf), f.fcf > 0 ? 'Generates cash' : 'Burning cash',
      big(f.opCash) + ' operating cash flow − ' + big(f.capex || 0) + ' capital spending = ' + big(f.fcf) + ' in the last 12 months.' + (m.kind === 'utility' ? note : ''));
  } else it.fcf = na();

  // financial strength
  const cashTot = ok(f.cash) ? f.cash + (f.shortInv || 0) : null;
  const debt = f.debt;
  if (bank) {
    const why = 'Banks and insurers borrow (deposits and policies) and lend or invest as their business, so these measures do not fit. Regulators judge them by capital ratios instead.';
    it.cash = R('na', big(cashTot), 'Not for banks', why);
    it.de = R('na', 'n/a', 'Not for banks', why);
    it.payoff = R('na', 'n/a', 'Not for banks', why);
    it.current = R('na', 'n/a', 'Not for banks', why);
  } else {
    if (ok(cashTot)) {
      if (ok(debt) && debt > 0) {
        const cov = cashTot / debt;
        it.cash = R(cov >= 1 ? 'good' : cov >= 0.25 ? 'ok' : 'bad', big(cashTot), cov >= 1 ? 'More than its debt' : cov >= 0.25 ? 'Some cushion' : 'Small cushion', big(cashTot) + ' in cash and short-term investments covers ' + Math.round(cov * 100) + '% of its ' + big(debt) + ' debt.');
      } else if (ok(debt)) it.cash = R('good', big(cashTot), 'No debt', big(cashTot) + ' in cash and short-term investments, and no borrowed money reported.');
      else it.cash = R('info', big(cashTot), 'Cash', big(cashTot) + ' in cash and short-term investments. (This company does not report its debt in the standard way, or has none.)');
    } else it.cash = na();
    if (ok(f.equity) && f.equity <= 0) it.de = R('bad', 'Negative', 'Negative equity', 'Shareholders\' equity is ' + big(f.equity) + ' and debt is ' + big(debt) + '. On paper it owes more than it owns, usually from buying back lots of its own stock. Companies with steady profits can live with this, but it adds risk.');
    else if (ok(debt) && ok(f.equity)) {
      const de = debt / f.equity;
      it.de = R(de <= 0.5 ? 'good' : de <= 1.5 ? 'ok' : 'bad', de.toFixed(2), de <= 0.5 ? 'Low debt' : de <= 1.5 ? 'Moderate debt' : 'High debt', big(debt) + ' debt ÷ ' + big(f.equity) + ' equity = ' + de.toFixed(2) + '.' + (m.kind === 'utility' || m.kind === 'reit' ? note : ''));
    } else if (ok(f.liabilities) && ok(f.equity)) {
      const le = f.liabilities / f.equity;
      it.de = R(le <= 1 ? 'good' : le <= 3 ? 'ok' : 'bad', le.toFixed(2), le <= 1 ? 'Low' : le <= 3 ? 'Moderate' : 'High', 'This company does not report its debt in the standard way, so this uses total liabilities: ' + big(f.liabilities) + ' ÷ ' + big(f.equity) + ' equity = ' + le.toFixed(2) + '. For this version, under 1 is low and over 3 is high.');
    } else it.de = na();
    if (ok(debt) && ok(cashTot)) {
      const net = debt - cashTot;
      if (net <= 0) it.payoff = R('good', '0 years', 'Cash covers it', 'Its cash (' + big(cashTot) + ') is more than its debt (' + big(debt) + '), so it could repay everything today.');
      else if (ok(f.fcf) && f.fcf > 0) {
        const yrs = net / f.fcf;
        it.payoff = R(yrs <= 3 ? 'good' : yrs <= 6 ? 'ok' : 'bad', yrs > 50 ? '50+ years' : yrs.toFixed(1) + ' years', yrs <= 3 ? 'Comfortable' : yrs <= 6 ? 'Okay' : 'Slow', '(' + big(debt) + ' debt − ' + big(cashTot) + ' cash) ÷ ' + big(f.fcf) + ' free cash flow a year = ' + (yrs > 50 ? 'more than 50' : yrs.toFixed(1)) + ' years.' + (m.kind === 'utility' ? note : ''));
      } else if (ok(f.fcf)) it.payoff = R('bad', 'Never', 'No spare cash', 'It owes ' + big(net) + ' more than its cash, and it has no free cash flow to pay it down.' + (m.kind === 'utility' ? note : ''));
      else it.payoff = na('Its latest filings don\'t report capital spending in the standard way, so free cash flow (and the payoff time) can\'t be worked out.');
    } else it.payoff = na();
    if (ok(f.curAssets) && ok(f.curLiab) && f.curLiab > 0) {
      const cr = f.curAssets / f.curLiab;
      it.current = R(cr >= 1.5 ? 'good' : cr >= 1 ? 'ok' : 'bad', cr.toFixed(2), cr >= 1.5 ? 'Comfortable' : cr >= 1 ? 'Okay' : 'Tight', big(f.curAssets) + ' current assets ÷ ' + big(f.curLiab) + ' current liabilities = ' + cr.toFixed(2) + '.');
    } else it.current = na();
  }

  // size and volatility
  it.cap = ok(cap) ? R('info', big(cap), cap >= 2e11 ? 'Mega-cap' : cap >= 1e10 ? 'Large-cap' : cap >= 2e9 ? 'Mid-cap' : 'Small-cap', ok(shares) ? money(price) + ' × ' + (shares / 1e9).toFixed(2) + ' billion shares.' : 'Total value of all its shares.') : na('Market cap comes with live prices.');
  it.beta = ok(q.beta) ? R('info', q.beta.toFixed(2), q.beta < 0.8 ? 'Defensive' : q.beta <= 1.3 ? 'Average' : 'Volatile', 'A beta of ' + q.beta.toFixed(2) + ' means that when the market moves 10%, this stock has tended to move about ' + Math.round(q.beta * 10) + '%.') : na('Beta comes with live prices.');

  // Utilities and REITs borrow by design (steady rents and regulated rates pay for it), so judge their debt on their own scale.
  if (m.kind === 'utility' && ok(debt) && ok(f.equity) && f.equity > 0) {
    const de = debt / f.equity;
    Object.assign(it.de, { r: de <= 1.2 ? 'good' : de <= 2 ? 'ok' : 'bad', word: de <= 1.2 ? 'Low for a utility' : de <= 2 ? 'Normal for a utility' : 'High even for a utility' });
    it.de.math += ' For utilities, under 1.2 is low and up to 2 is normal.';
  }
  if (m.kind === 'utility' || m.kind === 'reit') {
    ['cash', 'payoff', 'current'].forEach(id => { if (it[id].r !== 'na') { it[id].r = 'info'; it[id].math += ' (Not counted in the grade: ' + (m.kind === 'utility' ? 'utilities' : 'REITs') + ' normally keep little cash and refinance their debt instead of paying it off.)'; } });
  }
  if (m.kind === 'utility' && it.fcf.r !== 'na') { it.fcf.r = 'info'; it.fcf.math += ' (Not counted in the grade: utilities pay for new plants and power lines with borrowed money, so negative free cash flow is normal for them.)'; }
  if (m.kind === 'reit' && it.roe.r !== 'na') { it.roe.r = 'info'; it.roe.math += ' (Not counted in the grade: depreciation on their buildings makes a REIT\'s profit, and so its ROE, look much weaker than the cash it brings in.)'; }
  const counts = { good: 0, ok: 0, bad: 0 };
  RATED.forEach(id => { if (counts[it[id].r] != null) counts[it[id].r]++; });
  const fund = m.kind !== 'fund' && Object.keys(f).length > 0;
  let grade = fund ? gradeOf(counts) : null, capped = false;
  // Price is one measure out of nine, so a superb business at a sky-high price could still get an A. Cap it at B.
  if (grade === 'A' && it.pe.r === 'bad') { grade = 'B'; capped = true; }
  return { m, q, f, it, counts, fund, grade, capped, take: fund ? quickTake(it, bank) : null };
}

function gradeOf(c) {
  const n = c.good + c.ok + c.bad;
  if (n < 4) return null;
  const s = (c.good * 2 + c.ok) / (2 * n);
  return s >= 0.85 ? 'A' : s >= 0.70 ? 'B' : s >= 0.55 ? 'C' : s >= 0.40 ? 'D' : 'F';
}

// The four big questions as traffic lights.
function quickTake(it, bank) {
  const score = ids => {
    const rs = ids.map(id => it[id].r).filter(r => r === 'good' || r === 'ok' || r === 'bad');
    if (!rs.length) return null;
    return rs.reduce((s, r) => s + (r === 'good' ? 2 : r === 'ok' ? 1 : 0), 0) / (2 * rs.length);
  };
  const light = s => s == null ? 'na' : s >= 0.67 ? 'good' : s >= 0.4 ? 'ok' : 'bad';
  const price = light(score(['pe'])), growth = light(score(['growth'])), profit = light(score(['margin', 'roe', 'fcf'])), safe = bank ? 'na' : light(score(['cash', 'de', 'payoff', 'current']));
  return [
    { q: 'Price', r: price, say: { good: 'Reasonable for its profits', ok: 'Expensive: growth is expected', bad: it.pe.v === 'Losing money' ? 'No profits to justify it yet' : 'Very expensive', na: 'Not enough data' }[price] },
    { q: 'Growth', r: growth, say: { good: 'Sales growing fast', ok: 'Sales growing slowly', bad: 'Sales shrinking', na: 'Not enough data' }[growth] },
    { q: 'Profit', r: profit, say: { good: 'Very profitable', ok: 'Somewhat profitable', bad: 'Weak or no profits', na: 'Not enough data' }[profit] },
    { q: 'Strength', r: safe, say: bank ? 'Banks are judged differently' : { good: 'Strong balance sheet', ok: 'Some debt, manageable', bad: 'Heavy debt or tight cash', na: 'Not enough data' }[safe] },
  ];
}

/* ---------------- badges ---------------- */
const BADGES = [
  { id: 'first', icon: '🚀', name: 'First Trade', how: 'Make your first trade.' },
  { id: 'fund', icon: '🧺', name: 'Index Investor', how: 'Own an index fund (VOO or QQQ).' },
  { id: 'div3', icon: '🧩', name: 'Diversified', how: 'Own stocks in 3 different sectors at once, each at least 5% of your total.' },
  { id: 'div5', icon: '🌐', name: 'Well Rounded', how: 'Own stocks in 5 different sectors at once, each at least 5% of your total.' },
  { id: 'research', icon: '🔎', name: 'Researcher', how: 'Read the report cards of 15 different companies.' },
  { id: 'value', icon: '💎', name: 'Value Hunter', how: 'Buy a company graded A or B with a P/E under 20.' },
  { id: 'patient', icon: '🐢', name: 'Patient Investor', how: 'Hold a stock for 30 days.' },
  { id: 'dividend', icon: '💵', name: 'Dividend Collector', how: 'Collect $25 of dividends in one season.' },
  { id: 'beat', icon: '🏁', name: 'Beat the Market', how: 'After your first week, be ahead of the S&P 500 with at least half your money invested.' },
  { id: 'comeback', icon: '📈', name: 'Comeback', how: 'Get back above your starting money after being down 5% or more.' },
];
// Sectors a player owns (any amount), or with minShare, only sectors worth at least that share of the player's total.
function sectorsHeld(h, minShare, total) {
  const q = (S.data && S.data.quotes) || {}, val = {};
  Object.keys(h || {}).forEach(t => {
    const g = (META[t] || {}).group;
    if (g && g !== 'Funds') val[g] = (val[g] || 0) + h[t].shares * ((q[t] || {}).price || 0);
  });
  return new Set(Object.keys(val).filter(g => !minShare || (total > 0 && val[g] >= minShare * total)));
}
// Share of a player's total that is invested (not cash).
function investedShare(p) { const P = portfolio(p); return P.total > 0 ? P.inv / P.total : 0; }
// The player against the S&P 500 ghost, both measured from the player's own first day (late joiners aren't
// compared with gains the market made before they started).
function vsMarket() {
  const d = S.data, season = (d && d.season) || {}, me = d && (d.family || []).find(f => f.me);
  if (!me || !ok(season.ghost)) return null;
  const hist = (d.history || {})[userKey()] || [], ghostHist = (d.history || {})[season.ghostKey] || [];
  const first = hist.length ? hist[0][0] : todayNY(), sc = startCash();
  let g0 = sc;   // the ghost started the season with the same money
  if (season.start && first > season.start) { const p = ghostHist.find(x => x[0] >= first); if (p) g0 = p[1]; }
  return { mine: me.value / sc - 1, sp: season.ghost / g0 - 1, days: daysBetween(first, todayNY()), lateStart: first > (season.start || first) };
}
function earnedNow() {
  const d = S.data;
  if (!d || !d.me) return [];
  const me = d.me, out = [], h = me.holdings || {}, today = todayNY();
  const trades = me.trades || [];
  if (trades.some(x => x.side === 'buy') || Object.keys(h).length) out.push('first');
  if (h.VOO || h.QQQ) out.push('fund');
  const total = portfolio(me).total, secs = sectorsHeld(h, 0.05, total).size;
  if (secs >= 3) out.push('div3');
  if (secs >= 5) out.push('div5');
  if (Object.keys(uLS.get('viewed', {})).length >= 15) out.push('research');
  if (trades.some(x => x.side === 'buy' && x.note && /^[AB]$/.test(x.note.grade) && x.note.pe > 0 && x.note.pe < 20)) out.push('value');
  if (Object.values(h).some(x => x.since && daysBetween(x.since, today) >= 30)) out.push('patient');
  if ((me.extras && me.extras.div || 0) >= 25) out.push('dividend');
  const vs = vsMarket();
  if (vs && vs.days >= 7 && investedShare(me) >= 0.5 && vs.mine > vs.sp) out.push('beat');
  const myVal = (d.family || []).find(f => f.me);
  const hist = (d.history || {})[userKey()] || [], sc = startCash();
  if (myVal && hist.some(p => p[1] <= sc * 0.95) && myVal.value > sc) out.push('comeback');
  return out;
}
function haveBadges() { return (S.data && S.data.me && S.data.me.extras && S.data.me.extras.badges) || {}; }
function newBadgeIds() { const have = haveBadges(); return earnedNow().filter(id => !have[id]); }
function checkBadges() {
  const fresh = newBadgeIds();
  const shown = uLS.get('badgeShown', {});
  const show = fresh.filter(id => !shown[id]);
  if (!show.length) return;
  show.forEach(id => { shown[id] = 1; });
  uLS.set('badgeShown', shown);
  const names = show.map(id => BADGES.find(x => x.id === id));
  setTimeout(() => {
    celebrate('badge');
    // On a trade receipt the badge goes inside it, so a message doesn't cover the receipt.
    const rc = $('.receipt');
    if (rc && !$('#rbadges')) {
      $('#rdone').insertAdjacentHTML('beforebegin', '<div id="rbadges" class="rbadges">' + names.map(b => '<div class="rbadge"><span aria-hidden="true">' + b.icon + '</span> Badge earned: <b>' + esc(b.name) + '</b></div>').join('') + '</div>');
    } else toast(names[0].icon + ' Badge earned: ' + names[0].name + (names.length > 1 ? ' (+' + (names.length - 1) + ' more)' : ''), 4500);
  }, 700);
  setTimeout(() => refresh(false), 1500);   // save it on the server
}

/* ---------------- sound and confetti ---------------- */
// iPhones only allow sound from an audio context that was started during a tap, so start it on the first tap.
let audio;
function unlockAudio() {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
  } catch (e) { }
}
['touchend', 'click'].forEach(ev => document.addEventListener(ev, function first() {
  if (S.sound) unlockAudio();
  if (audio && audio.state === 'running') { document.removeEventListener('touchend', first, true); document.removeEventListener('click', first, true); }
}, true));
function beep(kind) {
  if (!S.sound) return;
  try {
    unlockAudio();
    const notes = { buy: [784, 1047], sell: [659, 523], badge: [523, 659, 784, 1047], queued: [587, 587] }[kind] || [880];
    notes.forEach((f, i) => {
      const o = audio.createOscillator(), g = audio.createGain(), t0 = audio.currentTime + i * 0.09;
      o.type = 'triangle'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.18, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.22);
      o.connect(g).connect(audio.destination); o.start(t0); o.stop(t0 + 0.25);
    });
  } catch (e) { }
}
function confetti() {
  if (REDUCED) return;
  const c = document.createElement('canvas');
  c.className = 'confetti'; c.width = innerWidth * 2; c.height = innerHeight * 2;
  document.body.appendChild(c);
  const x = c.getContext('2d'), cols = ['#0f7b5f', '#f2b33d', '#1971c2', '#2fb344', '#9c36b5', '#ffd43b'];
  const parts = Array.from({ length: 140 }, () => ({ x: c.width / 2 + (Math.random() - 0.5) * 200, y: c.height * 0.35, vx: (Math.random() - 0.5) * 26, vy: -Math.random() * 30 - 8, s: 8 + Math.random() * 10, r: Math.random() * 6, c: cols[Math.floor(Math.random() * cols.length)] }));
  const t0 = performance.now();
  (function frame(t) {
    x.clearRect(0, 0, c.width, c.height);
    parts.forEach(p => { p.vy += 1.1; p.x += p.vx; p.y += p.vy; p.r += 0.2; x.save(); x.translate(p.x, p.y); x.rotate(p.r); x.fillStyle = p.c; x.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); x.restore(); });
    if (t - t0 < 1800) requestAnimationFrame(frame); else c.remove();
  })(t0);
}
function celebrate(kind) { beep(kind); if (kind === 'badge' || kind === 'first') confetti(); }
function countUp(el, to, fmt, ms) {
  if (!el) return;
  if (REDUCED) { el.textContent = fmt(to); return; }
  const t0 = performance.now();
  (function step(t) { const k = Math.min(1, (t - t0) / (ms || 600)), e = 1 - Math.pow(1 - k, 3); el.textContent = fmt(to * e); if (k < 1) requestAnimationFrame(step); })(t0);
}

/* ---------------- charts ---------------- */
function lineChart(series, o) {
  o = o || {};
  const W = 340, H = o.h || 170, P = { l: 48, r: o.labels ? 64 : 10, t: 10, b: 22 };
  const days = [...new Set(series.flatMap(s => s.points.map(p => p[0])))].sort();
  if (days.length < 2) return '<div class="chart-empty"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="#0f7b5f" stroke-width="2" stroke-linecap="round"><path d="M12 21v-9"/><path d="M12 12c0-4 3-6 7-6 0 4-3 6-7 6z"/><path d="M12 14c0-3-2-5-6-5 0 3 2 5 6 5z"/></svg><div>' + esc(o.empty || 'The chart fills in as the days go by.') + '</div></div>';
  const vals = series.flatMap(s => s.points.map(p => p[1]));
  if (ok(o.base)) vals.push(o.base);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < 1) { hi += 1; lo -= 1; }
  const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
  const x = d => P.l + days.indexOf(d) / (days.length - 1) * (W - P.l - P.r);
  const y = v => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
  let svg = '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(o.label || 'Chart') + '">';
  [hi - pad, (hi + lo) / 2, lo + pad].forEach(v => {
    svg += '<line x1="' + P.l + '" x2="' + (W - P.r) + '" y1="' + y(v).toFixed(1) + '" y2="' + y(v).toFixed(1) + '" class="grid"/>';
    svg += '<text x="' + (P.l - 4) + '" y="' + (y(v) + 3).toFixed(1) + '" class="axis" text-anchor="end">' + money0(v) + '</text>';
  });
  if (ok(o.base)) svg += '<line x1="' + P.l + '" x2="' + (W - P.r) + '" y1="' + y(o.base).toFixed(1) + '" y2="' + y(o.base).toFixed(1) + '" class="base"/>';
  svg += '<text x="' + P.l + '" y="' + (H - 6) + '" class="axis">' + fmtDay(days[0]) + '</text>';
  svg += '<text x="' + (W - P.r) + '" y="' + (H - 6) + '" class="axis" text-anchor="end">' + fmtDay(days[days.length - 1]) + '</text>';
  const ends = [];
  series.forEach(s => {
    if (!s.points.length) return;
    const d = s.points.map((p, i) => (i ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + y(p[1]).toFixed(1)).join(' ');
    if (series.length === 1) {
      const last = s.points[s.points.length - 1], first = s.points[0];
      svg += '<path d="' + d + ' L' + x(last[0]).toFixed(1) + ' ' + (H - P.b) + ' L' + x(first[0]).toFixed(1) + ' ' + (H - P.b) + ' Z" fill="' + s.color + '" opacity=".12"/>';
    }
    svg += '<path d="' + d + '" fill="none" stroke="' + s.color + '" stroke-width="' + (s.dash ? 1.8 : 2.2) + '"' + (s.dash ? ' stroke-dasharray="5 4"' : '') + ' stroke-linejoin="round" stroke-linecap="round"/>';
    const lp = s.points[s.points.length - 1];
    svg += '<circle cx="' + x(lp[0]).toFixed(1) + '" cy="' + y(lp[1]).toFixed(1) + '" r="3.2" fill="' + s.color + '"/>';
    if (o.labels) ends.push({ y: y(lp[1]), x: x(lp[0]), name: s.name, color: s.color });
  });
  // name labels at the line ends, nudged apart so they don't overlap
  ends.sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 11) ends[i].y = ends[i - 1].y + 11;
  ends.forEach(e => { svg += '<text x="' + (e.x + 6).toFixed(1) + '" y="' + (e.y + 3.5).toFixed(1) + '" class="endlabel" fill="' + e.color + '">' + esc(String(e.name).slice(0, 10)) + '</text>'; });
  return svg + '</svg>';
}

/* TradingView embeds: free widgets TradingView offers for websites; their attribution link must stay. */
function tvWidget(el, kind, cfg, gfUrl) {
  el.innerHTML = '<div class="tradingview-widget-container"><div class="tradingview-widget-container__widget"></div>' +
    '<div class="tradingview-widget-copyright"><a href="https://www.tradingview.com/" rel="noopener nofollow" target="_blank"><span class="blue-text">Track all markets on TradingView</span></a></div></div>';
  const s = document.createElement('script');
  s.type = 'text/javascript';
  s.src = 'https://s3.tradingview.com/external-embedding/embed-widget-' + kind + '.js';
  s.async = true;
  s.textContent = JSON.stringify(cfg);
  // Some school and work networks block TradingView: then say so instead of leaving a blank box.
  const failed = () => {
    if (!el.isConnected || el.querySelector('iframe')) return;
    el.innerHTML = '<div class="tvfail"><p><b>The chart couldn\'t load.</b></p><p class="muted small">Some school or work networks block TradingView, which draws these charts. Try again on another network' +
      (gfUrl ? ', or see the chart on <a target="_blank" rel="noopener" href="' + esc(gfUrl) + '">Google Finance</a>' : '') + '.</p></div>';
  };
  s.onerror = failed;
  setTimeout(failed, 10000);
  el.firstChild.appendChild(s);
}

/* ---------------- views ---------------- */
function render() {
  const app = $('#app');
  if (!S.session) { app.innerHTML = loginView(); bindLogin(); markPressed(app); return; }
  if (S.view === 'stock' && S.stock) { renderStock(); return; }
  if (!$('#frame')) { app.innerHTML = frame(); $('#who').onclick = accountSheet; }
  $$('.tabs button').forEach(b => { const on = b.dataset.view === S.view; b.classList.toggle('on', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  $('#who').innerHTML = '<span class="av" style="background:' + colorFor(S.session.name) + '">' + initial(S.session.name) + '</span>';
  const v = $('#view');
  if (S.view === 'market') renderMarket(v);
  else if (S.view === 'portfolio') v.innerHTML = portfolioView();
  else if (S.view === 'family') v.innerHTML = familyView();
  else if (S.view === 'learn') v.innerHTML = learnView();
  markPressed(v);
}

function colorFor(name) {
  const fam = (S.data && S.data.family) || [];
  const keys = fam.map(f => f.key).sort();
  const i = keys.indexOf(String(name).toLowerCase());
  if (i >= 0) return COLORS[i % COLORS.length];
  let h = 0; for (const c of String(name)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

function frame() {
  return '<div id="frame">' +
    '<header class="top"><div class="brand"><img src="icon-192.png" alt=""> Family Stock Game</div>' +
    (LIVE ? '' : '<span class="pill warn">Preview</span>') +
    '<button id="who" class="who" aria-label="Account and settings"></button></header>' +
    '<main id="view"></main>' +
    '<nav class="tabs">' +
    tabBtn('market', 'Market', '<path d="M3 17l5-5 4 4 8-8"/><path d="M14 8h6v6"/>') +
    tabBtn('portfolio', 'Portfolio', '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18"/><circle cx="16" cy="14.5" r="1.4"/>') +
    tabBtn('family', 'Family', '<circle cx="8" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M2.5 19c.5-3.5 3-5.5 5.5-5.5s5 2 5.5 5.5"/><path d="M14 14.5c2.5-.8 6 .5 7 4.5"/>') +
    tabBtn('learn', 'Learn', '<path d="M4 5h6a2 2 0 012 2v12a2 2 0 00-2-2H4z"/><path d="M20 5h-6a2 2 0 00-2 2v12a2 2 0 012-2h6z"/>') +
    '</nav></div>';
}
function tabBtn(view, label, icon) {
  return '<button data-view="' + view + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icon + '</svg><span>' + label + '</span></button>';
}
function goView(v) { S.view = v; maybeReload(); if (v === 'learn') uLS.set('learned', true); render(); window.scrollTo(0, 0); }

/* One click handler for the whole app (rows, links, expanders). */
document.addEventListener('click', e => {
  const el = e.target.closest('[data-view],[data-t],[data-go],[data-stock],[data-cancel],.mhead,[data-fam],[data-chip],[data-sort],[data-dismiss]');
  if (!el || el.closest('#sheet') && !el.matches('[data-cancel]')) return;
  if (el.matches('.tabs [data-view]')) return goView(el.dataset.view);
  if (el.dataset.t) return openStock(el.dataset.t);
  if (el.dataset.stock) { e.preventDefault(); return openStock(el.dataset.stock); }
  if (el.dataset.go) { e.preventDefault(); if (el.dataset.filter) { S.filter = el.dataset.filter; S.search = ''; const s = $('#msearch'); if (s) s.value = ''; } return goView(el.dataset.go); }
  if (el.dataset.cancel) return cancelOrder(el.dataset.cancel);
  if (el.dataset.fam) { S.famMode = el.dataset.fam; return render(); }
  if (el.dataset.chip) { S.filter = el.dataset.chip; return marketList(); }
  if (el.dataset.sort) { S.sort = el.dataset.sort; return marketList(); }
  if (el.dataset.dismiss) { uLS.set('onboardHide', true); return marketList(); }
  if (el.matches('.mhead')) {
    const m = el.parentNode, key = m.dataset.key;
    m.classList.toggle('open');
    el.setAttribute('aria-expanded', m.classList.contains('open'));
    if (m.classList.contains('open')) S.open.add(key); else S.open.delete(key);
  }
});

/* --- sign in --- */
function loginView() {
  const mode = S.loginMode || 'in';
  return '<div class="login">' +
    '<img class="logo" src="icon-512.png" alt="">' +
    '<h1>Family Stock Game</h1>' +
    '<p class="sub">Invest ' + money0(CFG.startCash || 10000) + ' of pretend money in real companies at real prices. Research them, build a portfolio, and try to beat the market. No trading fees.</p>' +
    (LIVE ? '' : '<p class="pill warn">Preview mode: pretend prices, saved in this browser only (join code: preview)</p>') +
    '<div class="seg" id="lmode"><button type="button" data-m="in" class="' + (mode === 'in' ? 'on' : '') + '">Sign in</button><button type="button" data-m="new" class="' + (mode === 'new' ? 'on' : '') + '">New player</button></div>' +
    '<form id="lform" autocomplete="off">' +
    '<label>Name<input id="lname" maxlength="20" autocapitalize="words" autocorrect="off" spellcheck="false" value="' + esc(S.lastName || LS.get('sg.lastName', '')) + '"></label>' +
    '<label>PIN (4 to 8 digits)<input id="lpin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8"></label>' +
    (mode === 'new' ? '<label>PIN again<input id="lpin2" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8"></label>' +
      '<label>Family join code<input id="lcode" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Ask whoever runs the game"></label>' : '') +
    '<button class="primary" id="lgo">' + (mode === 'new' ? 'Create my account' : 'Sign in') + '</button>' +
    '<p class="err" id="lerr" role="alert"></p></form></div>';
}
function bindLogin() {
  $$('#lmode button').forEach(b => b.onclick = () => { S.lastName = $('#lname').value; S.loginMode = b.dataset.m; render(); });
  $('#lform').onsubmit = async e => {
    e.preventDefault();
    const name = $('#lname').value.trim(), pin = $('#lpin').value.trim(), err = $('#lerr');
    err.textContent = '';
    if (!name) { err.textContent = 'Please enter your name.'; return; }
    if (!/^\d{4,8}$/.test(pin)) { err.textContent = 'The PIN must be 4 to 8 digits.'; return; }
    const isNew = (S.loginMode || 'in') === 'new';
    if (isNew && $('#lpin2').value.trim() !== pin) { err.textContent = 'The two PINs do not match.'; return; }
    const btn = $('#lgo'); btn.disabled = true; btn.textContent = 'One moment…';
    try {
      const res = await api(isNew ? 'signup' : 'login', { name, pin, code: isNew ? $('#lcode').value : undefined });
      if (!res.ok) throw new Error(res.error);
      S.session = { name: res.name, token: res.token };
      LS.set('sg.session', S.session); LS.set('sg.lastName', res.name);
      S.view = 'market'; S.data = null;
      render();
      await refresh(true);
      if (isNew) welcomeSheet(res.name);
    } catch (ex) {
      err.textContent = ex.name === 'AbortError' ? 'The server took too long. Try again.' : (ex.message || 'Something went wrong.');
      btn.disabled = false; btn.textContent = isNew ? 'Create my account' : 'Sign in';
    }
  };
}

// Shown once to a new player: the few rules worth knowing before the first trade.
function welcomeSheet(name) {
  openSheet('<div class="welcome"><h3>Welcome, ' + esc(name) + '!</h3><ul class="wlist">' +
    '<li><span aria-hidden="true">💵</span><span>You have <b>' + money0(startCash()) + '</b> of pretend money to invest.</span></li>' +
    '<li><span aria-hidden="true">🆓</span><span><b>No trading fees.</b> Buying and selling is free, like at many real brokers today, so trading costs you nothing but the price of the shares.</span></li>' +
    '<li><span aria-hidden="true">⏱️</span><span>Prices are real, up to 20 minutes behind. Trades go through from 9:55 am to 4 pm Eastern on market days; orders placed at other times wait until then.</span></li>' +
    '<li><span aria-hidden="true">🔒</span><span>Shares you buy can be sold starting the next trading day, and a stock you sell can be bought back the next trading day.</span></li>' +
    '<li><span aria-hidden="true">🏁</span><span>Try to beat the S&P 500 and the rest of the family. Game rules are in Learn.</span></li>' +
    '</ul><button class="primary" id="wgo">Let\'s go</button></div>', 'Welcome');
  $('#wgo').onclick = closeSheet;
}

/* --- market --- */
function renderMarket(v) {
  if (!$('#mlist', v)) {
    v.innerHTML = '<div id="onboard"></div><div class="status" id="mstatus"></div>' +
      '<input id="msearch" aria-label="Search companies" class="search" type="search" placeholder="Search companies or tickers" value="' + esc(S.search) + '" autocorrect="off" autocapitalize="off">' +
      '<div class="chips" id="mchips"></div><p class="sectorinfo" id="msector"></p>' +
      '<div class="sortrow"><span>Sort:</span><div class="seg small" id="msort">' +
      [['name', 'A–Z'], ['chg', 'Today'], ['card', 'Grade'], ['cap', 'Size']].map(s => '<button data-sort="' + s[0] + '">' + s[1] + '</button>').join('') +
      '</div></div><div id="mlist" class="list"></div>';
    $('#msearch', v).oninput = e => { S.search = e.target.value; marketList(); };
  }
  marketList();
}
function onboardHtml() {
  if (!S.data || uLS.get('onboardHide', false)) return '';
  const h = S.data.me.holdings || {};
  const steps = [
    ['Learn the four questions investors ask', !!uLS.get('learned', false), '<a href="#" data-go="learn">Open Learn</a>'],
    ['Open a company you know and read its quick take', Object.keys(uLS.get('viewed', {})).length > 0, ''],
    ['Make your first trade (try $1,000; trades are free)', (S.data.me.trades || []).length > 0 || Object.keys(h).length > 0 || (S.data.me.orders || []).length > 0, ''],
    ['Buy a company in a second sector', sectorsHeld(h).size >= 2, ''],
  ];
  const done = steps.filter(s => s[1]).length;
  if (done === steps.length) { uLS.set('onboardHide', true); return ''; }
  // Compact: finished steps collapse into the progress count, and only the next step is shown in full.
  const next = steps.find(s => !s[1]), rest = steps.filter(s => !s[1]).length - 1;
  return '<section class="card onboard"><div class="obhead"><h3>Getting started <span class="muted small">' + done + ' of ' + steps.length + ' done</span></h3>' +
    '<button class="link small" data-dismiss="1">Hide</button></div>' +
    '<div class="obbar"><i style="width:' + (done / steps.length * 100) + '%"></i></div>' +
    '<div class="obstep"><span class="tick" aria-hidden="true"></span><span><b>Next:</b> ' + next[0] + (next[2] ? ' · ' + next[2] : '') + '</span></div>' +
    (rest > 0 ? '<p class="muted small obrest">Then ' + steps.filter(s => !s[1]).slice(1).map(s => s[0].replace(/ \(.*\)$/, '').toLowerCase()).join('; ') + '.</p>' : '') +
    '</section>';
}
function marketList() {
  if (!$('#mlist')) return;
  $('#onboard').innerHTML = onboardHtml();
  const mk = market(), open = mk.open;
  const upd = S.data && S.data.receivedAt ? timeStr(S.data.receivedAt) : '';
  $('#mstatus').innerHTML = (S.data ? '' : '<span class="spin"></span> Loading prices… ') +
    '<span class="dot ' + (open ? 'live' : '') + '"></span><span>' + (open ? 'Market open' : 'Market closed') +
    ' · ' + (!open ? 'orders fill at the next open' : !mk.trading ? 'trades go through from 9:55 am Eastern' : LIVE ? 'prices up to 20 min behind' : 'pretend prices') +
    (open && mk.closeAt < 960 ? ' · <b>closes at 1 pm Eastern today</b>' : '') +
    (upd ? '<br>' + (S.offline ? '<b class="down">Offline.</b> Numbers from ' : 'Updated ') + upd : '') + '</span>';
  const held = (S.data && S.data.me && S.data.me.holdings) || {};
  const chips = ['All', 'Mine'].concat(SECTORS);
  $('#mchips').innerHTML = chips.map(c => '<button class="chip ' + (S.filter === c ? 'on' : '') + '" aria-pressed="' + (S.filter === c) + '" data-chip="' + esc(c) + '">' + esc(c) + '</button>').join('');
  $('#msector').textContent = SECTOR_INFO[S.filter] || '';
  $$('#msort button').forEach(b => b.classList.toggle('on', b.dataset.sort === S.sort));
  markPressed($('#msort').parentNode);
  const s = S.search.trim().toLowerCase();
  let rows = tickers().map(t => analyze(t)).filter(a => {
    if (S.filter === 'Mine' && !held[a.m.t]) return false;
    if (S.filter !== 'All' && S.filter !== 'Mine' && a.m.group !== S.filter) return false;
    if (s && !(a.m.name.toLowerCase().includes(s) || a.m.t.toLowerCase().includes(s) || (a.m.blurb || '').toLowerCase().includes(s))) return false;
    return true;
  });
  const score = a => a.grade ? 'FDCBA'.indexOf(a.grade) : -1;
  if (S.sort === 'name') rows.sort((a, b) => a.m.name.localeCompare(b.m.name));
  else if (S.sort === 'chg') rows.sort((a, b) => (b.q.chg || 0) - (a.q.chg || 0));
  else if (S.sort === 'cap') rows.sort((a, b) => (b.it.cap.v === '—' ? 0 : (b.q.cap || 0)) - (a.it.cap.v === '—' ? 0 : (a.q.cap || 0)) || a.m.name.localeCompare(b.m.name));
  else rows.sort((a, b) => score(b) - score(a) || (b.counts.good - a.counts.good) || a.m.name.localeCompare(b.m.name));
  if (S.filter === 'All' && !s) rows.sort((a, b) => (held[b.m.t] ? 1 : 0) - (held[a.m.t] ? 1 : 0));   // your stocks first
  $('#mlist').innerHTML = rows.length ? rows.map(a => {
    const q = a.q, last = S.lastPrices[a.m.t];
    const flash = ok(last) && q.price && Math.abs(q.price - last) > 1e-9 ? (q.price > last ? ' flash-up' : ' flash-down') : '';
    const h = held[a.m.t], gain = h && q.price ? h.shares * q.price - h.cost : null;
    const grade = a.grade ? '<span class="grade g' + a.grade + '" title="Report card grade">' + a.grade + '</span>' : '<span class="grade gn" title="' + (a.m.kind === 'fund' ? 'Fund' : 'No grade') + '">' + (a.m.kind === 'fund' ? '🧺' : '–') + '</span>';
    return '<button class="row" data-t="' + esc(a.m.t) + '">' +
      '<span class="tk">' + esc(a.m.t) + '</span>' +
      '<span class="nm"><b>' + esc(a.m.name) + '</b><small>' + (h ? '<span class="own">You own · ' + chg(pct(h.cost ? gain / h.cost : 0), gain) + '</span>' : esc(a.m.group)) + '</small></span>' +
      '<span class="px' + flash + '"><b>' + (q.price ? money(q.price) : '—') + '</b><small>' + (ok(q.chg) ? chg(pct(q.chg / 100, 2), q.chg) : '') + '</small></span>' + grade +
      '</button>';
  }).join('') : '<div class="empty">' + (S.filter === 'Mine' ? '<p>You don\'t own any stocks yet.</p><button class="secondary" data-go="market" data-filter="All">Show all companies</button>' :
    '<p>No matches. Try a ticker like AAPL or a word like "coffee".</p><button class="secondary" data-go="market" data-filter="All">Clear search</button>') + '</div>';
}

/* --- stock page --- */
function openStock(t) {
  if (S.view !== 'stock') S.prevView = S.view;
  S.stock = t; S.view = 'stock';
  const viewed = uLS.get('viewed', {}); if (!viewed[t]) { viewed[t] = 1; uLS.set('viewed', viewed); }
  history.pushState({ stock: t }, '');
  $('#app').innerHTML = '';
  render();
  window.scrollTo(0, 0);
  checkBadges();
}
function closeStock() {
  closeSheet();
  S.view = S.prevView || 'market'; S.stock = null;
  $('#app').innerHTML = '';
  render();
  maybeReload();
}
window.addEventListener('popstate', () => { if (S.view === 'stock') closeStock(); else if (S.trade) closeSheet(); });

function renderStock() {
  const t = S.stock, m = META[t] || { t, name: t, tv: t, group: '', blurb: '' };
  if (!$('#stock') || $('#stock').dataset.ticker !== t) {
    const gfUrl = 'https://www.google.com/finance/quote/' + encodeURIComponent(t + ':' + gfExchange(m.tv));
    $('#app').innerHTML = '<div id="stock" data-ticker="' + esc(t) + '">' +
      '<header class="top"><button class="back" id="sback" aria-label="Back"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M15 5l-7 7 7 7"/></svg></button>' +
      '<div class="brand">' + esc(m.name) + '</div></header>' +
      '<main class="stockpage"><div id="shead"></div><div id="stake"></div>' +
      '<section class="card chartcard"><div id="tvchart" class="tvbox"><p class="muted small center">Loading chart…</p></div></section>' +
      '<div id="sown"></div><div id="scard"></div>' +
      '<section class="card"><h3>More numbers</h3><p class="muted">TradingView\'s full financial statements for ' + esc(m.name) + ': income statement, balance sheet, and cash flow, with history.</p>' +
      '<button class="secondary" id="smore">Show full financials</button><div id="tvfin"></div>' +
      '<p class="links"><a target="_blank" rel="noopener" href="' + gfUrl + '">Google Finance</a> · ' +
      '<a target="_blank" rel="noopener" href="https://www.sec.gov/edgar/search/#/q=' + encodeURIComponent(m.name.replace(/\s*\(.*\)/, '')) + '">SEC filings</a></p></section>' +
      '</main><div class="tradebar"><button class="buy" id="sbuy">Buy</button><button class="sell" id="ssell">Sell</button></div></div>';
    $('#sback').onclick = () => history.back();
    $('#sbuy').onclick = () => openTrade(t, 'buy');
    $('#ssell').onclick = () => openTrade(t, 'sell');
    $('#smore').onclick = e => {
      e.target.remove();
      const box = $('#tvfin'); box.classList.add('tvfin');
      tvWidget(box, 'financials', { isTransparent: false, largeChartUrl: '', displayMode: 'regular', width: '100%', height: 560, colorTheme: 'light', symbol: m.tv, locale: 'en' }, gfUrl);
    };
    // Load the chart only when it scrolls into view (it is the heaviest part of the page).
    const chartCfg = {
      symbols: [[m.name, m.tv + '|12M']], chartOnly: false, width: '100%', height: 320, locale: 'en', colorTheme: 'light', autosize: false,
      showVolume: false, showMA: false, hideDateRanges: false, hideMarketStatus: true, hideSymbolLogo: true, scalePosition: 'right', scaleMode: 'Normal',
      fontFamily: '-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif', fontSize: '10', noTimeScale: false, valuesTracking: '1',
      changeMode: 'price-and-percent', chartType: 'area', lineWidth: 2, lineType: 0, dateRanges: ['1d|1', '1m|30', '3m|60', '12m|1D', '60m|1W', 'all|1M'],
      lineColor: '#0f7b5f', topColor: 'rgba(15,123,95,0.25)', bottomColor: 'rgba(15,123,95,0)',
    };
    const box = $('#tvchart');
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver(es => { if (es.some(x => x.isIntersecting)) { io.disconnect(); tvWidget(box, 'symbol-overview', chartCfg, gfUrl); } }, { rootMargin: '200px' });
      io.observe(box);
    } else tvWidget(box, 'symbol-overview', chartCfg, gfUrl);
  }
  const a = analyze(t), q = a.q;
  $('#shead').innerHTML = '<div class="pricehead"><div><div class="tkline">' + esc(t) + ' · ' + esc(m.group) + '</div>' +
    '<div class="bigprice">' + (q.price ? money(q.price) : '—') + '</div>' +
    '<div>' + (ok(q.chg) && ok(q.prev) ? chg(sMoney(q.price - q.prev) + ' (' + pct(q.chg / 100, 2) + ') today', q.chg) : '') + '</div>' +
    (q.stale ? '<div class="muted small">Showing the last price we could get.</div>' : '') + '</div>' +
    (a.grade ? '<div class="biggrade g' + a.grade + '" aria-label="Report card grade ' + a.grade + '"><small>Grade</small>' + a.grade + '</div>' : '') + '</div>' +
    (m.blurb ? '<p class="blurb">' + esc(m.blurb) + '</p>' : '');
  $('#stake').innerHTML = a.take ? '<section class="card take"><h3>Quick take</h3><div class="lights">' +
    a.take.map(x => '<div class="light ' + x.r + '"><span class="lamp" aria-hidden="true">' + ({ good: '✓', ok: '~', bad: '!', na: '·' }[x.r]) + '</span><b>' + x.q + '</b><small>' + esc(x.say) + '</small></div>').join('') +
    '</div><p class="muted small">From the report card below. Tap any measure there to see the math.</p></section>' : '';
  const me = S.data && S.data.me, h = me && me.holdings[t];
  const waiting = me ? (me.orders || []).filter(o => o.t === t) : [];
  $('#sown').innerHTML = (h ? (() => {
    const val = h.shares * (q.price || 0), gain = val - h.cost, locked = h.bday === todayNY() ? h.bshares || 0 : 0;
    return '<section class="card own"><h3>You own</h3><div class="kv"><span>Shares</span><b>' + shareFmt(h.shares) + '</b></div>' +
      '<div class="kv"><span>Worth now</span><b>' + money(val) + '</b></div>' +
      '<div class="kv"><span>You paid</span><b>' + money(h.cost) + '</b></div>' +
      '<div class="kv"><span>Gain or loss</span><b>' + chg(sMoney(gain) + ' (' + pct(h.cost ? gain / h.cost : 0) + ')', gain) + '</b></div>' +
      (h.since ? '<div class="kv"><span>Owned since</span><b>' + fmtLong(h.since) + '</b></div>' : '') +
      (locked > 0 ? '<p class="muted small">' + shareFmt(locked) + ' shares bought today can be sold starting the next trading day.</p>' : '') + '</section>';
  })() : '') + (waiting.length ? '<section class="card"><h3>Waiting orders</h3>' + waiting.map(orderRow).join('') + '</section>' : '');
  $('#ssell').disabled = !h;
  $('#scard').innerHTML = reportCardHtml(a);
}
function gfExchange(tv) {
  const ex = String(tv).split(':')[0];
  return ex === 'AMEX' ? 'NYSEARCA' : ex || 'NASDAQ';
}

function reportCardHtml(a) {
  if (a.m.kind === 'fund') {
    return '<section class="card"><h3>About index funds</h3><p>An index fund owns many companies at once, so there is no single company report card. ' +
      'Because your money is spread across ' + (a.m.t === 'QQQ' ? '100' : '500') + ' companies, one company\'s bad news barely moves it.</p>' +
      '<p>Over long periods, most professional fund managers fail to beat the S&P 500 after their fees, which is why many investors simply buy an S&P 500 fund. That is also why the S&P 500 is the "ghost player" on the family leaderboard: can you beat it?</p></section>';
  }
  if (!a.fund) return '<section class="card"><h3>Report card</h3><p class="muted">No company numbers yet for this stock.</p></section>';
  const c = a.counts, f = a.f;
  let html = '<section class="card"><h3>Report card</h3>' +
    '<div class="summary"><span class="sg">✓ ' + c.good + ' good</span><span class="so">~ ' + c.ok + ' okay</span><span class="sb">! ' + c.bad + ' watch out</span></div>' +
    (a.capped ? '<p class="note">Grade capped at B: the business scores like an A, but the price is very high compared with its profits.</p>' : '') +
    '<p class="muted small">Tap any line to see what it means and the actual math. <span class="badge info">Blue</span> tags are background facts and don\'t count toward the grade. These are rules of thumb: great companies break some of them, and a cheap stock can be cheap for a reason.</p>';
  CARD_GROUPS.forEach(g => {
    html += '<h4>' + esc(g.title) + '</h4>';
    g.ids.forEach(id => {
      const x = a.it[id], L = LEARN[id], key = a.m.t + ':' + id, open = S.open.has(key);
      html += '<div class="metric ' + (open ? 'open' : '') + '" data-key="' + esc(key) + '">' +
        '<button class="mhead" aria-expanded="' + open + '"><span class="mt">' + esc(L.title) + '</span><span class="mv">' + esc(x.v) + '</span>' +
        '<span class="badge ' + x.r + '">' + esc(x.word) + '</span></button>' +
        (id === 'range' && ok(x.pos) ? '<div class="rangebar"><i style="left:' + (x.pos * 100).toFixed(0) + '%"></i></div>' : '') +
        '<div class="mbody"><p>' + esc(L.what) + '</p><p class="calc">' + esc(x.math) + '</p><p class="rule"><b>Rule of thumb:</b> ' + esc(L.rule) + '</p>' +
        (L.also ? '<p class="muted small">' + esc(L.also) + '</p>' : '') + '</div></div>';
    });
  });
  const dates = [];
  if (f.ttmEnd) dates.push('revenue, profit, and cash flow for the 12 months to ' + fmtLong(f.ttmEnd));
  if (f.asOf) dates.push('cash, debt, and equity as of ' + fmtLong(f.asOf));
  html += '<p class="source">Company numbers: SEC filings (EDGAR)' + (dates.length ? ', ' + dates.join('; ') : '') + '. Prices: ' + (LIVE ? 'Google Finance, delayed up to 20 minutes' : 'pretend (preview)') + '.</p></section>';
  return html;
}

/* --- trade sheet --- */
function openSheet(html, label) {
  $('#sheet').innerHTML = '<div class="grab"></div>' + html;
  $('#sheet').setAttribute('aria-label', label || 'Dialog');
  const w = $('#sheet-wrap');
  if (w.hidden) { w.hidden = false; void w.offsetWidth; }   // apply the hidden-state styles first, so the slide-up always animates
  w.classList.add('show');
  $('#sheet-back').onclick = closeSheet;
  document.onkeydown = e => { if (e.key === 'Escape') closeSheet(); };
  setTimeout(() => { const f = $('#sheet button, #sheet input'); if (f) f.focus({ preventScroll: true }); }, 50);
  markPressed($('#sheet'));
}
// Screen readers: say which button of each switch (Buy/Sell, Dollars/Shares, Season/This week) is chosen.
function markPressed(root) { $$('.seg button', root).forEach(b => b.setAttribute('aria-pressed', b.classList.contains('on'))); }
function closeSheet() {
  S.trade = null;
  const w = $('#sheet-wrap');
  if (!w || w.hidden) return;
  w.classList.remove('show');
  setTimeout(() => { if (!w.classList.contains('show')) w.hidden = true; }, 220);
  maybeReload();
}

// Shares that can be sold now. While trades are waiting for the next open, shares bought today count too:
// by the time the order fills, they can be sold.
function sellableNow(t) {
  const me = S.data.me, h = me.holdings[t];
  if (!h) return 0;
  let s = h.shares - (tradingOpen() && h.bday === todayNY() ? h.bshares || 0 : 0);
  (me.orders || []).forEach(o => { if (o.t === t && o.side === 'sell') s = o.all ? 0 : s - o.shares; });
  return Math.max(0, r6(s));
}
function openTrade(t, side) {
  if (!S.data) { toast('Prices are still loading.'); return; }
  if (side === 'sell' && !S.data.me.holdings[t]) { toast('You don\'t own any ' + t + ' yet.'); return; }
  S.trade = { t, side, mode: 'usd', amount: '', all: false, busy: false, id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8) };
  drawTrade();
}
function drawTrade() {
  const T = S.trade, m = META[T.t], q = quote(T.t) || {}, mk = market(), open = mk.trading;
  const me = S.data.me, held = me.holdings[T.t], can = sellableNow(T.t);
  if (!open && T.side === 'buy') T.mode = 'usd';   // closed-market buys are in dollars
  const quick = T.side === 'buy'
    ? [['$100', 'usd', 100], ['$500', 'usd', 500], ['$1,000', 'usd', 1000], ['All cash', 'max', 0]]
    : [['Quarter', 'frac', 0.25], ['Half', 'frac', 0.5], ['All', 'all', 1]];
  const lockedNote = held && can < held.shares - 0.0000005 ? '<p class="note">You can sell ' + shareFmt(can) + ' of your ' + shareFmt(held.shares) + ' shares now. Shares bought today (or already in a waiting order) can be sold starting the next trading day.</p>' : '';
  openSheet('<div class="seg big" id="tside"><button data-s="buy" class="' + (T.side === 'buy' ? 'on buy' : '') + '">Buy</button><button data-s="sell" class="' + (T.side === 'sell' ? 'on sell' : '') + '"' + (held ? '' : ' disabled') + '>Sell</button></div>' +
    '<h3 class="tt">' + esc(m.name) + ' <small>' + esc(T.t) + ' · ' + money(q.price) + ' a share' + (q.at && LIVE ? ' (price from ' + timeStr(q.at) + ')' : '') + '</small></h3>' +
    (open ? '' : mk.open ? '<p class="note closed">⏰ The market just opened. The game\'s prices are up to 20 minutes behind, so trades go through from 9:55 am Eastern. Your order will wait until then and fill at that moment\'s price. You can cancel it before then.</p>'
      : '<p class="note closed">🌙 The market is closed. Your order will wait and fill at the next open (after 9:55 am Eastern), at that day\'s price. You can cancel it until then.</p>') +
    (T.side === 'buy' && soldToday(T.t) ? '<p class="note">You sold ' + esc(T.t) + ' today, so you can buy it again starting the next trading day. (The game\'s prices lag the real market, so selling and buying back the same day isn\'t allowed.)</p>' : '') +
    '<p class="muted small">' + (T.side === 'buy' ? 'Cash available: <b>' + money(me.cash) + '</b>' : 'You own <b>' + shareFmt(held ? held.shares : 0) + '</b> shares, worth ' + money(held ? held.shares * q.price : 0)) + '</p>' + (T.side === 'sell' ? lockedNote : '') +
    (open || T.side === 'sell' ? '<div class="seg small" id="tmode"><button data-m="usd" class="' + (T.mode === 'usd' ? 'on' : '') + '">Dollars</button><button data-m="sh" class="' + (T.mode === 'sh' ? 'on' : '') + '">Shares</button></div>' : '') +
    '<div class="amt"><span>' + (T.mode === 'usd' ? '$' : '') + '</span><input id="tamt" aria-label="Amount" inputmode="decimal" placeholder="0" value="' + esc(T.amount) + '"><span>' + (T.mode === 'sh' ? 'shares' : '') + '</span></div>' +
    '<div class="quick">' + quick.map(x => '<button data-k="' + x[1] + '" data-v="' + x[2] + '">' + x[0] + '</button>').join('') + '</div>' +
    '<div id="tprev" class="tprev" aria-live="polite"></div>' +
    '<button class="primary" id="tgo"></button><button class="link" id="tcancel">Cancel</button>', T.side === 'buy' ? 'Buy ' + T.t : 'Sell ' + T.t);
  $$('#tside button').forEach(b => b.onclick = () => { T.side = b.dataset.s; T.amount = ''; T.all = false; drawTrade(); });
  $$('#tmode button').forEach(b => b.onclick = () => { T.mode = b.dataset.m; T.amount = ''; T.all = false; drawTrade(); });
  $('#tamt').oninput = e => {
    let v = e.target.value;
    if (!v.includes('.') && /,\d{1,2}$/.test(v)) v = v.replace(/,(\d{1,2})$/, '.$1');   // "12,5" typed on a European keypad
    T.amount = v.replace(/[^0-9.]/g, ''); T.all = false; tradePreview();
  };
  $$('.quick button').forEach(b => b.onclick = () => {
    const k = b.dataset.k, v = +b.dataset.v;
    T.all = false;
    if (k === 'usd') { T.mode = 'usd'; T.amount = String(v); }
    else if (k === 'max') { T.mode = 'usd'; T.amount = String(Math.floor(me.cash * 100) / 100); }
    else if (k === 'frac') { T.mode = 'sh'; T.amount = String(Math.floor(can * v * 1e6) / 1e6); }
    else if (k === 'all') { T.mode = 'sh'; T.amount = String(can); T.all = true; }
    const inp = $('#tamt'); inp.value = T.amount;
    if (k !== 'usd' || T.side !== 'buy') drawTrade(); else tradePreview();
  });
  $('#tcancel').onclick = closeSheet;
  $('#tgo').onclick = submitTrade;
  tradePreview();
}
// Sold today while trades go through at once: buying it back waits until the next trading day.
function soldToday(t) { const x = S.data.me.extras || {}; return tradingOpen() && !!x.sold && x.sold[t] === todayNY(); }
function tradeNumbers() {
  const T = S.trade, q = quote(T.t) || {}, price = q.price || 0, amt = parseFloat(T.amount);
  if (!(amt > 0) || !price) return null;
  const shares = T.all ? sellableNow(T.t) : T.mode === 'usd' ? Math.floor(amt / price * 1e6) / 1e6 : r6(amt);
  return { shares, total: r2(shares * price), price, dollars: T.mode === 'usd' ? r2(amt) : null };
}
function tradePreview() {
  const T = S.trade, n = tradeNumbers(), me = S.data.me, go = $('#tgo'), p = $('#tprev');
  if (!go || T.busy) return;
  const open = tradingOpen();
  const FEE = '<br><span class="fee">Trading fee: $0. Trades are free in this game.</span>';
  let msg = '', bad = !n;
  if (T.side === 'sell' && !(sellableNow(T.t) > 0)) msg = 'Nothing to sell right now: shares bought today (or already in a waiting order) unlock on the next trading day.';
  else if (T.side === 'buy' && soldToday(T.t)) { msg = 'You can buy ' + esc(T.t) + ' again starting the next trading day.'; bad = true; }
  else if (n) {
    if (T.side === 'buy') {
      const cost = open ? n.total : n.dollars, left = me.cash - cost;
      bad = left < -0.005 || cost < 1;
      msg = cost < 1 ? 'The smallest trade is $1.' : left < -0.005 ? 'That is more cash than you have.' :
        (open ? shareFmt(n.shares) + ' shares × ' + money(n.price) + ' = <b>' + money(n.total) + '</b><br>Cash left: ' + money(left)
          : 'About ' + shareFmt(n.shares) + ' shares at today\'s price. <b>' + money(cost) + '</b> is set aside now.<br>Cash left: ' + money(left)) + FEE;
    } else {
      const can = sellableNow(T.t), tooMany = n.shares > can + 0.0000005, tooSmall = n.total < 1 && !T.all;
      bad = tooMany || tooSmall || !(n.shares > 0);
      msg = !(can > 0) ? 'Nothing to sell right now: shares bought today unlock on the next trading day.' : tooMany ? 'You can sell up to ' + shareFmt(can) + ' shares now.' : tooSmall ? 'The smallest trade is $1. Tap All to sell everything.' :
        shareFmt(n.shares) + ' shares × ' + money(n.price) + ' = <b>' + money(n.total) + '</b>' + (open ? '<br>Cash after: ' + money(me.cash + n.total) : '<br>(final amount depends on the price when it fills)') + FEE;
    }
  } else msg = '<span class="fee">Trading fee: $0. Trades are free in this game.</span>';
  p.innerHTML = msg;
  go.disabled = bad;
  go.className = 'primary ' + T.side;
  const verb = T.side === 'buy' ? 'Buy' : 'Sell';
  go.textContent = n && !bad ? (open ? verb + ' ' + money(n.total) + ' of ' + T.t : 'Place order: ' + verb.toLowerCase() + ' ' + (T.side === 'buy' ? money(n.dollars) : shareFmt(n.shares) + ' shares')) : verb;
}
async function submitTrade() {
  const T = S.trade, n = tradeNumbers();
  if (!n || T.busy) return;
  T.busy = true;
  if (S.sound) unlockAudio();   // during the tap, so the receipt's sound may play on iPhones
  ++S.seq;   // ignore any price refresh already on its way
  const go = $('#tgo');
  go.disabled = true; go.textContent = 'Working…';
  const a = analyze(T.t);
  const body = { name: S.session.name, token: S.session.token, t: T.t, side: T.side, tradeId: T.id, fundAt: S.serverFund.at || '', note: { grade: a.grade || '', pe: ok(a.q.pe) ? a.q.pe : null } };
  if (T.side === 'sell' && T.all) body.all = true;
  else if (T.mode === 'usd' && T.side === 'buy') body.dollars = parseFloat(T.amount);
  else if (T.mode === 'usd') body.shares = n.shares;
  else body.shares = n.shares;
  const firstEver = !(S.data.me.trades || []).length && !Object.keys(S.data.me.holdings).length && !(S.data.me.orders || []).length;
  try {
    const res = await api('trade', body);
    if (!res.ok) throw new Error(res.error);
    const d = res.done;
    acceptState(res);
    showReceipt(d, firstEver);
  } catch (e) {
    T.busy = false;
    toast(e.name === 'AbortError' ? 'The server took too long. Tap the button again: it will not trade twice.' : e.message, 4500);
    if ($('#tgo')) tradePreview();
  }
}
function showReceipt(d, firstEver) {
  const m = META[d.t] || { name: d.t }, me = S.data.me;
  const n = Object.keys(me.holdings).length, secs = sectorsHeld(me.holdings).size;
  S.trade = { receipt: true };
  if (d.queued) {
    openSheet('<div class="receipt"><div class="stamp wait" aria-hidden="true">⏳</div><h3>Order placed</h3>' +
      '<p class="rbig">' + (d.side === 'buy' ? 'Buy ' + money(d.dollars) : 'Sell ' + (d.all ? 'all your' : shareFmt(d.shares)) + ' shares') + ' of ' + esc(m.name) + '</p>' +
      '<p>' + (marketOpen() ? 'It fills after 9:55 am Eastern today, at that moment\'s price.' : 'It fills at the next market open (after 9:55 am Eastern), at that day\'s price.') + (d.side === 'buy' ? ' The ' + money(d.dollars) + ' is set aside until then.' : '') + ' No trading fee.</p>' +
      '<p class="muted small">Changed your mind? Cancel it under Waiting orders in Portfolio.</p>' +
      '<button class="primary" id="rdone">Done</button></div>', 'Order placed');
    beep('queued');
  } else {
    openSheet('<div class="receipt"><div class="stamp ' + d.side + '" aria-hidden="true">✓</div><h3>' + (d.side === 'buy' ? 'Bought' : 'Sold') + '</h3>' +
      '<p class="rbig"><span id="rsh">0</span> shares of ' + esc(m.name) + '</p>' +
      '<p>at ' + money(d.price) + ' each</p><p class="rtotal" id="rtot">$0.00</p>' +
      '<div class="rkv"><div class="kv"><span>Trading fee</span><b>$0.00</b></div><div class="kv"><span>Cash now</span><b>' + money(me.cash) + '</b></div></div>' +
      '<p class="muted small">Your portfolio: ' + n + ' investment' + (n === 1 ? '' : 's') + ', with companies in ' + secs + ' sector' + (secs === 1 ? '' : 's') + '.' + (secs < 3 && !me.holdings.VOO && !me.holdings.QQQ ? ' Owning 3 or more sectors (or an index fund) spreads your risk.' : '') + '</p>' +
      '<button class="primary" id="rdone">Done</button></div>', d.side === 'buy' ? 'Bought' : 'Sold');
    countUp($('#rsh'), d.shares, v => shareFmt(v));
    countUp($('#rtot'), d.total, v => money(v));
    celebrate(firstEver ? 'first' : d.side);
  }
  $('#rdone').onclick = closeSheet;
}

async function cancelOrder(id) {
  try {
    ++S.seq;
    const res = await api('cancel', { name: S.session.name, token: S.session.token, id, fundAt: S.serverFund.at || '' });
    if (!res.ok) throw new Error(res.error);
    acceptState(res);
    toast('Order cancelled.');
  } catch (e) { toast(e.message, 4000); }
}
function orderRow(o) {
  const m = META[o.t] || { name: o.t };
  return '<div class="order"><span class="badge info">⏳ Waiting</span><span>' + (o.side === 'buy' ? 'Buy ' + money(o.dollars) : 'Sell ' + (o.all ? 'all' : shareFmt(o.shares) + ' shares')) + ' · ' + esc(m.name) + '</span>' +
    '<button class="link danger small" data-cancel="' + esc(o.id) + '">Cancel</button></div>';
}

function accountSheet() {
  openSheet('<h3>' + esc(S.session.name) + '</h3>' +
    '<p class="muted">Signed in on this device.</p>' +
    '<label class="toggle"><input type="checkbox" id="asound"' + (S.sound ? ' checked' : '') + '> Sound effects</label>' +
    '<button class="secondary" id="arefresh">Refresh prices</button>' +
    '<button class="secondary danger" id="aout">Sign out</button>' +
    '<button class="link" id="aclose">Close</button>', 'Account');
  $('#asound').onchange = e => { S.sound = e.target.checked; LS.set('sg.sound', S.sound); if (S.sound) beep('buy'); };
  $('#arefresh').onclick = async () => { closeSheet(); await refresh(true); toast('Updated.'); };
  $('#aout').onclick = signOut;
  $('#aclose').onclick = closeSheet;
}

/* --- portfolio --- */
function portfolio(p) {
  const q = (S.data && S.data.quotes) || {};
  let inv = 0, cost = 0;
  const rows = Object.keys(p.holdings || {}).map(t => {
    const h = p.holdings[t], qq = q[t] || {}, price = qq.price || 0, val = h.shares * price;
    inv += val; cost += h.cost;
    return { t, h, price, val, gain: val - h.cost, q: qq };
  }).sort((a, b) => b.val - a.val);
  return { rows, inv, cost, total: r2(p.cash + (p.reserved || 0) + inv) };
}
// Today's change: total worth now minus the last saved total before today (or the starting money for a new player).
// Comparing with a saved total, not yesterday's prices, means shares bought today only count from their purchase price.
function todayChange(key, total) {
  const h = (S.data.history || {})[key] || [], d = todayNY();
  let base = null;
  h.forEach(p => { if (p[0] < d) base = p[1]; });
  return r2(total - (base == null ? startCash() : base));
}
function portfolioView() {
  if (!S.data) return '<p class="empty"><span class="spin"></span> Loading…</p>';
  const me = S.data.me, P = portfolio(me), start = startCash(), gain = r2(P.total - start), season = S.data.season || {};
  const hist = ((S.data.history || {})[userKey()] || []).slice();
  const ghostHist = season.ghostKey ? (S.data.history || {})[season.ghostKey] || [] : [];
  const vs = vsMarket(), dayChg = todayChange(userKey(), P.total);
  let html = '<section class="card hero"><div class="muted">Total worth</div><div class="bigprice" id="ptotal">' + money(P.total) + '</div>' +
    '<div>' + chg(sMoney(gain) + ' (' + pct(gain / start) + ')', gain) + ' <span class="muted small">since you started with ' + money0(start) + '</span></div>' +
    (P.rows.length || dayChg ? '<div class="small">Today: ' + chg(sMoney(dayChg), dayChg) + '</div>' : '') +
    (vs ? '<div class="vs ' + (vs.mine >= vs.sp ? 'ahead' : 'behind') + '">🏁 You ' + pct(vs.mine) + ' · S&P 500 ' + pct(vs.sp) + (vs.lateStart ? ' since you joined' : '') + ': ' + (vs.mine >= vs.sp ? 'you\'re ahead' : 'you\'re behind') + '</div>' : '') +
    lineChart([{ name: 'You', color: '#0f7b5f', points: hist }].concat(ghostHist.length ? [{ name: 'S&P 500', color: GHOST_COLOR, dash: true, points: ghostHist }] : []),
      { base: start, labels: ghostHist.length > 0, label: 'Your total worth over time', empty: 'Your chart starts today and adds a point each day.' }) +
    '<div class="split"><div><span class="muted small">Cash</span><b>' + money(me.cash) + '</b></div><div><span class="muted small">In stocks</span><b>' + money(P.inv) + '</b></div>' +
    (me.reserved ? '<div><span class="muted small">Set aside</span><b>' + money(me.reserved) + '</b></div>' : '') + '</div>' +
    ((me.extras && me.extras.div) ? '<p class="muted small">💵 Dividends collected this season: <b>' + money(me.extras.div) + '</b></p>' : '') + '</section>';
  if ((me.orders || []).length) html += '<section class="card"><h3>Waiting orders</h3><p class="muted small">These fill at the next market open (after 9:55 am Eastern).</p>' + me.orders.map(orderRow).join('') + '</section>';
  if (P.rows.length) {
    const groups = {};
    P.rows.forEach(r => { const g = (META[r.t] || {}).group || 'Other'; groups[g] = (groups[g] || 0) + r.val; });
    html += '<section class="card"><h3>Your stocks</h3>' +
      '<div class="alloc">' + P.rows.map((r, i) => '<i style="flex:' + r.val.toFixed(2) + ';background:' + COLORS[i % COLORS.length] + '" title="' + esc(r.t) + '"></i>').join('') +
      (me.cash > 0 ? '<i style="flex:' + me.cash.toFixed(2) + '" class="cash" title="Cash"></i>' : '') + '</div>' +
      '<p class="muted small">' + diversifyTip(P.rows, groups, P.total) + '</p>' +
      P.rows.map((r, i) => '<button class="row" data-t="' + esc(r.t) + '"><span class="tk" style="background:' + COLORS[i % COLORS.length] + ';color:#fff">' + esc(r.t) + '</span>' +
        '<span class="nm"><b>' + esc((META[r.t] || {}).name || r.t) + '</b><small>' + shareFmt(r.h.shares) + ' shares · paid ' + money(r.h.cost) + '</small></span>' +
        '<span class="px"><b>' + money(r.val) + '</b><small>' + chg(sMoney(r.gain) + ' (' + pct(r.h.cost ? r.gain / r.h.cost : 0) + ')', r.gain) + '</small></span></button>').join('') +
      '</section>';
  } else if (!(me.orders || []).length) {
    html += '<section class="card emptycard"><h3>Your ' + money0(start) + ' is ready to invest</h3><p class="muted">Pick a company you know, read its quick take, and buy some. You can buy part of a share, so any company works.</p>' +
      '<button class="primary" data-go="market">Pick your first company</button></section>';
  }
  html += badgesHtml();
  const tr = me.trades || [];
  if (tr.length) {
    html += '<section class="card"><h3>Recent activity</h3>' + tr.slice(0, 20).map(x => x.side === 'dividend'
      ? '<div class="trade"><span class="badge good">💵 Dividend</span><span>' + Object.keys(x.note || {}).slice(0, 3).join(', ') + (Object.keys(x.note || {}).length > 3 ? '…' : '') + '</span><span class="up">+' + money(x.total) + '</span></div>'
      : '<div class="trade"><span class="badge ' + (x.side === 'buy' ? 'good' : 'info') + '">' + (x.side === 'buy' ? 'Bought' : 'Sold') + '</span>' +
      '<span>' + shareFmt(x.shares) + ' ' + esc(x.t) + ' at ' + money(x.price) + '</span><span class="muted small">' + new Date(x.time).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + '</span></div>').join('') + '</section>';
  }
  return html;
}
function badgesHtml() {
  const have = haveBadges(), now = new Set(earnedNow());
  const got = BADGES.filter(b => have[b.id] || now.has(b.id)).length;
  return '<section class="card"><div class="obhead"><h3>Badges</h3><span class="muted small">' + got + ' of ' + BADGES.length + '</span></div><div class="badges">' +
    BADGES.map(b => { const on = have[b.id] || now.has(b.id); return '<div class="bdg ' + (on ? 'on' : '') + '"><span class="bi" aria-hidden="true">' + b.icon + '</span><b>' + b.name + (on ? '' : '<span class="sr"> (locked)</span>') + '</b><small>' + (on && have[b.id] ? 'Earned ' + fmtDay(have[b.id]) : b.how) + '</small></div>'; }).join('') +
    '</div></section>';
}
function diversifyTip(rows, groups, total) {
  const top = rows[0], share = top.val / total, ng = Object.keys(groups).filter(g => g !== 'Funds').length, fund = groups.Funds > 0;
  if (rows.length === 1) return 'All your stock money is in one company. Owning several companies in different sectors (or a fund) means one bad day hurts less.';
  if (share > 0.5) return 'Over half of your money is in ' + esc(top.t) + '. That is a big bet on one company.';
  return 'You own ' + rows.length + ' investments: ' + (ng ? 'companies in ' + ng + ' sector' + (ng > 1 ? 's' : '') : 'no single companies') + (fund ? ' plus an index fund' : '') + '. ' + (ng >= 3 || fund ? 'Nicely diversified.' : 'Adding a different sector would spread your risk.');
}

/* --- family --- */
function weekStart(day) { const d = parseDay(day), dow = (d.getDay() + 6) % 7; return addDays(day, -dow); }
function weekly(key, value) {
  const h = (S.data.history || {})[key] || [], mon = weekStart(todayNY());
  let base = null;
  h.forEach(p => { if (p[0] < mon) base = p[1]; });
  if (base == null) base = startCash();
  return { gain: value - base, pct: (value - base) / base };
}
// Day-to-day swings, counting only days the total moved (days sitting in cash don't make anyone look "steady").
function dailyVol(key) {
  const h = (S.data.history || {})[key] || [];
  const rets = []; for (let i = 1; i < h.length; i++) { const r = h[i][1] / h[i - 1][1] - 1; if (Math.abs(r) > 1e-6) rets.push(r); }
  if (rets.length < 5) return null;
  const mean = rets.reduce((s, x) => s + x, 0) / rets.length;
  return Math.sqrt(rets.reduce((s, x) => s + (x - mean) * (x - mean), 0) / rets.length);
}
function familyView() {
  if (!S.data) return '<p class="empty"><span class="spin"></span> Loading…</p>';
  const start = startCash(), season = S.data.season || {}, mode = S.famMode;
  const players = (S.data.family || []).map(u => Object.assign({}, u, { wk: weekly(u.key, u.value) }));
  const ghost = ok(season.ghost) ? { name: 'S&P 500', key: season.ghostKey, ghost: true, value: season.ghost, wk: weekly(season.ghostKey, season.ghost) } : null;
  const metric = u => mode === 'week' ? u.wk.pct : u.value / start - 1;
  const list = players.concat(ghost ? [ghost] : []).sort((a, b) => metric(b) - metric(a));
  // rank changes since last visit
  const ranks = {}; let r = 0; list.forEach(u => { if (!u.ghost) ranks[u.key] = ++r; });
  const before = uLS.get('ranks_' + mode, {});
  let passed = '';
  const me = players.find(u => u.me);
  if (me && before[me.key] && ranks[me.key] < before[me.key]) {
    const who = players.filter(u => !u.me && before[u.key] && before[u.key] < before[me.key] && ranks[u.key] > ranks[me.key]).map(u => u.name);
    if (who.length) passed = '<div class="banner">🎉 You passed ' + esc(who.join(' and ')) + '!</div>';
  }
  setTimeout(() => uLS.set('ranks_' + mode, ranks), 0);
  const dayN = season.start ? daysBetween(season.start, todayNY()) : 0;
  let html = passed + '<section class="card"><div class="obhead"><h3>Leaderboard</h3><div class="seg small"><button data-fam="season" class="' + (mode === 'season' ? 'on' : '') + '">Season</button><button data-fam="week" class="' + (mode === 'week' ? 'on' : '') + '">This week</button></div></div>' +
    '<p class="muted small">' + (mode === 'week' ? 'Change since Monday. Everyone gets a fresh start each week.' : 'Season started ' + (season.start ? fmtLong(season.start) + ' (week ' + (Math.floor(dayN / 7) + 1) + ')' : 'today') + '. Everyone started with ' + money0(start) + '.') +
    (ghost ? ' The dashed S&P 500 line is $' + start.toLocaleString() + ' put into an index fund on day one. Can you beat it?' : '') + '</p>';
  list.forEach(u => {
    const key = 'fam:' + u.key, open = S.open.has(key), rk = ranks[u.key];
    const delta = before[u.key] && rk ? before[u.key] - rk : 0;
    const val = mode === 'week' ? u.wk.gain : u.value - start, pc = metric(u);
    if (u.ghost) {
      html += '<div class="metric fam ghost"><div class="mhead static"><span class="rank" aria-hidden="true">🏁</span><span class="av ghostav" aria-hidden="true">S&P</span>' +
        '<span class="mt">S&P 500 <small>(benchmark)</small></span><span class="fv">' + chg(pct(pc), pc) + '<small class="muted">' + (mode === 'week' ? sMoney(val) : money0(u.value)) + '</small></span></div></div>';
      return;
    }
    const P = portfolio(u);
    html += '<div class="metric fam ' + (open ? 'open' : '') + (u.me ? ' me' : '') + '" data-key="' + esc(key) + '">' +
      '<button class="mhead" aria-expanded="' + open + '"><span class="rank r' + rk + '">' + rk + '</span><span class="av" style="background:' + colorFor(u.name) + '">' + initial(u.name) + '</span>' +
      '<span class="mt">' + esc(u.name) + (u.me ? ' <small>(you)</small>' : '') + (delta ? ' <small class="' + (delta > 0 ? 'up' : 'down') + '">' + (delta > 0 ? '▲' : '▼') + Math.abs(delta) + '</small>' : '') + (u.badges ? '<small class="bcount" title="Badges">🏅' + u.badges + '</small>' : '') + '</span>' +
      '<span class="fv">' + chg(pct(pc), pc) + '<small class="muted">' + (mode === 'week' ? sMoney(val) : money0(u.value)) + '</small></span></button>' +
      '<div class="mbody">' + (P.rows.length ? P.rows.map(x => '<div class="kv"><span>' + esc((META[x.t] || {}).name || x.t) + '</span><b>' + Math.round(x.val / Math.max(1, P.total) * 100) + '% ' + chg(pct(x.h.cost ? x.gain / x.h.cost : 0), x.gain) + '</b></div>').join('') : '<p class="muted">No stocks yet.</p>') +
      '<div class="kv"><span>Cash</span><b>' + Math.round(((u.cash || 0) + (u.reserved || 0)) / Math.max(1, P.total) * 100) + '%</b></div></div></div>';
  });
  html += '</section>';
  html += awardsHtml(players);
  const H = S.data.history || {};
  const series = players.map(u => ({ name: u.name, color: colorFor(u.name), points: H[u.key] || [] })).filter(s => s.points.length);
  if (ghost && (H[season.ghostKey] || []).length) series.push({ name: 'S&P 500', color: GHOST_COLOR, dash: true, points: H[season.ghostKey] });
  html += '<section class="card"><h3>Everyone over time</h3>' + lineChart(series, { base: start, labels: true, label: 'Family totals over time', empty: 'The race chart fills in as the days go by.' }) + '</section>';
  const past = S.data.seasons || [];
  if (past.length) html += '<section class="card"><h3>Past champions</h3>' + past.map(s => '<div class="kv"><span>🏆 ' + esc(s.champion) + ' <small class="muted">' + fmtDay(s.started) + ' – ' + fmtDay(s.ended) + '</small></span><b>' + chg(pct(s.ret), s.ret) + (ok(s.sp) ? ' <small class="muted">S&P ' + pct(s.sp) + '</small>' : '') + '</b></div>').join('') + '</section>';
  return html;
}
// Awards reward real investing: they need at least 2 players, and gains (not "least bad" losses).
function awardsHtml(players) {
  if (players.length < 2) return '';
  const start = startCash(), best = (arr, f) => arr.length ? arr.reduce((a, b) => (f(b) > f(a) ? b : a)) : null;
  const A = [];
  const top = best(players, u => u.value);
  if (top && top.value - start >= 0.5) A.push(['🏆', 'Top return', top.name, pct(top.value / start - 1)]);
  const wk = best(players, u => u.wk.pct);
  if (wk && wk.wk.gain >= 0.5) A.push(['⚡', 'Best week', wk.name, pct(wk.wk.pct)]);
  const steady = players.map(u => ({ u, v: dailyVol(u.key) })).filter(x => x.v != null && x.u.value > start && investedShare(x.u) >= 0.5);
  if (steady.length) { const s = steady.reduce((a, b) => (b.v < a.v ? b : a)); A.push(['🧘', 'Steadiest climb', s.u.name, 'swings ' + pctU(s.v, 2) + ' a day']); }
  // Sectors count only at 5% or more of a player's total, so $1 in each sector doesn't win.
  const nsec = u => sectorsHeld(u.holdings, 0.05, portfolio(u).total).size;
  const div = best(players, u => nsec(u) * 1e9 + u.value);
  if (div && nsec(div) >= 2) A.push(['🌐', 'Most diversified', div.name, nsec(div) + ' sectors, 5%+ each']);
  let pick = null;
  players.forEach(u => portfolio(u).rows.forEach(r => { if (r.h.cost >= 100) { const g = r.gain / r.h.cost; if (g > 0 && (!pick || g > pick.g)) pick = { u, t: r.t, g }; } }));
  if (pick) A.push(['🎯', 'Best pick', pick.u.name, pick.t + ' ' + pct(pick.g)]);
  const dv = best(players, u => u.div || 0);
  if (dv && dv.div > 0) A.push(['💵', 'Dividend leader', dv.name, money(dv.div)]);
  if (!A.length) return '';
  return '<section class="card"><h3>Season awards</h3><p class="muted small">Leaders right now. Winners are decided when the season ends.</p><div class="awards">' +
    A.map(a => '<div class="award"><span class="ai" aria-hidden="true">' + a[0] + '</span><small>' + a[1] + '</small><b>' + esc(a[2]) + '</b><small class="muted">' + esc(a[3]) + '</small></div>').join('') + '</div></section>';
}

/* --- learn --- */
function learnView() {
  const ex = t => '<a href="#" data-stock="' + t + '">' + esc((META[t] || {}).name || t) + '</a>';
  let html = '<section class="card intro"><h3>How investors judge a company</h3>' +
    '<p>A share is a small piece of ownership in a real business. Its price moves with what investors expect the business to earn in the future. Before buying, investors usually ask four questions, and every stock\'s <b>quick take</b> and <b>report card</b> answer them with real numbers from the company\'s SEC filings:</p>' +
    '<ol><li><b>Is the price fair?</b> Compare the price with the profit the company earns (P/E).</li>' +
    '<li><b>Is it growing?</b> Are sales higher than last year?</li>' +
    '<li><b>Is it profitable?</b> How much of each sales dollar is profit, and does the business generate spare cash?</li>' +
    '<li><b>Is it financially strong?</b> How much cash does it have compared with what it owes?</li></ol>' +
    '<p>Each answer is rated green (good), yellow (okay), or red (watch out), and the nine ratings combine into a letter grade from A to F. A great grade does not guarantee a great investment: if everyone already knows a company is excellent, its price may already be high. Compare ' + ex('COST') + ' with ' + ex('INTC') + ', or ' + ex('NVDA') + ' with ' + ex('F') + '.</p></section>';
  html += '<section class="card"><h3>The numbers, explained</h3>';
  CARD_GROUPS.forEach(g => {
    html += '<h4>' + esc(g.title) + '</h4>';
    g.ids.forEach(id => {
      const L = LEARN[id], key = 'learn:' + id, open = S.open.has(key);
      html += '<div class="metric ' + (open ? 'open' : '') + '" data-key="' + key + '"><button class="mhead" aria-expanded="' + open + '"><span class="mt">' + esc(L.title) + '</span><span class="chev" aria-hidden="true">›</span></button>' +
        '<div class="mbody"><p>' + esc(L.what) + '</p><p class="rule"><b>Rule of thumb:</b> ' + esc(L.rule) + '</p>' + (L.also ? '<p class="muted small">' + esc(L.also) + '</p>' : '') + '</div></div>';
    });
  });
  html += '</section>';
  html += '<section class="card"><h3>The 11 sectors</h3><p class="muted small">Analysts sort companies into sectors. Companies in the same sector tend to rise and fall together, so owning several sectors is the simplest way to diversify.</p>' +
    SECTORS.map(s => '<div class="kv sector"><span><a href="#" data-go="market" data-filter="' + esc(s) + '">' + esc(s) + '</a><small class="muted">' + esc(SECTOR_INFO[s] || '') + '</small></span></div>').join('') + '</section>';
  html += '<section class="card"><h3>Lessons real investors learned the hard way</h3><ul>' +
    '<li><b>Diversify.</b> Owning several companies in different sectors, or an index fund like ' + ex('VOO') + ', means one bad company can\'t sink you.</li>' +
    '<li><b>Most people don\'t beat the index.</b> Over long periods, most professional fund managers trail the S&P 500 after fees. Beating the S&P 500 ghost on the leaderboard is genuinely hard.</li>' +
    '<li><b>Think in years.</b> Prices bounce every day for reasons that have nothing to do with the business. Good businesses tend to grow over many years.</li>' +
    '<li><b>Price matters.</b> A wonderful company bought at a sky-high P/E can still be a poor investment.</li>' +
    '<li><b>Rules of thumb have exceptions.</b> Fast growers have high P/Es. Grocers have thin margins. Banks and utilities borrow by design. Some strong companies have negative equity because they bought back so much stock.</li>' +
    '<li><b>Know what you own.</b> Can you explain in one sentence how the company makes money, and why it will make more in five years?</li></ul></section>';
  html += '<section class="card"><h3>Game rules</h3><ul>' +
    '<li>Everyone starts each season with ' + money0(startCash()) + ' of pretend money. The family\'s organizer starts new seasons.</li>' +
    '<li><b>No trading fees.</b> Buying and selling is free, as it is at many real brokers today. You only pay the price of the shares.</li>' +
    '<li>Prices are real (Google Finance), delayed up to 20 minutes. You can buy part of a share; the smallest trade is $1.</li>' +
    '<li><b>Trades go through from 9:55 am Eastern</b> until the close (4 pm, or 1 pm on half-days such as Christmas Eve). The market opens at 9:30, but the game\'s delayed prices still show yesterday\'s close until about 9:50. At other times (nights, weekends, holidays) orders wait and fill after 9:55 on the next market day, at that moment\'s price. Buy orders set the cash aside until then, and you can cancel any time before.</li>' +
    '<li><b>Shares bought today can be sold starting the next trading day, and a stock sold today can be bought back starting the next trading day.</b> Since prices are delayed, this keeps anyone from trading on news the game doesn\'t have yet.</li>' +
    '<li><b>Dividends:</b> after each trading day you receive 1/252 of each company\'s yearly dividend for every share you own, paid in cash.</li>' +
    '<li><b>The S&P 500 ghost</b> shows what ' + money0(startCash()) + ' in an index fund (VOO) would be worth since the season began, including its dividends.</li>' +
    '<li>The leaderboard ranks total worth (cash plus stocks) for the season, with a fresh weekly board every Monday. Season awards and badges reward good habits, not just the biggest gains.</li>' +
    '<li>Company numbers come from SEC filings and refresh monthly. Charts and full financial statements come from TradingView.</li></ul>' +
    '<p class="muted small">This is a learning game with pretend money. The ratings are simple rules of thumb, not investment advice.</p></section>';
  return html;
}

/* ---------------- start ---------------- */
function registerSW() {
  if (!('serviceWorker' in navigator) || location.hostname === 'localhost') return;
  // Reload once when a newer version takes over, but not on the very first visit,
  // and not in the middle of a trade or a stock page (then it waits until the next tab change).
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').catch(() => { });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    S.updateReady = true;
    maybeReload();
  });
  // A game left open on a home screen may never reload by itself: look for a new version whenever it comes back
  // to the front (at most every 10 minutes).
  let lastCheck = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || Date.now() - lastCheck < 10 * 60000) return;
    lastCheck = Date.now();
    navigator.serviceWorker.getRegistration().then(r => r && r.update()).catch(() => { });
  });
}
function maybeReload() {
  if (S.updateReady && !S.trade && S.view !== 'stock') { S.updateReady = false; location.reload(); }
}

(async function start() {
  registerSW();
  render();
  await loadStaticFund();
  render();
  if (S.session) refresh(!S.data);
  setInterval(() => { if (document.visibilityState === 'visible' && !S.trade) refresh(false); }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(false); });
})();
