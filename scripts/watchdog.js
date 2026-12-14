/* Watchdog for the Prac preview watcher (scripts/preview.js), run every population round.
   preview.js writes a heartbeat to Supabase (credits_settings key preview_heartbeat). This script alerts when:
     - the watcher has given no sign of life for STALE_MIN minutes (run stopped, failed or not started),
     - the watcher reports the same error for ERR_MIN minutes, or stopped with an error (e.g. Discord 403: bot cannot see #discobot),
     - #discobot has had no messages for RELAY_H hours while RELAY_ONLINE+ pilots are online (the game relay may be down).
   The alert is a Discord DM from the bot (DISCORD_BOT_TOKEN) to the first league admin (credits_settings "admins", linked pilot)
   or WATCHDOG_USER_ID; if the DM fails, it goes to #playbook (PLAYBOOK_WEBHOOK). One alert per problem, a reminder every
   REMIND_H hours, and an "all good again" message when it clears. State: credits_settings key watchdog.
   Env: SUPABASE_URL, SUPABASE_SERVICE_KEY, DISCORD_BOT_TOKEN, PLAYBOOK_WEBHOOK, optional WATCHDOG_USER_ID. DRY=1 logs only. */
const fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, "..");
const URL_ = (process.env.SUPABASE_URL || "").replace(/\/$/, ""), KEY = process.env.SUPABASE_SERVICE_KEY || "";
const TOKEN = process.env.DISCORD_BOT_TOKEN || "", HOOK = process.env.PLAYBOOK_WEBHOOK || "", DRY = process.env.DRY === "1";
const NOW = process.env.NOW ? Date.parse(process.env.NOW) : Date.now();
const STALE_MIN = 30, ERR_MIN = 10, RELAY_H = 3, RELAY_ONLINE = 8, REMIND_H = 6;
const log = (...a) => console.log(new Date(NOW).toISOString().slice(11, 19), "watchdog:", ...a);
const ago = t => { const m = Math.round((NOW - t) / 6e4); return m < 90 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

async function sb(method, p, body, prefer) {
  const h = { apikey: KEY, "content-type": "application/json" }; if (!KEY.startsWith("sb_")) h.authorization = "Bearer " + KEY; if (prefer) h.prefer = prefer;
  const r = await fetch(URL_ + "/rest/v1/" + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  const t = await r.text(); if (!r.ok) throw new Error(`supabase ${r.status}: ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null;
}
const getSet = async k => (((await sb("GET", `credits_settings?key=eq.${k}&select=value`)) || [])[0] || {}).value || null;
const putSet = (k, v) => sb("POST", "credits_settings?on_conflict=key", { key: k, value: v }, "resolution=merge-duplicates,return=minimal");

async function ownerId() {
  if (process.env.WATCHDOG_USER_ID) return process.env.WATCHDOG_USER_ID;
  const admins = (await getSet("admins")) || []; if (!admins.length) return null;
  const C = await sb("GET", "pilot_claims?status=eq.approved&select=discord_id,pilots(name)") || [];
  const c = C.find(x => x.pilots && x.discord_id && x.pilots.name.toLowerCase() === String(admins[0]).toLowerCase()); return c ? c.discord_id : null;
}
async function send(title, text, color) {
  if (DRY) return log("would send:", title, "·", text);
  const embed = { title, description: text, color, footer: { text: "Playbook watchdog" } };
  if (TOKEN) { try {
    const uid = await ownerId(); if (!uid) throw new Error("no admin Discord id");
    const api = (p, b) => fetch("https://discord.com/api/v10" + p, { method: "POST", headers: { authorization: "Bot " + TOKEN, "content-type": "application/json" }, body: JSON.stringify(b), signal: AbortSignal.timeout(15000) })
      .then(async r => { if (!r.ok) throw new Error(`discord ${r.status}`); return r.json(); });
    const dm = await api("/users/@me/channels", { recipient_id: uid }); await api(`/channels/${dm.id}/messages`, { embeds: [embed] }); return log("DM sent:", title);
  } catch (e) { log("DM failed:", e.message, "→ #playbook"); } }
  if (!HOOK) return log("no PLAYBOOK_WEBHOOK either:", title);
  const r = await fetch(HOOK, { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(15000),
    body: JSON.stringify({ username: "Playbook watchdog", allowed_mentions: { parse: [] }, embeds: [embed] }) });
  log(r.ok ? "posted to #playbook:" : "webhook answered " + r.status, title);
}

(async () => {
  if (!URL_ || !KEY) return log("no Supabase secrets: nothing to do");
  const hb = await getSet("preview_heartbeat"), S = (await getSet("watchdog")) || {};
  let pop = { s: [] }; try { pop = JSON.parse(fs.readFileSync(path.join(ROOT, "pop/recent.json"), "utf8")); } catch (e) {}
  const smp = (pop.s || []).slice(-1)[0], online = smp && NOW / 1000 - smp[0] < 20 * 60 ? smp[1] : null;
  let key = null, title = "", text = "";
  if (!hb || !hb.at) { log("no heartbeat yet (preview.js not updated or not run yet)"); return; }
  const at = Date.parse(hb.at), errAt = hb.errAt ? Date.parse(hb.errAt) : 0;
  if (hb.err && /^stopped:/.test(hb.err) && errAt >= at - 6e4) {
    key = "stopped"; title = "🛑 Prac preview stopped"; text = `The watcher stopped with an error ${ago(errAt)} ago:\n\`${hb.err.replace(/^stopped: /, "")}\`\nPreviews, results and prac bets are off until it runs again.${/403/.test(hb.err) ? "\nThe bot probably lost access to #discobot: check its View Channel / Read Message History permissions." : ""}`;
  } else if (NOW - at > STALE_MIN * 6e4) {
    key = "stale"; title = "⚠️ Prac preview is not running"; text = `No sign of life for **${ago(at)}**. Previews, results and prac bets are off. Check that the Prac preview run is active and restart it.`;
  } else if (hb.err && errAt && NOW - errAt < 5 * 6e4) {
    S.errSince = S.errKey === hb.err && S.errSince ? S.errSince : NOW; S.errKey = hb.err;
    if (NOW - S.errSince >= ERR_MIN * 6e4) { key = "error"; title = "⚠️ Prac preview keeps failing"; text = `Same error for **${ago(S.errSince)}**:\n\`${hb.err}\``; }
  } else { S.errKey = null; S.errSince = null; }
  if (!key && online != null && online >= RELAY_ONLINE && hb.lastMsg && NOW - Date.parse(hb.lastMsg) > RELAY_H * 36e5) {
    key = "relay"; title = "📭 #discobot is silent"; text = `No messages in #discobot for **${ago(Date.parse(hb.lastMsg))}** while **${online}** pilots are online. The game relay may be down, so match starts, kills and \`!bet\` don't reach the Playbook.`;
  }
  if (key) {
    if (S.problem !== key || NOW - (S.alerted || 0) >= REMIND_H * 36e5) { await send(title, text + (S.problem === key ? "\n-# Reminder: still not fixed." : ""), 0xff5c5c); S.alerted = NOW; S.since = S.problem === key ? S.since : NOW; }
    S.problem = key; log("problem:", key);
  } else {
    if (S.problem) { await send("✅ Prac preview is OK again", `Fixed after ${ago(S.since || NOW)}. Was: ${S.problem}.`, 0x3dd68c); log("recovered from", S.problem); }
    S.problem = null; S.alerted = null; S.since = null; log("ok · last beat", ago(at), "ago");
  }
  if (!DRY) await putSet("watchdog", S);
})().catch(e => { log("error:", e.message); process.exitCode = 0; });
