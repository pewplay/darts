// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// darts online relay, finto Firebase semantica RTDB vera, diretto off.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];
(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => { delete window.RTCPeerConnection; });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') logs.push(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logs.push(name + ' PAGEERROR: ' + e.message + (e.stack ? ' | ' + e.stack.split('\n').slice(0, 3).join(' ') : '')));
    await p.goto(url);
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  await sleep(500);
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');
  await sleep(3500);
  const st = async p => p.evaluate(() => window.__darts.state());
  const show = async label => console.log(label, 'HOST', JSON.stringify(await st(host)), 'GUEST', JSON.stringify(await st(guest)));
  await show('join');

  async function settle(p) {
    for (let i = 0; i < 40; i++) {
      await p.evaluate(() => window.__darts.fastForward());
      const s = await st(p);
      if (s.phase === 'aim' || s.phase === 'waitpeer' || s.over) return s;
      await sleep(150);
    }
    return st(p);
  }
  async function throwTurn(p, targets, label) {
    for (const [num, mult] of targets) {
      const s0 = await settle(p);
      if (s0.over) break;
      const xy = await p.evaluate(([n, m]) => window.__darts.targetMM(n, m), [num, mult]);
      const ok = await p.evaluate(([x, y]) => window.__darts.throwAt(x, y), xy);
      console.log(label, 'throw', num + 'x' + mult, 'ok', ok);
      await sleep(250);
      await settle(p);
    }
    await sleep(600);
    await settle(host); await settle(guest);
    await show(label + ' done');
  }
  const T20 = [20, 3];
  await throwTurn(host, [T20, T20, T20], 'H180');
  await throwTurn(guest, [T20, T20, T20], 'G180');
  await throwTurn(host, [T20, T20, T20], 'H180b');
  await throwTurn(guest, [T20, T20, T20], 'G180b');
  await throwTurn(host, [T20, [19, 3], [12, 2]], 'H141checkout');
  const hs = await st(host), gs = await st(guest);
  console.log('match1 over:', hs.over, gs.over, 'winner', hs.winner, gs.winner, 'rem', hs.rem, gs.rem, 'hist', JSON.stringify(hs.hist), JSON.stringify(gs.hist));
  if (hs.over && gs.over) {
    await host.click('#ov-primary'); await sleep(800);
    await guest.click('#ov-primary'); await sleep(3000);
    await show('rematch');
    const h2 = await st(host), g2 = await st(guest);
    console.log('rematch started:', !h2.over && !g2.over, 'first', h2.first, g2.first, 'cur', h2.cur, g2.cur);
    await throwTurn(guest, [T20, T20, T20], 'rematch G180');
    await throwTurn(host, [T20, T20, T20], 'rematch H180');
    const h3 = await st(host), g3 = await st(guest);
    console.log('rematch state rem', h3.rem, g3.rem, 'hist', JSON.stringify(h3.hist), JSON.stringify(g3.hist));
  }
  console.log('--- ERROR LOGS (' + logs.length + ') ---');
  logs.forEach(l => console.log(l));
  await browser.close(); server.close();
  process.exit(logs.length ? 2 : 0);
})().catch(e => { console.error('SCRIPT FAIL', e.message); logs.forEach(l => console.log(l)); process.exit(1); });
