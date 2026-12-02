/* Top stats: one set of formulas for the Playbook's Home panel and page AND the Discord posts.
   The site embeds this exact file (round 128 is built from it), so both always show the same numbers.
   Input: prac games (prac.json pracMatches), the alias map, the ladder (pracAll) and today's date (YYYY-MM-DD).
   Prac row: [pilot, team, K, D, A, forcedRepels, dealt_k, taken_k, eff, lethal_k, gun%, bomb%, wastedRepels,
              "m:ss", ratingAfter, ratingChange, soloKills, wastedRockets] */
function TS_compute(games, opt) {
  opt = opt || {};
  const AL = {}; Object.entries(opt.aliases || {}).forEach(([k, v]) => AL[k.toLowerCase()] = v);
  const nameOf = n => AL[String(n).toLowerCase()] || n, keyOf = n => String(nameOf(n)).toLowerCase();
  const mins = r => { const [a, b] = String(r[13] || "0:0").split(":").map(Number); return (a || 0) + (b || 0) / 60; };
  const day = d => Date.parse(d + "T12:00:00Z"), today = opt.today || new Date().toISOString().slice(0, 10);
  const ago = d => Math.round((day(today) - day(d)) / 864e5);
  const WIN = opt.days || 30, MIN_G = opt.minGames || 10, UD_MIN = opt.udMin || 10;
  const TIERS = [["Iron", 0], ["Bronze", 100], ["Silver", 150], ["Gold", 200], ["Platinum", 250], ["Diamond", 300], ["Master", 350], ["Grandmaster", 400], ["Challenger", 450]];
  const DIV = ["IV", "III", "II", "I"];
  const tier = r => { if (r == null) return null; let i = 0; TIERS.forEach((t, k) => { if (r >= t[1]) i = k; });
    if (i === TIERS.length - 1) return TIERS[i][0]; return TIERS[i][0] + " " + DIV[Math.min(3, Math.floor((r - TIERS[i][1]) / 12.5))]; };
  const G = games.slice().sort((a, b) => a.id - b.id), names = {}, idx = {};
  G.forEach(m => (m.P || []).forEach(r => { if (mins(r) < 5) return; const k = keyOf(r[0]); names[k] = nameOf(r[0]); (idx[k] = idx[k] || []).push({ m, r, won: m.win === r[1] }); }));

  // per-pilot totals over the window (last WIN days)
  const agg = L => { const o = { g: 0, w: 0, k: 0, d: 0, a: 0, min: 0, fr: 0, dd: 0, gun: 0, gunN: 0, bomb: 0, bombN: 0, leth: 0 };
    L.forEach(({ r, won }) => { o.g++; o.w += won ? 1 : 0; o.k += r[2]; o.d += r[3]; o.a += r[4]; o.min += mins(r); o.fr += r[5] || 0; o.dd += r[6] || 0; o.leth += r[9] || 0;
      if (r[10] != null) { o.gun += r[10]; o.gunN++; } if (r[11] != null) { o.bomb += r[11]; o.bombN++; } });
    return { ...o, k10: o.k / o.min * 10, d10: o.d / o.min * 10, a10: o.a / o.min * 10, fr10: o.fr / o.min * 10, dd10: o.dd / o.min * 10,
      gun: o.gunN ? o.gun / o.gunN : null, bomb: o.bombN ? o.bomb / o.bombN : null, wp: o.w / o.g * 100, kad: (o.k + o.a) / Math.max(1, o.d) }; };
  const recent = Object.entries(idx).map(([k, L]) => ({ k, n: names[k], ...agg(L.filter(x => ago(x.m.date) < WIN)) })).filter(o => o.g >= MIN_G);

  // underdog: team rating before the game = rating after − change, averaged over the team; gap = own team − other team
  const pre = m => { const t = { A: [], B: [] }; for (const r of m.P || []) { if (r[14] == null || r[15] == null) return null; t[r[1]].push(r[14] - r[15]); }
    if (!t.A.length || !t.B.length) return null; const av = a => a.reduce((s, x) => s + x, 0) / a.length; return { A: av(t.A), B: av(t.B) }; };
  const preC = new Map(); const gap = (m, side) => { if (!preC.has(m.id)) preC.set(m.id, pre(m)); const p = preC.get(m.id); return p ? p[side] - p[side === "A" ? "B" : "A"] : null; };
  const wilson = (w, n) => { if (!n) return 0; const z = 1.96, p = w / n; return (p + z * z / (2 * n) - z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / (1 + z * z / n); };
  // expected win chance from the pre-game rating gap (logistic, scale fitted on 1600+ logged pracs: 230 rating points)
  const expP = g => 1 / (1 + Math.pow(10, -g / 230));
  const tdmg = (m, side) => (m.P || []).filter(r => r[1] === side).reduce((a, r) => a + (r[6] || 0), 0);
  const udGames = (L, th) => L.map(x => ({ ...x, gap: gap(x.m, x.r[1]) })).filter(x => x.gap != null && x.gap <= -th);
  const udStat = (U) => { const w = U.filter(x => x.won).length, ex = U.reduce((a, x) => a + expP(x.gap), 0);
    const sh = U.map(x => { const t = tdmg(x.m, x.r[1]); return t ? (x.r[6] || 0) / t : null; }).filter(v => v != null);
    return { w, g: U.length, wp: U.length ? w / U.length * 100 : 0, lb: wilson(w, U.length) * 100, ex, wae: w - ex, share: sh.length ? sh.reduce((a, b) => a + b, 0) / sh.length * 100 : null }; };
  const underdog = th => Object.entries(idx).map(([k, L]) => ({ k, n: names[k], ...udStat(udGames(L, th)) }))
    .filter(o => o.g >= UD_MIN).sort((a, b) => b.lb - a.lb || b.g - a.g);
  // one pilot's underdog record: per threshold, the last 30 days against the time before, and the latest games
  const player = n => { const k = keyOf(n), L = idx[k] || [];
    const by = [10, 20, 30].map(th => ({ th, all: udStat(udGames(L, th)), now: udStat(udGames(L.filter(x => ago(x.m.date) < 30), th)), before: udStat(udGames(L.filter(x => ago(x.m.date) >= 30), th)) }));
    const month = today.slice(0, 7), mon = udGames(L.filter(x => String(x.m.date).slice(0, 7) === month), 20);
    return { k, n: names[k] || n, games: L.length, by, month: udStat(mon), recent: udGames(L, 10).slice(-8).reverse().map(x => ({ id: x.m.id, date: x.m.date, gap: Math.round(x.gap), won: x.won, exp: expP(x.gap), k: x.r[2], d: x.r[3], a: x.r[4], dmg: x.r[6] })) }; };

  // most improved: last 14 days vs the 14 before, average change over eight skills in units of the field's spread
  const SK = [["fin", 0], ["ast", 0], ["surv", 1], ["dmg", 0], ["leth", 0], ["press", 0], ["gun", 0], ["bomb", 0]];
  const skill = (R, s) => { const mn = R.reduce((a, r) => a + mins(r), 0); if (mn < 5) return null; const S = i => R.reduce((a, r) => a + (+r[i] || 0), 0), per = v => v / mn * 10;
    const avg = i => { const v = R.map(r => r[i]).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    switch (s) { case "fin": return per(S(2)); case "ast": return per(S(4)); case "surv": return per(S(3)); case "dmg": return per(S(6)); case "press": return per(S(5));
      case "leth": { const d = S(6); return d ? S(9) / d * 100 : null; } case "gun": return avg(10); case "bomb": return avg(11); } return null; };
  const IP = []; Object.entries(idx).forEach(([k, L]) => { const A = L.filter(x => ago(x.m.date) < 14), B = L.filter(x => { const d = ago(x.m.date); return d >= 14 && d < 28; });
    if (A.length < 5 || B.length < 5) return; IP.push({ k, n: names[k], gA: A.length, gB: B.length, a: SK.map(s => skill(A.map(x => x.r), s[0])), b: SK.map(s => skill(B.map(x => x.r), s[0])),
      rc: Math.round(A.reduce((s, x) => s + (x.r[15] || 0), 0)) }); });
  const sd = SK.map((s, i) => { const v = IP.map(p => p.b[i]).filter(x => x != null), m = v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
    return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, v.length - 1)) || 1; });
  IP.forEach(p => { const z = SK.map((s, i) => p.a[i] == null || p.b[i] == null ? null : (p.a[i] - p.b[i]) / sd[i] * (s[1] ? -1 : 1)).filter(x => x != null);
    p.prog = z.length ? z.reduce((a, b) => a + b, 0) / z.length : 0; });
  IP.sort((a, b) => b.prog - a.prog);


  // a pilot's timeline: weekly values per skill, a month ago against now, and milestones (ranks reached, 100th prac…)
  const TL = [["rating", "Prac rating", 0, null], ["dmg", "Damage / 10 min", 0, "k"], ["fin", "Kills / 10 min", 0, ""], ["ast", "Assists / 10 min", 0, ""], ["surv", "Deaths / 10 min", 1, ""],
    ["press", "Forced repels / 10 min", 0, ""], ["leth", "Lethal share", 0, "%"], ["gun", "Gun accuracy", 0, "%"], ["bomb", "Bomb accuracy", 0, "%"], ["win", "Win rate", 0, "%"]];
  const tlVal = (L, id) => { if (!L.length) return null; if (id === "win") return L.filter(x => x.won).length / L.length * 100;
    if (id === "rating") { const r = L.filter(x => x.r[14] != null); return r.length ? r[r.length - 1].r[14] : null; } return skill(L.map(x => x.r), id); };
  const monday = d => { const t = new Date(d + "T12:00:00Z"), w = (t.getUTCDay() + 6) % 7; t.setUTCDate(t.getUTCDate() - w); return t.toISOString().slice(0, 10); };
  const fieldSd = {}; TL.forEach(([id]) => { const v = Object.values(idx).map(L => { const R = L.filter(x => ago(x.m.date) < 60); return R.length >= 5 ? tlVal(R, id) : null; }).filter(x => x != null);
    const m = v.reduce((a, b) => a + b, 0) / Math.max(1, v.length); fieldSd[id] = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, v.length - 1)) || 1; });
  const timeline = n => { const k = keyOf(n), L = idx[k] || []; if (!L.length) return null;
    const W = {}; L.forEach(x => (W[monday(x.m.date)] = W[monday(x.m.date)] || []).push(x));
    const weeks = Object.keys(W).sort().map(w => ({ w, g: W[w].length, v: Object.fromEntries(TL.map(([id]) => [id, W[w].length >= 2 ? tlVal(W[w], id) : null])) }));
    const now = L.filter(x => ago(x.m.date) < 30), then = L.filter(x => { const d = ago(x.m.date); return d >= 30 && d < 60; });
    const cmp = TL.map(([id, label, low, unit]) => { const a = now.length >= 5 ? tlVal(now, id) : null, b = then.length >= 5 ? tlVal(then, id) : null;
      const z = a == null || b == null ? null : (a - b) / fieldSd[id] * (low ? -1 : 1); return { id, label, unit, low, now: a, then: b, z, trend: z == null ? null : z > 0.25 ? "up" : z < -0.25 ? "down" : "flat" }; });
    const ms = []; let best = -1, peak = null; const seen = new Set();
    L.forEach((x, i) => { const r = x.r[14]; if (i + 1 === 1 || (i + 1) % 100 === 0) ms.push({ date: x.m.date, e: "🎮", t: i ? `${i + 1}th logged prac` : "First logged prac" });
      if (r != null) { const ti = TIERS.reduce((a, t, j) => r >= t[1] ? j : a, 0); if (ti > best) { if (best >= 0) ms.push({ date: x.m.date, e: "⬆️", t: `Reached ${TIERS[ti][0]} (${r})` }); best = ti; }
        if (peak == null || r > peak.r) peak = { r, date: x.m.date }; }
      const g = gap(x.m, x.r[1]); if (x.won && g != null && g <= -30 && !seen.has("ud")) { seen.add("ud"); ms.push({ date: x.m.date, e: "🐺", t: `First win with the team rated 30+ lower (${Math.round(-g)})` }); }
      if (x.r[2] >= 8 && !seen.has("k8")) { seen.add("k8"); ms.push({ date: x.m.date, e: "💥", t: `First 8+ kill prac (${x.r[2]} kills)` }); } });
    if (peak) ms.push({ date: peak.date, e: "🏔", t: `Peak prac rating ${peak.r}` });
    ms.sort((a, b) => a.date.localeCompare(b.date));
    return { n: names[k], games: L.length, first: L[0].m.date, weeks, cmp, nNow: now.length, nThen: then.length, milestones: ms, skills: TL }; };

  // items: per-pilot item use (prac.json X, logged from 29 Nov 2026) against what pilots in the same ships use
  const ITEMS = [["firesRepel", "Repels", "🛡"], ["firesDecoy", "Decoys", "🎭"], ["firesThor", "Thors", "⚡"], ["firesMine", "Mines", "💣"], ["firesBurst", "Bursts", "✴️"]];
  const durS = m => { const [a, b] = String(m.dur || "0:0").split(":").map(Number); return (a || 0) * 60 + (b || 0); };
  const shipOf = (m, n) => { const L = (m.S || {})[n]; if (!L || !L.length) return "?"; const T = {}, end = durS(m);
    L.forEach((e, i) => { const t1 = i + 1 < L.length ? L[i + 1][0] : end; T[e[1]] = (T[e[1]] || 0) + Math.max(1, t1 - e[0]); });
    return Object.entries(T).sort((a, b) => b[1] - a[1])[0][0]; };
  const XS = {}, XP = {}; G.forEach(m => { if (!m.X) return; (m.P || []).forEach(r => { const x = m.X[r[0]], mn = mins(r); if (!x || mn < 5) return; const sh = shipOf(m, r[0]);
    const o = XS[sh] = XS[sh] || { min: 0 }; o.min += mn; ITEMS.forEach(([f]) => o[f] = (o[f] || 0) + (x[f] || 0));
    const k = keyOf(r[0]), q = XP[k] = XP[k] || { min: 0, ships: {}, g: 0, first: m.date }; q.g++; q.min += mn; q.ships[sh] = (q.ships[sh] || 0) + mn; ITEMS.forEach(([f]) => q[f] = (q[f] || 0) + (x[f] || 0)); }); });
  const live = ITEMS.filter(([f]) => Object.values(XS).some(o => o[f] > 0));
  const tools = n => { const q = XP[keyOf(n)]; if (!q) return { min: 0, g: 0, items: [] };
    const items = live.map(([f, label, e]) => { let ex = 0; Object.entries(q.ships).forEach(([sh, mn]) => { const o = XS[sh]; if (o && o.min >= 30) ex += o[f] / o.min * mn; });
      const own = q[f] || 0, ratio = ex > 0 ? own / ex : null;
      return { f, label, e, own, per10: own / q.min * 10, typ10: ex / q.min * 10, ratio, status: ratio == null ? null : ratio < 0.6 ? "low" : ratio > 1.5 ? "high" : "ok" }; });
    return { min: q.min, g: q.g, first: q.first, ships: Object.entries(q.ships).sort((a, b) => b[1] - a[1]).map(x => x[0]), items }; };
  // value of one skill or item for a pilot between two dates (goals); null when there are too few games
  const goalVal = (n, id, from, to, minG) => { const L = (idx[keyOf(n)] || []).filter(x => x.m.date >= from && (!to || x.m.date < to)); if (L.length < (minG || 3)) return { v: null, g: L.length };
    if (id.startsWith("item:")) { const f = id.slice(5); let c = 0, mn = 0, g = 0; L.forEach(x => { const xx = x.m.X && x.m.X[x.r[0]]; if (!xx) return; c += xx[f] || 0; mn += mins(x.r); g++; });
      return { v: mn >= 20 ? c / mn * 10 : null, g }; }
    return { v: tlVal(L, id), g: L.length }; };
  const goalList = () => TL.map(([id, l, low, u]) => ({ id, label: l, low, unit: u })).concat(live.map(([f, l]) => ({ id: "item:" + f, label: l + " used / 10 min", low: 0, unit: "" })));

  const top = (L, f, low) => L.filter(o => o[f] != null && isFinite(o[f])).sort((a, b) => low ? a[f] - b[f] : b[f] - a[f]);
  const f1 = v => v.toFixed(1), f0 = v => Math.round(v);
  const ladder = (opt.ladder || []).filter(x => x.r != null).slice().sort((a, b) => b.r - a.r);
  const C = [
    { id: "ladder", e: "🏆", t: "Prac ladder", sub: "rating now", rows: ladder.map(x => ({ n: x.p, v: String(x.r), x: tier(x.r) + ` · ${x.w}–${x.l}` })) },
    { id: "improved", e: "📈", t: "Most improved", sub: "last 14 days vs the 14 before", rows: IP.filter(p => p.prog > 0).map(p => ({ n: p.n, v: "+" + p.prog.toFixed(2), x: `${p.gB} → ${p.gA} pracs · rating ${p.rc >= 0 ? "+" : ""}${p.rc}` })) },
    { id: "underdog", e: "🐺", t: "Underdog win rate", sub: `team rated ${opt.udTh || 30}+ lower before the game · ${UD_MIN}+ games · ranked by a sample-size-safe score`,
      rows: underdog(opt.udTh || 30).map(o => ({ n: o.n, v: f0(o.wp) + "%", x: `${o.w}–${o.g - o.w} in ${o.g} games` })) },
    { id: "odds", e: "🎲", t: "Against the odds", sub: `wins above expected when the team is rated ${opt.udTh || 30}+ lower · ${UD_MIN}+ games`,
      rows: underdog(opt.udTh || 30).slice().sort((a, b) => b.wae - a.wae).map(o => ({ n: o.n, v: (o.wae >= 0 ? "+" : "") + o.wae.toFixed(1), x: `${o.w}–${o.g - o.w}, expected ${o.ex.toFixed(1)} wins` })) },
    { id: "carry", e: "🏋️", t: "Carry share", sub: `share of the team's damage when rated ${opt.udTh || 30}+ lower · ${UD_MIN}+ games · 25% is an even share`,
      rows: underdog(opt.udTh || 30).filter(o => o.share != null).sort((a, b) => b.share - a.share).map(o => ({ n: o.n, v: f0(o.share) + "%", x: `${o.g} underdog games · ${f0(o.wp)}% won` })) },
    { id: "dmg", e: "💥", t: "Damage per 10 min", sub: `last ${WIN} days · ${MIN_G}+ pracs`, rows: top(recent, "dd10").map(o => ({ n: o.n, v: f1(o.dd10) + "k", x: `${o.g} pracs` })) },
    { id: "kad", e: "⚔️", t: "Kills + assists per death", sub: `last ${WIN} days · ${MIN_G}+ pracs`, rows: top(recent, "kad").map(o => ({ n: o.n, v: o.kad.toFixed(2), x: `${o.k}/${o.d}/${o.a} K/D/A` })) },
    { id: "win", e: "✅", t: "Win rate", sub: `last ${WIN} days · ${MIN_G}+ pracs`, rows: top(recent, "wp").map(o => ({ n: o.n, v: f0(o.wp) + "%", x: `${o.w}–${o.g - o.w}` })) },
    { id: "gun", e: "🎯", t: "Gun accuracy", sub: `last ${WIN} days · ${MIN_G}+ pracs`, rows: top(recent, "gun").map(o => ({ n: o.n, v: f1(o.gun) + "%", x: `${o.g} pracs` })) },
    { id: "press", e: "🛡", t: "Forced repels per 10 min", sub: `last ${WIN} days · ${MIN_G}+ pracs`, rows: top(recent, "fr10").map(o => ({ n: o.n, v: o.fr10.toFixed(2), x: `${f1(o.fr)} repel credit` })) },
    { id: "surv", e: "🧱", t: "Fewest deaths per 10 min", sub: `last ${WIN} days · ${MIN_G}+ pracs`, rows: top(recent, "d10", 1).map(o => ({ n: o.n, v: o.d10.toFixed(2), x: `${o.d} deaths in ${f0(o.min)} min` })) }
  ];
  C.forEach(c => c.rows.forEach((r, i) => r.rank = i + 1));
  return { today, cats: C, underdog, player, timeline, tools, goalVal, goalList, expP, tier };
}
if (typeof module !== "undefined") module.exports = { TS_compute };
