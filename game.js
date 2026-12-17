/* ================================================================
   DARTS — PewPlay original
   A regulation dartboard on a cork wall under a warm spotlight,
   metal wires and sisal fibres; chalk scoreboard up top, mode
   panel top-left, red fullscreen top-right, mini ping bottom-left online. Drag to aim:
   your hand drifts, holding still steadies it for a moment, then
   the arm tires. Release to throw, three darts per turn.
   501 vs Computer (Pub / League / Pro), 501 with 2 players on one
   device, 501 Online, plus the original practice games: 301 Solo
   and Around the Clock.

   Turn-based multiplayer: no pewplay-net.js / latency rule 4a and
   no lag-test, because nothing is shared in real time. A turn is
   an intent { darts: [{x, y, tilt}] } in board millimetres; the
   host re-scores the guest's darts from the authoritative score
   (bust and double-out included) and broadcasts the state, and
   each player watches a replay of the rival's turn. Every relay
   payload carries k: tipo.
   Graphics and sounds are all drawn/synthesised in code.
   ================================================================ */
(function () {
  'use strict';
  var GAME_ID = 'darts';
  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');
  var startEl = document.getElementById('start');
  var overlayEl = document.getElementById('overlay');
  var hudModeEl = document.getElementById('hud-mode');
  var scoreEl = document.getElementById('scoreboard');
  var pingEl = document.getElementById('ping'), pingMsEl = document.getElementById('ping-ms');
  var btnPause = document.getElementById('btn-pause'), btnFs = document.getElementById('btn-fullscreen');
  var recordEl = document.getElementById('record');
  var srEl = document.getElementById('sr-status');
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* regulation measures in mm (radius), as in the original game */
  var R_BULL = 6.35, R_OBULL = 15.9, R_T0 = 99, R_T1 = 107, R_D0 = 162, R_D1 = 170, R_NUM = 205;
  var ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
  var LEVELS = [{ label: 'Pub', s: 30 }, { label: 'League', s: 19 }, { label: 'Pro', s: 11 }];
  var TEAM = [{ col: '#e8423a', mark: '●' }, { col: '#2f7de1', mark: '■' }];

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function rand(a, b) { return a + Math.random() * (b - a); }
  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function announce(t) { srEl.textContent = t; }
  function rng(seed) {
    var s = seed >>> 0;
    return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  }
  function shade(hex, f) {
    var n = parseInt(hex.slice(1), 16);
    var r = clamp(((n >> 16) & 255) * (1 + f), 0, 255) | 0;
    var g = clamp(((n >> 8) & 255) * (1 + f), 0, 255) | 0;
    var b = clamp((n & 255) * (1 + f), 0, 255) | 0;
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  /* old keys kept: darts:mode/level/played/wins/best501/best301/clock/muted */
  function store(k, v) {
    try {
      if (v === undefined) {
        var s = localStorage.getItem(GAME_ID + ':' + k);
        return s === null ? null : JSON.parse(s);
      }
      localStorage.setItem(GAME_ID + ':' + k, JSON.stringify(v));
    } catch (e) { /* storage full or blocked */ }
    return null;
  }

  /* ---------- sound, synthesised ---------- */
  var audio = null, muted = store('muted') === true;
  function ac() {
    if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    return audio;
  }
  function beep(freq, dur, type, vol, slideTo) {
    if (muted) return;
    try {
      var a = ac(), o = a.createOscillator(), g = a.createGain(), t = a.currentTime;
      o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
      g.gain.setValueAtTime(vol || 0.08, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(a.destination); o.start(t); o.stop(t + dur + 0.02);
    } catch (e) { /* no audio */ }
  }
  function noise(dur, vol, freq) {
    if (muted) return;
    try {
      var a = ac(), n = Math.max(1, (a.sampleRate * dur) | 0);
      var buf = a.createBuffer(1, n, a.sampleRate), d = buf.getChannelData(0);
      for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
      var src = a.createBufferSource(); src.buffer = buf;
      var f = a.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq || 800; f.Q.value = 0.8;
      var g = a.createGain(); g.gain.value = vol || 0.1;
      src.connect(f); f.connect(g); g.connect(a.destination); src.start();
    } catch (e) { /* no audio */ }
  }
  var sClick = function () { beep(520, 0.06, 'triangle', 0.06); };
  var sThrow = function () { noise(0.08, 0.03, 900); };
  var sLand = function (sc) {
    if (sc.v) beep(sc.mult === 3 ? 880 : sc.mult === 2 ? 700 : 240, 0.06, 'triangle', 0.08);
    else noise(0.15, 0.05, 160);
    noise(0.05, 0.06, 2500);
  };
  var sWin = function () { [523, 659, 784, 1047].forEach(function (f, i) { setTimeout(function () { beep(f, 0.22, 'triangle', 0.09); }, i * 110); }); };
  var sLose = function () { beep(330, 0.32, 'triangle', 0.09, 196); };

  /* ---------- scoring, as in the original ---------- */
  function scoreAt(mx, my) {
    var r = Math.hypot(mx, my);
    if (r <= R_BULL) return { v: 50, mult: 2, num: 25, name: 'BULL' };
    if (r <= R_OBULL) return { v: 25, mult: 1, num: 25, name: '25' };
    if (r > R_D1) return { v: 0, mult: 0, num: 0, name: 'Miss' };
    var a = Math.atan2(mx, -my) * 180 / Math.PI; a = (a + 360 + 9) % 360;
    var num = ORDER[Math.floor(a / 18)];
    var mult = r >= R_D0 ? 2 : r >= R_T0 && r <= R_T1 ? 3 : 1;
    return { v: num * mult, mult: mult, num: num, name: (mult === 3 ? 'T' : mult === 2 ? 'D' : '') + num };
  }
  function targetMM(num, mult) {
    if (num === 25) return [0, 0];
    var i = ORDER.indexOf(num), ang = i * 18 * Math.PI / 180;
    var r = mult === 3 ? (R_T0 + R_T1) / 2 : mult === 2 ? (R_D0 + R_D1) / 2 : 135;
    return [Math.sin(ang) * r, -Math.cos(ang) * r];
  }
  function checkout(rem, darts) {
    var singles = [], n;
    for (n = 1; n <= 20; n++) singles.push([n, 'S' + n], [n * 2, 'D' + n], [n * 3, 'T' + n]);
    singles.push([25, '25'], [50, 'BULL']);
    singles.sort(function (a, b) { return b[0] - a[0]; });
    var doubles = singles.filter(function (s) { return s[1][0] === 'D' || s[1] === 'BULL'; });
    var i, j, k;
    for (i = 0; i < doubles.length; i++) if (doubles[i][0] === rem) return doubles[i][1];
    if (darts >= 2) for (i = 0; i < singles.length; i++) for (j = 0; j < doubles.length; j++)
      if (singles[i][0] + doubles[j][0] === rem) return singles[i][1] + ' ' + doubles[j][1];
    if (darts >= 3) for (i = 0; i < singles.length; i++) for (j = 0; j < singles.length; j++) for (k = 0; k < doubles.length; k++)
      if (singles[i][0] + singles[j][0] + doubles[k][0] === rem) return singles[i][1] + ' ' + singles[j][1] + ' ' + doubles[k][1];
    return '';
  }

  /* ---------- match state ---------- */
  var kind = 'cpu';            /* cpu | duo | online | solo */
  var gameType = '501';        /* 501 | 301 | clock */
  var playing = false, paused = false, panelOpen = false, panelKind = '';
  var level = clamp(store('level') === null ? 1 : store('level'), 0, 2);
  var practice = store('mode') === 2 ? 1 : 0;   /* 0 = 301, 1 = clock */
  var G = null;
  var room = null, mySlot = 0;
  var stateSeq = 0, appliedSeq = 0, replayedKey = '', pendingSnap = null;
  var againMe = false, againPeer = false, counted = false;
  var lastPeerSeen = 0, lastPeerBeat = 0, beatTimer = 0, waitingShown = false, hiddenSince = 0;

  function slotName(slot) {
    if (kind === 'cpu') return slot === 0 ? 'You' : 'CPU';
    if (kind === 'duo') return slot === 0 ? 'Player 1' : 'Player 2';
    if (kind === 'online') return slot === mySlot ? 'You' : 'Rival';
    return 'You';
  }
  function isCpuTurn() { return kind === 'cpu' && G && G.cur === 1; }
  function isMyTurn() {
    if (!G) return false;
    if (kind === 'online') return G.cur === mySlot;
    if (kind === 'cpu') return G.cur === 0;
    return true;               /* duo / solo: whoever is at the oche */
  }
  function doubleOut() { return gameType === '501'; }
  function newMatch(first) {
    var start = gameType === '501' ? 501 : 301;
    var two = gameType === '501';
    G = {
      players: [
        { rem: start, hist: [], clock: 1, dartsThrown: 0 },
        { rem: start, hist: [], clock: 1, dartsThrown: 0 }
      ],
      nPlayers: two ? 2 : 1,
      cur: first, first: first, matchId: G ? G.matchId : 1, turnNo: 0,
      darts: [], thrown: 0, turnStart: start, turnScore: 0, turnDarts: [],
      bust: false, winner: -1, over: false,
      phase: 'aim', aim: { x: 0, y: -103 }, holding: false, holdT: 0, wob: 0,
      flying: null, replay: null, waitT: 0, cpuT: 0.9,
      banner: '', bannerT: 0, bannerCol: '#fff', fx: [], time: 0
    };
    counted = false;
  }
  function say(t, c, d) { G.banner = t; G.bannerT = d || 1.3; G.bannerCol = c || '#fff'; }
  function floatText(t, x, y, col, size) {
    if (reduced) return;
    G.fx.push({ t: t, x: x, y: y, col: col, size: size || 18, age: 0 });
  }
  function announceTurn() {
    if (gameType === 'clock') {
      announce('Target ' + (G.players[0].clock === 21 ? 'bull' : G.players[0].clock) + '. ' + G.players[0].dartsThrown + ' darts thrown.');
    } else if (G.nPlayers === 2) {
      announce(slotName(G.cur) + ' to throw. ' + slotName(0) + ' needs ' + G.players[0].rem +
        ', ' + slotName(1) + ' needs ' + G.players[1].rem + '.');
    } else {
      announce('You need ' + G.players[0].rem + '.');
    }
  }

  /* ---------- throwing ---------- */
  function throwDart(x, y, tilt) {
    if (!G || G.phase !== 'aim' || G.over) return false;
    G.phase = 'fly';
    G.flying = { tx: x, ty: y, t: 0, sx: rand(-60, 60), tilt: tilt === undefined ? rand(-0.25, 0.25) : tilt, slot: G.cur, replay: false };
    sThrow();
    return true;
  }
  /* score one dart for the current player; returns 'win'|'bust'|'' */
  function applyDart(sc) {
    var pl = G.players[G.cur];
    if (gameType === 'clock') {
      if (sc.num === pl.clock || (pl.clock === 21 && sc.num === 25)) {
        pl.clock++;
        if (pl.clock > 21) return 'win';
      }
      return '';
    }
    var left = pl.rem - sc.v;
    if (left < 0 || (doubleOut() && left === 1) || (left === 0 && doubleOut() && sc.mult !== 2)) {
      pl.rem = G.turnStart;
      return 'bust';
    }
    pl.rem = left;
    G.turnScore += sc.v;
    if (left === 0) return 'win';
    return '';
  }
  function landDart(f) {
    var sc = scoreAt(f.tx, f.ty);
    var dart = { x: f.tx, y: f.ty, sc: sc, tilt: f.tilt, p: f.slot, wob: reduced ? 0 : 1 };
    G.darts.push(dart);
    sLand(sc);
    if (f.replay) { replayLanded(sc); return; }
    G.thrown++;
    G.players[G.cur].dartsThrown++;
    G.turnDarts.push({ x: Math.round(f.tx * 10) / 10, y: Math.round(f.ty * 10) / 10, tilt: Math.round(f.tilt * 1000) / 1000 });
    var pl = G.players[G.cur];
    var res = applyDart(sc);
    var s = toScreen(f.tx, f.ty);
    if (gameType === 'clock') {
      if (res === 'win') { say('BULL! Round the board!', '#ffd23f', 1.8); }
      else if (sc.num === pl.clock - 1 || (pl.clock === 22)) floatText((pl.clock - 1) + ' ✓', geo.cx, geo.cy - geo.R * 1.1, '#7cf0a4', 26);
      else floatText(sc.name, s.x, s.y - 30, '#ffb3a8', 18);
      announce(sc.name + '. ' + (res === 'win' ? 'Round the board complete.' :
        'Target ' + (pl.clock === 21 ? 'bull' : pl.clock) + '.'));
    } else if (res === 'bust') {
      say('BUST', '#ff6a5c'); sLose();
      announce('Bust. ' + slotName(G.cur) + ' back to ' + pl.rem + '.');
    } else {
      floatText(sc.v ? sc.name : 'Miss', s.x, s.y - 30,
        sc.mult === 3 ? '#ffd23f' : sc.mult === 2 ? '#7cf0a4' : '#ffffff', sc.mult > 1 ? 24 : 18);
      announce(sc.name + '. ' + slotName(G.cur) + (res === 'win' ? ' checks out.' : ' needs ' + pl.rem + '.'));
    }
    if (res === 'win') {
      G.winner = G.cur;
      if (gameType !== 'clock') say(slotName(G.cur) === 'You' ? 'GAME SHOT!' : slotName(G.cur) + ' checks out', '#ffd23f', 1.8);
      finishTurn(1.6);
    } else if (res === 'bust') {
      G.bust = true;
      finishTurn(1.5);
    } else if (G.thrown >= 3) {
      if (gameType !== 'clock') {
        if (G.turnScore === 180) say('180!', '#ffd23f', 2);
        else if (G.turnScore >= 100) say(G.turnScore + '!', '#ffd23f');
      }
      finishTurn(G.turnScore >= 100 ? 1.5 : 1.0);
    } else {
      G.phase = 'aim';
      G.cpuT = 0.55;
    }
  }
  function finishTurn(wait) {
    if (gameType !== 'clock') G.players[G.cur].hist.push(G.bust ? 'X' : G.turnScore);
    G.phase = 'wait';
    G.waitT = wait;
  }
  function advanceTurn() {
    var slot = G.cur;
    if (kind === 'online') { advanceOnline(slot); return; }
    if (G.winner >= 0) { finishMatch(); return; }
    G.darts = []; G.thrown = 0; G.turnScore = 0; G.turnDarts = []; G.bust = false;
    if (G.nPlayers === 2) G.cur = 1 - G.cur;
    G.turnStart = G.players[G.cur].rem;
    G.phase = 'aim'; G.cpuT = 0.9;
    if (isCpuTurn()) say('CPU to throw', '#9fd3ff', 0.9);
    announceTurn();
  }

  /* ---------- CPU, as in the original ---------- */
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
  function cpuPoint(rem, lvl) {
    var t = cpuTarget(rem), mm = targetMM(t[0], t[1]), s = LEVELS[lvl].s;
    return [mm[0] + gauss() * s, mm[1] + gauss() * s];
  }
  function cpuThrow() {
    var p = cpuPoint(G.players[G.cur].rem, level);
    throwDart(p[0], p[1]);
  }

  /* ---------- sway: the original steady-hand mechanic ---------- */
  function swayMM() {
    var t = G.time, a = 7 + 14 * G.wob;
    return [Math.sin(t * 2.3) * a + Math.sin(t * 5.1) * a * 0.3,
            Math.cos(t * 1.7) * a * 0.8 + Math.sin(t * 4.3) * a * 0.3];
  }

  /* ---------- finish / records ---------- */
  function avg3(slot) {
    var pl = G.players[slot];
    var scored = (gameType === '501' ? 501 : 301) - pl.rem;
    return pl.dartsThrown ? (scored / pl.dartsThrown * 3).toFixed(1) : '0.0';
  }
  function finishMatch() {
    G.over = true; G.phase = 'over';
    var title, text, rec = false;
    if (kind === 'cpu' && !counted) {
      counted = true;
      if (G.winner === 0) {
        store('wins', (store('wins') || 0) + 1);
        var b = store('best501');
        if (b === null || G.players[0].dartsThrown < b) { store('best501', G.players[0].dartsThrown); rec = b !== null; }
      }
    }
    if (kind === 'solo' && !counted) {
      counted = true;
      var key = gameType === 'clock' ? 'clock' : 'best301';
      var bb = store(key);
      if (bb === null || G.players[0].dartsThrown < bb) { store(key, G.players[0].dartsThrown); rec = bb !== null; }
    }
    if (gameType === 'clock') {
      title = 'Round the board!';
      text = G.players[0].dartsThrown + ' darts' + (rec ? ' — new best!' : '') +
        ' · ' + (G.players[0].dartsThrown / 21).toFixed(1) + ' per number.';
    } else if (kind === 'solo') {
      title = 'Game shot!';
      text = '301 in ' + G.players[0].dartsThrown + ' darts' + (rec ? ' — new best!' : '') +
        ' · 3-dart average ' + avg3(0) + '.';
    } else {
      title = slotName(G.winner) + ' ' + TEAM[G.winner].mark + ' win' + (slotName(G.winner) === 'You' ? '' : 's') + ' the leg!';
      text = slotName(0) + ' ' + G.players[0].rem + ' — ' + G.players[1].rem + ' ' + slotName(1) +
        ' · averages ' + avg3(0) + ' / ' + avg3(1) +
        (kind === 'cpu' && G.winner === 0 ? ' · ' + G.players[0].dartsThrown + ' darts' + (rec ? ', new best!' : '') : '') + '.';
    }
    var youWon = kind === 'duo' ? null : G.winner === (kind === 'online' ? mySlot : 0);
    if (youWon === null || youWon) sWin(); else sLose();
    if (kind === 'online') {
      showPanel('Leg over', title, text, 'Rematch', requestRematch, 'Leave match', openMenu, 'over');
    } else {
      showPanel('Leg over', title, text, 'Rematch', function () {
        hidePanel();
        store('played', (store('played') || 0) + 1);
        newMatch(kind === 'solo' ? 0 : 1 - G.first);   /* first throw swaps */
        announceTurn();
      }, 'Main menu', openMenu, 'over');
    }
    announce(title + ' ' + text);
  }

  /* ---------- online: host arbitrates, turn-based ---------- */
  function sendToHost(msg) {
    if (!room.sendDirect(msg, { reliable: true })) room.send(msg.k, msg);
  }
  function snapshot(lastTurn) {
    return {
      seq: ++stateSeq, matchId: G.matchId, turnNo: G.turnNo, first: G.first,
      rem: [G.players[0].rem, G.players[1].rem],
      hist: [G.players[0].hist.slice(), G.players[1].hist.slice()],
      dartsThrown: [G.players[0].dartsThrown, G.players[1].dartsThrown],
      cur: G.cur, over: G.over, winner: G.winner,
      lastTurn: lastTurn || null
    };
  }
  function broadcast(lastTurn) { if (room) room.replaceState(snapshot(lastTurn)); }
  function advanceOnline(slot) {
    var key = G.matchId + '-' + G.turnNo;
    var lt = {
      slot: slot, key: key, darts: G.turnDarts.slice(),
      bust: G.bust, turnScore: G.turnScore, turnStart: G.turnStart
    };
    G.turnNo++;
    if (room.isHost) {
      if (G.winner >= 0) { G.over = true; broadcast(lt); finishMatch(); return; }
      G.cur = 1 - slot;
      broadcast(lt);
      G.darts = []; G.thrown = 0; G.turnScore = 0; G.turnDarts = []; G.bust = false;
      G.turnStart = G.players[G.cur].rem;
      G.phase = 'waitpeer';
      announce('Rival to throw.');
    } else {
      /* guest: host re-scores the turn and broadcasts the state */
      sendToHost({ k: 'turn', turnNo: G.turnNo - 1, darts: lt.darts });
      G.phase = 'waitpeer';
      announce('Turn thrown. Waiting for your rival.');
    }
  }
  function validDarts(list) {
    if (!list || !list.length || list.length > 3) return null;
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var d = list[i];
      if (!d || !isFinite(d.x) || !isFinite(d.y) || Math.abs(d.x) > 280 || Math.abs(d.y) > 280) return null;
      out.push({ x: d.x, y: d.y, tilt: clamp(isFinite(d.tilt) ? d.tilt : 0, -0.6, 0.6) });
    }
    return out;
  }
  function hostReceive(msg) {
    if (!room || !room.isHost || !G) return;
    if (msg.k === 'turn') {
      if (G.over || G.cur !== 1 || G.phase !== 'waitpeer' || msg.turnNo !== G.turnNo) return;
      var darts = validDarts(msg.darts);
      if (!darts) return;
      /* re-score from the authoritative score, truncating at bust/win */
      var remBefore = G.players[1].rem;
      G.cur = 1; G.turnStart = remBefore; G.turnScore = 0; G.bust = false;
      var accepted = [], res = '';
      for (var i = 0; i < darts.length; i++) {
        accepted.push(darts[i]);
        G.players[1].dartsThrown++;
        res = applyDart(scoreAt(darts[i].x, darts[i].y));
        if (res) break;
      }
      if (res === 'bust') G.bust = true;
      if (res === 'win') G.winner = 1;
      G.players[1].hist.push(G.bust ? 'X' : G.turnScore);
      var lt = {
        slot: 1, key: G.matchId + '-' + G.turnNo, darts: accepted,
        bust: G.bust, turnScore: G.turnScore, turnStart: remBefore
      };
      G.turnNo++;
      if (G.winner < 0) G.cur = 0;
      if (G.winner >= 0) G.over = true;
      broadcast(lt);
      /* watch the rival's turn, then aim / finish */
      var auth = {
        rem: G.players[1].rem, hist: G.players[1].hist.slice(),
        winner: G.winner, over: G.over, cur: G.cur
      };
      G.players[1].rem = remBefore;
      G.players[1].hist = auth.hist.slice(0, -1);
      G.cur = 1; G.darts = []; G.thrown = 0;
      startReplay(lt, function () {
        G.players[1].rem = auth.rem; G.players[1].hist = auth.hist;
        G.winner = auth.winner; G.over = auth.over; G.cur = auth.cur;
        G.darts = []; G.thrown = 0; G.turnScore = 0; G.turnDarts = []; G.bust = false;
        if (G.over) { finishMatch(); return; }
        G.turnStart = G.players[0].rem;
        G.phase = 'aim';
        announceTurn();
      });
    } else if (msg.k === 'again') { againPeer = true; checkRematch(); }
  }
  function guestReceive(msg) {
    if (!room || room.isHost || !G) return;
    if (msg.k === 'again') { againPeer = true; checkRematch(); }
  }
  // Firebase RTDB drops null/false/empty arrays and returns sparse arrays
  // as objects: hist [[180], []] arrives with no second entry at all.
  // Normalize every array/default before touching the snapshot.
  function asList(v) {
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') return Object.keys(v).sort(function (a, b) { return a - b; }).map(function (k) { return v[k]; });
    return [];
  }
  function asPair(v, fill) {
    var out = [fill, fill];
    if (Array.isArray(v)) { if (v[0] != null) out[0] = v[0]; if (v[1] != null) out[1] = v[1]; }
    else if (v && typeof v === 'object') { if (v[0] != null) out[0] = v[0]; if (v[1] != null) out[1] = v[1]; }
    return out;
  }
  function normalizeSnap(snap) {
    snap.rem = asPair(snap.rem, 501);
    var hist = snap.hist;
    snap.hist = [asList(hist && hist[0]), asList(hist && hist[1])];
    snap.dartsThrown = asPair(snap.dartsThrown, 0);
    snap.first = snap.first || 0; snap.cur = snap.cur || 0;
    snap.winner = snap.winner == null ? -1 : snap.winner;
    snap.over = !!snap.over;
    if (snap.lastTurn) {
      snap.lastTurn.darts = asList(snap.lastTurn.darts);
      snap.lastTurn.bust = !!snap.lastTurn.bust;
      snap.lastTurn.slot = snap.lastTurn.slot || 0;
    }
    return snap;
  }
  function applyAuth(snap) {
    G.matchId = snap.matchId; G.turnNo = snap.turnNo; G.first = snap.first;
    G.players[0].rem = snap.rem[0]; G.players[1].rem = snap.rem[1];
    G.players[0].hist = snap.hist[0].slice(); G.players[1].hist = snap.hist[1].slice();
    G.players[0].dartsThrown = snap.dartsThrown[0]; G.players[1].dartsThrown = snap.dartsThrown[1];
    G.cur = snap.cur; G.winner = snap.winner; G.over = snap.over;
    G.darts = []; G.thrown = 0; G.turnScore = 0; G.turnDarts = []; G.bust = false;
    G.turnStart = G.players[G.cur].rem;
    if (panelKind === 'again-wait') hidePanel();
    againMe = false; againPeer = false;
    if (G.over) { finishMatch(); return; }
    if (G.cur === mySlot) { G.phase = 'aim'; announceTurn(); }
    else { G.phase = 'waitpeer'; announce('Rival to throw.'); }
  }
  function applySnapshot(snap, force) {
    if (!snap || snap.seq <= appliedSeq) return;
    normalizeSnap(snap);
    if (room && room.isHost) { appliedSeq = snap.seq; return; }
    if (G && G.phase === 'replay' && !force) { pendingSnap = snap; return; }
    appliedSeq = snap.seq;
    if (snap.matchId !== G.matchId) {
      /* rematch: first throw has swapped */
      var first = snap.first;
      newMatch(first);
      G.matchId = snap.matchId;
      replayedKey = '';
      store('played', (store('played') || 0) + 1);
      hidePanel();
    }
    var lt = snap.lastTurn;
    if (lt && lt.slot === 0 && replayedKey !== lt.key) {
      replayedKey = lt.key;
      G.cur = 0; G.darts = []; G.thrown = 0; G.turnStart = lt.turnStart;
      startReplay(lt, function () { applyAuth(snap); });
      return;
    }
    applyAuth(snap);
  }
  /* replay of the rival's turn, dart by dart; tap to skip */
  function startReplay(lt, done) {
    G.phase = 'replay';
    G.replay = { lt: lt, i: 0, t: 0.35, done: done };
    say(slotName(lt.slot) + ' to throw', '#9fd3ff', 0.9);
  }
  function replayLanded(sc) {
    var rp = G.replay;
    if (!rp) return;
    var pl = G.players[rp.lt.slot];
    if (rp.i >= rp.lt.darts.length - 1 && rp.lt.bust) {
      pl.rem = rp.lt.turnStart;
      say('BUST', '#ff6a5c');
    } else {
      pl.rem = Math.max(0, pl.rem - sc.v);
    }
    announce(sc.name + '. ' + slotName(rp.lt.slot) + ' needs ' + pl.rem + '.');
    rp.t = 0.5;
  }
  function finishReplay() {
    var rp = G.replay;
    G.replay = null; G.flying = null;
    if (pendingSnap) {
      var snap = pendingSnap; pendingSnap = null;
      if (rp && rp.done) rp.done();
      applySnapshot(snap, true);
      return;
    }
    if (rp && rp.done) rp.done();
  }
  function skipReplay() {
    if (!G || G.phase !== 'replay' || !G.replay) return;
    finishReplay();
  }
  function requestRematch() {
    againMe = true;
    if (room) { if (!room.sendDirect({ k: 'again' }, { reliable: true })) room.send('again', { k: 'again' }); }
    showPanel('Leg over', 'Waiting for your rival', 'Waiting for your rival to accept the rematch…',
      'Waiting…', function () {}, 'Leave match', openMenu, 'again-wait');
    checkRematch();
  }
  function checkRematch() {
    if (!room || !room.isHost || !againMe || !againPeer) return;
    againMe = false; againPeer = false;
    hidePanel();
    store('played', (store('played') || 0) + 1);
    var first = 1 - G.first, mid = G.matchId + 1;
    newMatch(first);
    G.matchId = mid;
    replayedKey = ''; pendingSnap = null;
    G.phase = G.cur === mySlot ? 'aim' : 'waitpeer';
    broadcast(null);
    announceTurn();
  }
  function startOnline(r) {
    room = r; kind = 'online'; gameType = '501'; mySlot = r.isHost ? 0 : 1;
    playing = true; paused = false; againMe = false; againPeer = false;
    stateSeq = 0; appliedSeq = 0; waitingShown = false; replayedKey = ''; pendingSnap = null;
    lastPeerSeen = performance.now(); lastPeerBeat = 0; beatTimer = 0;
    store('mode', 0); store('played', (store('played') || 0) + 1);
    startEl.classList.add('hidden');
    syncChrome();
    hidePanel();
    newMatch(0);                 /* host throws first; rematch swaps */
    G.matchId = 1;
    if (r.isHost) { G.phase = 'aim'; broadcast(null); announceTurn(); }
    else G.phase = 'waitpeer';
    r.on('state', function (s) { lastPeerSeen = performance.now(); if (s) applySnapshot(s); });
    r.on('event', function (e) {
      if (e.mine) return;
      lastPeerSeen = performance.now();
      var msg = e.d || {}; msg.k = msg.k || e.type;
      if (r.isHost) hostReceive(msg); else guestReceive(msg);
    });
    r.on('direct-message', function (msg) {
      lastPeerSeen = performance.now();
      if (r.isHost) hostReceive(msg); else guestReceive(msg);
    });
    r.on('players-data', function (all) {
      Object.keys(all || {}).forEach(function (uid) {
        if (uid !== r.uid && all[uid] && all[uid].t && all[uid].t !== lastPeerBeat) {
          lastPeerBeat = all[uid].t; lastPeerSeen = performance.now();
        }
      });
    });
    r.on('player-left', function () { leftAlone('Your rival left the game.'); });
    r.on('closed', function (ev) { if (ev && ev.reason !== 'left') leftAlone('The game was closed.'); });
  }
  function leftAlone(text) {
    if (!playing || kind !== 'online') return;
    showPanel('Online', 'Match ended', text, 'Main menu', openMenu, 'Main menu', openMenu, 'left');
  }
  function leaveOnline() {
    if (room) { var r = room; room = null; try { r.leave(); } catch (e) {} }
  }


  /* ---------- chrome: mode panel, big chalk scoreboard, ping ---------- */
  function syncChrome() {
    hudModeEl.classList.toggle('hidden', !playing);
    scoreEl.classList.toggle('hidden', !playing);
    btnPause.classList.toggle('hidden', !playing);
    if (!playing || kind !== 'online') pingEl.classList.add('hidden');
  }
  var hudCache = '';
  function setText(id, t) { var e = document.getElementById(id); if (e.textContent !== t) e.textContent = t; }
  function updateHud() {
    if (!playing || !G) return;
    var modeName, modeSub, nameL, nameR, scoreL, scoreR, histL, histR, rule, check = '';
    if (gameType === 'clock') {
      var pl = G.players[0];
      modeName = 'Around the Clock'; modeSub = 'Hit 1 to 20 in order, then the bull';
      nameL = 'Target'; scoreL = pl.clock === 21 ? 'BULL' : pl.clock > 21 ? '✓' : String(pl.clock);
      nameR = 'Darts thrown'; scoreR = String(pl.dartsThrown);
      histL = pl.clock > 1 ? 'done to ' + Math.min(pl.clock - 1, 20) : 'start on 1';
      histR = ''; rule = 'CLOCK';
    } else if (G.nPlayers === 2) {
      modeName = kind === 'online' ? '501 · Online' : kind === 'duo' ? '501 · 2 players'
        : '501 vs Computer · ' + LEVELS[level].label;
      modeSub = 'Double out · 3 darts a turn · ' + slotName(G.cur) + ' to throw';
      nameL = '● ' + slotName(0); nameR = '■ ' + slotName(1);
      scoreL = String(G.players[0].rem); scoreR = String(G.players[1].rem);
      histL = G.players[0].hist.slice(-3).join(' · ');
      histR = G.players[1].hist.slice(-3).join(' · ');
      rule = '501\nDOUBLE OUT';
      var cur = G.players[G.cur];
      if (cur.rem <= 170 && isMyTurn() && !isCpuTurn() && G.phase === 'aim' && !G.over) {
        check = checkout(cur.rem, 3 - G.thrown);
      }
    } else {
      modeName = '301 Solo'; modeSub = 'Finish on exactly zero · 3 darts a turn';
      nameL = 'You'; scoreL = String(G.players[0].rem);
      nameR = 'Last turn';
      scoreR = G.players[0].hist.length ? String(G.players[0].hist[G.players[0].hist.length - 1]) : '–';
      histL = G.players[0].hist.slice(-3).join(' · '); histR = '';
      rule = '301\nSOLO';
    }
    var key = [modeName, modeSub, nameL, nameR, scoreL, scoreR, histL, histR, rule, check, G.cur, G.over].join('|');
    if (key === hudCache) return;
    hudCache = key;
    setText('hud-mode-name', modeName); setText('hud-mode-sub', modeSub);
    setText('sb-name-l', nameL); setText('sb-name-r', nameR);
    setText('sb-score-l', scoreL); setText('sb-score-r', scoreR);
    setText('sb-hist-l', histL); setText('sb-hist-r', histR);
    setText('sb-rule', rule); setText('sb-check', check);
    document.querySelector('.sb-side.left').classList.toggle('turn', G.nPlayers === 2 && G.cur === 0 && !G.over);
    document.querySelector('.sb-side.right').classList.toggle('turn', G.nPlayers === 2 && G.cur === 1 && !G.over);
  }
  /* mini ping bottom-left, online only, from the direct link when there is one */
  var pingTimer = 0;
  function pollPing() {
    if (!playing || kind !== 'online' || !room || !room.netStats) { pingEl.classList.add('hidden'); return; }
    room.netStats().then(function (st) {
      if (!playing || kind !== 'online') return;
      if (st && st.rtt != null) {
        pingMsEl.textContent = st.rtt + ' ms';
        pingEl.className = st.rtt <= 100 ? '' : st.rtt <= 200 ? 'warn' : 'bad';
      } else pingEl.classList.add('hidden');
    }).catch(function () { pingEl.classList.add('hidden'); });
  }

  /* ---------- drawing ---------- */
  var view = { w: 0, h: 0, dpr: 1 };
  var geo = {};
  function resize() {
    view.dpr = Math.min(window.devicePixelRatio || 1, 2);
    view.w = canvas.clientWidth; view.h = canvas.clientHeight;
    canvas.width = Math.round(view.w * view.dpr);
    canvas.height = Math.round(view.h * view.dpr);
    boardCache = null;
  }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', function () { setTimeout(resize, 120); });
  function layout() {
    var W = view.w, H = view.h;
    /* room for mode panel + scoreboard + topbar above, hint below */
    var top = W < 700 ? 158 : 122, bottom = 46;
    var availH = Math.max(120, H - top - bottom);
    var R = Math.min(W / 2 - 16, availH / 2 - 4) * R_D1 / (R_NUM + 14);
    geo = { W: W, H: H, land: W > H, cx: W / 2, cy: top + availH / 2, R: R, k: R / R_D1 };
  }
  function toScreen(mx, my) { return { x: geo.cx + mx * geo.k, y: geo.cy + my * geo.k }; }
  function toMM(x, y) { return [(x - geo.cx) / geo.k, (y - geo.cy) / geo.k]; }

  var corkDots = null;
  function wall() {
    var W = geo.W, H = geo.H, dark = isDark();
    ctx.fillStyle = dark ? '#6b4826' : '#96683a';
    ctx.fillRect(0, 0, W, H);
    if (!corkDots) {
      var r = rng(7); corkDots = [];
      for (var i = 0; i < 2600; i++) corkDots.push([r(), r(), r(), r()]);
    }
    for (var j = 0; j < corkDots.length; j++) {
      var d = corkDots[j];
      ctx.fillStyle = d[2] < 0.5 ? 'rgba(40,20,5,.18)' : 'rgba(255,220,170,.10)';
      var s = 1 + d[3] * 2.5;
      ctx.fillRect(d[0] * W, d[1] * H, s, s * (0.6 + d[2]));
    }
    /* vertical wood planks behind the cork */
    ctx.fillStyle = dark ? 'rgba(30,16,4,.35)' : 'rgba(70,40,12,.28)';
    for (var px = 0; px < W; px += 118) ctx.fillRect(px, 0, 2, H);
    ctx.fillStyle = 'rgba(255,226,180,.07)';
    for (var px2 = 2; px2 < W; px2 += 118) ctx.fillRect(px2, 0, 2, H);
    var g = ctx.createRadialGradient(geo.cx, geo.cy - geo.R * 0.4, geo.R * 0.3, geo.cx, geo.cy, Math.max(W, H) * 0.75);
    g.addColorStop(0, 'rgba(255,230,180,.22)');
    g.addColorStop(1, dark ? 'rgba(0,0,0,.55)' : 'rgba(60,30,5,.28)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    /* skirting board and pub floorboards along the bottom */
    var fy = H - 34;
    ctx.fillStyle = dark ? '#2c1a0c' : '#4a2d15'; ctx.fillRect(0, fy, W, 34);
    ctx.fillStyle = 'rgba(255,220,170,.14)'; ctx.fillRect(0, fy, W, 3);
    ctx.fillStyle = 'rgba(0,0,0,.35)';
    for (var fx = 30; fx < W; fx += 92) ctx.fillRect(fx, fy + 4, 2, 30);
  }
  function boardSprite(c, S) {
    var k = S / 2 / (R_NUM + 14), cx = S / 2, cy = S / 2;
    c.fillStyle = '#121212'; c.beginPath(); c.arc(cx, cy, (R_NUM + 12) * k, 0, 7); c.fill();
    var rimg = c.createRadialGradient(cx, cy, R_D1 * k, cx, cy, (R_NUM + 12) * k);
    rimg.addColorStop(0, '#1d1d1d'); rimg.addColorStop(0.85, '#2a2a2a'); rimg.addColorStop(1, '#050505');
    c.fillStyle = rimg; c.beginPath(); c.arc(cx, cy, (R_NUM + 12) * k, 0, 7); c.fill();
    function seg(r0, r1, i, col) {
      var a0 = (i * 18 - 9 - 90) * Math.PI / 180, a1 = a0 + Math.PI / 10;
      c.fillStyle = col; c.beginPath();
      c.arc(cx, cy, r1 * k, a0, a1); c.arc(cx, cy, r0 * k, a1, a0, true);
      c.closePath(); c.fill();
    }
    var i;
    for (i = 0; i < 20; i++) {
      var darkSeg = i % 2 === 0, base = darkSeg ? '#1c1a17' : '#e9dcb8', ring = darkSeg ? '#c8281f' : '#1f7a3c';
      seg(R_OBULL, R_D1, i, base); seg(R_T0, R_T1, i, ring); seg(R_D0, R_D1, i, ring);
    }
    /* pale dots on the green rings, so red/green is never colour alone */
    c.fillStyle = 'rgba(255,255,255,.55)';
    for (i = 1; i < 20; i += 2) {
      var a = i * 18 * Math.PI / 180;
      [103, 166].forEach(function (rr) {
        c.beginPath();
        c.arc(cx + Math.sin(a) * rr * k, cy - Math.cos(a) * rr * k, Math.max(1.1, 1.7 * k), 0, 7);
        c.fill();
      });
    }
    c.fillStyle = '#1f7a3c'; c.beginPath(); c.arc(cx, cy, R_OBULL * k, 0, 7); c.fill();
    c.fillStyle = '#c8281f'; c.beginPath(); c.arc(cx, cy, R_BULL * k, 0, 7); c.fill();
    /* sisal fibres */
    c.save(); c.beginPath(); c.arc(cx, cy, R_D1 * k, 0, 7); c.clip();
    var r = rng(3);
    for (i = 0; i < S * S / 14; i++) {
      var aa = r() * 7, dd = Math.sqrt(r()) * R_D1 * k;
      c.fillStyle = r() < 0.5 ? 'rgba(0,0,0,.16)' : 'rgba(255,255,255,.09)';
      c.fillRect(cx + Math.cos(aa) * dd, cy + Math.sin(aa) * dd, 1.2, 1.2);
    }
    var wear = c.createRadialGradient(cx, cy - 103 * k, 0, cx, cy - 103 * k, 35 * k);
    wear.addColorStop(0, 'rgba(255,250,230,.12)'); wear.addColorStop(1, 'rgba(255,250,230,0)');
    c.fillStyle = wear; c.fillRect(0, 0, S, S);
    c.restore();
    /* metal spider */
    c.strokeStyle = '#c9ccd2'; c.lineWidth = Math.max(1, 1.3 * k);
    c.shadowColor = 'rgba(0,0,0,.6)'; c.shadowBlur = 2 * k; c.shadowOffsetY = 1 * k;
    [R_BULL, R_OBULL, R_T0, R_T1, R_D0, R_D1].forEach(function (rr) {
      c.beginPath(); c.arc(cx, cy, rr * k, 0, 7); c.stroke();
    });
    for (i = 0; i < 20; i++) {
      var a2 = (i * 18 - 9 - 90) * Math.PI / 180;
      c.beginPath();
      c.moveTo(cx + Math.cos(a2) * R_OBULL * k, cy + Math.sin(a2) * R_OBULL * k);
      c.lineTo(cx + Math.cos(a2) * R_D1 * k, cy + Math.sin(a2) * R_D1 * k);
      c.stroke();
    }
    c.shadowColor = 'transparent'; c.shadowBlur = 0; c.shadowOffsetY = 0;
    /* number ring */
    c.strokeStyle = 'rgba(200,204,210,.5)'; c.lineWidth = 1.5 * k;
    c.beginPath(); c.arc(cx, cy, (R_NUM - 20) * k, 0, 7); c.stroke();
    c.font = '800 ' + Math.round(22 * k) + 'px Georgia, "Times New Roman", serif';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    for (i = 0; i < 20; i++) {
      var a3 = i * 18 * Math.PI / 180, rr2 = (R_NUM - 2) * k;
      var x = cx + Math.sin(a3) * rr2, y = cy - Math.cos(a3) * rr2;
      c.save(); c.translate(x, y);
      c.rotate(a3 > Math.PI / 2 && a3 < Math.PI * 1.5 ? a3 + Math.PI : a3);
      c.fillStyle = '#000'; c.fillText(String(ORDER[i]), 0.8 * k, 1.2 * k);
      c.fillStyle = '#e8e8ea'; c.fillText(String(ORDER[i]), 0, 0);
      c.restore();
    }
    var sh = c.createLinearGradient(0, 0, 0, S);
    sh.addColorStop(0, 'rgba(255,255,255,.08)'); sh.addColorStop(0.5, 'rgba(255,255,255,0)');
    c.fillStyle = sh; c.beginPath(); c.arc(cx, cy, (R_NUM + 12) * k, 0, 7); c.fill();
  }
  var boardCache = null;
  function drawBoard() {
    var S = Math.max(80, Math.round(geo.R / R_D1 * (R_NUM + 14) * 2));
    if (!boardCache || boardCache.S !== S) {
      var cv = document.createElement('canvas');
      cv.width = S * 2; cv.height = S * 2;
      var c = cv.getContext('2d');
      c.scale(2, 2);
      boardSprite(c, S);
      boardCache = { S: S, cv: cv };
    }
    ctx.save();
    ctx.globalAlpha = 0.45; ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.ellipse(geo.cx + geo.R * 0.07, geo.cy + geo.R * 0.11, S * 0.5, S * 0.5, 0, 0, 7);
    ctx.fill(); ctx.restore();
    ctx.drawImage(boardCache.cv, geo.cx - S / 2, geo.cy - S / 2, S, S);
  }
  function drawDart(x, y, scale, tilt, slot, wob) {
    var color = TEAM[slot].col;
    ctx.save(); ctx.translate(x, y);
    ctx.rotate(0.5 + tilt + (reduced ? 0 : Math.sin(G.time * 40) * (wob || 0) * 0.05));
    var L = 70 * scale;
    ctx.save(); ctx.translate(L * 0.12, L * 0.1); ctx.globalAlpha = 0.3; ctx.fillStyle = '#000';
    ctx.fillRect(0, -1.5 * scale, L * 0.8, 3 * scale); ctx.restore();
    ctx.fillStyle = '#d9dde3'; ctx.fillRect(-2 * scale, -0.8 * scale, L * 0.14, 1.6 * scale);
    var bg = ctx.createLinearGradient(0, -3 * scale, 0, 3 * scale);
    bg.addColorStop(0, '#f2f2f2'); bg.addColorStop(0.5, '#8a8f98'); bg.addColorStop(1, '#3a3d42');
    ctx.fillStyle = bg; ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(L * 0.12, -3 * scale, L * 0.36, 6 * scale, 2 * scale);
    else ctx.rect(L * 0.12, -3 * scale, L * 0.36, 6 * scale);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.lineWidth = 0.8 * scale;
    for (var i = 1; i < 8; i++) {
      ctx.beginPath();
      ctx.moveTo(L * (0.12 + i * 0.045), -3 * scale);
      ctx.lineTo(L * (0.12 + i * 0.045), 3 * scale);
      ctx.stroke();
    }
    ctx.fillStyle = '#222'; ctx.fillRect(L * 0.48, -1.5 * scale, L * 0.28, 3 * scale);
    /* flights: coral round ● for player 1, blue square ■ for player 2 */
    ctx.fillStyle = color; ctx.beginPath();
    if (slot === 0) {
      ctx.moveTo(L * 0.7, 0); ctx.quadraticCurveTo(L * 0.86, -13 * scale, L, -10 * scale);
      ctx.lineTo(L, 0); ctx.closePath();
    } else {
      ctx.moveTo(L * 0.7, 0); ctx.lineTo(L * 0.78, -11 * scale); ctx.lineTo(L, -11 * scale);
      ctx.lineTo(L, 0); ctx.closePath();
    }
    ctx.fill();
    ctx.fillStyle = shade(color, -0.3); ctx.beginPath();
    if (slot === 0) {
      ctx.moveTo(L * 0.7, 0); ctx.quadraticCurveTo(L * 0.86, 11 * scale, L, 8 * scale);
      ctx.lineTo(L, 0); ctx.closePath();
    } else {
      ctx.moveTo(L * 0.7, 0); ctx.lineTo(L * 0.78, 9 * scale); ctx.lineTo(L, 9 * scale);
      ctx.lineTo(L, 0); ctx.closePath();
    }
    ctx.fill();
    ctx.fillStyle = '#fff';
    if (slot === 0) { ctx.beginPath(); ctx.arc(L * 0.9, -5 * scale, 2.2 * scale, 0, 7); ctx.fill(); }
    else ctx.fillRect(L * 0.87, -8 * scale, 4.4 * scale, 4.4 * scale);
    ctx.restore();
  }
  function text(t, x, y, size, col, align, weight) {
    ctx.font = (weight || 700) + ' ' + size + 'px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    ctx.textAlign = align || 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = col; ctx.fillText(t, x, y);
  }
  function draw() {
    if (!G) return;
    layout();
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    wall(); drawBoard();
    var i, d, s;
    for (i = 0; i < G.darts.length; i++) {
      d = G.darts[i]; s = toScreen(d.x, d.y);
      drawDart(s.x, s.y, geo.R / 115, d.tilt, d.p, d.wob);
    }
    if (G.flying) {
      var f = G.flying, t = f.t, e = 1 - Math.pow(1 - t, 3);
      s = toScreen(f.tx, f.ty);
      var fx = lerp(geo.cx + f.sx * 2, s.x, e);
      var fy = lerp(geo.H + 60, s.y, e) - Math.sin(t * Math.PI) * 30;
      drawDart(fx, fy, geo.R / 115 * (1 + (1 - e) * 2.5), f.tilt - (1 - e) * 0.6, f.slot, 0);
    }
    var human = playing && isMyTurn() && !isCpuTurn() && G.phase === 'aim' && !G.over && !panelOpen;
    if (human) {
      var sw = swayMM();
      var p = toScreen(G.aim.x + sw[0], G.aim.y + sw[1]);
      var rr = 9 + G.wob * 4;
      ctx.strokeStyle = 'rgba(0,0,0,.5)'; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(p.x, p.y, rr, 0, 7); ctx.stroke();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(p.x, p.y, rr, 0, 7);
      ctx.moveTo(p.x - rr - 5, p.y); ctx.lineTo(p.x - rr + 4, p.y);
      ctx.moveTo(p.x + rr - 4, p.y); ctx.lineTo(p.x + rr + 5, p.y);
      ctx.moveTo(p.x, p.y - rr - 5); ctx.lineTo(p.x, p.y - rr + 4);
      ctx.moveTo(p.x, p.y + rr - 4); ctx.lineTo(p.x, p.y + rr + 5);
      ctx.stroke();
      var sc = scoreAt(G.aim.x, G.aim.y);
      text(sc.name, p.x, p.y + rr + 16, 13, '#ffffff', 'center', 800);
    }
    /* darts left this turn */
    var left = 3 - G.thrown - (G.flying && !G.flying.replay ? 1 : 0);
    if (G.phase === 'replay' && G.replay) left = G.replay.lt.darts.length - G.replay.i - (G.flying ? 1 : 0);
    for (i = 0; i < Math.max(0, left); i++) {
      drawDart(geo.W - 72 - i * 36, geo.H - 98, 1.1, 1.07, G.cur, 0);
    }
    updateHud();
    for (i = 0; i < G.fx.length; i++) {
      var fx2 = G.fx[i];
      ctx.globalAlpha = clamp(1 - fx2.age / 1.1, 0, 1);
      text(fx2.t, fx2.x, fx2.y - fx2.age * 34, fx2.size, fx2.col, 'center', 850);
      ctx.globalAlpha = 1;
    }
    if (G.bannerT > 0 && G.banner) {
      ctx.globalAlpha = Math.min(1, G.bannerT * 3);
      var fs = Math.min(64, geo.W / (G.banner.length * 0.6 + 2));
      text(G.banner, geo.cx + 3, geo.cy + 4, fs, 'rgba(0,0,0,.6)', 'center', 900);
      text(G.banner, geo.cx, geo.cy, fs, G.bannerCol, 'center', 900);
      ctx.globalAlpha = 1;
    }
    if (playing && G.phase === 'waitpeer' && !G.over) {
      text('Rival to throw…', geo.cx, geo.H - 16, 13, 'rgba(255,255,255,.9)', 'center', 700);
    } else if (human && G.thrown === 0 && G.players[G.cur].hist.length === 0 && !G.holding && gameType !== 'clock') {
      text(geo.W < 430 ? 'Drag to aim · release to throw'
        : 'Drag to aim · hold still to steady your hand · release to throw',
        geo.cx, geo.H - 16, 12, 'rgba(255,255,255,.85)', 'center', 700);
    }
  }

  /* ---------- screens ---------- */
  var primaryFn = null, secondaryFn = null;
  function showPanel(eyebrow, title, txt, primary, pf, secondary, sf, kindP) {
    document.getElementById('ov-title').textContent = eyebrow;
    document.getElementById('ov-name').textContent = title;
    document.getElementById('ov-text').textContent = txt;
    var p = document.getElementById('ov-primary'), s2 = document.getElementById('ov-secondary');
    p.textContent = primary; s2.textContent = secondary;
    primaryFn = pf; secondaryFn = sf; panelKind = kindP || '';
    /* pp-sec-dup: niente secondo pulsante uguale al primo */
    document.getElementById('ov-secondary').style.display = (!secondary || secondary === primary) ? 'none' : '';
    overlayEl.classList.remove('hidden'); panelOpen = true;
    p.focus();
  }
  function hidePanel() {
    overlayEl.classList.add('hidden'); panelOpen = false; panelKind = ''; paused = false;
  }
  document.getElementById('ov-primary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (primaryFn) primaryFn(); });
  document.getElementById('ov-secondary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (secondaryFn) secondaryFn(); });

  function startLocal(k, type) {
    leaveOnline();
    kind = k; gameType = type;
    playing = true; paused = false;
    store('mode', type === '501' ? 0 : type === '301' ? 1 : 2);
    store('level', level);
    store('played', (store('played') || 0) + 1);
    startEl.classList.add('hidden');
    syncChrome();
    hidePanel();
    newMatch(0);
    announceTurn();
  }
  function openMenu() {
    leaveOnline();
    playing = false; paused = false;
    hidePanel();
    syncChrome();
    startEl.classList.remove('hidden');
    updateRecord();
  }
  function updateRecord() {
    var parts = [];
    var wins = store('wins') || 0, played = store('played') || 0;
    var best = store('best501'), clock = store('clock');
    if (played) parts.push(played + ' games played');
    if (wins) parts.push(wins + ' wins vs Computer' + (best !== null ? ' · best 501 in ' + best + ' darts' : ''));
    if (clock !== null) parts.push('Around the Clock best ' + clock + ' darts');
    recordEl.textContent = parts.join('  ·  ');
  }
  function pauseGame() {
    if (!playing || panelOpen || (G && G.over)) return;
    if (kind === 'online') {
      showPanel('Paused', 'Darts', 'Online matches keep going — your rival will not wait for you.',
        'Resume', hidePanel, 'Leave game', openMenu, 'pause');
    } else {
      paused = true;
      var info = gameType === 'clock'
        ? 'Target ' + (G.players[0].clock === 21 ? 'bull' : G.players[0].clock) + ' · ' + G.players[0].dartsThrown + ' darts thrown.'
        : slotName(0) + ' needs ' + G.players[0].rem +
          (G.nPlayers === 2 ? ' · ' + slotName(1) + ' needs ' + G.players[1].rem + ' · ' + slotName(G.cur) + ' to throw.' : '.');
      showPanel('Paused', 'Darts', info, 'Resume', hidePanel, 'Main menu', openMenu, 'pause');
    }
  }

  /* ---------- input ---------- */
  var dragId = null, touchOff = 0;
  function canAim() {
    return playing && G && isMyTurn() && !isCpuTurn() && G.phase === 'aim' && !G.over && !panelOpen && !paused;
  }
  function setAim(clientX, clientY) {
    var r = canvas.getBoundingClientRect();
    var mm = toMM(clientX - r.left, clientY - r.top - touchOff);
    G.aim.x = clamp(mm[0], -R_NUM, R_NUM);
    G.aim.y = clamp(mm[1], -R_NUM, R_NUM);
  }
  canvas.addEventListener('pointerdown', function (e) {
    if (!playing || !G || panelOpen || paused) return;
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
    if (G.phase === 'replay') { skipReplay(); return; }
    if (!canAim() || dragId !== null) return;
    dragId = e.pointerId;
    touchOff = e.pointerType === 'touch' ? 70 : 0;
    G.holding = true; G.holdT = 0;
    setAim(e.clientX, e.clientY);
  });
  canvas.addEventListener('pointermove', function (e) {
    if (!G || !playing) return;
    if (dragId === e.pointerId && G.holding) {
      setAim(e.clientX, e.clientY);
      G.holdT = Math.min(G.holdT, 0.3);   /* moving unsettles the hand */
    } else if (canAim() && e.pointerType === 'mouse') {
      touchOff = 0;
      setAim(e.clientX, e.clientY);
    }
  });
  function pointerEnd(e, cancelled) {
    if (dragId !== e.pointerId) return;
    dragId = null;
    if (!G) return;
    var wasHolding = G.holding;
    G.holding = false;
    if (cancelled || !wasHolding || !canAim()) return;
    var sw = swayMM();
    throwDart(G.aim.x + sw[0], G.aim.y + sw[1]);
    G.holdT = 0;
  }
  canvas.addEventListener('pointerup', function (e) { pointerEnd(e, false); });
  canvas.addEventListener('pointercancel', function (e) { pointerEnd(e, true); });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && fsElement()) return; /* Esc exits fullscreen, no pause */
    if (e.key === 'Escape' || e.key.toLowerCase() === 'p') {
      if (panelOpen && panelKind === 'pause') { hidePanel(); e.preventDefault(); return; }
      if (playing && !panelOpen) { pauseGame(); e.preventDefault(); }
      return;
    }
    if (!canAim() || e.repeat) return;
    var st = 6, used = true;
    if (e.key === 'ArrowLeft') G.aim.x -= st;
    else if (e.key === 'ArrowRight') G.aim.x += st;
    else if (e.key === 'ArrowUp') G.aim.y -= st;
    else if (e.key === 'ArrowDown') G.aim.y += st;
    else if (e.key === ' ' || e.key === 'Enter') {
      var sw = swayMM();
      throwDart(G.aim.x + sw[0] * 0.6, G.aim.y + sw[1] * 0.6);
    } else used = false;
    G.aim.x = clamp(G.aim.x, -R_NUM, R_NUM);
    G.aim.y = clamp(G.aim.y, -R_NUM, R_NUM);
    if (used) e.preventDefault();
  });

  function segGroup(selector, attr, current, apply) {
    document.querySelectorAll(selector).forEach(function (b) {
      var val = +b.dataset[attr];
      b.setAttribute('aria-pressed', String(val === current));
      b.classList.toggle('on', val === current);
      b.addEventListener('click', function () {
        apply(val); sClick();
        document.querySelectorAll(selector).forEach(function (x) {
          var xv = +x.dataset[attr];
          x.classList.toggle('on', xv === val);
          x.setAttribute('aria-pressed', String(xv === val));
        });
        b.blur();
      });
    });
  }
  segGroup('.seg-btn.lvl', 'level', level, function (v) { level = v; store('level', v); });
  segGroup('.seg-btn.prac', 'practice', practice, function (v) { practice = v; });
  document.getElementById('btn-cpu').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('cpu', '501'); });
  document.getElementById('btn-duo').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('duo', '501'); });
  document.getElementById('btn-solo').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick(); startLocal('solo', practice === 1 ? 'clock' : '301');
  });
  document.getElementById('btn-online').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    if (!window.PewPlayLobby) return;
    window.PewPlayLobby.open({ game: GAME_ID, max: 2, title: 'Play online', gameTitle: 'Darts', onReady: startOnline, onCancel: openMenu });
  });
  document.getElementById('btn-pause').addEventListener('click', function (e) { e.currentTarget.blur(); pauseGame(); });
  var soundBtn = document.getElementById('btn-sound');
  function syncSound() {
    soundBtn.setAttribute('aria-pressed', String(!muted));
    soundBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  }
  soundBtn.addEventListener('click', function (e) {
    e.currentTarget.blur(); muted = !muted; store('muted', muted); syncSound();
    if (!muted) sClick();
  });
  syncSound(); updateRecord();


  /* fullscreen: red button in-game, also in the menu. Safari iPhone has no
     element fullscreen: button hidden; a refused request hides it too. */
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', function () { syncFs(); setTimeout(resize, 60); });
  document.addEventListener('webkitfullscreenchange', function () { syncFs(); setTimeout(resize, 60); });
  btnFs.addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
  });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      hiddenSince = performance.now();
      if (playing && kind !== 'online' && !panelOpen && !(G && G.over)) pauseGame();
    } else hiddenSince = 0;
  });
  window.addEventListener('pagehide', leaveOnline);

  /* ---------- update loop ---------- */
  function update(dt) {
    if (!G) return;
    G.time += dt;
    G.bannerT -= dt;
    G.fx = G.fx.filter(function (f) { f.age += dt; return f.age < 1.1; });
    G.darts.forEach(function (d) { d.wob = Math.max(0, d.wob - dt * 3); });
    if (G.flying) {
      G.flying.t += dt / 0.22;
      if (G.flying.t >= 1) { var f = G.flying; G.flying = null; landDart(f); }
      return;
    }
    if (G.phase === 'replay' && G.replay) {
      G.replay.t -= dt;
      if (G.replay.t <= 0) {
        if (G.replay.i < G.replay.lt.darts.length) {
          var d = G.replay.lt.darts[G.replay.i++];
          G.phase = 'replay';
          G.flying = { tx: d.x, ty: d.y, t: 0, sx: rand(-60, 60), tilt: d.tilt, slot: G.replay.lt.slot, replay: true };
          sThrow();
        } else finishReplay();
      }
      return;
    }
    if (G.over) return;
    if (G.phase === 'wait') {
      G.waitT -= dt;
      if (G.waitT <= 0) advanceTurn();
      return;
    }
    if (G.phase === 'aim' && isCpuTurn()) {
      G.cpuT -= dt;
      if (G.cpuT <= 0) cpuThrow();
      return;
    }
    if (G.phase === 'aim' && isMyTurn()) {
      if (G.holding) G.holdT += dt;
      var h = G.holdT;
      var steady = G.holding ? (h < 0.7 ? 1 - h / 0.7 * 0.75 : 0.25 + (h - 0.7) * 0.5) : 1;
      G.wob = lerp(G.wob, Math.min(1.6, steady), Math.min(1, dt * 6));
    }
  }
  var last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (playing && (!paused || kind === 'online') && (!panelOpen || kind === 'online')) update(dt);
    if (kind === 'online' && room && playing) {
      pingTimer -= dt;
      if (pingTimer <= 0) { pingTimer = 2; pollPing(); }
      beatTimer -= dt;
      if (beatTimer <= 0) { beatTimer = 2; try { room.setMine({ t: Date.now() }); } catch (e) {} }
      var silent = (now - lastPeerSeen) / 1000;
      if (silent > 30 && G && !G.over) { leftAlone('Your rival lost the connection or closed the game.'); lastPeerSeen = now; }
      else if (silent > 9 && !panelOpen && G && !G.over && !waitingShown) {
        waitingShown = true;
        showPanel('Online', 'Waiting…', 'Waiting for your rival…', 'Keep waiting', hidePanel, 'Leave game', openMenu, 'waiting');
      }
      if (silent <= 9) waitingShown = false;
      if (hiddenSince && now - hiddenSince > 15000) openMenu();
    }
    draw();
  }

  /* Screenshot/test hook: arrange(n) puts a live scene on screen
     (0 cpu checkout aim, 1 duo darts in the board, 2 clock). */
  function arrange(n) {
    playing = true; paused = false;
    startEl.classList.add('hidden');
    syncChrome();
    hidePanel();
    if (n === 2) {
      kind = 'solo'; gameType = 'clock';
      newMatch(0);
      G.players[0].clock = 12; G.players[0].dartsThrown = 19;
      var t11 = targetMM(11, 1), t12 = targetMM(12, 1);
      G.darts = [{ x: t11[0], y: t11[1], tilt: 0, p: 0, wob: 0, sc: scoreAt(t11[0], t11[1]) }];
      G.thrown = 1;
      G.aim = { x: t12[0], y: t12[1] };
    } else if (n === 1) {
      kind = 'duo'; gameType = '501';
      newMatch(0);
      G.players[0].rem = 141; G.players[0].hist = [100, 85, 140, 35];
      G.players[1].rem = 205; G.players[1].hist = [60, 81, 100, 55];
      G.turnStart = 141;
      var t20 = targetMM(20, 3);
      G.darts = [
        { x: t20[0] + 2, y: t20[1] + 1, tilt: 0.1, p: 0, wob: 0, sc: scoreAt(t20[0] + 2, t20[1] + 1) },
        { x: t20[0] - 5, y: t20[1] + 2, tilt: -0.15, p: 0, wob: 0, sc: scoreAt(t20[0] - 5, t20[1] + 2) }
      ];
      G.thrown = 2; G.turnScore = 120; G.players[0].rem = 21;
      var t19 = targetMM(19, 3);
      G.aim = { x: t19[0], y: t19[1] };
    } else {
      kind = 'cpu'; gameType = '501';
      newMatch(0);
      G.players[0].rem = 40; G.players[0].hist = [100, 85, 140, 60, 76];
      G.players[1].rem = 32; G.players[1].hist = [60, 140, 100, 85, 84];
      G.turnStart = 40;
      G.aim = { x: targetMM(20, 2)[0], y: targetMM(20, 2)[1] };
    }
    draw();
  }
  window.__darts = {
    arrange: arrange,
    state: function () {
      return G ? {
        kind: kind, gameType: gameType, phase: G.phase, cur: G.cur, first: G.first,
        rem: [G.players[0].rem, G.players[1].rem],
        hist: [G.players[0].hist.slice(), G.players[1].hist.slice()],
        clock: G.players[0].clock,
        dartsThrown: [G.players[0].dartsThrown, G.players[1].dartsThrown],
        thrown: G.thrown, turnScore: G.turnScore, bust: G.bust,
        over: G.over, winner: G.winner, turnNo: G.turnNo, matchId: G.matchId,
        darts: G.darts.map(function (d) { return { x: d.x, y: d.y, p: d.p, name: d.sc.name }; }),
        aim: { x: G.aim.x, y: G.aim.y }, wob: G.wob, panel: panelKind, mySlot: mySlot
      } : null;
    },
    throwAt: function (x, y) { return throwDart(x, y, 0); },
    cpuThrowNow: function () {
      if (!G || G.phase !== 'aim' || !isCpuTurn()) return false;
      cpuThrow(); return true;
    },
    fastForward: function () {
      var guard = 0;
      while (G && guard++ < 2000 &&
             (G.phase === 'fly' || G.phase === 'wait' || G.phase === 'replay' || G.flying)) {
        update(0.05);
      }
      return guard;
    },
    scoreAt: scoreAt,
    checkout: checkout,
    cpuTarget: cpuTarget,
    cpuPoint: cpuPoint,
    targetMM: targetMM,
    setLevel: function (v) { level = v; },
    debugSet: function (o) {
      if (!G) return;
      if (o.rem) { G.players[0].rem = o.rem[0]; if (o.rem[1] !== undefined) G.players[1].rem = o.rem[1]; }
      if (o.cur !== undefined) G.cur = o.cur;
      if (o.clock !== undefined) G.players[0].clock = o.clock;
      if (o.thrown !== undefined) G.thrown = o.thrown;
      G.turnStart = G.players[G.cur].rem;
      G.turnScore = 0; G.turnDarts = []; G.bust = false; G.darts = [];
      G.phase = 'aim'; G.cpuT = 99;
    }
  };

  resize();
  kind = 'cpu'; gameType = '501';
  newMatch(0);
  playing = false;
  G.players[0].rem = 141; G.players[1].rem = 205;
  G.players[0].hist = [100, 85, 140]; G.players[1].hist = [60, 81, 100];
  var bt = targetMM(20, 3);
  G.darts = [
    { x: bt[0] + 2, y: bt[1] + 1, tilt: 0.1, p: 0, wob: 0, sc: scoreAt(bt[0] + 2, bt[1] + 1) },
    { x: 3, y: 4, tilt: -0.1, p: 1, wob: 0, sc: scoreAt(3, 4) }
  ];
  requestAnimationFrame(frame);
})();
