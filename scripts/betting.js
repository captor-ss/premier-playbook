/* Prac betting for preview.js (credits only, play money).
   open(mt, I, msg)   "Match started" in #discobot: opens a market with options and odds, posts it to #betting
   line(text, msg)    every #discobot line: the first kill line ("X kb Y (123 dmg)") of a match closes its market
   tick()             closes markets whose time ran out
   settle(g, feed)    a finished game: works out which options won, pays them (rpc/settle_options), posts to #betting
   Options per prac, each with its own odds (odds = (1 - margin) / chance):
     winner   Team A / Team B                       chance from the sides' average prac rating
     score    winner + how: 12–0…5, 12–6/7, 12–8/9, 12–10/11, by forfeit   (winner chance × how past pracs ended, favourite / underdog)
     mvp      MVP of the winning side (as in the result post)            (team chance × the pilot's MVP share of their wins)
     dkill    deciding kill = last knockout that put the winners a pilot up (4v3, or 3v2 after a comeback; 11–11 = the last kill)
     streak   a pilot on 2+ wins in a row wins again                      (team chance)
     snap     a pilot's 3+ win streak ends                                (other team's chance)
     tier     a pilot reaches the next tier with this prac                (team chance × how often their wins gave enough rating)
   Rules live in Supabase (credits_settings 'betting', rpc place_option / settle_options). Bets after the first kill are refunded.
   Env: SUPABASE_URL, SUPABASE_SERVICE_KEY, BETTING_WEBHOOK. Without Supabase it does nothing. */
const SITE = "https://playbook.ssrl.gg/";
const URL_ = (process.env.SUPABASE_URL || "").replace(/\/$/, ""), KEY = process.env.SUPABASE_SERVICE_KEY || "", HOOK = process.env.BETTING_WEBHOOK || "";
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), "betting:", ...a);
const md = s => String(s).replace(/([\\*_~`|>\[\]()])/g, "\\$1");
const mdl = s => String(s).replace(/[\[\]]/g, "").replace(/([\\*_~`|])/g, "\\$1");   // inside [link text]
const on = () => !!(URL_ && KEY);
const TIERS = [["Iron", 0], ["Bronze", 100], ["Silver", 150], ["Gold", 200], ["Platinum", 250], ["Diamond", 300], ["Master", 350], ["Grandmaster", 400], ["Challenger", 450]];
const BUCKETS = [["0-5", "12–0…5", l => l <= 5], ["6-7", "12–6/7", l => l === 6 || l === 7], ["8-9", "12–8/9", l => l === 8 || l === 9], ["10-11", "12–10/11", l => l >= 10]];
const B = { open: {}, set: null, setAt: 0, loaded: false, st: null, stFor: null };
let RES = null; const res = () => { try { RES = RES || require("./result.js"); } catch (e) { RES = false; } return RES; };

async function sb(method, path, body, prefer) {
  const h = { apikey: KEY, "content-type": "application/json" };
  if (!KEY.startsWith("sb_")) h.authorization = "Bearer " + KEY;
  if (prefer) h.prefer = prefer;
  const r = await fetch(URL_ + "/rest/v1/" + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  const t = await r.text(); if (!r.ok) throw new Error(`supabase ${r.status}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}
async function settings() {
  if (B.set && Date.now() - B.setAt < 10 * 6e4) return B.set;
  try { const r = await sb("GET", "credits_settings?key=eq.betting&select=value"); B.set = (r && r[0] && r[0].value) || null; } catch (e) { log(e.message); }
  B.setAt = Date.now(); return B.set;
}
const BOT = process.env.BETTING_BOT_TOKEN || "", CH = process.env.BETTING_CHANNEL_ID || "";
async function botApi(method, path, body) {
  const r = await fetch((process.env.DISCORD_API || "https://discord.com/api/v10") + path, { method, headers: { authorization: "Bot " + BOT, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
  const t = await r.text(); if (!r.ok) throw new Error("discord " + r.status + " " + t.slice(0, 160)); return t ? JSON.parse(t) : null;
}
const lbl = s => String(s).slice(0, 80);
const GTOKEN = process.env.DISCORD_BOT_TOKEN || "", GCH = process.env.DISCOBOT_CHANNEL_ID || "", GAME_REPLY = process.env.GAME_REPLY === "1";
let gameOff = false;
// one short plain line into #discobot for the relay to carry into game chat. OFF unless GAME_REPLY=1 (the relay does not pass bot messages yet)
async function gameSay(text) {
  if (!GAME_REPLY || gameOff || !GTOKEN || !GCH) return;
  try { const r = await fetch((process.env.DISCORD_API || "https://discord.com/api/v10") + `/channels/${GCH}/messages`, { method: "POST", headers: { authorization: "Bot " + GTOKEN, "content-type": "application/json" },
      body: JSON.stringify({ content: String(text).replace(/\*\*|`/g, "").replace(/^\[(BET|ODDS)\]\s*/, "$1 - ").replace(/[\[\]]/g, "").slice(0, 190), allowed_mentions: { parse: [] } }), signal: AbortSignal.timeout(15000) });
    if (r.status === 403) { gameOff = true; log("game replies off: the bot may not post in #discobot (give it Send Messages)"); } else if (!r.ok) log("game reply:", r.status);
  } catch (e) { log("game reply:", e.message); }
}
// the #betting post with buttons (A/B stakes) and menus (MVP, deciding kill, score / streaks / tiers); clicks go to the playbook-bets function
function comps(id, O) {
  const btn = (side, st) => ({ type: 2, style: side === "A" ? 3 : 1, label: `${side === "A" ? "🅰" : "🅱"} ${st}`, custom_id: `b|${id}|winner:${side}|${st}` });
  const menu = (g, ph, L) => L.length ? { type: 1, components: [{ type: 3, custom_id: `s|${id}|${g}`, placeholder: ph, options: L.slice(0, 25).map(o => ({ label: lbl(`${o.label} (${o.side}) @${o.odds}`), value: o.key })) }] } : null;
  return [{ type: 1, components: [50, 100, 250, 500].map(st => btn("A", st)) }, { type: 1, components: [50, 100, 250, 500].map(st => btn("B", st)) },
    menu("mvp", "⭐ MVP: pick a pilot", O.filter(o => o.type === "mvp")), menu("dkill", "🎯 Deciding kill: pick a pilot", O.filter(o => o.type === "dkill")),
    menu("more", "🐌 LVP, score, streaks and tiers", O.filter(o => ["lvp", "score", "streak", "snap", "tier"].includes(o.type)))].filter(Boolean);
}
async function post(embed, components, extra) {
  const body = { username: "Playbook Bets", allowed_mentions: { parse: [] }, embeds: [{ color: 0xffd400, footer: { text: "credits only · play money, never real money · playbook.ssrl.gg" }, ...embed }] };
  if (extra) Object.assign(body, extra);
  if (BOT && CH) { try { const r = await botApi("POST", `/channels/${CH}/messages`, { embeds: body.embeds, allowed_mentions: body.allowed_mentions, ...(body.content ? { content: body.content } : {}), ...(components ? { components } : {}) }); return r && r.id; } catch (e) { log("bot post:", e.message); } }
  if (!HOOK) return null;
  try { const r = await fetch(HOOK, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    if (!r.ok) log("webhook answered", r.status); } catch (e) { log("post:", e.message); }
  return null;
}
const lc = s => String(s).trim().toLowerCase();

/* ---------- history: MVPs, deciding kills, how pracs end, rating gains ---------- */
// LVP = the lowest MVP score of all 8 pilots (kills + 0.7 assists - 0.4 deaths + 0.3 solo); ties: bigger rating loss
const lvpOf = (m, X, feed) => { const r = X.lvpOf ? X.lvpOf(m, feed) : null; return r ? r.n : null; };   // result.js: lowest MVP score, first one out −1.5
function stats(I) {
  if (B.st && B.stFor === I.M) return B.st;
  const X = res(), M = (I.M || []).filter(m => m.P && m.P.length === 8 && m.win).slice(-1500);
  const P = {}, get = k => P[k] = P[k] || { g: 0, w: 0, mvp: 0, dk: 0, lvp: 0, gains: [] };
  const sc = { fav: {}, dog: {} }, gainsAll = [], gainsNew = []; let dkGames = 0;
  M.forEach(m => {
    const pre = r => r[14] != null ? (+r[14]) - (+r[15] || 0) : null;
    const avg = s => { const v = m.P.filter(r => r[1] === s).map(pre).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    const aw = avg(m.win), al = avg(m.win === "A" ? "B" : "A"), fav = aw == null || al == null || aw >= al ? "fav" : "dog";
    const L = m.win === "A" ? (m.score || [])[1] : (m.score || [])[0], b = m.ff ? "ff" : (BUCKETS.find(x => x[2](+L)) || [null])[0];
    if (b) sc[fav][b] = (sc[fav][b] || 0) + 1;
    m.P.forEach(r => { const o = get(I.key(r[0])); (o.msL = o.msL || []).push(Math.max(0, (+r[2] || 0) + 0.6 * (+r[4] || 0) + (+r[6] || 0) / 8 + (+r[5] || 0) / 3 - 0.4 * (+r[3] || 0))); o.g++; if (r[1] === m.win) { o.w++; if (r[15] != null) { o.gains.push(+r[15]); gainsAll.push(+r[15]); if (o.g <= 20) gainsNew.push(+r[15]); } } });
    if (X) { const oc = X.outcome(m, (I.feed || {})[String(m.id)]); if (oc.mvp) get(I.key(oc.mvp)).mvp++; if (oc.dkill) { get(I.key(oc.dkill)).dk++; dkGames++; } }
    if (X) { const lv = lvpOf(m, X, (I.feed || {})[String(m.id)]); if (lv) get(I.key(lv)).lvp++; }
  });
  Object.values(P).forEach(o => { const L = (o.msL || []).slice(-30); o.ms = L.length ? L.reduce((a, b) => a + b, 0) / L.length : null; });
  B.st = { P, sc, gainsAll: gainsAll.slice(-600), gainsNew: gainsNew.slice(-600), dkShare: M.length ? Math.min(1, dkGames / M.length) : 0.9 }; B.stFor = I.M;
  return B.st;
}
// ---- house guard + calibration (every 30 min; summary saved to credits_settings house_edge for the Bet stats page) ----
// 1) payout guard: per bet type over the last guard_days, if bettors got back more than (1 − margin) of their stakes, that
//    type's odds shrink (weighted by volume, never below ×0.7, never raised above normal).
// 2) calibration: options grouped by type and chance band; when e.g. 5–10% MVP picks win more often than predicted, their
//    chance goes up (so the odds come down), and the other way round. Shrunk toward "no change" until there's enough data.
// 3) favourites: if favourites win less often than predicted, win chances are pulled toward 50/50.
const HG = { at: 0, k: {}, kall: 1, c: {}, fav: 1 };
const BANDS = [0, 0.05, 0.1, 0.2, 0.35, 1.01], bandOf = q => { for (let i = 0; i < BANDS.length - 1; i++) if (q < BANDS[i + 1]) return i; return BANDS.length - 2; };
async function guard(s) {
  if (Date.now() - HG.at < 30 * 6e4) return HG; HG.at = Date.now();
  try {
    const days = +s.guard_days || 60, since = new Date(Date.now() - days * 864e5).toISOString(), target = 1 - (+s.margin || 0.05), W0 = +s.guard_weight || 20000;
    const [L, O, M] = await Promise.all([
      sb("GET", `bets_public?status=in.(won,lost)&created_at=gte.${since}&select=type,stake,payout&limit=50000`),
      sb("GET", "bet_options?result=in.(won,lost)&select=type,prob,result&limit=50000").catch(() => []),
      sb("GET", `bet_markets?kind=eq.prac&status=eq.settled&opened_at=gte.${since}&select=p_a,winner&limit=20000`)]);
    const T = {}, all = { n: 0, st: 0, pd: 0 };
    (L || []).forEach(b => { const t = b.type || "winner", o = T[t] = T[t] || { n: 0, st: 0, pd: 0 }; o.n++; o.st += b.stake; o.pd += b.payout || 0; all.n++; all.st += b.stake; all.pd += b.payout || 0; });
    const kf = o => { if (!o.st) return 1; const r = o.pd / o.st; if (r <= target) return 1; const w = o.st / (o.st + W0); return Math.round(Math.max(0.7, 1 - w * (1 - target / r)) * 1000) / 1000; };
    HG.k = {}; Object.entries(T).forEach(([t, o]) => { o.ret = o.pd / o.st; o.k = HG.k[t] = kf(o); }); HG.kall = kf(all);
    const C = {}; (O || []).forEach(o => { const k = o.type + ":" + bandOf(+o.prob), c = C[k] = C[k] || { n: 0, pr: 0, won: 0 }; c.n++; c.pr += +o.prob; if (o.result === "won") c.won++; });
    HG.c = {}; Object.entries(C).forEach(([k, c]) => { const w = c.n / (c.n + 150), r = (c.won + 0.5) / (c.pr + 0.5); c.f = HG.c[k] = Math.round(Math.min(1.5, Math.max(0.67, 1 + w * (r - 1))) * 1000) / 1000; });
    const F = (M || []).filter(m => m.winner).map(m => ({ p: Math.max(+m.p_a, 1 - +m.p_a), w: (m.winner === "A") === (+m.p_a >= 0.5) }));
    let fav = { f: 1, n: F.length };
    if (F.length >= 20) { const pf = F.reduce((a, x) => a + x.p, 0) / F.length, af = F.filter(x => x.w).length / F.length, w = F.length / (F.length + 100);
      fav = { f: Math.round(Math.min(1.1, Math.max(0.5, 1 + w * ((af - 0.5) / Math.max(0.01, pf - 0.5) - 1))) * 1000) / 1000, n: F.length, pred: pf, act: af }; }
    HG.fav = fav.f; HG.all = { ...all, ret: all.st ? all.pd / all.st : null, k: HG.kall };
    await sb("POST", "credits_settings?on_conflict=key", { key: "house_edge", value: { at: new Date().toISOString(), days, target, types: T, all: HG.all, calib: C, bands: BANDS, fav },
      note: "odds guard: house return per bet type, calibration, favourites (scripts/betting.js)" }, "resolution=merge-duplicates,return=minimal").catch(() => {});
    log("guard:", `return ${HG.all.ret != null ? Math.round(HG.all.ret * 1000) / 10 + "%" : "–"} (target ${target * 100}%)`, Object.entries(HG.k).filter(x => x[1] < 1).map(x => `${x[0]}×${x[1]}`).join(" ") || "no shrink", `fav×${HG.fav}`);
  } catch (e) { log("guard:", e.message); }
  return HG;
}
function options(mt, I, p, s) {
  const S = stats(I), out = [], mo = +s.max_odds || 6, mp = +s.max_odds_props || 25, mg = +s.margin || 0;
  const G = s._g || HG, lo = +s.min_odds || 1.05;
  // chance after calibration, odds after the payout guard; an option whose fair odds would be under min_odds isn't offered
  // (paying 1.05 on a 97% shot loses the house money). Team A/B always: those may go down to 1.01.
  const add = (key, type, label, side, q, max) => {
    if (type !== "winner") q = Math.min(0.95, q * (G.c[type + ":" + bandOf(q)] || 1));
    if (q < 0.02) return;
    const raw = (1 - mg) * Math.min(G.k[type] || 1, G.kall || 1) / Math.max(q, 0.005);
    if (raw < lo && type !== "winner") return;
    out.push({ key, type, label, side, prob: Math.round(q * 1000) / 1000, odds: Math.round(Math.min(max || mp, Math.max(type === "winner" ? 1.01 : lo, raw)) * 100) / 100 }); };
  const T = { A: mt.A, B: mt.B }, pS = { A: p, B: 1 - p }, st = k => S.P[k] || { g: 0, w: 0, mvp: 0, dk: 0, gains: [] };
  add("winner:A", "winner", "Team A wins", "A", p, mo); add("winner:B", "winner", "Team B wins", "B", 1 - p, mo);
  ["A", "B"].forEach(sd => { const d = S.sc[pS[sd] >= 0.5 ? "fav" : "dog"], keys = ["0-5", "6-7", "8-9", "10-11", "ff"], tot = keys.reduce((a, k) => a + (d[k] || 0) + 1, 0);
    keys.forEach(k => add(`score:${sd}:${k}`, "score", `Team ${sd} wins ${k === "ff" ? "by forfeit" : (BUCKETS.find(x => x[0] === k) || [])[1]}`, sd, pS[sd] * ((d[k] || 0) + 1) / tot)); });
  { const mw = []; ["A", "B"].forEach(sd => T[sd].forEach(n => { const o = st(I.key(n)); mw.push([n, sd, Math.pow(Math.max(0.5, o.ms || 3), 2) * (0.75 + 0.5 * pS[sd])]); }));
    const mt = mw.reduce((a, x) => a + x[2], 0); mw.forEach(([n, sd, w]) => add(`mvp:${I.key(n)}`, "mvp", `${n} is MVP`, sd, w / mt)); }
  { const lw = []; ["A", "B"].forEach(sd => T[sd].forEach(n => { const o = st(I.key(n)); lw.push([n, sd, ((o.lvp + 1) / (o.g + 8)) * (1.6 - pS[sd])]); }));
    const lt = lw.reduce((a, x) => a + x[2], 0); lw.forEach(([n, sd, w]) => add(`lvp:${I.key(n)}`, "lvp", `${n} is LVP`, sd === "A" ? "B" : "A", w / lt)); }
  // deciding kill: always a winner → P(team wins) × that pilot's share of his team's past deciding kills (per win)
  ["A", "B"].forEach(sd => { const dw = T[sd].map(n => { const o = st(I.key(n)); return [n, (o.dk + 0.5) / (o.w + 4)]; }), dt = dw.reduce((a, x) => a + x[1], 0);
    dw.forEach(([n, w]) => add(`dkill:${I.key(n)}`, "dkill", `${n} gets the deciding kill`, sd, S.dkShare * pS[sd] * w / dt)); });
  ["A", "B"].forEach(sd => T[sd].forEach(n => { const k = I.key(n), o = I.pl[k]; if (!o) return; const other = sd === "A" ? "B" : "A";
    if (o.streak >= 2) add(`streak:${k}`, "streak", `${n} makes it ${o.streak + 1} wins in a row`, sd, pS[sd]);
    if (o.streak >= 3) add(`snap:${k}`, "snap", `${n}'s ${o.streak}-win streak ends`, other, pS[other]);
    if (o.rating != null) { let ti = 0; TIERS.forEach((t, j) => { if (o.rating >= t[1]) ti = j; }); const nx = TIERS[ti + 1];
      if (nx && ti + 1 >= 3) { const gap = nx[1] - o.rating, G = st(k).gains.slice(-30), fresh = (o.tot || st(k).g) < 20, use = G.length >= 8 && !fresh ? G : fresh && S.gainsNew.length >= 30 ? S.gainsNew : S.gainsAll, q = use.length ? use.filter(x => x >= gap).length / use.length : 0;
        add(`tier:${k}:${nx[1]}`, "tier", `${n} reaches ${nx[0]} (needs +${gap})`, sd, pS[sd] * q); } } }));
  return out;
}

async function load() {   // a new run picks up markets the last run left open
  if (B.loaded || !on()) return; B.loaded = true;
  try { const L = await sb("GET", `bet_markets?kind=eq.prac&status=in.(open,closed)&opened_at=gte.${new Date(Date.now() - 2 * 36e5).toISOString()}&select=*`);
    for (const m of L || []) { let O = []; try { O = await sb("GET", `bet_options?market_id=eq.${encodeURIComponent(m.id)}&select=key,type,label,side,odds`) || []; } catch (e) {}
      B.open[m.id] = mem(m.id, m.names_a, m.names_b, m.keys_a, m.keys_b, Date.parse(m.closes_at), +m.p_a, O, Date.parse(m.opened_at)); B.open[m.id].kill = !!m.first_kill_at; B.open[m.id].status = m.status; B.open[m.id].msg = m.discord_msg || null; }
    if (L && L.length) log("picked up", L.length, "open market(s)"); } catch (e) { log("load:", e.message); }
}
function mem(id, na, nb, ka, kb, closes, p, opts, opened) {
  const map = {}; na.forEach((n, i) => map[lc(n)] = ka[i]); nb.forEach((n, i) => map[lc(n)] = kb[i]);
  return { id, a: na.map(lc), b: nb.map(lc), na, nb, map, closes, kill: false, status: "open", p, opts: opts || [], opened: opened || 0 };
}

async function open(mt, I, msg) {
  if (!on()) return; await load();
  let s = await settings(); if (!s || !s.open) return;
  // unranked pilots (new players, aliases) count as the average of the ranked pilots in this prac; such markets get a lower cap
  const r = n => { const o = I.pl[I.key(n)]; return o && o.rating != null ? o.rating : null; };
  const unr = [...mt.A, ...mt.B].filter(n => r(n) == null), known = [...mt.A, ...mt.B].map(r).filter(v => v != null);
  if (unr.length > (s.unrated_max != null ? +s.unrated_max : 3) || known.length < 2) return log("no market:", unr.length, "unranked pilots");
  const fill = known.reduce((x, y) => x + y, 0) / known.length, rr = n => r(n) != null ? r(n) : fill;
  const ra = mt.A.map(rr), rb = mt.B.map(rr);
  const av = L => L.reduce((x, y) => x + y, 0) / L.length, p0 = 1 / (1 + Math.pow(10, -(av(ra) - av(rb)) / (+s.rating_scale || 240)));
  const G = await guard(s), p = 0.5 + (p0 - 0.5) * (G.fav || 1); s = { ...s, _g: G };
  if (unr.length) s = { ...s, max_odds: Math.min(+s.max_odds || 6, +s.unrated_max_odds || 3), max_odds_props: Math.min(+s.max_odds_props || 25, 2 * (+s.unrated_max_odds || 3) + 4) };
  const t0 = Date.parse(msg.timestamp) || Date.now(), closeMs = t0 + (+s.close_s || 90) * 1000;
  if (closeMs - Date.now() < 15000) return log("no market: seen too late");
  const id = "prac-" + msg.id, O = options(mt, I, p, s), oa = O.find(o => o.key === "winner:A").odds, ob = O.find(o => o.key === "winner:B").odds;
  const ka = mt.A.map(n => I.key(n)), kb = mt.B.map(n => I.key(n));
  const row = { id, queue: mt.queue, names_a: mt.A, names_b: mt.B, keys_a: ka, keys_b: kb, p_a: Math.round(p * 1000) / 1000, odds_a: oa, odds_b: ob, opened_at: new Date(t0).toISOString(), closes_at: new Date(closeMs).toISOString(), ...(unr.length ? { unrated: unr, max_stake: +s.unrated_max_stake || 100 } : {}) };
  try { await sb("POST", "bet_markets?on_conflict=id", row, "resolution=ignore-duplicates,return=minimal");
    await sb("POST", "bet_options?on_conflict=market_id,key", O.map(o => ({ market_id: id, ...o })), "resolution=ignore-duplicates,return=minimal"); } catch (e) { return log("open:", e.message); }
  B.open[id] = mem(id, mt.A, mt.B, ka, kb, closeMs, p, O, t0);
  try { await sb("PATCH", "bet_markets?kind=eq.week&status=eq.open", { status: "closed", note: "paused: a prac is running" }, "return=minimal"); } catch (e) {}
  log("market", id, `A ${oa} / B ${ob}, ${O.length} options`);
  gameSay(`[BET] Bets open until the 1st kill: A ${oa} | B ${ob}. Type !bet A 100, !bet mvp <name> 100, !bet dec <name> 100 or !odds`);
  const q = (k, st) => `${SITE}#bet=${encodeURIComponent(id)}.${encodeURIComponent(k)}.${st}`;
  const top = (t, n) => O.filter(o => o.type === t).sort((x, y) => x.odds - y.odds).slice(0, n).map(o => `[${mdl(o.label.replace(/ is MVP| gets the deciding kill/, ""))} (${o.side}) @${o.odds}](${q(o.key, 50)})`).join(" · ");
  const props = O.filter(o => ["streak", "snap", "tier"].includes(o.type)).sort((x, y) => x.odds - y.odds).slice(0, 5).map(o => `[${mdl(o.label)} (good for ${o.side}) @${o.odds}](${q(o.key, 50)})`);
  const msgId = await post({ title: "🎲 Bets open · next prac", url: SITE + "#betting",
    description: [`**Team A ${Math.round(p * 100)}% – ${100 - Math.round(p * 100)}% Team B**`, "",
      `🅰 **Team A @ ${oa}**: ${mt.A.map(md).join(", ")}`, `🅱 **Team B @ ${ob}**: ${mt.B.map(md).join(", ")}`,
      `⚡ [A 50](${q("winner:A", 50)}) · [A 100](${q("winner:A", 100)}) · [A 250](${q("winner:A", 250)})  |  [B 50](${q("winner:B", 50)}) · [B 100](${q("winner:B", 100)}) · [B 250](${q("winner:B", 250)})`, "",
      `⭐ **MVP:** ${top("mvp", 8)}`, `🎯 **Deciding kill:** ${top("dkill", 8)}`, `🐌 **LVP** (worst of all 8, first one out counts extra; in the prac? only the other team): ${top("lvp", 8).replace(/ is LVP/g, "")}`, ...(props.length ? [`🔥 **Streaks & tiers:** ${props.join(" · ")}`] : []),
      `📊 **Score:** [all scores and every pilot](${SITE}#betting)`, "",
      ...(unr.length ? [`⚠️ **Unranked:** ${unr.map(md).join(", ")}: counted as an average pilot, so the odds are less sure. Max ${+s.unrated_max_stake || 100} per bet.`, ""] : []),
      `⏱ Closes at the **first kill** or ${+s.close_s || 90} s after the start (<t:${Math.floor(closeMs / 1000)}:T>). Bets after the first kill are refunded. In the prac yourself? Only bets on your own side. MVP = the game's MVP (as on the match page, either team). LVP = the Playbook's (worst score of all 8, the first one out counts extra).${BOT && CH ? "\n🖱 **Bet right here:** buttons for the winner, menus for the rest (you need your Discord linked on the Playbook)." : ""}`].join("\n").slice(0, 3900) }, BOT && CH ? comps(id, O) : null);
  if (msgId) { B.open[id].msg = msgId; B.open[id].body = null; try { await sb("PATCH", `bet_markets?id=eq.${encodeURIComponent(id)}`, { discord_msg: msgId }, "return=minimal"); } catch (e) {} }
}
async function lockMsg(m, why) {
  if (!BOT || !CH || !m.msg || m.locked) return; m.locked = true;
  try { await botApi("PATCH", `/channels/${CH}/messages/${m.msg}`, { components: [], content: `${why} · results after the prac` }); } catch (e) { log("lock:", e.message); }
}
// the game's own MVP: the match page says it in its card text ("… MVP the seven year itch")
async function gameMvp(id) {
  if (!id) return null;
  for (let t = 0; t < 3; t++) {
    try { const r = await fetch(`https://subspacereloaded.com/matches/svs-4v4-${id}?t=${Date.now()}`, { headers: { "User-Agent": "premier-playbook-sync/1.0 (+https://playbook.ssrl.gg)" }, signal: AbortSignal.timeout(20000) });
      if (r.ok) { const h = await r.text(), mm = h.match(/<meta[^>]+(?:property|name)="(?:og|twitter):image:alt"[^>]*content="([^"]*)"/i) || h.match(/<meta[^>]+content="([^"]*)"[^>]*(?:property|name)="(?:og|twitter):image:alt"/i);
        const txt = mm ? mm[1].replace(/&amp;/g, "&").replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">") : "";
        const n = (txt.match(/MVP\s+(.+?)\s*$/) || [])[1]; if (n) return n.trim(); }
    } catch (e) {}
    await new Promise(r => setTimeout(r, 4000));
  }
  return null;
}
const KILL = /^(.+?)\s+kb\s+(.+?)\s*\(\d+\s*dmg\)/i;
/* ---------- in-game chat: "Name> !bet A 100", "!bet B 250", "!bet mvp <pilot> 100", "!bet dec <pilot> 100" ----------
   The relay copies public game chat into #discobot, so the name before ">" is the logged-in pilot. Only these three bet types
   can be placed from the game. A pilot in the prac can only pick their own team (and own teammates or themselves for mvp/dec).
   The answer goes to #betting (the game has no way back). Stake left out = 100. */
const BETCMD = /^\s*([^>]{1,40}?)>\s*!bet\b\s*(.*)$/i, CREDCMD = /^\s*([^>]{1,40}?)>\s*!credits?\b/i, ODDSCMD = /^\s*([^>]{1,40}?)>\s*!odds\b/i, TOPCMD = /^\s*([^>]{1,40}?)>\s*!top\b/i, BUYCMD = /^\s*([^>]{1,40}?)>\s*!buy\b\s*(.*)$/i, HELP = { at: 0 }, TOP_GAP = 10 * 6e4;
function pickPilot(m, q) {
  const all = [...m.na, ...m.nb], t = lc(q).replace(/\s+/g, " "); if (!t) return null;
  const exact = all.filter(n => lc(n) === t); if (exact.length === 1) return exact[0];
  const pre = all.filter(n => lc(n).startsWith(t)); if (pre.length === 1) return pre[0];
  const sub = all.filter(n => lc(n).includes(t)); return sub.length === 1 ? sub[0] : null;
}
async function chatBet(who, rest, msg, discordId) {   // discordId: typed in Discord, the linked account bets
  const open = Object.values(B.open).filter(m => m.status === "open" && !m.kill && Date.now() < m.closes).sort((x, y) => y.closes - x.closes);
  const say = t => { const line = `[BET] ${who}: ${t}`.replace(/\*\*/g, "").replace(/`/g, ""); if (!discordId) gameSay(line); return post({ description: line, color: 0x5b9bff }); };   // plain text (game chat shows emoji as "?"); game bets also get the line back in game
  const words = rest.trim().split(/\s+/).filter(Boolean);
  if (!words.length) {   // plain "!bet": help for that pilot (once a minute each), with the open prac's odds and real names
    const k = "h:" + lc(who); if (Date.now() - (HELP[k] || 0) < 60000) return; HELP[k] = Date.now();
    const m = open.find(x => [...x.a, ...x.b].includes(lc(who))) || open[0];
    if (!m) return say("bets open at Match started and close at the 1st kill. Then type: !bet A 100 | !bet B 100 | !bet mvp <name> 100 | !bet dec <name> 100 | !bet lvp <name> 100 | !credits | !odds | !top");
    const o = k2 => (m.opts.find(x => x.key === k2) || {}).odds, fav = t => (m.opts.filter(x => x.type === t).sort((a, b) => a.odds - b.odds)[0] || {}), mv = fav("mvp"), dk = fav("dkill");
    const sh = l => String(l || "").replace(/ is MVP| gets the deciding kill/, "").split(" ")[0];
    const mine = [...m.a].includes(lc(who)) ? "A" : [...m.b].includes(lc(who)) ? "B" : null;
    return say(`OPEN until the 1st kill: !bet A 100 (@${o("winner:A")}) | !bet B 100 (@${o("winner:B")}) | !bet mvp ${sh(mv.label)} 100 (@${mv.odds}) | !bet dec ${sh(dk.label)} 100 (@${dk.odds}) | !odds | !top${mine ? ` | you play for ${mine}: only your own side` : ""}`);
  }
  if (!open.length) { const k = "n:" + lc(who); if (Date.now() - (HELP[k] || 0) < 60000) return; HELP[k] = Date.now(); return say("no prac is open for bets right now (they open at Match started, close at the first kill)."); }
  const m = open.find(x => [...x.a, ...x.b].includes(lc(who))) || open[0];
  let stake = 100; if (/^\d+$/.test(words[words.length - 1])) stake = +words.pop();
  const kind = lc(words.shift() || ""); let key = null, what = "";
  if (kind === "a" || kind === "b") { key = "winner:" + kind.toUpperCase(); what = `Team ${kind.toUpperCase()}`; }
  else if (kind === "mvp" || kind === "dec" || kind === "dk" || kind === "dkill" || kind === "lvp") {
    const n = pickPilot(m, words.join(" ")); if (!n) return say(`couldn't tell which pilot "${words.join(" ")}" is: use their name as in the prac (${[...m.na, ...m.nb].join(", ")}).`);
    const T = kind === "mvp" ? "mvp" : kind === "lvp" ? "lvp" : "dkill";
    key = `${T}:${m.map[lc(n)] || lc(n)}`; what = `${n} ${T === "mvp" ? "MVP" : T === "lvp" ? "LVP" : "deciding kill"}`;
  } else { const k = "u:" + lc(who); if (Date.now() - (HELP[k] || 0) < 5 * 6e4) return; HELP[k] = Date.now(); return say("use !bet A 100, !bet B 100, !bet mvp <pilot> 100, !bet dec <pilot> 100 or !bet lvp <pilot> 100."); }
  try { const r = discordId ? await sb("POST", "rpc/place_option_discord", { p_discord_id: discordId, p_market: m.id, p_option: key, p_stake: stake })
                            : await sb("POST", "rpc/place_option_pilot", { p_pilot: m.map[lc(who)] || (module.exports.keyOf ? module.exports.keyOf(who) : who), p_market: m.id, p_option: key, p_stake: stake });
    await say(`OK ${Number(r.stake).toLocaleString("en-US")} on ${r.label} @${r.odds} -> pays ${Number(r.to_win).toLocaleString("en-US")}. ${Number(r.balance).toLocaleString("en-US")} credits left.`); log("game bet", who, key, stake); }
  catch (e) { const t = String(e.message).replace(/^supabase \d+: /, ""); let j = null; try { j = JSON.parse(t); } catch (x) {} await say(`NOT placed: ${((j && j.message) || t).slice(0, 200)} (${what})`); }
}
// "!buy reneg" / "!buy queue" (game or Discord): zone tickets from the shop (015_tickets_monthly.sql). Answer in #betting.
const TICKETS = { reneg: "ticket-reneg", unreneg: "ticket-reneg", pass: "ticket-reneg", queue: "ticket-queue", q: "ticket-queue", jump: "ticket-queue", fast: "ticket-queue", prac: "ticket-queue" };
async function chatBuy(who, rest, discordId) {
  const k = "b:" + (discordId || lc(who)); if (Date.now() - (HELP[k] || 0) < 10000) return; HELP[k] = Date.now();
  const w = lc(rest).split(/\s+/).filter(x => x && !/^\d+$/.test(x)), item = w.map(x => TICKETS[x]).find(Boolean);
  const say = t => post({ description: `[SHOP] ${who}: ${t}`, color: 0x3dd68c });
  if (!item) return say("!buy reneg = 🎟 Reneg pass (5,000, skips one reneg sit-out) · !buy queue = ⏩ Queue jump (1,000, front of the prac queue once). Max 1 of each per day. Works once the zone bot supports it.");
  try { const r = discordId ? await sb("POST", "rpc/buy_item_discord", { p_discord_id: discordId, p_item: item })
                            : await sb("POST", "rpc/buy_item_pilot", { p_pilot: module.exports.keyOf ? module.exports.keyOf(who) : who, p_item: item });
    await say(`bought ${r.item} for ${Number(r.price).toLocaleString("en-US")} credits. ${Number(r.balance).toLocaleString("en-US")} left. It's in 🎒 My items on the Playbook.`); log("buy", who, item); }
  catch (e) { const t = String(e.message).replace(/^supabase \d+: /, ""); let j = null; try { j = JSON.parse(t); } catch (x) {} await say(`not bought: ${((j && j.message) || t).slice(0, 200)}`); }
}
// "!top" (game or Discord): best hit rate and credits top 10 in #betting, at most once every 10 minutes for everyone
async function chatTop() {
  if (Date.now() - (HELP.top || 0) < TOP_GAP) return; HELP.top = Date.now();
  const embed = await require("./money_board.js").build(sb, null); await post(embed);
}
// "!credits" in game chat: balance and open bets, answered in #betting (echoed back into the game)
async function chatOdds(game) {
  if (Date.now() - (HELP.odds || 0) < 20000) return; HELP.odds = Date.now();
  const m = Object.values(B.open).filter(x => x.status === "open" && !x.kill && Date.now() < x.closes).sort((x, y) => y.closes - x.closes)[0];
  let t;
  if (!m) t = "[ODDS] no prac is open for bets right now (they open at Match started, close at the first kill).";
  else { const o = k => (m.opts.find(x => x.key === k) || {}).odds, top = ty => m.opts.filter(x => x.type === ty).sort((a, b) => a.odds - b.odds).slice(0, 3).map(x => `${x.label.replace(/ is MVP| gets the deciding kill| is LVP/, "")} ${x.odds}`).join(", ");
    t = `[ODDS] A ${o("winner:A")} | B ${o("winner:B")} | MVP: ${top("mvp")} | DEC: ${top("dkill")} | closes at 1st kill`; }
  if (game) gameSay(t); await post({ description: t, color: 0x5b9bff });
}
async function chatCredits(who, game) {
  const k = "c:" + lc(who); if (Date.now() - (HELP[k] || 0) < 30000) return; HELP[k] = Date.now();
  const nm = encodeURIComponent(game && module.exports.keyOf ? module.exports.keyOf(who) : who), f = v => Number(v).toLocaleString("en-US");
  const [b, L] = await Promise.all([sb("GET", `pilot_credits?name=ilike.${nm}&select=name,balance`), sb("GET", `bets_public?pilot=ilike.${nm}&status=eq.open&select=label,stake,odds&order=created_at.desc&limit=5`)]);
  if (!b || !b[0]) return post({ description: `[BET] ${who}: no credits found for that name on the Playbook.`, color: 0x5b9bff });
  const open = (L || []).map(x => `${f(x.stake)} on ${x.label} @${x.odds}`).join(" | ");
  const line = `[BET] ${b[0].name}: ${f(b[0].balance)} credits${open ? `. Open bets: ${open}` : ". No open bets."}`;
  if (game) gameSay(line); await post({ description: line, color: 0x5b9bff });
}
// "!bet …" or "!credits" typed in Discord (#discobot or #betting): the author's linked Discord account is the bettor
async function discordCmd(msg) {
  if (!on() || !msg || !msg.author || msg.author.bot || msg.webhook_id) return false;
  const t = String(msg.content || "").replace(/<a?:\w+:\d+>/g, "").trim(); if (!/^!(bet|credits?|odds|top|buy)\b/i.test(t)) return false;
  if (/^!top\b/i.test(t)) { try { await chatTop(); } catch (e) { log("top:", e.message); } return true; }
  if (/^!odds\b/i.test(t)) { await load(); await chatOdds(false); return true; }
  await load();
  const uid = msg.author.id, shown = msg.member && msg.member.nick || msg.author.global_name || msg.author.username || "you";
  let who = shown; try { const c = await sb("POST", "rpc/credits_for_discord", { p_discord_id: uid }); if (c && c.pilot) who = c.pilot; } catch (e) {}
  if (/^!credits?\b/i.test(t)) {
    const k = "c:" + uid; if (Date.now() - (HELP[k] || 0) < 30000) return true; HELP[k] = Date.now();
    if (who === shown) { await post({ description: `[BET] ${shown}: link your Discord to your pilot on the Playbook (Account page) to see your credits.`, color: 0x5b9bff }); return true; }
    await chatCredits(who); return true;
  }
  if (/^!buy\b/i.test(t)) { try { await chatBuy(who, t.replace(/^!buy\b/i, ""), uid); } catch (e) { log("buy:", e.message); } return true; }
  await chatBet(who, t.replace(/^!bet\b/i, ""), msg, uid); return true;
}
async function line(text, msg) {
  if (!on()) return; const clean = String(text).replace(/<a?:\w+:\d+>/g, "").replace(/\*\*|__|`/g, "").replace(/\\(.)/g, "$1").replace(/[\u200b-\u200d\ufeff]/g, "").replace(/^\s*>\s+/, "").trim();
  if (/!bet/i.test(clean) && !BETCMD.test(clean) && !/\(from /.test(clean)) log("game bet line not understood:", JSON.stringify(clean).slice(0, 120));
  const od = clean.match(ODDSCMD); if (od) { await load(); try { await chatOdds(true); } catch (e) { log("odds:", e.message); } return; }
  const by = clean.match(BUYCMD); if (by) { try { await chatBuy(by[1].trim(), by[2]); } catch (e) { log("buy:", e.message); } return; }
  if (TOPCMD.test(clean)) { try { await chatTop(); } catch (e) { log("top:", e.message); } return; }
  const cr = clean.match(CREDCMD); if (cr) { try { await chatCredits(cr[1].trim(), true); } catch (e) { log("credits:", e.message); } return; }
  const c = clean.match(BETCMD); if (c) { await load(); try { await chatBet(c[1].trim(), c[2], msg); } catch (e) { log("game bet:", e.message); } return; }
  if (/^[^>]{1,40}>/.test(clean)) return;   // other chat lines (and fake kill lines typed in chat) never close a market
  const k = clean.match(KILL); if (!k) return;
  const a = lc(k[1]), b = lc(k[2]), at = msg.timestamp || new Date().toISOString();
  for (const m of Object.values(B.open)) {
    if (m.kill || ![...m.a, ...m.b].some(n => n === a || n === b)) continue;
    m.kill = true; m.status = "closed";
    lockMsg(m, "🔒 Closed at the first kill");
    try { await sb("PATCH", `bet_markets?id=eq.${encodeURIComponent(m.id)}&first_kill_at=is.null`, { first_kill_at: at, status: "closed" }, "return=minimal"); log("first kill closes", m.id, at); } catch (e) { log("close:", e.message); }
  }
}
async function tick() {
  if (!on()) return; await load();
  for (const m of Object.values(B.open)) {
    if (m.status === "open" && Date.now() > m.closes) { m.status = "closed"; lockMsg(m, "🔒 Closed: time is up"); try { await sb("PATCH", `bet_markets?id=eq.${encodeURIComponent(m.id)}&status=eq.open`, { status: "closed" }, "return=minimal"); } catch (e) {} }
    if (Date.now() - m.closes > 2 * 36e5) delete B.open[m.id];
  }
}
// which options won (keys) and which bet types can't be judged (void)
function judge(m, g, win, feed) {
  const keys = ["winner:" + win], vd = [], kOf = n => m.map[lc(n)] || lc(n);
  const L = win === "A" ? (g.score || [])[1] : (g.score || [])[0];
  if (g.ff) keys.push(`score:${win}:ff`); else { const b = BUCKETS.find(x => x[2](+L)); if (b) keys.push(`score:${win}:${b[0]}`); else vd.push("score"); }
  const X = res();
  const oc = X ? X.outcome(g, feed) : { mvp: null, dkill: null, hasFeed: false };
  if (oc.mvp) keys.push("mvp:" + kOf(oc.mvp)); else vd.push("mvp");
  if (oc.dkill) keys.push("dkill:" + kOf(oc.dkill)); else vd.push("dkill");
  const lv = X ? lvpOf(g, X, feed) : null; if (lv) keys.push("lvp:" + kOf(lv)); else vd.push("lvp");
  let tierVoid = false;
  m.opts.forEach(o => {
    if (o.type === "streak" || o.type === "snap") { if (o.side === win) keys.push(o.key); }
    if (o.type === "tier") { const [, k, t] = o.key.split(":"), row = g.P.find(r => kOf(r[0]) === k); if (!row || row[14] == null) tierVoid = true; else if (+row[14] >= +t) keys.push(o.key); }
  });
  if (tierVoid) vd.push("tier");
  return { keys, vd, oc, lvp: lv };
}
async function settle(g, feed) {
  if (!on() || !g || !g.win || !Array.isArray(g.P)) return; await load();
  const A = new Set(g.P.filter(r => r[1] === "A").map(r => lc(r[0]))), Bs = new Set(g.P.filter(r => r[1] === "B").map(r => lc(r[0])));
  let best = null;
  const ended = Date.parse(g.at || "") || Date.now();
  for (const m of Object.values(B.open)) {
    if (m.opened && ended < m.opened - 60000) continue;
    const same = m.a.filter(n => A.has(n)).length + m.b.filter(n => Bs.has(n)).length, flip = m.a.filter(n => Bs.has(n)).length + m.b.filter(n => A.has(n)).length;
    const sc = Math.max(same, flip); if (sc >= 6 && (!best || sc > best.sc || (sc === best.sc && m.closes > best.m.closes))) best = { m, sc, flip: flip > same };
  }
  if (!best) return;
  const m = best.m, win = best.flip ? (g.win === "A" ? "B" : "A") : g.win;
  // the game's own sides may be the other way round from #discobot: score and options are read in the market's A/B
  const gm = best.flip ? { ...g, score: [(g.score || [])[1], (g.score || [])[0]], win, P: g.P.map(r => [r[0], r[1] === "A" ? "B" : "A", ...r.slice(2)]) } : g;
  if (!gm.gameMvp) { const n = g.gameMvp || await gameMvp(g.id); if (n) gm.gameMvp = n; }
  const J = judge(m, gm, win, feed);
  let r; try { r = await sb("POST", "rpc/settle_options", { p_market: m.id, p_winner: win, p_keys: J.keys, p_void: J.vd, p_game: g.id || null }); } catch (e) { return log("settle:", e.message); }
  delete B.open[m.id]; log("settled", m.id, "winner", win, J.keys.join(","), J.vd.length ? "void " + J.vd.join(",") : "", JSON.stringify(r));
  if (r && r.already) return;
  let L = []; try { L = await sb("GET", `bets_public?market_id=eq.${encodeURIComponent(m.id)}&select=pilot,label,stake,odds,status,payout&order=payout.desc`) || []; } catch (e) {}
  const f = v => Number(v).toLocaleString("en-US");
  const head = [`🅰 ${m.na.map(md).join(", ")}`, `🅱 ${m.nb.map(md).join(", ")}`, "",
    `⭐ MVP: **${md(J.oc.mvp || "–")}** · 🐌 LVP: **${md(J.lvp || "–")}** · 🎯 Deciding kill: **${md(J.oc.dkill || "–")}**${gm.score ? ` · Score ${gm.score[0]}–${gm.score[1]}${g.ff ? " (forfeit)" : ""}` : ""}`];
  if (!L.length) return post({ title: `🏁 Team ${win} won · no bets on this one`, url: SITE + "#betting", description: head.join("\n") });
  const won = L.filter(b => b.status === "won"), lost = L.filter(b => b.status === "lost"), vd = L.filter(b => b.status === "void");
  let ment = ""; const ids = [];
  try { const C = await sb("GET", "pilot_claims?status=eq.approved&select=discord_id,pilots(name)") || [], byName = {}; C.forEach(c => { if (c.discord_id && c.pilots) byName[lc(c.pilots.name)] = c.discord_id; });
    const tot = {}; won.forEach(b => tot[b.pilot] = (tot[b.pilot] || 0) + b.payout);
    ment = Object.entries(tot).map(([n, v]) => { const d = byName[lc(n)]; if (d) ids.push(d); return `🎉 ${d ? `<@${d}>` : md(n)} won **+${f(v)}**`; }).join(" · "); } catch (e) {}
  { const tot = {}; won.forEach(b => tot[b.pilot] = (tot[b.pilot] || 0) + b.payout); const w = Object.entries(tot).map(([n, v]) => `${n} +${f(v)}`).join(", ");
    gameSay(`[BET] Team ${win} won. ${w ? "Paid: " + w : "No winning bets"}${lost.length ? ` | lost: ${lost.length}` : ""}`); }
  await post({ title: `🏁 Team ${win} won`, url: SITE + "#betting", color: 0x3ad17a,
    description: [...head, "", `${L.length} bet${L.length === 1 ? "" : "s"} · ${f(L.reduce((x, b) => x + b.stake, 0))} credits staked · **${f(r.paid || 0)} paid out**`, "",
      ...won.slice(0, 12).map(b => `✅ **${md(b.pilot)}** ${md(b.label)} @${b.odds}: ${f(b.stake)} → **+${f(b.payout)}**`),
      ...lost.slice(0, 12).map(b => `❌ ${md(b.pilot)} ${md(b.label)} −${f(b.stake)}`),
      ...vd.slice(0, 6).map(b => `↩️ ${md(b.pilot)} ${md(b.label)} ${f(b.stake)} refunded`)].join("\n").slice(0, 3900) }, null, ment ? { content: ment.slice(0, 1900), allowed_mentions: { users: ids.slice(0, 50) } } : null);
}
module.exports = { open, line, tick, settle, on, discordCmd, gameMvp, options, stats, judge, _B: B, KILL };
