// ================================================================
//  DARTS — PewPlay
//  @bg #1b130c
//  @accent #e8423a
//  @files art.js
//  Bersaglio regolamentare (settori, doppi, tripli, bull) su una
//  parete di sughero. Si mira trascinando, la mano oscilla e si
//  rilascia per lanciare. 501 contro la CPU, 301 e Giro dell'orologio.
// ================================================================
(function () {
  'use strict';
  const { clamp, sfx, store, lerp, rand } = PP;
  const A = PP.art;
  const GAME_ID = 'darts';

  // misure regolamentari in mm (raggio)
  const R_BULL = 6.35, R_OBULL = 15.9, R_T0 = 99, R_T1 = 107, R_D0 = 162, R_D1 = 170, R_NUM = 205;
  const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
  const MODES = ['501 vs CPU', '301 Solo', 'Around the Clock'];
  const LEVELS = [{ label: 'Pub', s: 30 }, { label: 'League', s: 19 }, { label: 'Pro', s: 11 }];

  let mode = 0, level = 1;
  let G = null, geo = {}, auto = false;

  // ── PUNTEGGIO ───────────────────────────────────
  function scoreAt(mx, my) {
    const r = Math.hypot(mx, my);
    if (r <= R_BULL) return { v: 50, mult: 2, num: 25, name: 'BULL' };
    if (r <= R_OBULL) return { v: 25, mult: 1, num: 25, name: '25' };
    if (r > R_D1) return { v: 0, mult: 0, num: 0, name: 'Miss' };
    let a = Math.atan2(mx, -my) * 180 / Math.PI; a = (a + 360 + 9) % 360;
    const num = ORDER[Math.floor(a / 18)];
    const mult = r >= R_D0 ? 2 : r >= R_T0 && r <= R_T1 ? 3 : 1;
    return { v: num * mult, mult, num, name: (mult === 3 ? 'T' : mult === 2 ? 'D' : '') + num };
  }
  // centro (in mm) di un bersaglio: numero + moltiplicatore
  function targetMM(num, mult) {
    if (num === 25) return [0, 0];
    const i = ORDER.indexOf(num), ang = i * 18 * Math.PI / 180;
    const r = mult === 3 ? (R_T0 + R_T1) / 2 : mult === 2 ? (R_D0 + R_D1) / 2 : 135;
    return [Math.sin(ang) * r, -Math.cos(ang) * r];
  }

  // ── STATO ───────────────────────────────────────
  function newGame() {
    const start = mode === 0 ? 501 : 301;
    G = {
      players: mode === 0 ? [{ name: 'You', rem: start, hist: [] }, { name: 'CPU', rem: start, hist: [], cpu: true }] : [{ name: 'You', rem: start, hist: [], clock: 1 }],
      cur: 0, darts: [], turnStart: start, turnScore: 0, thrown: 0, total: 0,
      aim: { x: 0, y: 0 }, holding: false, holdT: 0, wob: 0, flying: null,
      waitT: 0, banner: '', bannerT: 0, bannerCol: '#fff', cpuT: 0, over: false, totalDarts: 0,
    };
    if (mode === 2) G.players[0].clock = 1;
  }
  function prep() { newGame(); }
  function start() { prep(); store.set('played', store.get('played', 0) + 1); }
  const P = () => G.players[G.cur];

  function say(t, c = '#fff', d = 1.3) { G.banner = t; G.bannerT = d; G.bannerCol = c; }

  // lancio: punto finale in mm
  function throwAt(mx, my) {
    if (G.flying || G.waitT > 0 || G.thrown >= 3 || G.over) return;
    G.flying = { tx: mx, ty: my, t: 0, sx: rand(-60, 60), tilt: rand(-0.25, 0.25) };
    sfx.noise(0.08, 0.03, 900);
  }
  function land(f) {
    const sc = scoreAt(f.tx, f.ty);
    const dart = { x: f.tx, y: f.ty, sc, tilt: f.tilt, p: G.cur, wob: 1 };
    G.darts.push(dart); G.thrown++; G.totalDarts += G.cur === 0 ? 1 : 0;
    if (sc.v) sfx.tone(sc.mult === 3 ? 880 : sc.mult === 2 ? 700 : 240, 0.06, 'triangle', 0.08); else sfx.noise(0.15, 0.05, 160);
    sfx.noise(0.05, 0.06, 2500);
    const pl = P();
    if (mode === 2) {
      // giro dell'orologio: qualsiasi parte del numero giusto conta
      if (sc.num === pl.clock || (pl.clock === 21 && sc.num === 25)) {
        PP.floatText(pl.clock === 21 ? 'BULL!' : `${pl.clock} ✓`, geo.cx, geo.cy - geo.R * 1.1, '#7cf0a4', 26);
        pl.clock++;
        if (pl.clock > 21) return finish(true);
      } else PP.floatText(sc.name, toScreen(f.tx, f.ty).x, toScreen(f.tx, f.ty).y - 30, '#ffb3a8', 18);
    } else {
      const left = pl.rem - sc.v;
      const doubleOut = mode === 0;
      if (left < 0 || (doubleOut && left === 1) || (left === 0 && doubleOut && sc.mult !== 2)) {
        say('BUST', '#ff6a5c'); sfx.lose && sfx.lose();
        pl.rem = G.turnStart; G.thrown = 3; G.bust = true;
      } else {
        pl.rem = left; G.turnScore += sc.v;
        PP.floatText(sc.v ? `${sc.name}` : 'Miss', toScreen(f.tx, f.ty).x, toScreen(f.tx, f.ty).y - 30, sc.mult === 3 ? '#ffd23f' : sc.mult === 2 ? '#7cf0a4' : '#fff', sc.mult > 1 ? 24 : 18);
        if (left === 0) { say(`${pl.name === 'You' ? 'GAME SHOT!' : 'CPU checks out'}`, '#ffd23f', 1.8); G.winner = G.cur; G.waitT = 1.6; G.thrown = 3; return; }
      }
    }
    if (G.thrown >= 3) {
      if (mode !== 2 && !G.bust) { if (G.turnScore === 180) say('180!', '#ffd23f', 2); else if (G.turnScore >= 100) say(`${G.turnScore}!`, '#ffd23f'); }
      G.waitT = G.bust || G.turnScore >= 100 ? 1.5 : 1.0;
    }
  }
  function endTurn() {
    const pl = P();
    if (mode !== 2) pl.hist.push(G.bust ? 'X' : G.turnScore);
    if (G.winner !== undefined) return finish(G.winner === 0);
    G.darts = []; G.thrown = 0; G.turnScore = 0; G.bust = false;
    if (G.players.length > 1) G.cur = 1 - G.cur;
    G.turnStart = P().rem; G.cpuT = 0.9;
    if (P().cpu) say('CPU to throw', '#9fd3ff', 0.9);
  }
  function finish(won) {
    G.over = true;
    const dartsUsed = G.totalDarts;
    let rec = false;
    if (mode === 2) { const b = store.get('clock', 0); if (!b || dartsUsed < b) { store.set('clock', dartsUsed); rec = b > 0; } }
    else if (won) { const k = mode === 0 ? 'best501' : 'best301', b = store.get(k, 0); if (!b || dartsUsed < b) { store.set(k, dartsUsed); rec = b > 0; } if (mode === 0) store.set('wins', store.get('wins', 0) + 1); }
    if (won) sfx.win(); else sfx.lose();
    PP.game.overDelay = 1000;
    const avg = mode === 2 ? null : (((mode === 0 ? 501 : 301) - G.players[0].rem) / Math.max(1, G.totalDarts) * 3).toFixed(1);
    PP.result({
      title: won ? (mode === 2 ? 'Round the board!' : 'Game shot!') : 'CPU wins the leg',
      score: dartsUsed, label: 'darts', record: rec,
      stats: avg ? [{ label: '3-dart avg', value: avg }, { label: 'Left', value: G.players[0].rem }] : [{ label: 'Per number', value: (dartsUsed / 21).toFixed(1) }],
    });
  }

  // ── CPU ─────────────────────────────────────────
  function cpuTarget(rem) {
    if (rem === 50) return [25, 2];
    if (rem <= 40 && rem % 2 === 0) return [rem / 2, 2];
    if (rem <= 40) return [1, 1];
    if (rem <= 60) return [rem - 32 <= 20 ? rem - 32 : rem - 40, 1];
    if (rem <= 100 && rem - 40 <= 60 && (rem - 40) % 3 === 0 && (rem - 40) / 3 <= 20) return [(rem - 40) / 3, 3];
    if (rem < 170 && rem > 98 && (rem - 50) % 3 === 0 && (rem - 50) / 3 <= 20) return [(rem - 50) / 3, 3];
    return rem > 180 || Math.random() < 0.85 ? [20, 3] : [19, 3];
  }
  function gauss() { return Math.sqrt(-2 * Math.log(Math.random() + 1e-9)) * Math.cos(Math.PI * 2 * Math.random()); }
  function cpuThrow() {
    const pl = P();
    const [n, m] = mode === 2 ? [pl.clock === 21 ? 25 : pl.clock, 1] : cpuTarget(pl.rem);
    const [tx, ty] = targetMM(n, m), s = auto ? 9 : LEVELS[level].s;
    throwAt(tx + gauss() * s, ty + gauss() * s);
  }

  // ── AGGIORNAMENTO ───────────────────────────────
  function update(dt) {
    if (!G) return;
    G.bannerT -= dt;
    for (const d of G.darts) d.wob = Math.max(0, d.wob - dt * 3);
    if (G.flying) {
      G.flying.t += dt / 0.22;
      if (G.flying.t >= 1) { const f = G.flying; G.flying = null; land(f); }
      return;
    }
    if (G.over) return;
    if (G.waitT > 0) { G.waitT -= dt; if (G.waitT <= 0) endTurn(); return; }
    const isCpu = P().cpu || auto;
    if (isCpu) { G.cpuT -= dt; if (G.cpuT <= 0) { cpuThrow(); G.cpuT = 0.55; } return; }
    // mano del giocatore: tenendo premuto l'oscillazione cala, poi la mano si stanca
    if (G.holding) G.holdT += dt;
    const h = G.holdT, steady = G.holding ? (h < 0.7 ? 1 - h / 0.7 * 0.75 : 0.25 + (h - 0.7) * 0.5) : 1;
    G.wob = lerp(G.wob, Math.min(1.6, steady), Math.min(1, dt * 6));
  }
  function swayMM() {
    const t = PP.time, a = 7 + 14 * G.wob;
    return [Math.sin(t * 2.3) * a + Math.sin(t * 5.1) * a * 0.3, Math.cos(t * 1.7) * a * 0.8 + Math.sin(t * 4.3) * a * 0.3];
  }

  // ── DISEGNO ─────────────────────────────────────
  function layout() {
    const W = PP.W, H = PP.H, land = W > H * 1.15;
    const sideW = land ? Math.min(300, W * 0.3) : 0, topH = land ? 0 : Math.min(150, H * 0.22);
    const aw = W - sideW, ah = H - topH;
    const R = Math.min(aw, ah) * 0.44 / (R_NUM / R_D1);
    geo = { W, H, land, sideW, topH, cx: sideW + aw / 2, cy: topH + ah / 2 + 4, R, k: R / R_D1 };
  }
  const toScreen = (mx, my) => ({ x: geo.cx + mx * geo.k, y: geo.cy + my * geo.k });
  const toMM = (x, y) => [(x - geo.cx) / geo.k, (y - geo.cy) / geo.k];

  function wall(ctx) {
    const { W, H } = geo;
    ctx.fillStyle = '#7a5532'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = A.pat(ctx, 'sand', { color: '#8a6038', scale: 0.7 }); ctx.fillRect(0, 0, W, H);
    // granuli di sughero
    A.drawSprite(ctx, 'cork', 0, 0, W, H, (c, w, h) => {
      const r = A.rng(7);
      for (let i = 0; i < w * h / 90; i++) { c.fillStyle = r() < 0.5 ? 'rgba(40,20,5,.18)' : 'rgba(255,220,170,.10)'; const s = 1 + r() * 2.5; c.fillRect(r() * w, r() * h, s, s * (0.6 + r())); }
    });
    // luce a faretto
    const g = ctx.createRadialGradient(geo.cx, geo.cy - geo.R * 0.4, geo.R * 0.3, geo.cx, geo.cy, Math.max(W, H) * 0.75);
    g.addColorStop(0, 'rgba(255,230,180,.22)'); g.addColorStop(1, 'rgba(0,0,0,.55)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }
  function boardSprite(c, S) {
    const R = S / 2 / (R_NUM + 14) * 1, cx = S / 2, cy = S / 2, k = R;
    // cornice nera con ombra
    c.fillStyle = '#121212'; c.beginPath(); c.arc(cx, cy, (R_NUM + 12) * k, 0, 7); c.fill();
    const rimg = c.createRadialGradient(cx, cy, R_D1 * k, cx, cy, (R_NUM + 12) * k); rimg.addColorStop(0, '#1d1d1d'); rimg.addColorStop(0.85, '#2a2a2a'); rimg.addColorStop(1, '#050505');
    c.fillStyle = rimg; c.beginPath(); c.arc(cx, cy, (R_NUM + 12) * k, 0, 7); c.fill();
    const seg = (r0, r1, i, col) => { const a0 = (i * 18 - 9 - 90) * Math.PI / 180, a1 = a0 + Math.PI / 10; c.fillStyle = col; c.beginPath(); c.arc(cx, cy, r1 * k, a0, a1); c.arc(cx, cy, r0 * k, a1, a0, true); c.closePath(); c.fill(); };
    for (let i = 0; i < 20; i++) {
      const dark = i % 2 === 0, base = dark ? '#1c1a17' : '#e9dcb8', ring = dark ? '#c8281f' : '#1f7a3c';
      seg(R_OBULL, R_D1, i, base); seg(R_T0, R_T1, i, ring); seg(R_D0, R_D1, i, ring);
    }
    c.fillStyle = '#1f7a3c'; c.beginPath(); c.arc(cx, cy, R_OBULL * k, 0, 7); c.fill();
    c.fillStyle = '#c8281f'; c.beginPath(); c.arc(cx, cy, R_BULL * k, 0, 7); c.fill();
    // fibre di sisal: puntini radiali
    c.save(); c.beginPath(); c.arc(cx, cy, R_D1 * k, 0, 7); c.clip();
    const r = A.rng(3);
    for (let i = 0; i < S * S / 14; i++) { const a = r() * 7, d = Math.sqrt(r()) * R_D1 * k; c.fillStyle = r() < 0.5 ? 'rgba(0,0,0,.16)' : 'rgba(255,255,255,.09)'; c.fillRect(cx + Math.cos(a) * d, cy + Math.sin(a) * d, 1.2, 1.2); }
    // usura al centro del 20 e del tripla 20
    const wear = c.createRadialGradient(cx, cy - 103 * k, 0, cx, cy - 103 * k, 35 * k); wear.addColorStop(0, 'rgba(255,250,230,.12)'); wear.addColorStop(1, 'rgba(255,250,230,0)'); c.fillStyle = wear; c.fillRect(0, 0, S, S);
    c.restore();
    // ragno metallico
    c.strokeStyle = '#c9ccd2'; c.lineWidth = Math.max(1, 1.3 * k);
    c.shadowColor = 'rgba(0,0,0,.6)'; c.shadowBlur = 2 * k; c.shadowOffsetY = 1 * k;
    for (const rr of [R_BULL, R_OBULL, R_T0, R_T1, R_D0, R_D1]) { c.beginPath(); c.arc(cx, cy, rr * k, 0, 7); c.stroke(); }
    for (let i = 0; i < 20; i++) { const a = (i * 18 - 9 - 90) * Math.PI / 180; c.beginPath(); c.moveTo(cx + Math.cos(a) * R_OBULL * k, cy + Math.sin(a) * R_OBULL * k); c.lineTo(cx + Math.cos(a) * R_D1 * k, cy + Math.sin(a) * R_D1 * k); c.stroke(); }
    c.shadowColor = 'transparent';
    // anello dei numeri in filo metallico
    c.strokeStyle = 'rgba(200,204,210,.5)'; c.lineWidth = 1.5 * k; c.beginPath(); c.arc(cx, cy, (R_NUM - 20) * k, 0, 7); c.stroke();
    c.font = `800 ${Math.round(22 * k)}px Georgia, 'Times New Roman', serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
    for (let i = 0; i < 20; i++) {
      const a = i * 18 * Math.PI / 180, rr = (R_NUM - 2) * k, x = cx + Math.sin(a) * rr, y = cy - Math.cos(a) * rr;
      c.save(); c.translate(x, y); c.rotate(a > Math.PI / 2 && a < Math.PI * 1.5 ? a + Math.PI : a);
      c.fillStyle = '#000'; c.fillText(ORDER[i], 0.8 * k, 1.2 * k); c.fillStyle = '#e8e8ea'; c.fillText(ORDER[i], 0, 0); c.restore();
    }
    // riflesso sulla cornice
    const sh = c.createLinearGradient(0, 0, 0, S); sh.addColorStop(0, 'rgba(255,255,255,.08)'); sh.addColorStop(0.5, 'rgba(255,255,255,0)'); c.fillStyle = sh; c.beginPath(); c.arc(cx, cy, (R_NUM + 12) * k, 0, 7); c.fill();
  }
  function drawBoard(ctx) {
    const S = Math.round(geo.R / R_D1 * (R_NUM + 14) * 2);
    A.shadow(ctx, geo.cx + geo.R * 0.06, geo.cy + geo.R * 0.1, S * 0.5, S * 0.5, 0.5);
    A.drawSprite(ctx, 'board', geo.cx - S / 2, geo.cy - S / 2, S, S, boardSprite);
  }
  // freccetta: punta conficcata in (x,y), corpo e alette verso il basso a destra
  function drawDart(ctx, x, y, scale, tilt, color, wob = 0) {
    ctx.save(); ctx.translate(x, y); ctx.rotate(0.5 + tilt + Math.sin(PP.time * 40) * wob * 0.05);
    const L = 70 * scale;
    // ombra sul bersaglio
    ctx.save(); ctx.translate(L * 0.12, L * 0.1); ctx.globalAlpha = 0.3; ctx.fillStyle = '#000'; ctx.fillRect(0, -1.5 * scale, L * 0.8, 3 * scale); ctx.restore();
    ctx.fillStyle = '#d9dde3'; ctx.fillRect(-2 * scale, -0.8 * scale, L * 0.14, 1.6 * scale); // punta
    const bg = ctx.createLinearGradient(0, -3 * scale, 0, 3 * scale); bg.addColorStop(0, '#f2f2f2'); bg.addColorStop(0.5, '#8a8f98'); bg.addColorStop(1, '#3a3d42');
    ctx.fillStyle = bg; ctx.beginPath(); ctx.roundRect(L * 0.12, -3 * scale, L * 0.36, 6 * scale, 2 * scale); ctx.fill(); // fusto zigrinato
    ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.lineWidth = 0.8 * scale; for (let i = 1; i < 8; i++) { ctx.beginPath(); ctx.moveTo(L * (0.12 + i * 0.045), -3 * scale); ctx.lineTo(L * (0.12 + i * 0.045), 3 * scale); ctx.stroke(); }
    ctx.fillStyle = '#222'; ctx.fillRect(L * 0.48, -1.5 * scale, L * 0.28, 3 * scale); // stelo
    // alette
    ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(L * 0.7, 0); ctx.lineTo(L * 0.82, -11 * scale); ctx.lineTo(L, -11 * scale); ctx.lineTo(L, 0); ctx.closePath(); ctx.fill();
    ctx.fillStyle = A.shade(color, -0.3); ctx.beginPath(); ctx.moveTo(L * 0.7, 0); ctx.lineTo(L * 0.82, 9 * scale); ctx.lineTo(L, 9 * scale); ctx.lineTo(L, 0); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.4)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(L * 0.74, -2 * scale); ctx.lineTo(L * 0.98, -9 * scale); ctx.stroke();
    ctx.restore();
  }
  function chalk(ctx, x, y, w, h) {
    A.panel(ctx, x - 6, y - 6, w + 12, h + 12, 8, '#5a3a1e', { depth: 4 });
    ctx.fillStyle = '#1f2a25'; ctx.fillRect(x, y, w, h);
    ctx.fillStyle = A.pat(ctx, 'stone', { color: '#26332c', scale: 0.4 }); ctx.globalAlpha = 0.6; ctx.fillRect(x, y, w, h); ctx.globalAlpha = 1;
    // aloni di gesso cancellato
    const g = ctx.createRadialGradient(x + w * 0.3, y + h * 0.4, 0, x + w * 0.3, y + h * 0.4, w * 0.6); g.addColorStop(0, 'rgba(255,255,255,.06)'); g.addColorStop(1, 'rgba(255,255,255,0)'); ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
  }
  const CH = "'Comic Sans MS', 'Chalkboard SE', 'Marker Felt', cursive";
  function chalkText(ctx, t, x, y, size, color = '#f4f1e8', align = 'center') {
    ctx.font = `700 ${size}px ${CH}`; ctx.textAlign = align; ctx.textBaseline = 'middle';
    ctx.globalAlpha = 0.35; ctx.fillStyle = color; ctx.fillText(t, x + 0.8, y + 0.6); ctx.globalAlpha = 0.9; ctx.fillText(t, x, y); ctx.globalAlpha = 1;
  }
  function drawScore(ctx) {
    const { land } = geo;
    const x = land ? 18 : 14, y = land ? 18 : 12, w = land ? geo.sideW - 30 : geo.W - 28 - 96, h = land ? geo.H - 36 : geo.topH - 22;
    chalk(ctx, x, y, w, h);
    const cols = G.players.length;
    if (mode === 2) {
      const pl = G.players[0];
      chalkText(ctx, 'Around the Clock', x + w / 2, y + 22, 16);
      chalkText(ctx, `Target: ${pl.clock === 21 ? 'BULL' : pl.clock}`, x + w / 2, y + (land ? 70 : 50), land ? 34 : 26, '#ffe38a');
      chalkText(ctx, `Darts: ${G.totalDarts}`, x + w / 2, y + (land ? 110 : 80), 16);
      if (land) for (let n = 1; n <= 21; n++) { const cx = x + 20 + ((n - 1) % 7) * (w - 40) / 6, cy = y + 150 + Math.floor((n - 1) / 7) * 34; chalkText(ctx, n === 21 ? 'B' : `${n}`, cx, cy, 15, n < pl.clock ? '#7cf0a4' : 'rgba(244,241,232,.5)'); if (n < pl.clock) { ctx.strokeStyle = 'rgba(124,240,164,.7)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(cx - 10, cy + 6); ctx.lineTo(cx + 10, cy - 6); ctx.stroke(); } }
      return;
    }
    for (let i = 0; i < cols; i++) {
      const pl = G.players[i], cw = w / cols, cx = x + cw * (i + 0.5);
      chalkText(ctx, pl.name, cx, y + 20, 16, i === G.cur ? '#ffe38a' : '#f4f1e8');
      chalkText(ctx, `${pl.rem}`, cx, y + (land ? 62 : 52), land ? 40 : 32, i === G.cur ? '#ffffff' : 'rgba(244,241,232,.7)');
      if (land) pl.hist.slice(-Math.max(1, Math.floor((h - 150) / 24))).forEach((v, j) => chalkText(ctx, `${v}`, cx, y + 104 + j * 24, 15, v === 'X' ? '#ff9a8a' : v >= 100 ? '#ffe38a' : 'rgba(244,241,232,.65)'));
      else if (pl.hist.length) chalkText(ctx, `last ${pl.hist[pl.hist.length - 1]}`, cx, y + h - 14, 13, 'rgba(244,241,232,.6)');
    }
    if (cols > 1) { ctx.strokeStyle = 'rgba(244,241,232,.35)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x + w / 2, y + 8); ctx.lineTo(x + w / 2, y + h - 8); ctx.stroke(); }
    // suggerimento di chiusura
    const pl = P();
    if (mode === 0 && pl.rem <= 170 && !pl.cpu) { const co = checkout(pl.rem, 3 - G.thrown); if (co) chalkText(ctx, co, land ? x + w / 2 : geo.cx, land ? y + h - 22 : geo.topH + 14, 14, '#9fe8ff'); }
  }
  function checkout(rem, darts) {
    // ricerca semplice di una chiusura valida con il doppio finale
    const singles = []; for (let n = 1; n <= 20; n++) singles.push([n, 'S' + n], [n * 2, 'D' + n], [n * 3, 'T' + n]); singles.push([25, '25'], [50, 'BULL']);
    singles.sort((a, b) => b[0] - a[0]);
    const doubles = singles.filter(s => s[1][0] === 'D' || s[1] === 'BULL');
    for (const d of doubles) if (d[0] === rem) return d[1];
    if (darts >= 2) for (const a of singles) for (const d of doubles) if (a[0] + d[0] === rem) return `${a[1]} ${d[1]}`;
    if (darts >= 3) for (const a of singles) for (const b of singles) for (const d of doubles) if (a[0] + b[0] + d[0] === rem) return `${a[1]} ${b[1]} ${d[1]}`;
    return '';
  }
  function draw(ctx, W, H) {
    if (!G) prep();
    layout(); wall(ctx); drawBoard(ctx);
    const colors = ['#e8423a', '#2f7de1'];
    for (const d of G.darts) { const s = toScreen(d.x, d.y); drawDart(ctx, s.x, s.y, geo.R / 115, d.tilt, colors[d.p], d.wob); }
    if (G.flying) {
      const f = G.flying, t = f.t, e = PP.easeOut(t), s = toScreen(f.tx, f.ty);
      const x = lerp(geo.cx + f.sx * 2, s.x, e), y = lerp(H + 60, s.y, e) - Math.sin(t * Math.PI) * 30;
      drawDart(ctx, x, y, geo.R / 115 * (1 + (1 - e) * 2.5), f.tilt - (1 - e) * 0.6, colors[G.cur]);
    }
    // mirino
    const human = !P().cpu && !auto && !G.flying && G.waitT <= 0 && G.thrown < 3 && !G.over && PP.state === 'playing';
    if (human) {
      const [sx, sy] = swayMM(), p = toScreen(G.aim.x + sx, G.aim.y + sy), rr = 9 + G.wob * 4;
      ctx.strokeStyle = 'rgba(0,0,0,.5)'; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(p.x, p.y, rr, 0, 7); ctx.stroke();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(p.x, p.y, rr, 0, 7); ctx.moveTo(p.x - rr - 5, p.y); ctx.lineTo(p.x - rr + 4, p.y); ctx.moveTo(p.x + rr - 4, p.y); ctx.lineTo(p.x + rr + 5, p.y); ctx.moveTo(p.x, p.y - rr - 5); ctx.lineTo(p.x, p.y - rr + 4); ctx.moveTo(p.x, p.y + rr - 4); ctx.lineTo(p.x, p.y + rr + 5); ctx.stroke();
      const sc = scoreAt(G.aim.x, G.aim.y);
      PP.text(sc.name, p.x, p.y + rr + 16, 13, '#fff', 'center', 800);
    }
    // freccette rimaste nel turno
    for (let i = 0; i < 3 - G.thrown - (G.flying ? 1 : 0); i++) drawDart(ctx, geo.W - 30 - i * 30, geo.H - 110, 1.1, 1.07, colors[G.cur]);
    drawScore(ctx);
    PP.drawFx();
    if (G.bannerT > 0) { const a = Math.min(1, G.bannerT * 3); ctx.globalAlpha = a; const fs = Math.min(64, geo.W / (G.banner.length * 0.6 + 2)); PP.text(G.banner, geo.cx + 3, geo.cy + 4, fs, 'rgba(0,0,0,.6)', 'center', 900); PP.text(G.banner, geo.cx, geo.cy, fs, G.bannerCol, 'center', 900); ctx.globalAlpha = 1; }
    if (human && G.thrown === 0 && G.players[0].hist.length === 0 && !G.holding) PP.text('Drag to aim · hold still to steady your hand · release to throw', geo.cx, geo.H - 16, 12, 'rgba(255,255,255,.85)', 'center', 700);
  }

  // ── INPUT ───────────────────────────────────────
  let touchOff = 0;
  function canAim() { return G && !P().cpu && !auto && !G.flying && G.waitT <= 0 && G.thrown < 3 && !G.over; }
  function setAim(p) { const [mx, my] = toMM(p.x, p.y - touchOff); G.aim.x = clamp(mx, -R_NUM, R_NUM); G.aim.y = clamp(my, -R_NUM, R_NUM); }
  function pointerDown(p) { if (!canAim()) return; touchOff = p.type === 'touch' ? 70 : 0; G.holding = true; G.holdT = 0; setAim(p); }
  function pointerMove(p) { if (G && G.holding) { setAim(p); G.holdT = Math.min(G.holdT, 0.3); } else if (G && canAim() && p.type === 'mouse') { touchOff = 0; setAim(p); } }
  function pointerUp() {
    if (!G || !G.holding) return;
    G.holding = false;
    if (!canAim()) return;
    const [sx, sy] = swayMM();
    throwAt(G.aim.x + sx, G.aim.y + sy); G.holdT = 0;
  }
  function keyDown(code) {
    if (!canAim()) return;
    const st = 6;
    if (code === 'ArrowLeft') G.aim.x -= st; if (code === 'ArrowRight') G.aim.x += st;
    if (code === 'ArrowUp') G.aim.y -= st; if (code === 'ArrowDown') G.aim.y += st;
    if (code === 'Space' || code === 'Enter') { const [sx, sy] = swayMM(); throwAt(G.aim.x + sx * 0.6, G.aim.y + sy * 0.6); }
  }

  function demo(n) {
    mode = n === 3 ? 2 : 0; start();
    const pl = G.players;
    if (n === 1) {
      pl[0].rem = 141; pl[0].hist = [100, 85, 140, 35]; pl[1].rem = 205; pl[1].hist = [60, 81, 100, 55];
      G.turnStart = 141; G.darts = [{ x: targetMM(20, 3)[0] + 2, y: targetMM(20, 3)[1] + 1, sc: scoreAt(0, -103), tilt: 0.1, p: 0, wob: 0 }, { x: targetMM(20, 3)[0] - 5, y: targetMM(20, 3)[1] + 2, sc: scoreAt(-5, -101), tilt: -0.15, p: 0, wob: 0 }];
      G.thrown = 2; pl[0].rem = 21; G.aim = { x: targetMM(19, 3)[0], y: targetMM(19, 3)[1] };
    } else if (n === 2) {
      pl[0].rem = 40; pl[0].hist = [100, 85, 140, 60, 76]; pl[1].rem = 32; pl[1].hist = [60, 140, 100, 85, 84]; G.cur = 1; G.turnStart = 32;
      G.darts = [{ x: 3, y: 4, sc: scoreAt(3, 4), tilt: 0.05, p: 1, wob: 0 }, { x: -14, y: 2, sc: scoreAt(-14, 2), tilt: -0.2, p: 1, wob: 0 }];
      G.thrown = 2; say('180!', '#ffd23f', 99);
      G.darts = [0, 1, 2].map(i => ({ x: targetMM(20, 3)[0] + [-6, 1, 7][i], y: targetMM(20, 3)[1] + [1, -2, 2][i], tilt: [-0.1, 0.05, 0.2][i], p: 1, wob: 0, sc: { v: 60 } }));
      G.thrown = 3; G.waitT = 999;
    } else if (n === 3) {
      pl[0].clock = 12; G.totalDarts = 19;
      G.darts = [{ x: targetMM(11, 1)[0], y: targetMM(11, 1)[1], tilt: 0, p: 0, wob: 0, sc: {} }]; G.thrown = 1;
      G.aim = { x: targetMM(12, 1)[0], y: targetMM(12, 1)[1] };
    }
  }

  function icon(c, S) {
    const saved = geo;
    c.fillStyle = '#6a4a2a'; c.fillRect(0, 0, S, S);
    const B = Math.round(S * 0.9); c.drawImage(A.sprite('board', B, B, boardSprite), (S - B) / 2, (S - B) / 2, B, B);
    const k = B / 2 / (R_NUM + 14);
    drawDart(c, S / 2 + 1 * k, S / 2 - 1 * k, k * 1.6, -0.1, '#e8423a');
    drawDart(c, S / 2 + 2 * k, S / 2 - 103 * k, k * 1.6, 0.15, '#e8423a');
    geo = saved;
  }

  PP.run({
    id: GAME_ID,
    title: 'Darts',
    intro: 'A regulation dartboard, a steady hand and three darts per turn.\nDrag to aim, hold still to calm the wobble, release to throw.',
    stats: () => [{ label: 'Wins vs CPU', value: store.get('wins', 0), hi: true }, { label: 'Best 501', value: store.get('best501', 0) ? `${store.get('best501')} darts` : '—' }, { label: 'Games', value: store.get('played', 0) }],
    choices: () => [
      { label: 'Game', style: 'cards', value: mode, onChange: i => { mode = i; PP.showMain(); },
        options: [{ label: '501', desc: 'Race the CPU to zero, finish on a double' }, { label: '301 Solo', desc: 'Practice: reach zero in as few darts as possible' }, { label: 'Around the Clock', desc: 'Hit 1 to 20 in order, then the bull' }] },
      ...(mode === 0 ? [{ label: 'Opponent', options: LEVELS.map(l => l.label), value: level, onChange: i => { level = i; PP.showMain(); }, descs: ['Friendly pub player', 'Solid club regular', 'Hits treble twenty for fun'] }] : []),
    ],
    playLabel: 'Throw',
    pauseText: () => (mode === 2 ? `Target ${P().clock}` : `You need ${G.players[0].rem}`),
    init() { mode = store.get('mode', 0); level = store.get('level', 1); },
    start() { auto = false; store.set('mode', mode); store.set('level', level); start(); },
    update, draw, pointerDown, pointerMove, pointerUp, keyDown, demo, icon,
  });
  void MODES;
})();
