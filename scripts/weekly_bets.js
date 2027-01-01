#!/usr/bin/env node
/* Weekly Playbook bets (credits only, play money). Runs every round of population.yml, right after prac_sync.js.
   Four markets per week (Monday 00:00 – Sunday 23:59 UTC), each with one option per pilot and odds that move with every prac:
     streak  "X reaches a 5-win streak this week"        tier  "X reaches <tier> this week"
     top     "#1 on the prac ladder when the week ends"   most  "Most pracs this week" (ties: every tied pilot wins)
   Chances come from simulating the rest of the week 4,000 times from each pilot's form (recent win share, rating gains and
   losses, pracs per day). Odds = (1 - margin) / chance. A bet keeps the odds it was placed at.
   Fair play: weekly markets pause while a prac is running (preview.js) and reopen only once that prac is in prac.json.
   An option that is already decided (a streak or tier reached) closes. A pilot who is one of the picks in a market can only
   back themselves there (rule in Supabase place_option_as).
   At the end of the week: settles the markets, posts the results and the week's best bettors to #betting.
   Env: SUPABASE_URL, SUPABASE_SERVICE_KEY, BETTING_WEBHOOK. DRY=1 logs only. */
const fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, "..");
const SITE = "https://playbook.ssrl.gg/";
const URL_ = (process.env.SUPABASE_URL || "").replace(/\/$/, ""), KEY = process.env.SUPABASE_SERVICE_KEY || "", HOOK = process.env.BETTING_WEBHOOK || "", DRY = process.env.DRY === "1";
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), "weekly:", ...a);
const DAY = 864e5, SIMS = 4000;
const TIERS = [["Iron", 0], ["Bronze", 100], ["Silver", 150], ["Gold", 200], ["Platinum", 250], ["Diamond", 300], ["Master", 350], ["Grandmaster", 400], ["Challenger", 450]];
const TYPES = { streak: "🔥 5-win streak this week", tier: "🎯 Reaches the next tier this week", top: "👑 #1 on the prac ladder when the week ends", most: "🏃 Most pracs this week" };
const f = v => Number(v).toLocaleString("en-US");
const md = s => String(s).replace(/([\\*_~`|>\[\]()])/g, "\\$1");

async function sb(method, p, body, prefer) {
  const h = { apikey: KEY, "content-type": "application/json" }; if (!KEY.startsWith("sb_")) h.authorization = "Bearer " + KEY; if (prefer) h.prefer = prefer;
  const r = await fetch(URL_ + "/rest/v1/" + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
  const t = await r.text(); if (!r.ok) throw new Error(`supabase ${r.status}: ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null;
}
async function post(embed, extra) {
  if (!HOOK || DRY) return log("post:", embed.title);
  try { await fetch(HOOK, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "Playbook Bets", allowed_mentions: { parse: [] }, ...(extra || {}), embeds: [{ color: 0x9b6bff, footer: { text: "credits only · play money, never real money · playbook.ssrl.gg" }, ...embed }] }), signal: AbortSignal.timeout(20000) }); } catch (e) { log("post:", e.message); }
}
const weekOf = t => { const d = new Date(t), dow = (d.getUTCDay() + 6) % 7, s = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - dow * DAY; return { start: s, end: s + 7 * DAY - 1000, tag: new Date(s).toISOString().slice(0, 10) }; };
const tierAt = r => { let i = 0; TIERS.forEach((t, k) => { if (r >= t[1]) i = k; }); return i; };

/* ---------- data from prac.json ---------- */
function load() {
  const P = JSON.parse(fs.readFileSync(path.join(ROOT, "prac.json"), "utf8"));
  let AL = {}; try { Object.entries(JSON.parse(fs.readFileSync(path.join(ROOT, "data.json"), "utf8")).aliases || {}).forEach(([k, v]) => AL[k.toLowerCase()] = v); } catch (e) {}
  const key = n => (AL[String(n).trim().toLowerCase()] || String(n).trim()).toLowerCase();
  const M = (P.pracMatches || []).filter(m => m && Array.isArray(m.P) && m.P.length === 8 && m.win && m.at).sort((a, b) => +a.id - +b.id);
  const pl = {}, get = (k, n) => pl[k] = pl[k] || { n, games: [], gains: [], losses: [] };
  M.forEach(m => { const t = Date.parse(m.at); m.P.forEach(r => { const o = get(key(r[0]), r[0]); const won = r[1] === m.win;
    o.games.push({ t, won, r: r[14] != null ? +r[14] : null }); if (r[15] != null) (won ? o.gains : o.losses).push(+r[15]); }); });
  (P.pracAll || []).forEach(x => { if (!x || x.r == null) return; const o = get(key(x.p), x.p); if (String(x.p).trim().toLowerCase() === key(x.p) || o.rating == null) { o.rating = +x.r; o.rank = x.rank; o.n = x.p; } });
  const gainsAll = Object.values(pl).flatMap(o => o.gains).slice(-3000), lossAll = Object.values(pl).flatMap(o => o.losses).slice(-3000);
  return { P, M, pl, key, gainsAll, lossAll, lastId: M.length ? +M[M.length - 1].id : 0 };
}
function form(o, D, now) {
  const last = o.games.slice(-30), w = last.filter(g => g.won).length, p = (w + 5) / (last.length + 10);
  const recent = o.games.filter(g => now - g.t < 14 * DAY).length, rate = recent / 14;
  let streak = 0; for (let i = o.games.length - 1; i >= 0 && o.games[i].won; i--) streak++;
  const G = o.gains.slice(-30), Lo = o.losses.slice(-30), fresh = o.games.length < 20;
  return { p, rate, streak, gains: G.length >= 8 && !fresh ? G : D.gainsAll, losses: Lo.length >= 8 && !fresh ? Lo : D.lossAll, rating: o.rating != null ? o.rating : (o.games.length ? o.games[o.games.length - 1].r : null) };
}
const pois = l => { let L = Math.exp(-l), k = 0, p = 1; do { k++; p *= Math.random(); } while (p > L && k < 200); return k - 1; };
const pick = a => a[Math.floor(Math.random() * a.length)];
const pace = () => Math.exp(0.5 * Math.sqrt(-2 * Math.log(Math.random() || 1e-9)) * Math.cos(2 * Math.PI * Math.random()) - 0.125);   // mean 1

/* ---------- what has already happened this week ---------- */
function weekState(D, W) {
  const S = {};
  Object.entries(D.pl).forEach(([k, o]) => {
    let st = 0, hit5 = false, maxR = -1e9, cnt = 0;
    o.games.forEach(g => { st = g.won ? st + 1 : 0; if (g.t >= W.start && g.t <= W.end) { cnt++; if (g.won && st >= 5) hit5 = true; if (g.r != null) maxR = Math.max(maxR, g.r); } });
    S[k] = { hit5, maxR, cnt };
  });
  return S;
}

/* ---------- chances for the rest of the week ---------- */
function chances(D, W, now, S) {
  const left = Math.max(0, (W.end - now) / DAY), out = { streak: [], tier: [], top: [], most: [] };
  const act = Object.entries(D.pl).filter(([k, o]) => o.games.length && now - o.games[o.games.length - 1].t < 14 * DAY).map(([k, o]) => ({ k, o, F: form(o, D, now) }));
  // streak and tier: per pilot
  act.forEach(({ k, o, F }) => {
    const n = o.n;
    if (S[k].hit5) out.streak.push({ k, n, q: 1, done: true });
    else if (F.rate > 0.15) { let ok = 0; for (let s = 0; s < SIMS; s++) { let st = F.streak, g = pois(F.rate * left * pace()); for (let i = 0; i < g; i++) { if (Math.random() < F.p) { st++; if (st >= 5) { ok++; break; } } else st = 0; } } out.streak.push({ k, n, q: ok / SIMS }); }
    if (F.rating != null) { const ti = tierAt(F.rating), nx = TIERS[ti + 1];
      if (nx && ti + 1 >= 3 && nx[1] - F.rating <= 25) {
        if (S[k].maxR >= nx[1]) out.tier.push({ k, n, q: 1, done: true, t: nx });
        else { let ok = 0; for (let s = 0; s < SIMS; s++) { let r = F.rating, g = pois(F.rate * left * pace()); for (let i = 0; i < g; i++) { r += Math.random() < F.p ? pick(F.gains) : pick(F.losses); if (r >= nx[1]) { ok++; break; } } } out.tier.push({ k, n, q: ok / SIMS, t: nx }); } } }
  });
  // top and most: the leading pilots against each other
  const top = act.filter(x => x.F.rating != null).sort((a, b) => b.F.rating - a.F.rating).slice(0, 6);
  const most = act.slice().sort((a, b) => (S[b.k].cnt + b.F.rate * left) - (S[a.k].cnt + a.F.rate * left)).slice(0, 6);
  const wT = {}, wM = {};
  for (let s = 0; s < SIMS; s++) {
    let best = -1e9, who = null; top.forEach(x => { let r = x.F.rating, g = pois(x.F.rate * left * pace()); for (let i = 0; i < g; i++) r += Math.random() < x.F.p ? pick(x.F.gains) : pick(x.F.losses); if (r > best) { best = r; who = x.k; } }); wT[who] = (wT[who] || 0) + 1;
    const c = most.map(x => [x.k, S[x.k].cnt + pois(x.F.rate * left * pace())]), mx = Math.max(...c.map(z => z[1])); c.filter(z => z[1] === mx).forEach(z => wM[z[0]] = (wM[z[0]] || 0) + 1);
  }
  top.forEach(x => out.top.push({ k: x.k, n: x.o.n, q: (wT[x.k] || 0) / SIMS }));
  most.forEach(x => out.most.push({ k: x.k, n: x.o.n, q: (wM[x.k] || 0) / SIMS, now: S[x.k].cnt }));
  return out;
}
function optionRows(id, type, L, s) {
  const mg = +s.margin || 0.05, lo = +s.min_odds || 1.05, hi = +s.max_odds_props || 25, he = s._he || {}, k = Math.min(((he.types || {})[`w_${type}`] || {}).k || 1, (he.all || {}).k || 1);   // payout guard from scripts/betting.js
  const keep = new Set(L.filter(x => !x.done && x.q >= 0.02).sort((a, b) => b.q - a.q).slice(0, 10).map(x => x.k));
  return L.filter(x => x.done || keep.has(x.k)).map(x => ({ market_id: id, key: `w_${type}:${x.k}`, type: `w_${type}`, side: "A", subject: x.n,
    label: type === "streak" ? `${x.n} reaches a 5-win streak` : type === "tier" ? `${x.n} reaches ${x.t[0]}` : type === "top" ? `${x.n} is #1 on Sunday night` : `${x.n} plays the most pracs${x.now != null ? ` (${x.now} so far)` : ""}`,
    prob: Math.round(Math.min(1, x.q) * 1000) / 1000, odds: Math.round(Math.min(hi, Math.max(lo, (1 - mg) * k / Math.max(x.q, 0.005))) * 100) / 100, closed: !!x.done }));   // every row has the same keys: Supabase rejects a batch whose rows differ ("All object keys must match")
}

/* ---------- settle a finished week ---------- */
async function settleWeek(D, W, s) {
  const S = weekState(D, W), keys = {};
  keys.streak = Object.entries(S).filter(([k, x]) => x.hit5).map(([k]) => `w_streak:${k}`);
  const opts = await sb("GET", `bet_options?market_id=like.week-${W.tag}-*&select=market_id,key,type,subject,label`) || [];
  keys.tier = opts.filter(o => o.type === "w_tier").filter(o => { const k = o.key.split(":").slice(1).join(":"), t = TIERS.find(x => o.label.endsWith(" " + x[0])); return t && S[k] && S[k].maxR >= t[1]; }).map(o => o.key);
  const one = (D.P.pracAll || []).find(x => x.rank === 1); keys.top = one ? [`w_top:${D.key(one.p)}`] : [];
  const mx = Math.max(0, ...Object.values(S).map(x => x.cnt)); keys.most = mx ? Object.entries(S).filter(([k, x]) => x.cnt === mx).map(([k]) => `w_most:${k}`) : [];
  const res = [];
  for (const t of Object.keys(TYPES)) {
    const id = `week-${W.tag}-${t}`;
    if (DRY) { log("would settle", id, keys[t].join(",")); continue; }
    try { const r = await sb("POST", "rpc/settle_options", { p_market: id, p_winner: "A", p_keys: keys[t], p_void: [], p_game: null, p_note: "week settled" }); if (r && !r.already) res.push([t, r]); } catch (e) { if (!/no market/.test(e.message)) log("settle", id, e.message); }
  }
  if (!res.length) return;
  const names = t => keys[t].map(k => (opts.find(o => o.key === k) || {}).subject || (k.split(":")[1] || "")).filter(Boolean);
  const lines = [`👑 #1 on the ladder: **${md(one ? one.p : "–")}** · 🏃 most pracs: **${names("most").map(md).join(", ") || "–"}** (${mx})`,
    `🔥 5-win streaks: ${names("streak").map(md).join(", ") || "none"} · 🎯 new tiers: ${names("tier").map(md).join(", ") || "none"}`, "",
    res.map(([t, r]) => `${TYPES[t]}: ${r.won} won, ${r.lost} lost, ${f(r.paid)} paid`).join("\n")];
  await post({ title: `📈 Weekly bets settled · week of ${W.tag}`, url: SITE + "#betting", description: lines.join("\n") });
  await board(W);
}
// the week's best bettors (every settled bet placed during the week: prac and weekly)
async function board(W) {
  const L = await sb("GET", `bets_public?created_at=gte.${new Date(W.start).toISOString()}&created_at=lte.${new Date(W.end).toISOString()}&status=in.(won,lost)&select=pilot,stake,payout,status,label,odds&limit=10000`) || [];
  if (!L.length) return;
  const T = {}; let big = null;
  L.forEach(b => { const o = T[b.pilot] = T[b.pilot] || { n: b.pilot, net: 0, bets: 0, won: 0 }; o.bets++; o.net += (b.status === "won" ? b.payout : 0) - b.stake; if (b.status === "won") { o.won++; if (!big || b.payout > big.payout) big = b; } });
  const R = Object.values(T).sort((a, b) => b.net - a.net), medal = ["🥇", "🥈", "🥉", "4.", "5."];
  let ids = [], C = []; try { C = await sb("GET", "pilot_claims?status=eq.approved&select=discord_id,pilots(name)") || []; } catch (e) {}
  const did = n => { const c = C.find(x => x.pilots && x.pilots.name.toLowerCase() === n.toLowerCase()); return c && c.discord_id; };
  const top = R.slice(0, 5).map((o, i) => `${medal[i]} **${md(o.n)}** ${o.net >= 0 ? "+" : ""}${f(o.net)} (${o.won}/${o.bets} bets won)`);
  const ment = R.slice(0, 3).filter(o => o.net > 0).map(o => { const d = did(o.n); if (d) ids.push(d); return d ? `<@${d}>` : md(o.n); }).join(" ");
  await post({ title: `🏆 Best bettors · week of ${W.tag}`, url: SITE + "#betting", color: 0xffd400,
    description: [...top, "", big ? `💥 Biggest win: **${md(big.pilot)}** +${f(big.payout)} on ${md(big.label)} @${big.odds}` : "", `${L.length} bets settled, ${R.length} bettors.`].join("\n") },
    ment ? { content: `Top bettors this week: ${ment} 🎉`, allowed_mentions: { users: ids } } : null);
}

(async () => {
  if (!URL_ || !KEY) return log("no Supabase secrets: nothing to do");
  const s = ((await sb("GET", "credits_settings?key=eq.betting&select=value")) || [])[0]; const set = s && s.value; if (!set || !set.open) return log("betting is closed");
  try { const he = ((await sb("GET", "credits_settings?key=eq.house_edge&select=value")) || [])[0]; if (he && he.value) set._he = he.value; } catch (e) {}
  const D = load(), now = Date.now(), W = weekOf(now), PW = weekOf(now - 7 * DAY);
  // last week: settle once the data covers its end and no prac is waiting for a result
  const live = await sb("GET", `bet_markets?kind=eq.prac&status=in.(open,closed)&opened_at=gte.${new Date(now - 25 * 60000).toISOString()}&select=id`) || [];
  const lastDone = ((await sb("GET", "bet_markets?kind=eq.prac&status=eq.settled&order=settled_at.desc&limit=1&select=game_id")) || [])[0];
  const synced = !lastDone || !lastDone.game_id || D.lastId >= +lastDone.game_id;
  const dataEnd = D.M.length ? Date.parse(D.M[D.M.length - 1].at) : 0;
  const prevOpen = await sb("GET", `bet_markets?kind=eq.week&id=like.week-${PW.tag}-*&status=in.(open,closed)&select=id`) || [];
  if (prevOpen.length && !live.length && synced && (dataEnd > PW.end || now - PW.end > 2 * 36e5)) await settleWeek(D, PW, set);
  // this week: markets, odds, decided options, pause / reopen
  const ex = await sb("GET", `bet_markets?kind=eq.week&id=like.week-${W.tag}-*&select=id,status`) || [], fresh = !ex.length;
  const C = chances(D, W, now, weekState(D, W));
  const open = !live.length && synced;
  for (const t of Object.keys(TYPES)) {
    const id = `week-${W.tag}-${t}`, rows = optionRows(id, t, C[t], set);
    if (DRY) { log(id, rows.length, "options:", rows.slice(0, 6).map(r => `${r.subject} @${r.odds}${r.closed ? " (decided)" : ""}`).join(", ")); continue; }
    if (!ex.find(x => x.id === id)) await sb("POST", "bet_markets?on_conflict=id", { id, kind: "week", queue: TYPES[t], names_a: [], names_b: [], keys_a: [], keys_b: [], p_a: 0, odds_a: 0, odds_b: 0, opened_at: new Date(now).toISOString(), closes_at: new Date(W.end).toISOString(), status: open ? "open" : "closed" }, "resolution=ignore-duplicates,return=minimal");
    if (rows.length) await sb("POST", "bet_options?on_conflict=market_id,key", rows, "resolution=merge-duplicates,return=minimal");
    const cur = ex.find(x => x.id === id);
    if (cur && cur.status === "open" && !open) await sb("PATCH", `bet_markets?id=eq.${id}&status=eq.open`, { status: "closed", note: "paused: a prac is running or not synced yet" }, "return=minimal");
    if (cur && cur.status === "closed" && open) await sb("PATCH", `bet_markets?id=eq.${id}&status=eq.closed`, { status: "open", note: null }, "return=minimal");
  }
  log(`week ${W.tag}: odds updated (${open ? "open" : "paused"})`, Object.keys(TYPES).map(t => `${t} ${C[t].length}`).join(", "));
  if (fresh && !DRY) {
    const top = t => optionRows("x", t, C[t], set).filter(r => !r.closed).sort((a, b) => a.odds - b.odds).slice(0, 4).map(r => `${md(r.subject)} @${r.odds}`).join(" · ") || "–";
    await post({ title: `📈 Weekly bets open · week of ${W.tag}`, url: SITE + "#betting",
      description: Object.keys(TYPES).map(t => `**${TYPES[t]}**: ${top(t)}`).join("\n") + `\n\nOdds move after every prac and pause while a prac is running. Your bet keeps the odds you got. Settled after Sunday 23:59 UTC. One of the picks yourself? You can only back yourself in that bet. Bet on the [Playbook](${SITE}#betting).` });
  }
})().catch(e => { log("error:", e.message); process.exitCode = 0; });
