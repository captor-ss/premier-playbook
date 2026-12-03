#!/usr/bin/env node
/* #zone-status posts from the 5-minute "Zone and prac updates" run (prac.json, pop/recent.json and #discobot).
   All times are UTC.
   1. Early-prac reminder once a day at REMIND (UTC), skipped when a prac is running.
   2. "Pilots online, no prac" ping: PING_MIN+ online, no prac started in the last 15 min and none running.
      At most once every 2 h. Between 00:00 and 07:00 UTC not at all if a prac ended less than 30 min ago.
   3. Igniter (rule in zone_core.js): when the zone has been quiet for IGN_HOURS, one "🔥" message that is edited every
      ~45 min (quiet time, online now); when the Igniter prac is logged, a "⚡ Zone ignited" post and the 🔥 message closes.
   "Running" = a "Match started" line in #discobot in the last 35 min with no logged prac ending after it.
   Env: ZONE_STATUS_WEBHOOK · DISCORD_BOT_TOKEN + DISCOBOT_CHANNEL_ID (optional, for "running") · ZONE_TEST=1 one test post
        DRY=1 print only · NOW=<iso> pretend time (tests). State: zone_state.json (no post is ever sent twice). */
const fs = require("fs"), path = require("path");
const { linkify } = require("./discord_link.js");
const { IGN_compute, IGN_HOURS } = require("./zone_core.js");
const ROOT = path.resolve(__dirname, ".."), ST = path.join(ROOT, "zone_state.json");
// ---- config ----
const REMIND = "17:30";                 // UTC time of the early-prac reminder
const PRAC_AT = "18:00";                // UTC time of the prac the reminder announces
const PING_MIN = 6, PING_EVERY_H = 2, IGN_EDIT_MIN = 45;
const HOOK = process.env.ZONE_STATUS_WEBHOOK, DRY = process.env.DRY === "1", SITE = "https://playbook.ssrl.gg/";
const NOW = process.env.NOW ? Date.parse(process.env.NOW) : Date.now();
const log = (...a) => console.log(new Date(NOW).toISOString().slice(11, 19), "zone:", ...a);
const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8")); } catch (e) { return d; } };
const hki = (t, o) => new Intl.DateTimeFormat("sv-SE", { timeZone: "UTC", ...o }).format(t);   // UTC
const hDay = t => hki(t), hHM = t => hki(t, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const md = s => String(s).replace(/([*_`~|\\>])/g, "\\$1");
const dur = ms => { const m = Math.max(0, Math.round(ms / 6e4)); return `${Math.floor(m / 60)} h ${m % 60} min`; };
// "HH:MM" UTC on the day of t → epoch ms
const atHki = (t, hm) => { const [h, m] = hm.split(":").map(Number), d = hDay(t), guess = Date.parse(`${d}T${hm}:00Z`);
  const off = Date.parse(`${d}T${hHM(guess)}:00Z`) - guess; return guess - off; };
// the announced prac time in other zones
const zoneTime = (t, tz) => new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(t).replace(":00", "").replace(" ", " ");

async function post(body, method = "POST", id) {
  if (DRY || !HOOK) { log(`${DRY ? "DRY" : "no ZONE_STATUS_WEBHOOK"} ${method}:`, JSON.stringify(body.embeds || body.content).slice(0, 400)); return { id: id || "dry" }; }
  const base = HOOK.split("?")[0], url = method === "PATCH" ? `${base}/messages/${id}` : base + "?wait=true";
  const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(linkify({ username: "Playbook", allowed_mentions: { parse: [] }, ...body })), signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${method} ${r.status} ${(await r.text()).slice(0, 160)}`); return r.status === 204 ? {} : r.json();
}
async function lastStartLine() {   // newest "Match started" in #discobot, or null
  const T = process.env.DISCORD_BOT_TOKEN, C = process.env.DISCOBOT_CHANNEL_ID; if (!T || !C) return null;
  try { const r = await fetch(`https://discord.com/api/v10/channels/${C}/messages?limit=50`, { headers: { Authorization: "Bot " + T }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) return null; const L = await r.json();
    for (const m of L) { const txt = [m.content || "", ...(m.embeds || []).map(e => (e.title || "") + " " + (e.description || ""))].join("\n");
      if (/Match started/i.test(txt) && /svs-4v4|fours/i.test(txt)) return Date.parse(m.timestamp); }
  } catch (e) {} return null; }

(async () => {
  const S = rd("zone_state.json", {}), save = () => { if (!DRY) fs.writeFileSync(ST, JSON.stringify(S)); };
  if (process.env.ZONE_TEST === "1") { await post({ embeds: [{ color: 0x3dd68c, title: "🧪 #zone-status test", description: "Posts from the Playbook reach this channel: early-prac reminder, \"pilots online, no prac\" and Igniter pracs." }] }); log("test post sent"); return; }
  const P = rd("prac.json", {}), G = (P.pracMatches || []).filter(g => g.at), pop = rd("pop/recent.json", { s: [] });
  const sample = (pop.s || []).slice(-1)[0], online = sample && NOW / 1000 - sample[0] < 15 * 60 ? sample[1] : null;
  const ends = G.map(g => Date.parse(String(g.at).replace(/Z$/, ":00Z"))).filter(isFinite), lastEnd = ends.length ? Math.max(...ends) : 0;
  const I = IGN_compute(G), lastLogged = I.lastStart || 0, line = await lastStartLine();
  const running = !!(line && NOW - line < 35 * 6e4 && lastEnd < line);
  const lastStart = Math.max(lastLogged, line || 0), today = hDay(NOW), hm = hHM(NOW);
  log(`online ${online ?? "?"} · running ${running} · last start ${lastStart ? hDay(lastStart) + " " + hHM(lastStart) : "?"} · last end ${lastEnd ? hHM(lastEnd) : "?"}`);
  const onl = online != null ? ` · Online now: **${online}**` : "";

  // 1. early-prac reminder
  const rAt = atHki(NOW, REMIND), pAt = atHki(NOW, PRAC_AT);
  if (S.remind !== today && NOW >= rAt && NOW < rAt + 30 * 6e4) {
    S.remind = today;
    if (running) log("reminder skipped: a prac is running");
    else { await post({ embeds: [{ color: 0xffd400, title: `🎮 Early prac at ${PRAC_AT} UTC (${zoneTime(pAt, "America/New_York")} ET / ${zoneTime(pAt, "America/Los_Angeles")} PT): who's in?`,
      description: `Join Standard Fours in Subspace${onl}` }] }); log("reminder posted"); }
  }

  // 2. pilots online, no prac
  const hr = +hm.slice(0, 2), night = hr >= 0 && hr < 7;   // 00–07 UTC
  if (online != null && online >= PING_MIN && !running && NOW - lastStart > 15 * 6e4 && (!S.ping || NOW - S.ping >= PING_EVERY_H * 36e5) && !(night && NOW - lastEnd < 30 * 6e4)) {
    S.ping = NOW; await post({ content: `👀 **${online} pilots online** and no prac running. Start one!` }); log("ping posted", online);
  }

  // 3. Igniter
  S.ign = S.ign || {}; const quiet = NOW - lastStart, H = IGN_HOURS * 36e5;
  const newest = I.list[I.list.length - 1];
  if (newest && S.ign.lastId == null) S.ign.lastId = newest.id;   // first run: older Igniters are history, not news
  if (newest && newest.id !== S.ign.lastId) {    // an Igniter prac was just logged
    S.ign.lastId = newest.id;
    if (S.ign.msg) { try { await post({ embeds: [{ color: 0x8a8f98, title: "🔥 Igniter prac played", description: `The zone was quiet for ${dur(newest.quietMs)}. Prac #${newest.id} got the double XP.` }] }, "PATCH", S.ign.msg); } catch (e) { log("close failed:", e.message); } }
    S.ign.msg = null; S.ign.edit = null;
    const names = newest.pilots.map(n => `[${md(n)}](${SITE}#player/${encodeURIComponent(n)})`).join(", ");
    await post({ embeds: [{ color: 0xff9f43, title: `⚡ Zone ignited after ${dur(newest.quietMs)}`, url: `https://subspacereloaded.com/matches/svs-4v4-${newest.id}`,
      description: `${names} (${newest.pilots.length} pilot${newest.pilots.length === 1 ? "" : "s"}): **double XP!**${newest.already.length ? `\n-# ${newest.already.map(md).join(", ")} already had today's Igniter bonus.` : ""}` }] });
    log("ignited posted", newest.id);
  } else if (quiet >= H && !running) {   // quiet: open or refresh the 🔥 message
    const body = { embeds: [{ color: 0xff5c5c, title: `🔥 Zone quiet for ${dur(quiet)}: the next full prac is an IGNITER prac`,
      description: `Double XP for all 8 pilots in the first full Standard Fours prac${onl}.\n-# Full = 8 pilots, played to 12 or 10+ minutes · one Igniter bonus per pilot per day` }] };
    if (!S.ign.msg) { const m = await post(body); S.ign.msg = m.id; S.ign.edit = NOW; log("igniter armed, posted"); }
    else if (NOW - (S.ign.edit || 0) >= IGN_EDIT_MIN * 6e4) { try { await post(body, "PATCH", S.ign.msg); S.ign.edit = NOW; S.ign.live = false; log("igniter message refreshed"); }
      catch (e) { if (/404/.test(e.message)) { const m = await post(body); S.ign.msg = m.id; S.ign.edit = NOW; } else throw e; } }
  } else if (S.ign.msg && (running || quiet < H) && NOW - (S.ign.edit || 0) >= 5 * 6e4 && !S.ign.live) {   // pracs started but no full one yet
    S.ign.live = true; S.ign.edit = NOW;
    try { await post({ embeds: [{ color: 0xff9f43, title: "🔥 Pracs are starting: the first FULL prac is still the Igniter", description: `Double XP for all 8 pilots once a full game is logged${onl}.` }] }, "PATCH", S.ign.msg); } catch (e) {}
  }
  if (!S.ign.msg) S.ign.live = false;
  save();
})().catch(e => { console.error("zone failed:", e.message); process.exitCode = 1; });
