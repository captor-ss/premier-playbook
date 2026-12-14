#!/usr/bin/env node
/* Community posts for Discord: every post links back to a Playbook page.
     #arrivals         (WELCOME_WEBHOOK)  "Welcome back" when a pilot plays after 21+ days away
                                          (falls back to REVIVAL_WEBHOOK if WELCOME_WEBHOOK is not set).
     #player-revival   (REVIVAL_WEBHOOK)  Sundays: pilots we have not seen in a while.
     #playbook         (PLAYBOOK_WEBHOOK) new lines in the live site's update log (checked hourly);
                                          Wednesdays: Playbook feature of the week.
     #prac-highlights (DISCORD_WEBHOOK) Fridays: prac prime time, when to find a game (UTC).
   Runs every round in population.yml. State: community_state.json. A section without its webhook only
   logs. Env DRY=1 logs only and keeps the state, NOW=<ISO> pretends it is that time, FORCE=<section>
   (revival|missing|log|feature|prime) runs that weekly section now. Node 18+, no dependencies. */
const { linkify } = require("./discord_link.js");
const fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, "..");
const PRAC = path.join(ROOT, "prac.json"), DATA = path.join(ROOT, "data.json"), STATE = path.join(ROOT, "community_state.json");
const SITE = "https://playbook.ssrl.gg/";
const DRY = process.env.DRY === "1", FORCE = process.env.FORCE || "";
const NOW = process.env.NOW ? Date.parse(process.env.NOW) : Date.now();
const HOOKS = { arrivals: process.env.WELCOME_WEBHOOK || process.env.REVIVAL_WEBHOOK, revival: process.env.REVIVAL_WEBHOOK, playbook: process.env.PLAYBOOK_WEBHOOK, events: process.env.EVENTS_WEBHOOK, highlights: process.env.DISCORD_WEBHOOK };

const BACK_DAYS = 21;                 // away this long, then a prac = welcome back
const MISS_MIN = 30, MISS_FROM = 14, MISS_TO = 120, MISS_N = 10;   // missing pilots: pracs played, days away
const MISS_DAY = 0, MISS_HOUR = 17;   // Sunday 17 UTC
const FEAT_DAY = 3, FEAT_HOUR = 16;   // Wednesday 16 UTC
const PRIME_DAY = 5, PRIME_HOUR = 14; // Friday 14 UTC
const LOG_EVERY_H = 1;
const FEATURES = [
  ["hub", "Ranked", "The whole prac ladder: every pilot's rating, rank and tier, from Iron to Challenger. Find yourself and see who is just above you."],
  ["me", "My card", "Your own pilot card: ratings for duelling, pressure, items and gunnery, gold and silver cards, and how you compare with the ladder."],
  ["practice", "Training camp", "Drills and goals built from your own pracs. Pick a focus and track it game by game."],
  ["progress", "My progress", "Your rating over time, your best and worst stretches and what changed between them."],
  ["coach", "Coach", "Personal tips from your box scores: what wins you games, your best ships and your weak spots."],
  ["prac", "Prac statistics", "Every logged prac: box scores, leaders, who is hot and the full game log."],
  ["ships", "Ship settings", "Every ship's numbers in one place, plus who flies what on the ladder."],
  ["pro", "What wins games", "Which stats actually decide pracs, measured on more than a thousand games."],
  ["praclab", "Prac lab", "Dig into any pilot, pair or ship with filters: K/D, win %, minutes and more."],
  ["pracmap", "Prac map", "Who plays with whom: the prac scene as a map of pilots and pairs."],
  ["duos", "Duos", "The best and worst pairs on the ladder. Who should you queue with?"],
  ["fame", "Hall of Fame", "All-time records and the pilots who own them."],
  ["guess", "Guess who", "A daily puzzle: guess the pilot from their stats."],
  ["oddities", "Oddities", "The strangest games and numbers in the log."],
];
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), "community:", ...a);
const md = s => String(s).replace(/([\\*_~`|>\[\]()])/g, "\\$1");
const link = n => `[**${md(n)}**](${SITE}#player/${encodeURIComponent(n)})`;
const day = t => new Date(t).toISOString().slice(0, 10);
const hki = (t, o) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Helsinki", ...o }).format(new Date(t));
const weekKey = t => { const d = new Date(t); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return day(d); };

// Discord members by name, to ping a pilot whose server name matches a pilot name (needs DISCORD_BOT_TOKEN,
// GUILD_ID and the bot's Server Members Intent). Without them, posts go out without a ping.
const TOKEN = process.env.DISCORD_BOT_TOKEN || "", GUILD = process.env.GUILD_ID || "";
const sq = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
let MEMBERS = null;
async function members() {
  if (MEMBERS) return MEMBERS; MEMBERS = {};
  if (!TOKEN || !GUILD) return MEMBERS;
  try {
    let after = "0";
    for (let i = 0; i < 20; i++) {
      const r = await fetch(`https://discord.com/api/v10/guilds/${GUILD}/members?limit=1000&after=${after}`, { headers: { Authorization: "Bot " + TOKEN }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) { log("members:", r.status); break; }
      const L = await r.json(); if (!L.length) break;
      L.forEach(m => { if (!m.user || m.user.bot) return; [m.nick, m.user.global_name, m.user.username].forEach(n => { const k = sq(n); if (k && !MEMBERS[k]) MEMBERS[k] = m.user.id; }); });
      after = L[L.length - 1].user.id; if (L.length < 1000) break;
    }
  } catch (e) { log("members:", e.message); }
  return MEMBERS;
}

async function send(where, embed, ping) {
  const H = HOOKS[where], ids = [...new Set(ping || [])].slice(0, 10);
  log(`[${where}]`, embed.title, ids.length ? `(ping ${ids.length})` : ""); String(embed.description || "").split("\n").forEach(l => log("   ", l));
  if (!H || DRY) { log(`   (${H ? "dry run" : "no webhook for " + where}: logged only)`); return !DRY; }
  const r = await fetch(H, { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(20000),
    body: JSON.stringify(linkify({ username: "Playbook", allowed_mentions: { parse: [], users: ids }, ...(ids.length ? { content: ids.map(i => `<@${i}>`).join(" ") } : {}), embeds: [{ color: 0xffd400, footer: { text: "playbook.ssrl.gg" }, ...embed }] })) });
  if (!r.ok) throw new Error(where + ": Discord answered " + r.status);
  return true;
}
const due = (S, k, dow, hour) => FORCE === k || (new Date(NOW).getUTCDay() === dow && new Date(NOW).getUTCHours() >= hour && S[k] !== weekKey(NOW));

async function main() {
  if (!fs.existsSync(PRAC)) return log("no prac.json");
  const P = JSON.parse(fs.readFileSync(PRAC, "utf8"));
  let AL = {}; try { Object.entries(JSON.parse(fs.readFileSync(DATA, "utf8")).aliases || {}).forEach(([k, v]) => AL[k.toLowerCase()] = v); } catch (e) {}
  const nameOf = n => AL[String(n).toLowerCase()] || n, key = n => nameOf(n).toLowerCase();
  const M = (P.pracMatches || []).filter(m => m && Array.isArray(m.P) && (m.at || m.date)).map(m => m.at ? m : { ...m, at: m.date + "T12:00Z" }).sort((a, b) => +a.id - +b.id);
  const rating = {}; (P.pracAll || []).forEach(x => { if (x && x.r != null && (rating[key(x.p)] == null || String(x.p).toLowerCase() === key(x.p))) rating[key(x.p)] = { r: x.r, rank: x.rank }; });
  let S = null; try { S = JSON.parse(fs.readFileSync(STATE, "utf8")); } catch (e) {}
  const first = !S; if (first) S = { v: 1, lastId: M.length ? +M[M.length - 1].id : 0, back: {} };
  let dirty = first;
  const nowIso = new Date(NOW).toISOString();

  // ---- #player-revival: welcome back ----
  try {
    const last = {}, games = {}, back = [];
    M.forEach(m => { const t = Date.parse(m.at); m.P.forEach(r => { const k = key(r[0]);
      if (+m.id > S.lastId && last[k] != null && t - last[k] >= BACK_DAYS * 864e5 && (!S.back[k] || NOW - S.back[k] > 7 * 864e5) && NOW - t < 36e5 * 6)
        back.push({ k, n: nameOf(r[0]), raw: r[0], d: Math.round((t - last[k]) / 864e5), g: games[k] || 0, won: r[1] === m.win, kda: `${r[2]}/${r[3]}/${r[4]}` });
      last[k] = t; games[k] = (games[k] || 0) + 1; }); });
    const top = M.length ? +M[M.length - 1].id : S.lastId;
    if (!first && back.length) {
      const L = back.slice(0, 8).map(b => `👋 ${b.raw && b.raw !== b.n ? `[**${md(b.raw)}**](${SITE}#player/${encodeURIComponent(b.n)})` : link(b.n)} is back after **${b.d} days**: first prac ${b.won ? "a win" : "played"} (${b.kda}).${rating[b.k] ? ` Rating ${rating[b.k].r}${rating[b.k].rank ? `, #${rating[b.k].rank}` : ""}.` : ""}`);
      // ping the pilot if one of their pilot names (main name or an alias) matches a server member
      const MB = await members(), names = k => [k, ...Object.entries(AL).filter(([a, v]) => v.toLowerCase() === k).map(([a]) => a)];
      const ping = back.slice(0, 8).map(b => [b.raw, b.n, ...names(b.k)].map(n => MB[sq(n)]).find(Boolean)).filter(Boolean);   // the name they just played with first
      if (await send("arrivals", { title: "Welcome back", url: SITE + "#hub", description: L.join("\n") + `\n\nSee where you stand now on the [ladder](${SITE}#hub).` }, ping))
        back.forEach(b => S.back[b.k] = NOW);
    }
    if (top !== S.lastId) { S.lastId = top; dirty = true; }

    // ---- #player-revival: missing pilots (Sundays) ----
    if (!first && due(S, "missing", MISS_DAY, MISS_HOUR)) {
      const miss = Object.keys(last).filter(k => games[k] >= MISS_MIN && NOW - last[k] >= MISS_FROM * 864e5 && NOW - last[k] <= MISS_TO * 864e5)
        .sort((a, b) => games[b] - games[a]).slice(0, MISS_N);
      const disp = {}; M.forEach(m => m.P.forEach(r => disp[key(r[0])] = nameOf(r[0])));
      if (miss.length && await send("revival", { title: "Missing in action", url: SITE + "#hub",
        description: "These regulars have not played a prac in a while. Come back for a game, the queue misses you!\n\n" +
          miss.map(k => `${link(disp[k])} · last seen ${Math.round((NOW - last[k]) / 864e5)} days ago · ${games[k]} pracs${rating[k] ? ` · rating ${rating[k].r}` : ""}`).join("\n") }))
        { S.missing = weekKey(NOW); dirty = true; }
      else if (!miss.length) { S.missing = weekKey(NOW); dirty = true; }
    }
  } catch (e) { console.error("community revival:", e.message); }

  // ---- #playbook: site update log (from the live site) ----
  try {
    if (FORCE === "log" || !S.logAt || NOW - S.logAt >= LOG_EVERY_H * 36e5) {
      const html = await (await fetch(SITE + "?t=" + Math.floor(NOW / 6e4), { signal: AbortSignal.timeout(30000) })).text();
      // the first list (SITE_LOG=[...]) plus every later SITE_LOG.unshift([...]) added by newer site rounds
      const i = html.indexOf("SITE_LOG=["), block = i < 0 ? "" : html.slice(i, html.indexOf("];", i));
      const rx = /\["(\d{4}-\d\d-\d\d)","((?:[^"\\]|\\.)*)","([^"]*)"\]/g;
      const raw = [...block.matchAll(rx), ...[...html.matchAll(/SITE_LOG\.unshift\((\[[^\]]*\])\)/g)].flatMap(u => [...u[1].matchAll(rx)])];
      const L = raw.map(m => ({ d: m[1], t: m[2].replace(/\\"/g, '"'), v: m[3] })), key = x => x.d + "|" + x.t.slice(0, 60);
      S.logAt = NOW; dirty = true;
      if (L.length) {
        // seen entries by date + text, so a second update on the same day is posted too
        if (!S.logSeen) S.logSeen = L.filter(x => !S.logDate || x.d <= S.logDate).map(key);   // first look (or old state): remember, post nothing new from before
        const seen = new Set(S.logSeen), fresh = L.filter(x => !seen.has(key(x))).sort((a, b) => a.d < b.d ? -1 : 1);
        if (fresh.length && await send("playbook", { title: fresh.length === 1 ? "New on the Playbook" : `${fresh.length} new things on the Playbook`, url: SITE,
          description: fresh.slice(-10).map(x => `🆕 **${x.d}** · ${md(x.t)} → [open](${SITE}#${x.v})`).join("\n").slice(0, 3800) + `\n\n[playbook.ssrl.gg](${SITE})` })) {
          S.logSeen = [...new Set([...S.logSeen, ...fresh.map(key)])].slice(-400); S.logDate = L.reduce((a, x) => x.d > a ? x.d : a, ""); }
      }
    }
  } catch (e) { console.error("community site log:", e.message); }

  // ---- #playbook: feature of the week (Wednesdays) ----
  try {
    if (due(S, "feature", FEAT_DAY, FEAT_HOUR)) {
      const n = S.featN || 0, f = FEATURES[n % FEATURES.length];
      if (await send("playbook", { title: `Playbook feature of the week: ${f[1]}`, url: SITE + "#" + f[0],
        description: `${f[2]}\n\n👉 [Open ${f[1]}](${SITE}#${f[0]})` })) { S.feature = weekKey(NOW); S.featN = n + 1; dirty = true; }
    }
  } catch (e) { console.error("community feature:", e.message); }

  // ---- #prac-highlights: prac prime time (Fridays, UTC) ----
  try {
    if (due(S, "prime", PRIME_DAY, PRIME_HOUR)) {
      const W = M.filter(m => NOW - Date.parse(m.at) <= 7 * 864e5 && m.at <= nowIso);
      if (W.length >= 10) {
        const pil = new Set(), byDay = {}, byH = {};
        W.forEach(m => { m.P.forEach(r => pil.add(key(r[0])));
          const t = Date.parse(m.at), d = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long" }).format(t), h = new Date(t).getUTCHours();
          byDay[d] = (byDay[d] || 0) + 1; byH[h] = (byH[h] || 0) + 1; });
        const win = [...Array(24).keys()].map(h => ({ h, n: (byH[h] || 0) + (byH[(h + 1) % 24] || 0) })).sort((a, b) => b.n - a.n);
        const dd = Object.entries(byDay).sort((a, b) => b[1] - a[1]);
        const hh = h => String(h).padStart(2, "0") + ":00";
        const tz = (h, z) => { const t = new Date(NOW); t.setUTCHours(h, 0, 0, 0); return new Intl.DateTimeFormat("en-US", { timeZone: z, hour: "numeric", minute: "2-digit" }).format(t).replace(":00", ""); };
        const et = h => `${tz(h, "America/New_York")} ET / ${tz(h, "America/Los_Angeles")} PT`;
        const quiet = win[win.length - 1];
        const L = [`**${W.length} pracs** this week with **${pil.size} different pilots**.`, "",
          `🔥 Busiest time: **${hh(win[0].h)}–${hh((win[0].h + 2) % 24)}** UTC, ${et(win[0].h)} (${win[0].n} pracs)`,
          `📅 Busiest day: **${dd[0][0]}** (${dd[0][1]} pracs)${dd.length > 1 ? ` · quietest: ${dd[dd.length - 1][0]} (${dd[dd.length - 1][1]})` : ""}`,
          `💤 Quietest: ${hh(quiet.h)}–${hh((quiet.h + 2) % 24)} UTC (${quiet.n})`, "",
          `Want a game this weekend? Show up around **${hh(win[0].h)} UTC** (${et(win[0].h)}). All pracs: [Prac statistics](${SITE}#prac)`];
        if (await send("highlights", { title: "Prac prime time", url: SITE + "#prac", description: L.join("\n") })) { S.prime = weekKey(NOW); dirty = true; }
      } else { S.prime = weekKey(NOW); dirty = true; }
    }
  } catch (e) { console.error("community prime time:", e.message); }

  if (dirty && !DRY) fs.writeFileSync(STATE, JSON.stringify(S));
  if (first) log("first run: state recorded, nothing posted");
}
main().catch(e => { console.error("community failed:", e.message); process.exitCode = 1; });
