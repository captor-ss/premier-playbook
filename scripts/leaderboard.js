#!/usr/bin/env node
/* Daily prac ladder post for Discord (#leaderboard).
   Once a day, after POST_HOUR UTC, posts the prac ladder: the top 10 with their movement since the
   last post, the biggest rank hops inside the top 100, pilots reaching a new tier and new names on
   the ladder, who is hot and cold over 7 days, prac milestones and first top-10 entries. Mondays add
   a weekly section (most pracs, best KDA, best win %, duo, rivalry, upset, ship meta, rookie watch, records); the first of the month
   adds the month (Challenger and Grandmaster list, everyone who climbed a tier). Ladder data comes from prac.json
   (pracAll, refreshed by prac_sync.js). Snapshots are kept in leaderboard_state.json.

   Env:  LEADERBOARD_WEBHOOK  webhook URL of the #leaderboard channel (GitHub secret). Without it the
                              script only logs the post (dry run) and still records the snapshot.
         DRY=1                log only, do not save the state
         FORCE=1              post now even if today's board was already posted
         NOW=<ISO time>       pretend it is this moment (for testing)
   No dependencies: Node 18+ (built-in fetch). */
const { linkify } = require("./discord_link.js");
const fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, "..");
const PRAC = path.join(ROOT, "prac.json"), STATE = path.join(ROOT, "leaderboard_state.json");
const SITE = "https://playbook.ssrl.gg/";
const HOOK = process.env.LEADERBOARD_WEBHOOK || "", DRY = process.env.DRY === "1", FORCE = process.env.FORCE === "1";
const NOW = process.env.NOW ? Date.parse(process.env.NOW) : Date.now();

const POST_HOUR = 9;          // UTC; 11:00 in Finland in winter
const TOP = 10;               // rows in the top list
const HOPS = 5, HOP_MIN = 5;  // rank hops listed, and the smallest hop that counts (places)
const HOP_RANGE = 100;        // only ranks inside the top 100 move on the board
const WEEK_DAY = 1;           // Monday: add the week's climbers
const KEEP_DAYS = 9;
const HOT = 3, HOT_GAMES = 5;      // hot/cold: rows each way, pracs in 7 days needed
const MILES = [100, 250, 500, 1000, 1500, 2000, 3000, 5000];
const WK_GAMES = 10, DUO_GAMES = 5, ROOKIE = 50;
const DATA = path.join(ROOT, "data.json");
const TIERS = [["Iron", 0], ["Bronze", 100], ["Silver", 150], ["Gold", 200], ["Platinum", 250], ["Diamond", 300], ["Master", 350], ["Grandmaster", 400], ["Challenger", 450]];
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), "leaderboard:", ...a);
const md = s => String(s).replace(/([\\*_~`|>\[\]()])/g, "\\$1");
const link = n => `[**${md(n)}**](${SITE}#player/${encodeURIComponent(n)})`;
const day = t => new Date(t).toISOString().slice(0, 10);
const tierOf = r => { let i = 0; TIERS.forEach((t, k) => { if (r >= t[1]) i = k; }); return i; };
const arrow = d => d > 0 ? `▲${d}` : d < 0 ? `▼${-d}` : "–";

// prac quality, same formula as the Playbook's Prac quality meter: 40 % finished to 12, 40 % competitive
// (won by 5 or less), 20 % teamwork (assists per kill, 1.6 = full marks)
function quality(L) {
  if (L.length < 5) return null;
  const fin = L.filter(m => !m.ff), mar = fin.map(m => Math.abs((m.score || [0, 0])[0] - (m.score || [0, 0])[1]));
  let k = 0, a = 0; L.forEach(m => m.P.forEach(r => { k += +r[2] || 0; a += +r[4] || 0; }));
  const finP = fin.length / L.length * 100, compP = fin.length ? mar.filter(x => x <= 5).length / fin.length * 100 : 0, blowP = fin.length ? mar.filter(x => x >= 8).length / fin.length * 100 : 0;
  const apk = k ? a / k : 0, team = Math.min(100, apk / 1.6 * 100);
  return { n: L.length, finP, compP, blowP, apk, q: Math.round(.4 * finP + .4 * compP + .2 * team) };
}
const qLine = (lab, Q, P) => {
  const ar = (a, b) => b == null ? "" : a > b + .5 ? ` ▲${Math.round(a - b)}` : a < b - .5 ? ` ▼${Math.round(b - a)}` : " =";
  return `🩺 **${lab}: ${Q.q}**${P ? ar(Q.q, P.q) : ""} · ${Q.n} pracs · ${Math.round(Q.compP)}% competitive${P ? ar(Q.compP, P.compP) : ""} · ${Math.round(Q.finP)}% finished${P ? ar(Q.finP, P.finP) : ""} · ${Math.round(Q.blowP)}% blowouts · ${Q.apk.toFixed(2)} assists/kill`;
};

function main() {
  if (!fs.existsSync(PRAC)) return log("no prac.json");
  const P = JSON.parse(fs.readFileSync(PRAC, "utf8"));
  let AL = {}; try { Object.entries(JSON.parse(fs.readFileSync(DATA, "utf8")).aliases || {}).forEach(([k, v]) => AL[k.toLowerCase()] = v); } catch (e) {}
  const nameOf = n => AL[String(n).toLowerCase()] || n, key = n => nameOf(n).toLowerCase();
  const L = (P.pracAll || []).filter(x => x && x.p && x.r != null && x.rank).sort((a, b) => a.rank - b.rank);
  if (L.length < TOP) return log("ladder too short:", L.length);
  const M = (P.pracMatches || []).filter(m => m && Array.isArray(m.P) && m.at);
  let S = null; try { S = JSON.parse(fs.readFileSync(STATE, "utf8")); } catch (e) {}
  if (!S) S = { v: 2, posted: null, snaps: {} };
  const today = day(NOW), hour = new Date(NOW).getUTCHours(), dow = new Date(NOW).getUTCDay(), dom = new Date(NOW).getUTCDate();
  const snap = {}; L.forEach(x => { snap[x.p.toLowerCase()] = [x.rank, +x.r, x.p]; });
  if (!FORCE && (S.posted === today || hour < POST_HOUR)) return;
  const nowIso = new Date(NOW).toISOString();
  const seenTop = !!S.ever10; S.ever10 = S.ever10 || [];
  const ym = today.slice(0, 7);

  const days = Object.keys(S.snaps).filter(d => d < today).sort();
  const lastDay = days[days.length - 1], prev = lastDay ? S.snaps[lastDay] : null;
  const wkDay = days.filter(d => (Date.parse(today) - Date.parse(d)) / 864e5 >= 6).pop() || days[0];
  const week = wkDay ? S.snaps[wkDay] : null;
  const ago = (snp, x) => snp && snp[x.p.toLowerCase()];

  // per-player games, kills, deaths, assists, wins in a time window
  const stats = from => { const T = {};
    M.filter(m => m.at >= from && m.at <= nowIso).forEach(m => m.P.forEach(r => {
      const k = key(r[0]), t = T[k] = T[k] || { n: nameOf(r[0]), g: 0, w: 0, K: 0, D: 0, A: 0 };
      t.g++; t.K += +r[2] || 0; t.D += +r[3] || 0; t.A += +r[4] || 0; if (r[1] === m.win) t.w++; }));
    return T; };
  const count = until => { const C = {}; M.forEach(m => { if (m.at <= until) m.P.forEach(r => { const k = key(r[0]); C[k] = (C[k] || 0) + 1; }); }); return C; };
  const disp = k => (L.find(x => key(x.p) === k) || {}).p || k;

  const out = [];
  out.push(prev ? `Movement since ${lastDay}.` : "First board: movement shows from tomorrow.");
  out.push("", "**🏆 Top 10**");
  L.slice(0, TOP).forEach(x => {
    const was = ago(prev, x) ? ago(prev, x)[0] : null;
    const mv = !prev ? "" : was == null || was > HOP_RANGE ? " 🆕" : ` ${arrow(was - x.rank)}`;
    out.push(`\`#${String(x.rank).padStart(2)}\` ${link(x.p)} · ${x.r} · ${TIERS[tierOf(x.r)][0]}${mv}`);
  });
  if (prev) {
    const hops = L.filter(x => x.rank <= HOP_RANGE && ago(prev, x)).map(x => ({ x, d: ago(prev, x)[0] - x.rank, dr: x.r - ago(prev, x)[1] }));
    const up = hops.filter(h => h.d >= HOP_MIN).sort((a, b) => b.d - a.d || a.x.rank - b.x.rank).slice(0, HOPS);
    if (up.length) { out.push("", "**🚀 Biggest rank hops**"); up.forEach(h => out.push(`${link(h.x.p)} #${h.x.rank + h.d} → #${h.x.rank} (▲${h.d}, ${h.dr >= 0 ? "+" : ""}${h.dr} rating)`)); }
    const tiers = L.filter(x => ago(prev, x) && tierOf(x.r) > tierOf(ago(prev, x)[1]) && tierOf(x.r) >= 3);
    if (tiers.length) { out.push("", "**📈 New tier**", tiers.slice(0, 8).map(x => `${link(x.p)} → ${TIERS[tierOf(x.r)][0]}`).join(" · ")); }
    const fresh = L.filter(x => !ago(prev, x));
    if (fresh.length) out.push("", "**👋 New on the ladder**", fresh.slice(0, 8).map(x => `${link(x.p)} (#${x.rank})`).join(" · "));
  }
  // hot and cold: rating change against the snapshot about a week ago, active pilots only
  if (week && wkDay !== today) {
    const G = stats(new Date(NOW - 7 * 864e5).toISOString());
    const T = L.filter(x => ago(week, x) && (G[key(x.p)] || {}).g >= HOT_GAMES).map(x => ({ x, dr: x.r - ago(week, x)[1], g: G[key(x.p)].g }));
    const hot = T.filter(t => t.dr > 0).sort((a, b) => b.dr - a.dr).slice(0, HOT), cold = T.filter(t => t.dr < 0).sort((a, b) => a.dr - b.dr).slice(0, HOT);
    if (hot.length || cold.length) {
      out.push("", `**🔥 Hot / 🧊 Cold** (since ${wkDay})`);
      hot.forEach(t => out.push(`🔥 ${link(t.x.p)} +${t.dr} in ${t.g} pracs`));
      cold.forEach(t => out.push(`🧊 ${link(t.x.p)} ${t.dr} in ${t.g} pracs`));
    }
  }
  // milestones since the last post, and first time in the top 10
  const mil = [];
  if (S.postedAt) { const a = count(S.postedAt), b = count(nowIso);
    Object.keys(b).forEach(k => { const g = MILES.filter(v => (a[k] || 0) < v && b[k] >= v).pop(); if (g) mil.push(`🎖️ ${link(disp(k))} reached **${g} pracs**`); }); }
  const e10 = new Set(S.ever10);
  L.slice(0, TOP).forEach(x => { const k = key(x.p); if (!e10.has(k)) { if (seenTop) mil.push(`🔟 ${link(x.p)} is in the top 10 for the first time (#${x.rank})`); e10.add(k); } });
  S.ever10 = [...e10];
  if (mil.length) out.push("", "**🎖️ Milestones**", ...mil.slice(0, 8));
  const embeds = [{ title: `Prac ladder · ${today}`, url: SITE + "#hub", description: out.join("\n").slice(0, 2600), color: 0xffd400 }];

  // Monday: the week in pracs
  if (dow === WEEK_DAY) {
    const W = stats(new Date(NOW - 7 * 864e5).toISOString()), A = Object.values(W), w = [];
    const most = A.sort((a, b) => b.g - a.g).slice(0, 3);
    if (most.length) w.push("**Most pracs:** " + most.map(t => `${link(t.n)} ${t.g}`).join(" · "));
    const q = A.filter(t => t.g >= WK_GAMES);
    const kda = q.map(t => ({ t, v: (t.K + t.A) / Math.max(1, t.D) })).sort((a, b) => b.v - a.v).slice(0, 3);
    if (kda.length) w.push(`**Best KDA** (${WK_GAMES}+ pracs): ` + kda.map(o => `${link(o.t.n)} ${o.v.toFixed(2)}`).join(" · "));
    const wr = q.map(t => ({ t, v: t.w / t.g })).sort((a, b) => b.v - a.v || b.t.g - a.t.g).slice(0, 3);
    if (wr.length) w.push(`**Best win %** (${WK_GAMES}+ pracs): ` + wr.map(o => `${link(o.t.n)} ${Math.round(o.v * 100)}% (${o.t.w}-${o.t.g - o.t.w})`).join(" · "));
    const D = {}, from = new Date(NOW - 7 * 864e5).toISOString();
    M.filter(m => m.at >= from && m.at <= nowIso).forEach(m => ["A", "B"].forEach(sd => {
      const ns = [...new Set(m.P.filter(r => r[1] === sd).map(r => nameOf(r[0])))].sort();
      for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) { const k = ns[i] + "|" + ns[j], d = D[k] = D[k] || { a: ns[i], b: ns[j], g: 0, w: 0 }; d.g++; if (sd === m.win) d.w++; } }));
    const duo = Object.values(D).filter(d => d.g >= DUO_GAMES).sort((a, b) => b.w / b.g - a.w / a.g || b.g - a.g)[0];
    if (duo) w.push(`**Duo of the week:** ${link(duo.a)} + ${link(duo.b)} ${duo.w}-${duo.g - duo.w} together`);
    // records: best single prac of the week against everything before it
    const best = (list, i) => list.reduce((b, m) => m.P.reduce((bb, r) => (+r[i] || 0) > bb.v ? { v: +r[i] || 0, n: nameOf(r[0]), d: m.date } : bb, b), { v: -1 });
    [["kills", 2], ["assists", 4], ["solo kills", 16]].forEach(([lab, i]) => {
      const thisW = best(M.filter(m => m.at >= from && m.at <= nowIso), i), before = best(M.filter(m => m.at < from), i);
      if (thisW.v > 0 && before.v >= 0 && thisW.v > before.v) w.push(`📜 **New record:** ${link(thisW.n)} ${thisW.v} ${lab} in one prac (${thisW.d}; old ${before.v})`);
    });
    const WM = M.filter(m => m.at >= from && m.at <= nowIso);
    // rivalry: the two pilots who met most often on opposite sides
    const R = {};
    WM.forEach(m => { const a = [...new Set(m.P.filter(r => r[1] === "A").map(r => nameOf(r[0])))], b = [...new Set(m.P.filter(r => r[1] === "B").map(r => nameOf(r[0])))];
      a.forEach(x => b.forEach(y => { const [p, q] = [x, y].sort(), k = p + "|" + q, o = R[k] = R[k] || { p, q, g: 0, wp: 0 }; o.g++; if ((m.win === "A") === (p === x)) o.wp++; })); });
    const riv = Object.values(R).sort((a, b) => b.g - a.g || Math.abs(a.wp * 2 - a.g) - Math.abs(b.wp * 2 - b.g))[0];
    if (riv && riv.g >= DUO_GAMES) w.push(`⚔️ **Rivalry of the week:** ${link(riv.p)} vs ${link(riv.q)}, ${riv.g} times: ${riv.wp}–${riv.g - riv.wp}`);
    // upset: the lowest pre-game win chance that still won
    const pre = r => r[14] != null ? +r[14] - (+r[15] || 0) : null, av = L => { const v = L.map(pre).filter(x => x != null); return v.length === 4 ? v.reduce((a, b) => a + b, 0) / 4 : null; };
    const ups = WM.map(m => { const ra = av(m.P.filter(r => r[1] === "A")), rb = av(m.P.filter(r => r[1] === "B")); if (ra == null || rb == null) return null;
      const pa = 1 / (1 + Math.pow(10, -(ra - rb) / 240)); return { m, p: m.win === "A" ? pa : 1 - pa }; }).filter(Boolean).sort((a, b) => a.p - b.p)[0];
    if (ups && ups.p < 0.4) { const sc = ups.m.score || [], wl = ups.m.win === "A" ? `${sc[0]}–${sc[1]}` : `${sc[1]}–${sc[0]}`;
      w.push(`😱 **Upset of the week:** ${ups.m.P.filter(r => r[1] === ups.m.win).map(r => link(nameOf(r[0]))).join(", ")} won ${wl} with a ${Math.round(ups.p * 100)}% chance (${ups.m.date})`); }
    // ship meta: each pilot's main ship in a game (most time in it), games and win %
    const SH = {};
    WM.forEach(m => { const len = (s => { const [a, b] = String(s || "0:0").split(":"); return +a * 60 + +b; })(m.dur) || 600;
      m.P.forEach(r => { const segs = (m.S || {})[r[0]]; if (!segs || !segs.length) return; const T = {};
        segs.forEach((g, i) => { T[g[1]] = (T[g[1]] || 0) + Math.max(0, (i + 1 < segs.length ? segs[i + 1][0] : len) - g[0]); });
        const ship = Object.keys(T).sort((a, b) => T[b] - T[a])[0], o = SH[ship] = SH[ship] || { g: 0, w: 0 }; o.g++; if (r[1] === m.win) o.w++; }); });
    const meta = Object.entries(SH).sort((a, b) => b[1].g - a[1].g), tot = meta.reduce((a, [, o]) => a + o.g, 0);
    if (meta.length) w.push("🚀 **Ship meta:** " + meta.slice(0, 5).map(([n, o]) => `${n} ${Math.round(o.g / tot * 100)}% · ${Math.round(o.w / o.g * 100)}% wins`).join(" | "));
    // rookie watch: pilots under ROOKIE pracs in total, most rating gained this week
    const all = count(nowIso), RK = {};
    WM.forEach(m => m.P.forEach(r => { const k = key(r[0]); if ((all[k] || 0) >= ROOKIE) return; const o = RK[k] = RK[k] || { n: nameOf(r[0]), g: 0, d: 0 }; o.g++; o.d += +r[15] || 0; }));
    const rk = Object.values(RK).filter(o => o.g >= 3 && o.d > 0).sort((a, b) => b.d - a.d).slice(0, 3);
    if (rk.length) w.push(`🌱 **Rookie watch** (under ${ROOKIE} pracs): ` + rk.map(o => `${link(o.n)} +${o.d} in ${o.g}`).join(" · "));
    // box-score leaders of the week (per prac averages, WK_GAMES+ pracs of 5+ minutes)
    const mn = v => { const [a, b] = String(v || "0").split(":").map(Number); return (a || 0) + (b || 0) / 60; };
    const BX = {};
    WM.forEach(m => m.P.forEach(r => { if (mn(r[13]) < 5) return; const k = key(r[0]), o = BX[k] = BX[k] || { n: nameOf(r[0]), g: 0, gun: 0, gn: 0, bomb: 0, bn: 0, rep: 0, dmg: 0, eff: 0 };
      o.g++; if (r[10] != null) { o.gun += +r[10]; o.gn++; } if (r[11] != null) { o.bomb += +r[11]; o.bn++; } o.rep += +r[5] || 0; o.dmg += +r[6] || 0; o.eff += +r[8] || 0; }));
    const BQ = Object.values(BX).filter(o => o.g >= WK_GAMES);
    const top = (f, fmt) => { const o = BQ.map(o => ({ o, v: f(o) })).filter(x => isFinite(x.v)).sort((a, b) => b.v - a.v)[0]; return o ? `${link(o.o.n)} ${fmt(o.v)}` : null; };
    const bl = [["🎯 Gun acc", top(o => o.gn ? o.gun / o.gn : NaN, v => Math.round(v) + "%")], ["💣 Bomb acc", top(o => o.bn ? o.bomb / o.bn : NaN, v => Math.round(v) + "%")],
      ["🛡️ Forced reps", top(o => o.rep / o.g, v => v.toFixed(1) + "/prac")], ["💥 Damage", top(o => o.dmg / o.g, v => Math.round(v) + "k/prac")], ["⚙️ Efficiency", top(o => o.eff / o.g, v => v.toFixed(2))]].filter(x => x[1]);
    if (bl.length) w.push(`📊 **Box-score leaders** (${WK_GAMES}+ pracs): ` + bl.map(x => `${x[0]} ${x[1]}`).join(" · "));
    { const iso = t => new Date(t).toISOString(), Q = quality(M.filter(m => m.at >= iso(NOW - 7 * 864e5) && m.at <= nowIso)), Pq = quality(M.filter(m => m.at >= iso(NOW - 14 * 864e5) && m.at < iso(NOW - 7 * 864e5)));
      if (Q) w.unshift(qLine("Prac quality this week", Q, Pq) + ` · [charts](${SITE}#prac)`); }
    if (w.length) embeds.push({ title: "Week in pracs", url: SITE + "#prac", description: w.join("\n").slice(0, 2500), color: 0x3ba7ff });
  }
  // first post of a month: the month that ended
  if (S.month && S.month.ym !== ym) {
    const m = [], top = L.filter(x => tierOf(x.r) >= 7);
    if (top.length) m.push("**Challenger & Grandmaster:** " + top.map(x => `${link(x.p)} ${x.r}`).join(" · "));
    const up = L.filter(x => ago(S.month.snap, x) && tierOf(x.r) > tierOf(ago(S.month.snap, x)[1])).sort((a, b) => b.r - a.r);
    if (up.length) m.push("**Climbed a tier this month:** " + up.slice(0, 25).map(x => `${link(x.p)} ${TIERS[tierOf(ago(S.month.snap, x)[1])][0]} → ${TIERS[tierOf(x.r)][0]}`).join(" · "));
    { const pm = S.month.ym, d0 = new Date(pm + "-01T00:00:00Z"), prevYm = new Date(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
      const Q = quality(M.filter(x => String(x.at).slice(0, 7) === pm)), Pq = quality(M.filter(x => String(x.at).slice(0, 7) === prevYm));
      if (Q) m.unshift(qLine(`Prac quality in ${pm}`, Q, Pq) + (Pq ? ` (vs ${prevYm})` : "") + ` · [charts](${SITE}#prac)`); }
    if (m.length) embeds.push({ title: `Month in review · ${S.month.ym}`, url: SITE + "#progress", description: m.join("\n").slice(0, 2000), color: 0xb36bff });
  }
  if (!S.month || S.month.ym !== ym) S.month = { ym, snap };
  embeds[embeds.length - 1].footer = { text: "playbook.ssrl.gg · daily ladder" };

  const body = { username: "Playbook", allowed_mentions: { parse: [] }, embeds };
  log("board for", today + ":"); embeds.forEach(e => { log("##", e.title); e.description.split("\n").forEach(l => log("  ", l)); });
  S.posted = today; S.postedAt = nowIso;
  const save = () => {
    S.snaps[today] = snap;
    Object.keys(S.snaps).forEach(d => { if ((Date.parse(today) - Date.parse(d)) / 864e5 > KEEP_DAYS) delete S.snaps[d]; });
    if (DRY) return log("DRY=1: state not saved");
    fs.writeFileSync(STATE, JSON.stringify(S));
  };
  if (!HOOK || DRY) { save(); return log(HOOK ? "dry run" : "no LEADERBOARD_WEBHOOK set: logged only"); }
  return fetch(HOOK, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(linkify(body)), signal: AbortSignal.timeout(20000) })
    .then(r => { if (!r.ok) throw new Error("Discord answered " + r.status); save(); log("posted"); })
    .catch(e => { console.error("leaderboard: post failed, will retry next round:", e.message); process.exitCode = 1; });
}
Promise.resolve().then(main).catch(e => { console.error("leaderboard failed:", e.message); process.exitCode = 1; });
