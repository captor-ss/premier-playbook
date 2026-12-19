#!/usr/bin/env node
/* "Your Playbook week": a weekly Discord DM from the bot to every pilot who linked their Discord account on the
   Playbook (approved pilot_claims). Sent on Mondays from SEND_HOUR UTC, about the week that just ended (Monday 00:00
   to Monday 00:00 UTC), and only to pilots who played at least one prac that week. It has: pracs and W–L, prac rating
   change and ladder rank change, K/D, kills, deaths, damage and gun accuracy against the pilot's own previous four
   weeks, the best game, best partner, longest win streak, one goal for next week and the Season Two sign-up status.
   Pilots turn it off by replying "stop" to the DM and back on with "start" (replies are read once an hour).
   State: credits_settings key weekly_dm  { wk, sent{name:1}, off[names], dm{name:{ch,msg}}, fail{name:code}, chkAt }.
   Env: DISCORD_BOT_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_KEY
        DRY=1      log the messages, send and save nothing        ONLY=<pilot>  just this pilot (with DRY or FORCE)
        FORCE=1    send now even outside Monday's window           NOW=<ISO>     pretend it is this moment
        LIMIT=<n>  DMs per run (default 12; the rest go in the next 5-minute round)
   No dependencies: Node 18+. */
const fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, "..");
const SITE = "https://playbook.ssrl.gg/";
const URL_ = (process.env.SUPABASE_URL || "").replace(/\/$/, ""), KEY = process.env.SUPABASE_SERVICE_KEY || "";
const TOKEN = process.env.DISCORD_BOT_TOKEN || "", DRY = process.env.DRY === "1", FORCE = process.env.FORCE === "1";
const ONLY = (process.env.ONLY || "").toLowerCase(), LIMIT = +process.env.LIMIT || 12;
const NOW = process.env.NOW ? Date.parse(process.env.NOW) : Date.now();
const SEND_HOUR = 15;             // UTC: 10 AM US Eastern, 5 PM Finland
const READY = 10;                 // pracs in 30 days that count as "ready" for the Season Two draft
const DRAFT = Date.parse("2027-01-16T01:00:00Z");   // Fri 15 Jan 2027, 8 PM ET
const TIERS = [["Iron", 0], ["Bronze", 100], ["Silver", 150], ["Gold", 200], ["Platinum", 250], ["Diamond", 300], ["Master", 350], ["Grandmaster", 400], ["Challenger", 450]];
const log = (...a) => console.log(new Date(NOW).toISOString().slice(11, 19), "your_week:", ...a);
const md = s => String(s).replace(/([\\*_~`|>\[\]()])/g, "\\$1");
const day = t => new Date(t).toISOString().slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const readJ = f => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8")); } catch (e) { return null; } };

async function sb(method, p, body, prefer) {
  const h = { apikey: KEY, "content-type": "application/json" }; if (!KEY.startsWith("sb_")) h.authorization = "Bearer " + KEY; if (prefer) h.prefer = prefer;
  const r = await fetch(URL_ + "/rest/v1/" + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  const t = await r.text(); if (!r.ok) throw new Error(`supabase ${r.status}: ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null;
}
const getSet = async k => (((await sb("GET", `credits_settings?key=eq.${k}&select=value`)) || [])[0] || {}).value || null;
const putSet = (k, v) => sb("POST", "credits_settings?on_conflict=key", { key: k, value: v }, "resolution=merge-duplicates,return=minimal");
async function dc(method, p, body) {
  const r = await fetch("https://discord.com/api/v10" + p, { method, headers: { authorization: "Bot " + TOKEN, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  if (r.status === 429) { const j = await r.json().catch(() => ({})); const e = new Error("rate limited"); e.code = 429; e.wait = (j.retry_after || 5) * 1000; throw e; }
  if (!r.ok) { const e = new Error(`discord ${r.status}`); e.code = r.status; throw e; }
  return r.status === 204 ? null : r.json();
}

/* ---------- the week, from prac.json ---------- */
function monday(t) { const d = new Date(t); const w = (d.getUTCDay() + 6) % 7; return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - w); }
const sec = s => { const p = String(s || "0:0").split(":").map(Number); return (p[0] || 0) * 60 + (p[1] || 0); };
const tOf = m => Date.parse(String(m.at || "").replace(/Z$/, ":00Z")) || Date.parse(m.date + "T12:00:00Z");
const mvp = r => r[2] + 0.6 * r[4] + r[6] / 8 + r[5] / 3 - 0.4 * r[3];

function agg(G) {
  if (!G.length) return null;
  const s = i => G.reduce((a, g) => a + (+g.r[i] || 0), 0), min = G.reduce((a, g) => a + sec(g.r[13]), 0) / 60 || 1;
  const gun = G.map(g => g.r[10]).filter(v => v != null && v !== "");
  return { n: G.length, w: G.filter(g => g.won).length, k: s(2), d: s(3), a: s(4), kd: s(2) / Math.max(1, s(3)), kpg: s(2) / G.length, dpg: s(3) / G.length,
    dm10: s(6) / min * 10, gun: gun.length ? gun.reduce((a, b) => a + +b, 0) / gun.length : null, rc: s(15), ms: G.reduce((a, g) => a + mvp(g.r), 0) / G.length };
}

function weekFor(name, ctx) {
  const k = ctx.key(name), { M, wkStart, wkEnd } = ctx;
  const mine = [];
  M.forEach(m => { const t = tOf(m); const r = (m.P || []).find(x => ctx.key(x[0]) === k); if (r && sec(r[13]) >= 180) mine.push({ m, r, t, won: r[1] === m.win }); });
  mine.sort((a, b) => a.t - b.t || a.m.id - b.m.id);
  const W = mine.filter(g => g.t >= wkStart && g.t < wkEnd), B = mine.filter(g => g.t >= wkStart - 28 * 864e5 && g.t < wkStart);
  const g30 = mine.filter(g => g.t >= NOW - 30 * 864e5).length;
  if (!W.length) return null;
  const A = agg(W), P = agg(B);
  const rStart = (+W[0].r[14] || 0) - (+W[0].r[15] || 0), rEnd = +W[W.length - 1].r[14] || null;
  // best game, streak, partner
  const best = W.slice().sort((a, b) => mvp(b.r) - mvp(a.r))[0];
  let st = 0, stMax = 0; W.forEach(g => { st = g.won ? st + 1 : 0; stMax = Math.max(stMax, st); });
  const mates = {}; W.forEach(g => g.m.P.forEach(x => { if (x === g.r || x[1] !== g.r[1]) return; const n = ctx.disp(x[0]), o = mates[n] = mates[n] || { n, g: 0, w: 0 }; o.g++; if (g.won) o.w++; }));
  const pal = Object.values(mates).filter(o => o.g >= 2).sort((a, b) => (b.w + 1) / (b.g + 2) - (a.w + 1) / (a.g + 2) || b.g - a.g)[0] || null;
  // ladder rank now and a week ago
  const lad = (ctx.pracAll || []).find(x => ctx.key(x.p) === k), snapK = Object.keys(ctx.snaps || {}).filter(d => d <= day(wkStart)).sort().pop();
  const was = snapK && (ctx.snaps[snapK] || {})[k];
  return { name: ctx.disp(name), W, A, P, rStart, rEnd, best, stMax, pal, g30, rank: lad ? lad.rank : null, rating: lad ? lad.r : rEnd, rankWas: was ? was[0] : null };
}

function goalFor(x, ctx) {
  const A = x.A, P = x.P;
  if (A.n < 3) return `Play **3+ pracs** this week: one game is too few to see your form.`;
  if (P && P.n >= 5) {
    const c = [
      ["deaths per game", A.dpg, P.dpg, true, v => v.toFixed(1), v => `Get your **deaths per game back under ${v.toFixed(1)}**`],
      ["gun accuracy", A.gun, P.gun, false, v => Math.round(v) + "%", v => `Get your **gun accuracy back to ${Math.round(v)}%**`],
      ["K/D", A.kd, P.kd, false, v => v.toFixed(2), v => `Get your **K/D back to ${v.toFixed(2)}**`],
      ["damage per 10 min", A.dm10, P.dm10, false, v => v.toFixed(1), v => `Get your **damage back to ${v.toFixed(1)}k per 10 min**`]
    ].filter(z => z[1] != null && z[2] != null && z[2] > 0).map(z => ({ z, drop: z[3] ? (z[1] - z[2]) / z[2] : (z[2] - z[1]) / z[2] })).sort((a, b) => b.drop - a.drop)[0];
    if (c && c.drop >= 0.1) return `${c.z[5](c.z[2])} (it was ${c.z[4](c.z[1])} this week).`;
  }
  const r = x.rating;
  if (r != null) {
    const next = TIERS.find(t => t[1] > r);
    const ahead = (ctx.pracAll || []).filter(p => p.r > r).sort((a, b) => a.r - b.r)[0];
    if (next && next[1] - r <= 25) return `You're **${next[1] - r} rating from ${next[0]}**: a few good pracs get you there.`;
    if (ahead && x.rank && ahead.r - r <= 15) return `**${ahead.r - r} rating** takes you past ${md(ctx.disp(ahead.p))} into #${ahead.rank}.`;
    if (next) return `Next tier: **${next[0]} at ${next[1]}** (${next[1] - r} to go).`;
  }
  if (x.rank === 1) { const two = (ctx.pracAll || []).find(p => p.rank === 2); if (two && r != null) return `Stay **#1**: you're ${r - two.r} rating ahead of ${md(ctx.disp(two.p))}.`; }
  return `Keep your **K/D above ${A.kd.toFixed(2)}** next week.`;
}

function embedFor(x, ctx, first) {
  const A = x.A, P = x.P, f1 = v => v.toFixed(1), f2 = v => v.toFixed(2);
  const vs = (a, b, low, fmt) => { if (b == null || a == null) return fmt(a); const d = a - b; if (Math.abs(d) <= Math.abs(b) * 0.02 || fmt(a) === fmt(b)) return `${fmt(a)} *(${fmt(b)})*`; const good = low ? d < 0 : d > 0; return `${fmt(a)} ${good ? "🟢" : "🔴"} *(${fmt(b)})*`; };
  const rc = x.rEnd != null ? x.rEnd - x.rStart : A.rc;
  const rk = x.rank ? (x.rankWas && x.rankWas !== x.rank ? ` · ladder **#${x.rank}** (${x.rankWas > x.rank ? "▲" : "▼"}${Math.abs(x.rankWas - x.rank)})` : ` · ladder **#${x.rank}**`) : "";
  const b = x.best, bm = b.m, score = bm.score ? `${bm.score[b.r[1] === "A" ? 0 : 1]}–${bm.score[b.r[1] === "A" ? 1 : 0]}` : "";
  const signed = ctx.signups.has(ctx.key(x.name));
  const days = Math.ceil((DRAFT - NOW) / 864e5);
  const s2 = signed ? (x.g30 >= READY ? `✅ Signed up for Season Two · ${x.g30} pracs in 30 days, you're draft-ready.` : `⚠️ Signed up for Season Two, but only ${x.g30} prac${x.g30 === 1 ? "" : "s"} in 30 days: get more in before the draft${days > 0 ? ` (${days} days)` : ""}.`)
    : (days > 0 ? `🚀 Season Two sign-ups are open: [ssrl.gg](https://ssrl.gg/chaos-draft-league) · draft in ${days} days.` : "");
  const lines = [
    first ? `-# New: your Playbook week, every Monday. Reply **stop** to turn it off.` : "",
    `**${A.n} prac${A.n === 1 ? "" : "s"}** · ${A.w}–${A.n - A.w} · rating **${x.rEnd ?? x.rating ?? "–"}** (${rc >= 0 ? "+" : ""}${rc})${rk}`,
    "",
    `**This week** *(your previous 4 weeks)* · 🟢 better 🔴 worse`,
    `K/D ${vs(A.kd, P && P.kd, false, f2)} · kills/game ${vs(A.kpg, P && P.kpg, false, f1)} · deaths/game ${vs(A.dpg, P && P.dpg, true, f1)}`,
    `Damage/10 min ${vs(A.dm10, P && P.dm10, false, v => v.toFixed(1) + "k")}${A.gun != null ? ` · gun ${vs(A.gun, P && P.gun, false, v => Math.round(v) + "%")}` : ""}`,
    "",
    `⭐ **Best game:** [#${bm.id}](https://subspacereloaded.com/matches/svs-4v4-${bm.id}) ${new Date(b.t).toUTCString().slice(0, 11)} · ${b.r[2]}-${b.r[3]}-${b.r[4]} · ${Math.round(+b.r[6] || 0)}k damage · ${b.won ? "won" : "lost"} ${score}`,
    x.pal ? `🤝 **Best partner:** ${md(x.pal.n)} (${x.pal.w}–${x.pal.g - x.pal.w} together)` : "",
    x.stMax >= 3 ? `🔥 **Longest win streak:** ${x.stMax}` : "",
    "",
    `🎯 **Goal for next week:** ${goalFor(x, ctx)}`,
    s2 ? "" : null, s2 || null,
    `-# [Your card on the Playbook](${SITE}#player/${encodeURIComponent(x.name)}) · reply **stop** to stop these`
  ].filter(l => l !== null && l !== undefined);
  const desc = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const ws = new Date(ctx.wkStart), we = new Date(ctx.wkEnd - 864e5), mo = d => d.toUTCString().slice(5, 11).trim();
  return { title: `📅 Your Playbook week · ${mo(ws)} – ${mo(we)}`, description: desc.slice(0, 4000), color: rc > 0 ? 0x3dd68c : rc < 0 ? 0xff5c5c : 0xffd400 };
}

/* ---------- run ---------- */
(async () => {
  const prac = readJ("prac.json"); if (!prac || !Array.isArray(prac.pracMatches)) return log("no prac.json");
  const data = readJ("data.json") || {}, su = readJ("signups.json") || {}, lb = readJ("leaderboard_state.json") || {};
  const AL = {}; Object.entries(data.aliases || {}).forEach(([a, c]) => AL[a.toLowerCase()] = c);
  const disp = n => AL[String(n).toLowerCase()] || n, key = n => String(disp(n)).toLowerCase();
  const wkEnd = monday(NOW), wkStart = wkEnd - 7 * 864e5, wk = day(wkStart);
  const ctx = { M: prac.pracMatches.filter(m => tOf(m) >= wkStart - 35 * 864e5 || tOf(m) >= NOW - 31 * 864e5), wkStart, wkEnd, key, disp, pracAll: prac.pracAll || [], snaps: lb.snaps || {},
    signups: new Set((su.names || []).map(x => key(x.n))) };
  const inWindow = new Date(NOW).getUTCDay() === 1 && new Date(NOW).getUTCHours() >= SEND_HOUR;

  // recipients
  let rec = [];
  if (URL_ && KEY) { try { rec = ((await sb("GET", "pilot_claims?status=eq.approved&select=discord_id,pilots(name)")) || []).filter(c => c.discord_id && c.pilots && c.pilots.name).map(c => ({ id: String(c.discord_id), name: c.pilots.name })); } catch (e) { log("claims:", e.message); } }
  if (!rec.length && DRY && ONLY) rec = [{ id: "dry", name: process.env.ONLY }];
  if (ONLY) rec = rec.filter(r => r.name.toLowerCase() === ONLY);
  const seen = new Set(); rec = rec.filter(r => { const k = key(r.name); if (seen.has(k)) return false; seen.add(k); return true; });

  const S = (URL_ && KEY ? await getSet("weekly_dm").catch(() => null) : null) || {};
  S.sent = S.sent || {}; S.off = S.off || []; S.dm = S.dm || {}; S.fail = S.fail || {};
  if (S.wk !== wk) { S.wk = wk; S.sent = {}; S.fail = {}; }
  const off = new Set(S.off.map(n => n.toLowerCase()));
  let dirty = false;

  // replies: "stop" / "start" to the last DM (once an hour, and always before a send window run)
  if (TOKEN && !DRY && (inWindow || FORCE || NOW - (S.chkAt || 0) > 3600e3)) {
    for (const r of rec) {
      const d = S.dm[key(r.name)]; if (!d || !d.ch || !d.msg) continue;
      try {
        const L = (await dc("GET", `/channels/${d.ch}/messages?after=${d.msg}&limit=20`)) || [];
        const mine = L.filter(m => m.author && String(m.author.id) === r.id).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
        for (const m of mine) {
          const t = String(m.content || "").trim().toLowerCase();
          if (/^(stop|unsubscribe|off)\b/.test(t) && !off.has(key(r.name))) { off.add(key(r.name)); await dc("POST", `/channels/${d.ch}/messages`, { content: "OK, no more weekly DMs. Reply **start** any time to get them again." }).catch(() => {}); log("off:", r.name); }
          else if (/^(start|on|resume)\b/.test(t) && off.has(key(r.name))) { off.delete(key(r.name)); await dc("POST", `/channels/${d.ch}/messages`, { content: "Back on: your Playbook week comes every Monday." }).catch(() => {}); log("on:", r.name); }
        }
        if (mine.length) { d.msg = mine[mine.length - 1].id; dirty = true; }
      } catch (e) { if (e.code === 429) { await sleep(e.wait); } }
      await sleep(300);
    }
    S.chkAt = NOW; dirty = true;
  }
  S.off = [...off];

  if (!(inWindow || FORCE)) { if (dirty && URL_ && KEY && !DRY) await putSet("weekly_dm", S).catch(e => log("save:", e.message)); return log(`not Monday ${SEND_HOUR}:00 UTC yet · ${rec.length} linked pilots · ${off.size} turned off`); }

  let sent = 0, skipped = 0;
  for (const r of rec) {
    const k = key(r.name);
    if (S.sent[k] || off.has(k) || (S.fail[k] && S.fail[k] !== 429)) continue;
    const x = weekFor(r.name, ctx);
    if (!x) { S.sent[k] = "idle"; skipped++; dirty = true; continue; }
    const first = !S.dm[k];
    const embed = embedFor(x, ctx, first);
    if (DRY || !TOKEN) { log(`would DM ${r.name}:\n${embed.title}\n${embed.description}\n`); sent++; continue; }
    if (sent >= LIMIT) break;
    try {
      const ch = await dc("POST", "/users/@me/channels", { recipient_id: r.id });
      const msg = await dc("POST", `/channels/${ch.id}/messages`, { embeds: [embed], allowed_mentions: { parse: [] } });
      S.dm[k] = { ch: ch.id, msg: msg.id }; S.sent[k] = 1; sent++; dirty = true; log("sent:", r.name);
    } catch (e) {
      if (e.code === 429) { log("rate limited, next round continues"); break; }
      S.fail[k] = e.code || "error"; dirty = true; log("DM failed:", r.name, e.message, e.code === 403 ? "(DMs from server members are off)" : "");
    }
    await sleep(1200);
  }
  if (dirty && URL_ && KEY && !DRY) await putSet("weekly_dm", S).catch(e => log("save:", e.message));
  log(`week ${wk}: ${sent} ${DRY || !TOKEN ? "drafted" : "sent"}, ${skipped} without pracs, ${off.size} turned off, ${rec.length} linked`);
})().catch(e => { console.error("your_week failed:", e.message); process.exit(1); });
