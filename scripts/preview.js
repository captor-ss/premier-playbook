#!/usr/bin/env node
/* Prac preview for Discord.
   Watches the #discobot channel for "Match started · <queue> · A, B, C, D vs E, F, G, H" and posts a
   preview of that match to another channel: win chance, who is hot or cold, streaks, what is on the line.
   All numbers come from the Playbook's prac.json.

   Usage:
     node scripts/preview.js --loop [minutes]   watch Discord, polling every POLL_S seconds (default 340 min)
     node scripts/preview.js --test "Match started · svs-4v4 · a, b, c, d vs e, f, g, h"
                                                print the preview for one line, no Discord needed

   Env (GitHub secrets):
     DISCORD_BOT_TOKEN     token of a bot that can read the discobot channel (Message Content Intent on)
     DISCOBOT_CHANNEL_ID   id of the channel where "Match started" lines appear
     PREVIEW_WEBHOOK       webhook URL of the channel that gets the previews
   No dependencies: Node 18+ (built-in fetch). Nothing is written to the repo. */
const { linkify } = require("./discord_link.js");
const BET = require("./betting.js");
const fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, "..");
const SITE = "https://playbook.ssrl.gg/";
const RAW = "https://raw.githubusercontent.com/captor-ss/premier-playbook/main/";
const API = "https://discord.com/api/v10";
const TOKEN = process.env.DISCORD_BOT_TOKEN || "", CHANNEL = process.env.DISCOBOT_CHANNEL_ID || "", HOOK = process.env.PREVIEW_WEBHOOK || "";
const GUILD = process.env.GUILD_ID || "", WELCOME = process.env.WELCOME_WEBHOOK || "";
const ALERT = process.env.ALERT_WEBHOOK || "", ALERT_ROLE = process.env.ALERT_ROLE_ID || "";

const POLL_S = 10;            // seconds between looks at the channel (4 s while a betting market is open)
const RESULT_S = 30;          // seconds between looks for finished games (result posts)
const RESULT_TRIES = 30;
const WELCOME_S = 60;         // seconds between looks for new server members
const ALERT_S = 60, ALERT_AT = 12, ALERT_RESET = 8, ALERT_COOL_H = 3, ALERT_QUIET_MIN = 20;  // online count alert
const HQ_AVG = 350, HQ_COOL_MIN = 30, BUSY_COOL_MIN = 60, LIVE_MAX_MIN = 20;   // #prac-alerts: high-level prac, 2+ pracs at once
const SESSION_GAP = 30, SESSION_MIN = 4;   // minutes without a game that end a session; games for a wrap-up      // looks before giving up on a game whose stats are not ready
const DATA_MIN = 5;           // minutes between prac.json refreshes
const QUEUES = /4v4/i;        // only queues whose name matches get a preview
const SCALE = 240;            // rating gap to win chance: fitted on 1,487 logged pracs (favourite won 55%)
const TIERS = [["Iron", 0], ["Bronze", 100], ["Silver", 150], ["Gold", 200], ["Platinum", 250], ["Diamond", 300], ["Master", 350], ["Grandmaster", 400], ["Challenger", 450]];
const TIER_NEAR = 8;          // "close to a new tier" = this many rating points or fewer
const STREAK_NEXT = [5, 8, 10, 15, 20], GAMES = [100, 250, 500, 1000, 1500, 2000, 3000, 5000];
const HEAT_MIN = 4, HOT = 0.65, COLD = 0.35;   // last 7 days: pracs needed, win share for hot / cold
const DUO_MIN = 5;            // pracs together before a pair is mentioned
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), "preview:", ...a);
const mins = v => { const [a, b] = String(v || "0").split(":").map(Number); return (a || 0) + (b || 0) / 60; };
const md = s => String(s).replace(/([\\*_~`|>\[\]()])/g, "\\$1");
const link = n => `[${md(n)}](${SITE}#player/${encodeURIComponent(n)})`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- data ---------- */
let ALIASES = null;   // alt names, read once from data.json
function index(P, aliases) {
  const AL = {}; Object.entries(aliases || {}).forEach(([k, v]) => AL[k.toLowerCase()] = v);
  const key = n => (AL[String(n).trim().toLowerCase()] || String(n).trim()).toLowerCase();
  const M = (P.pracMatches || []).filter(m => m && Array.isArray(m.P)).sort((a, b) => +a.id - +b.id);
  const pl = {}, pair = {}, today = Date.now();
  const get = (k, n) => pl[k] = pl[k] || { n, g: 0, w: 0, streak: 0, rating: null, last: [], g7: 0, w7: 0, tot: null, rank: null };
  M.forEach(m => {
    const t = Date.parse(m.at || (m.date + "T12:00:00Z")), in7 = isFinite(t) && today - t <= 7 * 864e5;
    const side = { A: [], B: [] };
    m.P.forEach(r => {
      if (mins(r[13]) < 3) return;
      const k = key(r[0]), o = get(k, r[0]), won = m.win === r[1];
      o.g++; o.w += won ? 1 : 0; o.streak = won ? (o.streak > 0 ? o.streak + 1 : 1) : (o.streak < 0 ? o.streak - 1 : -1);
      o.last.push(won ? "W" : "L"); if (o.last.length > 5) o.last.shift();
      if (in7) { o.g7++; o.w7 += won ? 1 : 0; }
      if (r[14] != null) o.rating = +r[14];
      if (side[r[1]]) side[r[1]].push(k);
    });
    ["A", "B"].forEach(s => { const L = side[s], won = m.win === s; for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) { const id = [L[i], L[j]].sort().join("|"), o = pair[id] = pair[id] || { g: 0, w: 0 }; o.g++; o.w += won ? 1 : 0; } });
  });
  // ladder: a pilot's own entry wins over an alt name's entry
  const seenOwn = {};
  (P.pracAll || []).forEach(x => { if (!x || x.r == null) return; const k = key(x.p), own = String(x.p).trim().toLowerCase() === k, o = get(k, x.p);
    if (own || !seenOwn[k]) { if (own || o.rating == null) { o.rating = +x.r; o.rank = x.rank || null; } }
    if (own) seenOwn[k] = 1;
    if (x.w != null && x.l != null) o.tot = Math.max(o.tot || 0, x.w + x.l); });
  return { key, pl, pair, n: M.length, M, feed: P.pracFeed || {} };
}
async function loadData() {
  const j = async f => { try { const r = await fetch(RAW + f + "?t=" + Math.floor(Date.now() / 6e4), { signal: AbortSignal.timeout(30000) }); if (r.ok) return await r.json(); } catch (e) {} try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8")); } catch (e) { return null; } };
  const local = f => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8")); } catch (e) { return null; } };
  const useLocal = process.argv.includes("--test");
  const P = useLocal ? (local("prac.json") || await j("prac.json")) : await j("prac.json");
  if (!P) throw new Error("no prac.json");
  if (!ALIASES) { const D = useLocal ? local("data.json") : await j("data.json"); ALIASES = (D && D.aliases) || P.aliases || {}; }
  return index(P, ALIASES);
}

/* ---------- the preview ---------- */
function parse(text) {
  const t = String(text || "").replace(/\*\*|__|`/g, "").replace(/\\([\\*_~`|>\[\]()])/g, "$1").replace(/\s+/g, " ").trim();
  const m = t.match(/Match started\s*[·•\-–|:]\s*([^·•|]+?)\s*[·•|]\s*(.+?)\s+vs\.?\s+(.+)$/i);
  if (!m) return null;
  const names = s => s.split(/\s*,\s*/).map(x => x.trim()).filter(Boolean);
  return { queue: m[1].trim(), A: names(m[2]), B: names(m[3]) };
}
const tierOf = r => { let i = 0; TIERS.forEach((t, k) => { if (r >= t[1]) i = k; }); return i; };
function build(match, I) {
  const info = n => { const o = I.pl[I.key(n)]; return o ? { ...o, n } : { n, g: 0, rating: null, streak: 0, last: [], g7: 0, w7: 0 }; };
  const T = [match.A.map(info), match.B.map(info)];
  const avg = L => { const v = L.filter(o => o.rating != null).map(o => o.rating); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const ra = avg(T[0]), rb = avg(T[1]);
  const lines = [];
  let head = "";
  if (ra != null && rb != null) {
    const pa = 1 / (1 + Math.pow(10, -(ra - rb) / SCALE)), a = Math.round(pa * 100), gap = Math.abs(a - 50);
    const word = gap <= 3 ? "Coin flip" : gap <= 8 ? "Slight edge" : gap <= 15 ? "Clear favourite" : "Heavy favourite";
    head = `**Team A ${a}% – ${100 - a}% Team B** · ${word}${gap > 3 ? ": Team " + (a > 50 ? "A" : "B") : ""}\nAverage rating ${Math.round(ra)} vs ${Math.round(rb)}`;
  } else head = "Not enough rating data for a win chance.";
  const row = L => L.map(o => `${link(o.n)}${o.rating != null ? " " + o.rating : " (new)"}`).join(" · ");
  const notes = [];
  T.forEach((L, ti) => L.forEach(o => {
    if (!o.g) return;
    const who = `**${md(o.n)}**`;
    if (o.streak >= 3) { const nx = STREAKS_HIT(o.streak + 1); notes.push([6 + o.streak, `🔥 ${who} is on a **${o.streak}-win streak**${nx ? ` (a win makes it ${o.streak + 1})` : ""}.`]); }
    else if (o.streak <= -4) notes.push([4 - o.streak, `🧊 ${who} has lost **${-o.streak} in a row**.`]);
    if (o.g7 >= HEAT_MIN) { const s = o.w7 / o.g7; if (s >= HOT && o.streak < 3) notes.push([5, `📈 ${who} is hot: ${o.w7}–${o.g7 - o.w7} in the last 7 days.`]); else if (s <= COLD && o.streak > -4) notes.push([4, `📉 ${who} is cold: ${o.w7}–${o.g7 - o.w7} in the last 7 days.`]); }
    if (o.rating != null) { const ti2 = tierOf(o.rating), nx = TIERS[ti2 + 1]; if (nx && nx[1] - o.rating <= TIER_NEAR && ti2 + 1 >= 3) notes.push([7, `🎯 ${who} is ${nx[1] - o.rating} point${nx[1] - o.rating === 1 ? "" : "s"} from **${nx[0]}**.`]); }
    if (o.tot != null && GAMES.includes(o.tot + 1)) notes.push([8, `🎖️ This is prac number **${o.tot + 1}** for ${who}.`]);
    if (o.rank === 1) notes.push([3, `👑 ${who} is #1 on the prac ladder.`]);
  }));
  // best and worst pair on the same side
  const duo = [];
  T.forEach(L => { for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) { const p = I.pair[[I.key(L[i].n), I.key(L[j].n)].sort().join("|")]; if (p && p.g >= DUO_MIN) duo.push({ a: L[i].n, b: L[j].n, g: p.g, w: p.w, s: p.w / p.g }); } });
  duo.sort((x, y) => y.s - x.s || y.g - x.g);
  if (duo.length && duo[0].s >= 0.6) notes.push([5, `🤝 **${md(duo[0].a)} + ${md(duo[0].b)}** are ${duo[0].w}–${duo[0].g - duo[0].w} together.`]);
  const worst = duo[duo.length - 1]; if (duo.length > 1 && worst.s <= 0.4) notes.push([3, `⚠️ **${md(worst.a)} + ${md(worst.b)}** are ${worst.w}–${worst.g - worst.w} together.`]);
  notes.sort((x, y) => y[0] - x[0]);
  const desc = [head, "", `**Team A:** ${row(T[0])}`, `**Team B:** ${row(T[1])}`].concat(notes.length ? ["", ...notes.slice(0, 7).map(x => x[1])] : []).join("\n");
  return { title: `Prac preview · ${match.queue}`, description: desc.slice(0, 3900) };
}
function STREAKS_HIT(n) { return STREAK_NEXT.includes(n); }

/* ---------- Discord ---------- */
async function dget(p) {
  const r = await fetch(API + p, { headers: { Authorization: "Bot " + TOKEN }, signal: AbortSignal.timeout(20000) });
  if (r.status === 429) { const j = await r.json().catch(() => ({})); await sleep(Math.min(30, (j.retry_after || 5)) * 1000); return null; }
  if (!r.ok) throw new Error("Discord answered " + r.status + (r.status === 401 ? " (bad token)" : r.status === 403 ? " (bot cannot see the channel)" : r.status === 404 ? " (wrong channel id)" : ""));
  return r.json();
}
const textOf = m => [m.content, ...(m.embeds || []).flatMap(e => [e.title, e.description, ...(e.fields || []).flatMap(f => [f.name, f.value])])].filter(Boolean).join("\n");
async function post(embed, hook, extra) {
  const body = { username: "Playbook", allowed_mentions: { parse: [] }, ...(extra || {}), embeds: [{ url: SITE + "#prac", color: 0x5b9bff, footer: { text: "playbook.ssrl.gg · win chance from prac ratings" }, ...embed }] };
  const r = await fetch(hook || HOOK, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(linkify(body)), signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error("webhook answered " + r.status);
}

// post and keep the message id (for edits later), and edit a webhook message in place
async function postKeep(embed, hook) {
  const body = { username: "Playbook", allowed_mentions: { parse: [] }, embeds: [{ url: SITE + "#prac", color: 0x5b9bff, footer: { text: "playbook.ssrl.gg" }, ...embed }] };
  const r = await fetch((hook || HOOK) + "?wait=true", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(linkify(body)), signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error("webhook answered " + r.status); try { return (await r.json()).id; } catch (e) { return null; }
}
async function editKept(id, embed, hook) {
  if (!id) return false;
  const body = { embeds: [{ url: SITE + "#prac", color: 0x5b9bff, footer: { text: "playbook.ssrl.gg" }, ...embed }] };
  const r = await fetch((hook || HOOK) + "/messages/" + id, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(linkify(body)), signal: AbortSignal.timeout(20000) });
  return r.ok;
}
/* ---------- results: read finished games straight from Subspace Reloaded ---------- */
let SR = null;
function results() {
  try { SR = SR || { ...require("./prac_sync.js"), ...require("./result.js") }; } catch (e) { log("results off:", e.message); SR = false; }
  return SR;
}
const SELF = { id: null };
const R = { last: null, wait: {}, at: 0, games: [], starts: [], done: [], retry: {} };
// prac.json is a few minutes behind: add the results this watcher has already seen (streak, rating, record) on top of it
function freshI(I) {
  const lastId = I.M && I.M.length ? Math.max(...I.M.map(m => +m.id || 0)) : 0;
  const newer = R.done.filter(g => +g.id > lastId).sort((a, b) => a.id - b.id); if (!newer.length) return I;
  const pl = { ...I.pl };
  newer.forEach(g => g.P.forEach(r => { const k = I.key(r[0]), o0 = pl[k]; const o = o0 ? { ...o0 } : { n: r[0], g: 0, w: 0, streak: 0, rating: null, last: [], g7: 0, w7: 0 };
    const won = r[1] === g.win; o.g++; o.w += won ? 1 : 0; o.g7 = (o.g7 || 0) + 1; o.w7 = (o.w7 || 0) + (won ? 1 : 0);
    o.streak = won ? (o.streak > 0 ? o.streak + 1 : 1) : (o.streak < 0 ? o.streak - 1 : -1); if (r[14] != null) o.rating = +r[14]; pl[k] = o; }));
  return { ...I, pl };
}
// the game lists the teams in its own order; turn the result round when the preview had them the other way
function asPreview(g) {
  const A = g.P.filter(r => r[1] === "A").map(r => String(r[0]).toLowerCase()), Bn = g.P.filter(r => r[1] === "B").map(r => String(r[0]).toLowerCase());
  for (let i = R.starts.length - 1; i >= 0; i--) { const s = R.starts[i];
    const same = s.A.filter(n => A.includes(n)).length + s.B.filter(n => Bn.includes(n)).length, flip = s.A.filter(n => Bn.includes(n)).length + s.B.filter(n => A.includes(n)).length;
    if (Math.max(same, flip) < 6) continue;
    if (flip <= same) return g;
    return { ...g, win: g.win === "A" ? "B" : "A", score: g.score ? [g.score[1], g.score[0]] : g.score, P: g.P.map(r => [r[0], r[1] === "A" ? "B" : "A", ...r.slice(2)]) };
  }
  return g;
}
const sideKey = (g, s) => g.P.filter(r => r[1] === s).map(r => String(r[0]).toLowerCase()).sort().join(",");
// same eight pilots in the same two teams as the game(s) right before: a series
function series(g) {
  const a = sideKey(g, "A"), b = sideKey(g, "B"), k = [a, b].sort().join("|"), W = {};
  // two pracs can run at once: skip games of other pilots, stop when these pilots played in other teams
  const mine = new Set(g.P.map(r => String(r[0]).toLowerCase()));
  for (let i = R.games.length - 1; i >= 0; i--) { const h = R.games[i];
    if ([sideKey(h, "A"), sideKey(h, "B")].sort().join("|") !== k) { if (h.P.some(r => mine.has(String(r[0]).toLowerCase()))) break; continue; }
    const w = h.win === "A" ? sideKey(h, "A") : sideKey(h, "B"); W[w] = (W[w] || 0) + 1; }
  const n = Object.values(W).reduce((x, y) => x + y, 0); if (n < 2) return "";
  const name = key => g.P.find(r => String(r[0]).toLowerCase() === key.split(",")[0]);
  const wa = W[a] || 0, wb = W[b] || 0, lead = wa >= wb ? "A" : "B";
  return `\n📊 **Series:** Team A ${wa}–${wb} Team B after ${n} games${wa === wb ? " · all square" : ` · Team ${lead} leads`}`;
}
async function wrapUp(X) {
  const G = R.games; R.games = [];
  if (G.length < SESSION_MIN) return;
  const T = {}, nm = {}, mvp = {};
  G.forEach(g => { g.P.forEach(r => { const k = String(r[0]).toLowerCase(); nm[k] = r[0]; const t = T[k] = T[k] || { g: 0, w: 0, d: 0, s: 0 }; t.g++; if (r[1] === g.win) t.w++; t.d += +r[15] || 0; t.s += X.mvpScore(r); });
    const best = g.P.filter(r => r[1] === g.win).sort((x, y) => X.mvpScore(y) - X.mvpScore(x))[0]; if (best) { const k = String(best[0]).toLowerCase(); mvp[k] = (mvp[k] || 0) + 1; } });
  const by = f => Object.keys(T).sort((a, b) => f(b) - f(a));
  const star = by(k => (mvp[k] || 0) * 100 + T[k].s)[0], up = by(k => T[k].d)[0], down = by(k => -T[k].d)[0];
  const lines = [`**${G.length} pracs**, ${Object.keys(T).length} pilots, ${new Date(Date.parse(G[0].at)).toISOString().slice(11, 16)}–${new Date(Date.parse(G[G.length - 1].at)).toISOString().slice(11, 16)} UTC`, "",
    `⭐ **Star of the session:** ${link(nm[star])}${mvp[star] ? ` (MVP ${mvp[star]}×)` : ""}, ${T[star].w}–${T[star].g - T[star].w}`];
  if (T[up].d > 0) lines.push(`📈 **Biggest gain:** ${link(nm[up])} +${T[up].d}`);
  if (T[down].d < 0) lines.push(`📉 **Toughest night:** ${link(nm[down])} ${T[down].d}`);
  const iron = by(k => T[k].g)[0]; lines.push(`🏃 **Most games:** ${link(nm[iron])} ${T[iron].g}`);
  lines.push("", `Full box scores on the [Playbook](${SITE}#prac)`);
  await post({ title: "Session wrap-up", description: lines.join("\n"), color: 0xffd400 }); log("posted wrap-up:", G.length, "games");
}
async function checkResults(force) {
  const X = results(); if (!X) return;
  if (!force && Date.now() - R.at < RESULT_S * 1000) return;
  R.at = Date.now();
  const L = await X.get("/matches?type=svs-4v4"), ids = ((L && L.matches) || []).filter(m => m.gameType === "svs-4v4").map(m => +String(m.matchId).split("-").pop()).filter(n => n > 0);
  if (!ids.length) return;
  if (R.last == null) {
    R.last = Math.max(...ids); log("results from game", R.last);
    // catch up: open bets on games that ended while no watcher was running (e.g. a restart) are settled now, no posts here
    for (const id of ids.filter(n => n > R.last - 12).sort((a, b) => a - b)) {
      try { const res = X.toGame(await X.get("/matches/svs-4v4-" + id)); if (res.g && res.g.P.length === 8) { R.done.push({ ...res.g, id }); if (await BET.settle({ ...res.g, id }, res.feed) === "retry") R.retry[id] = { n: 1, at: Date.now() + 120000 }; } } catch (e) {}
    }
    return;
  }
  // bets waiting for a complete kill feed (deciding kill): re-read the game every 2 min, settle anyway after 6 tries
  for (const [id, w] of Object.entries(R.retry)) { if (Date.now() < w.at) continue;
    try { const res = X.toGame(await X.get("/matches/svs-4v4-" + id)); if (res.g) { const g0 = { ...res.g, id: +id }; try { g0.gameMvp = await BET.gameMvp(+id); } catch (e) {}
      if (await BET.settle(g0, res.feed, w.n >= 6) === "retry") { w.n++; w.at = Date.now() + 120000; } else delete R.retry[id]; } } catch (e) { w.n++; w.at = Date.now() + 120000; if (w.n > 8) delete R.retry[id]; } }
  ids.filter(n => n > R.last).forEach(n => { if (!R.wait[n]) R.wait[n] = 0; });
  for (const id of Object.keys(R.wait).map(Number).sort((a, b) => a - b)) {
    let res; try { res = X.toGame(await X.get("/matches/svs-4v4-" + id)); } catch (e) { res = /^404 /.test(e.message) ? { skip: true } : { pending: true }; }
    if (res.g && res.g.P.length === 8) { const g0 = { ...res.g, id }; try { g0.gameMvp = await BET.gameMvp(id); } catch (e) {} const g = asPreview(g0), e = X.embed(g, ALIASES || {}, res.feed); R.games.push(g); R.done.push(g0); R.done = R.done.slice(-30); LIVE.list.shift(); e.description += series(g); await post(e); log("posted result:", id, res.g.score.join("-")); try { await streakEnd(g); } catch (x) { log("streak end:", x.message); } delete R.wait[id]; try { if (await BET.settle(g0, res.feed) === "retry") R.retry[id] = { n: 1, at: Date.now() + 120000 }; } catch (e) { log("betting:", e.message); } }
    else if (res.skip || res.g || ++R.wait[id] > RESULT_TRIES) delete R.wait[id];
    R.last = Math.max(R.last, id);
  }
}

/* ---------- welcome: new server members, matched to the prac ladder ---------- */
const WL = { since: Date.now(), done: new Set(), at: 0, off: false };
const TIERS_ALL = TIERS;
async function checkWelcome(I) {
  if (!GUILD || !WELCOME || WL.off || Date.now() - WL.at < WELCOME_S * 1000) return;
  WL.at = Date.now();
  let after = "0", fresh = [];
  for (let page = 0; page < 20; page++) {
    let L; try { L = await dget(`/guilds/${GUILD}/members?limit=1000&after=${after}`); }
    catch (e) { if (/403|401/.test(e.message)) { WL.off = true; log("welcome off: turn on Server Members Intent for the bot (" + e.message + ")"); } else log("welcome:", e.message); return; }
    if (!L || !L.length) break;
    L.forEach(m => { const t = Date.parse(m.joined_at || 0); if (m.user && !m.user.bot && t > WL.since && !WL.done.has(m.user.id)) fresh.push(m); });
    after = L[L.length - 1].user.id; if (L.length < 1000) break;
  }
  for (const m of fresh.slice(0, 5)) {
    WL.done.add(m.user.id);
    const names = [m.nick, m.user.global_name, m.user.username].filter(Boolean);
    const sq = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
    let hit = null;
    for (const n of names) { const o = I.pl[I.key(n)]; if (o && o.g) { hit = { ...o, n: o.n || n }; break; } }
    if (!hit) for (const n of names) { const k = Object.keys(I.pl).find(k => sq(k) && sq(k) === sq(n)); if (k && I.pl[k].g) { hit = { ...I.pl[k], n: I.pl[k].n }; break; } }
    const who = names[0] || "pilot", lines = [];
    if (hit) {
      const tier = hit.rating != null ? TIERS_ALL[tierOf(hit.rating)][0] : null;
      lines.push(`You are already on the prac ladder as ${link(hit.n)}${hit.rank ? `: **#${hit.rank}**` : ""}${tier ? ` · **${tier}**` : ""}${hit.rating != null ? ` (rating ${hit.rating})` : ""} · ${hit.g} pracs logged.`);
      lines.push("", `📊 Your stats, card and progress: [playbook.ssrl.gg](${SITE}#player/${encodeURIComponent(hit.n)})`);
    } else {
      lines.push("Every Standard Fours prac you play is logged on the **Playbook**: ladder, stats, your own pilot card and progress.");
      lines.push("", `📊 [playbook.ssrl.gg](${SITE}) · 🏆 [prac ladder](${SITE}#hub)`, "Tip: use your in-game name as your server nickname, so your stats are easy to find.");
    }
    lines.push("", "🎮 New to 4v4? Check #how-to-play, then jump into a prac.");
    try { await post({ title: `👋 Welcome, ${who}!`, url: SITE, description: lines.join("\n"), color: 0x3ad17a, footer: { text: "playbook.ssrl.gg" } }, WELCOME,
      { content: `<@${m.user.id}>`, allowed_mentions: { users: [m.user.id] } }); log("welcomed:", who, hit ? "(on ladder)" : ""); }
    catch (e) { log("welcome post:", e.message); }
  }
}

/* ---------- online alert: the zone is filling up and no 4v4 is running ---------- */
// only when the zone is really filling up: armed only after the count has been low (a restart mid-session starts disarmed),
// the count must be rising (3+ above its lowest of the last 30 min) and no prac may have ended in the last 45 min
const AL = { at: 0, armed: false, last: 0, lastStart: 0, hist: [] };
async function checkAlert(I) {
  if (!ALERT || Date.now() - AL.at < ALERT_S * 1000) return;
  AL.at = Date.now();
  let n; try { const r = await fetch("https://auth.subspacereloaded.com/playercount", { headers: { "User-Agent": "premier-playbook-preview/1.0" }, signal: AbortSignal.timeout(15000) }); n = +(await r.json()).playercount; } catch (e) { return; }
  if (!isFinite(n)) return;
  AL.hist.push([Date.now(), n]); AL.hist = AL.hist.filter(x => Date.now() - x[0] < 30 * 6e4);
  if (n <= ALERT_RESET) { AL.armed = true; return; }
  const low = Math.min(...AL.hist.map(x => x[1])); if (n < low + 3) return;
  const lastEnd = I && I.M && I.M.length ? Math.max(...I.M.slice(-20).map(m => Date.parse(String(m.at || "").replace(/Z$/, ":00Z")) || 0)) : 0;
  if (Date.now() - lastEnd < 45 * 6e4) return;
  if (!AL.armed || n < ALERT_AT || Date.now() - AL.last < ALERT_COOL_H * 36e5 || Date.now() - AL.lastStart < ALERT_QUIET_MIN * 6e4) return;
  AL.armed = false; AL.last = Date.now();
  const extra = ALERT_ROLE ? { content: `<@&${ALERT_ROLE}>`, allowed_mentions: { roles: [ALERT_ROLE] } } : {};
  try { await post({ title: `🟢 ${n} pilots online on Subspace`, url: SITE + "#hub", color: 0x3ad17a, footer: { text: "playbook.ssrl.gg · online count from Subspace" },
    description: `The zone is filling up: a good moment for a **4v4 prac**. Log in and join!\n\n🏆 See where you stand: [prac ladder](${SITE}#hub)` }, ALERT, extra); log("alert:", n, "online"); }
  catch (e) { log("alert post:", e.message); }
}

/* ---------- #prac-alerts: high-level prac starting, two or more pracs running at once ---------- */
const LIVE = { list: [], hq: 0, busy: 0, title: 0, streak: {} };
// a finished game: streaks of pilots who lost end here; their streak post is edited to say so (no new post)
async function streakEnd(g) {
  const lostSide = g.win === "A" ? "B" : "A";
  for (const r of g.P || []) { const k = BET.keyOf ? BET.keyOf(r[0]) : String(r[0]).toLowerCase(), S = LIVE.streak[k]; if (!S) continue;
    if (r[1] !== lostSide) continue;
    await editKept(S.id, { title: `🧊 Streak ended: ${S.name} (${S.st} wins in a row)`, url: SITE + "#player/" + encodeURIComponent(S.name), color: 0x5b9bff,
      description: `${link(S.name)}'s run of **${S.st} straight wins** ended in prac #${g.id} (${(g.score || []).join("–")}).` }, ALERT).catch(() => {});
    delete LIVE.streak[k]; log("streak ended:", S.name, S.st); }
}
const STREAK_ALERT = 5, TITLE_COOL_MIN = 60;
async function liveAlerts(mt, I) {
  if (!ALERT) return;
  const now = Date.now();
  LIVE.list = LIVE.list.filter(t => now - t < LIVE_MAX_MIN * 6e4); LIVE.list.push(now);
  const r = n => { const o = I.pl[I.key(n)]; return o && o.rating != null ? o.rating : null; };
  const all = [...mt.A, ...mt.B], R8 = all.map(r), known = R8.filter(v => v != null);
  const avg = known.length === all.length ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : null;
  const ra = mt.A.map(r), rb = mt.B.map(r), av = L => L.reduce((a, b) => a + b, 0) / L.length;
  const pa = ra.every(v => v != null) && rb.every(v => v != null) ? Math.round(100 / (1 + Math.pow(10, -(av(ra) - av(rb)) / SCALE))) : null;
  const team = L => L.map(n => link(n) + (r(n) != null ? " " + r(n) : "")).join(" · ");
  if (avg != null && avg >= HQ_AVG && now - LIVE.hq > HQ_COOL_MIN * 6e4) {
    LIVE.hq = now;
    const top = all.filter(n => (r(n) || 0) >= 400).length;
    await post({ title: `⭐ High-level prac starting · average rating ${avg}`, url: SITE + "#hub", color: 0xffd400, footer: { text: "playbook.ssrl.gg · spectate it in the zone" },
      description: `**Team A:** ${team(mt.A)}\n**Team B:** ${team(mt.B)}\n\n${pa != null ? `Win chance **${pa}% – ${100 - pa}%**` : ""}${top ? ` · ${top} Grandmaster+ pilot${top === 1 ? "" : "s"}` : ""}\n👀 Worth spectating: log in and watch live.` }, ALERT);
    log("alert: high-level prac", avg);
  }
  // title match: ladder #1 and #2 on opposite sides
  const rk = n => { const o = I.pl[I.key(n)]; return o && o.rank ? +o.rank : null; };
  const one = all.find(n => rk(n) === 1), two = all.find(n => rk(n) === 2);
  if (one && two && mt.A.includes(one) !== mt.A.includes(two) && now - LIVE.title > TITLE_COOL_MIN * 6e4) {
    LIVE.title = now;
    await post({ title: "👑 Title match: #1 vs #2", url: SITE + "#hub", color: 0xffd400, footer: { text: "playbook.ssrl.gg · spectate it in the zone" },
      description: `${link(one)} (#1, ${r(one)}) and ${link(two)} (#2, ${r(two)}) are on opposite teams.\n\n**Team A:** ${team(mt.A)}\n**Team B:** ${team(mt.B)}${pa != null ? `\n\nWin chance **${pa}% – ${100 - pa}%**` : ""}` }, ALERT);
    log("alert: title match");
  }
  // streak on the line: ONE post per streak (at STREAK_ALERT wins), edited as the streak grows; edited again when it ends (streakEnd)
  for (const n of all) { const o = I.pl[I.key(n)], st = o ? o.streak : 0, k = I.key(n);
    if (st < STREAK_ALERT) continue; const S = LIVE.streak[k];
    if (S && S.st === st) continue;
    const emb = { title: `🔥 Streak on the line: ${n} (${st} wins in a row)`, url: SITE + "#player/" + encodeURIComponent(o.n || n), color: 0xff7a1a, footer: { text: "playbook.ssrl.gg · this post updates while the streak lasts" },
      description: `${link(n)} has won **${st} pracs in a row**. Can ${mt.A.includes(n) ? "Team B" : "Team A"} stop it?\n\n**Team A:** ${team(mt.A)}\n**Team B:** ${team(mt.B)}` };
    if (S && S.id && st > S.st && await editKept(S.id, emb, ALERT).catch(() => false)) { S.st = st; S.name = n; log("alert: streak updated", n, st); continue; }
    LIVE.streak[k] = { st, name: n, id: await postKeep(emb, ALERT).catch(e => { log("streak post:", e.message); return null; }) };
    log("alert: streak", n, st); }
  if (LIVE.list.length >= 2 && now - LIVE.busy > BUSY_COOL_MIN * 6e4) {
    LIVE.busy = now;
    await post({ title: `🔥 ${LIVE.list.length} pracs running at once`, url: SITE + "#prac", color: 0xff7a1a, footer: { text: "playbook.ssrl.gg" },
      description: `The zone is busy: **${LIVE.list.length} Standard Fours games** on right now, so the queue moves fast.\nJump in and you will be in the next one. Results and previews: #prac-preview` }, ALERT);
    log("alert: busy", LIVE.list.length);
  }
}

// heartbeat for scripts/watchdog.js: credits_settings key preview_heartbeat (every 5 min, and at once on an error)
const HB = { at: 0, v: { started: new Date().toISOString(), lastMsg: null, lastStart: null, err: null, errAt: null } };
async function beat(err, force) {
  const U = (process.env.SUPABASE_URL || "").replace(/\/$/, ""), K = process.env.SUPABASE_SERVICE_KEY || ""; if (!U || !K) return;
  if (err) { HB.v.err = String(err).slice(0, 200); HB.v.errAt = new Date().toISOString(); }
  if (!force && !err && Date.now() - HB.at < 5 * 6e4) return; HB.at = Date.now();
  const h = { apikey: K, "content-type": "application/json", prefer: "resolution=merge-duplicates,return=minimal" }; if (!K.startsWith("sb_")) h.authorization = "Bearer " + K;
  try { await fetch(U + "/rest/v1/credits_settings?on_conflict=key", { method: "POST", headers: h, signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ key: "preview_heartbeat", value: { ...HB.v, at: new Date().toISOString() }, note: "last sign of life from the Prac preview watcher (scripts/preview.js)" }) }); } catch (e) {}
}
async function loop(minutes) {
  if (!TOKEN || !CHANNEL || !HOOK) { log("missing secrets:", [!TOKEN && "DISCORD_BOT_TOKEN", !CHANNEL && "DISCOBOT_CHANNEL_ID", !HOOK && "PREVIEW_WEBHOOK"].filter(Boolean).join(", "), "- nothing to do"); return; }
  const end = Date.now() + minutes * 6e4;
  let I = await loadData(), at = Date.now(); log("data ready:", I.n, "pracs,", Object.keys(I.pl).length, "pilots");
  // start from the newest message: nothing older is previewed
  let first = null; while (first === null) first = await dget(`/channels/${CHANNEL}/messages?limit=1`);
  let last = first[0] ? first[0].id : "0", seen = 0, sent = 0, empty = 0;
  try { const me = await dget("/users/@me"); SELF.id = me && me.id; } catch (e) {}
  BET.keyOf = n => I.key(n);   // in-game names (aliases too) → main pilot
  let BET_CH = process.env.BETTING_CHANNEL_ID || "", betLast = "0";
  if (BET_CH) { try { const b0 = await dget(`/channels/${BET_CH}/messages?limit=1`); betLast = b0 && b0[0] ? b0[0].id : "0"; } catch (e) { log("#betting not readable by the bot:", e.message); BET_CH = ""; } }
  log("watching channel from message", last);
  HB.v.err = null; await beat(null, true);
  while (Date.now() < end) {
    await sleep((Object.values(BET._B.open).some(x => x.status === "open") ? 4 : POLL_S) * 1000);
    try { await BET.tick(); } catch (e) { log("betting:", e.message); }
    if (AL.lastStart) HB.v.lastStart = new Date(AL.lastStart).toISOString(); await beat();
    try {
      if (Date.now() - at > DATA_MIN * 6e4) { try { I = await loadData(); } catch (e) {} at = Date.now(); BET.keyOf = n => I.key(n); }
      try { await checkResults(false); } catch (e) { log("results:", e.message); }
      try { await checkWelcome(I); } catch (e) { log("welcome:", e.message); }
      try { await checkAlert(I); } catch (e) { log("alert:", e.message); }
      try { const lg = R.games[R.games.length - 1]; if (lg && Date.now() - Date.parse(lg.at) > SESSION_GAP * 6e4 && !Object.keys(R.wait).length) await wrapUp(results()); } catch (e) { log("wrap-up:", e.message); }
      if (BET_CH) { try { const BL = await dget(`/channels/${BET_CH}/messages?after=${betLast}&limit=50`); if (BL && BL.length) { BL.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1)); betLast = BL[BL.length - 1].id; for (const bm of BL) { try { await BET.discordCmd(bm); } catch (e) { log("betting:", e.message); } } } } catch (e) { if (/403|404/.test(e.message)) { log("#betting not readable by the bot:", e.message); BET_CH = ""; } } }
      const L = await dget(`/channels/${CHANNEL}/messages?after=${last}&limit=100`); if (!L || !L.length) continue;
      L.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1)); last = L[L.length - 1].id; seen += L.length; HB.v.lastMsg = L[L.length - 1].timestamp || new Date().toISOString(); HB.v.err = null;
      for (const m of L) {
        try { if (await BET.discordCmd(m)) continue; } catch (e) { log("betting:", e.message); }
        const t = textOf(m); if (!t) { empty++; continue; }
        for (const line of t.split("\n")) {
          // game chat / kill lines only from the relay (a bot that is not this watcher): a Discord user typing "Captor> !bet A 100"
          // as a normal message must never count as Captor betting in game
          if (m.author && m.author.bot && m.author.id !== SELF.id) { try { await BET.line(line, m); } catch (e) { log("betting:", e.message); } }
          if (!/match started/i.test(line)) continue;
          const mt = parse(line); if (!mt) { log("could not read:", line.slice(0, 120)); continue; }
          if (!QUEUES.test(mt.queue)) continue;
          AL.lastStart = Date.now();
          R.starts.push({ A: mt.A.map(x => x.toLowerCase()), B: mt.B.map(x => x.toLowerCase()), t: Date.now() }); R.starts = R.starts.filter(x => Date.now() - x.t < 3 * 36e5).slice(-20);
          try { await checkResults(true); } catch (e) {}   // the last game's result goes out before the next preview
          const IF = freshI(I);   // streaks and ratings including the games of the last minutes (prac.json lags a few minutes)
          try { await BET.open(mt, IF, m); } catch (e) { log("betting:", e.message); }
          await post(build(mt, IF)); sent++;
          try { await liveAlerts(mt, IF); } catch (e) { log("live alert:", e.message); } log("posted preview:", mt.A.join(", "), "vs", mt.B.join(", "));
        }
      }
      if (empty > 20 && !sent && empty === seen) { log("messages arrive without text: turn on Message Content Intent for the bot"); empty = 0; seen = 0; }
    } catch (e) { log("error:", e.message); await beat(e.message); await sleep(15000); }
  }
  log("done:", sent, "previews,", seen, "messages read");
}

(async () => {
  const a = process.argv.slice(2);
  if (a[0] === "--test") { const I = await loadData(), mt = parse(a[1] || ""); if (!mt) return console.log("could not read that line"); const e = build(mt, I); console.log(e.title + "\n" + e.description); return; }
  if (a[0] === "--loop") return loop(+a[1] || 340);
  console.log('usage: node scripts/preview.js --loop [minutes] | --test "Match started · svs-4v4 · a, b vs c, d"');
})().catch(async e => { console.error("preview failed:", e.message); await beat("stopped: " + e.message, true); process.exit(1); });
