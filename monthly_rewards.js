/* Monthly prac rewards payout (rule in scripts/monthly_core.js), run every population round.
   After a UTC month ends (from 03 UTC on the 1st, once prac.json has games from the new month or 6 h have passed),
   the top 3 in each category get credits (5000 / 3000 / 1500) through rpc/grant_month (015_tickets_monthly.sql),
   and #leaderboard gets the winners post. Paid month kept in credits_settings key monthly_rewards; the ledger's unique
   key also stops any double payment. First paid month: MR_START (2026-12). MONTH=2026-11 pays that month now (once).
   Env: SUPABASE_URL, SUPABASE_SERVICE_KEY, LEADERBOARD_WEBHOOK. DRY=1 logs only. */
const fs = require("fs"), path = require("path");
const { MR_compute, MR_PRIZES } = require("./monthly_core.js");
const ROOT = path.resolve(__dirname, ".."), SITE = "https://playbook.ssrl.gg/";
const URL_ = (process.env.SUPABASE_URL || "").replace(/\/$/, ""), KEY = process.env.SUPABASE_SERVICE_KEY || "", HOOK = process.env.LEADERBOARD_WEBHOOK || "";
const DRY = process.env.DRY === "1", START = process.env.MR_START || "2026-12", NOW = process.env.NOW ? Date.parse(process.env.NOW) : Date.now();
const log = (...a) => console.log(new Date(NOW).toISOString().slice(11, 19), "monthly:", ...a);
const md = s => String(s).replace(/([\\*_~`|>\[\]()])/g, "\\$1"), f = v => Number(v).toLocaleString("en-US");
async function sb(method, p, body, prefer) {
  const h = { apikey: KEY, "content-type": "application/json" }; if (!KEY.startsWith("sb_")) h.authorization = "Bearer " + KEY; if (prefer) h.prefer = prefer;
  const r = await fetch(URL_ + "/rest/v1/" + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  const t = await r.text(); if (!r.ok) throw new Error(`supabase ${r.status}: ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null;
}
const rd = (fl, d) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, fl), "utf8")); } catch (e) { return d; } };

(async () => {
  if (!URL_ || !KEY) return log("no Supabase secrets: nothing to do");
  const now = new Date(NOW), cur = now.toISOString().slice(0, 7);
  const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  const month = process.env.MONTH || prev;
  const st = (((await sb("GET", "credits_settings?key=eq.monthly_rewards&select=value")) || [])[0] || {}).value || {};
  if (st.paid && st.paid >= month) return;
  if (!process.env.MONTH) {
    if (month < START) return;
    const monthEnd = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    if (now.getUTCHours() < 3 && now.getUTCDate() === 1) return;
    const P = rd("prac.json", {}), newest = (P.pracMatches || []).reduce((a, m) => Math.max(a, Date.parse(String(m.at || "").replace(/Z$/, ":00Z")) || 0), 0);
    if (newest < monthEnd && NOW - monthEnd < 6 * 36e5) return log("waiting for prac.json to reach the new month");
  }
  const P = rd("prac.json", {}), Dd = rd("data.json", {}), AL = {}; Object.entries(Dd.aliases || {}).forEach(([k, v]) => AL[k.toLowerCase()] = v);
  const R = MR_compute(P.pracMatches || [], month, n => AL[String(n).toLowerCase()] || n);
  if (!R.pilots) { log("no pracs in", month); if (!DRY) await sb("POST", "credits_settings?on_conflict=key", { key: "monthly_rewards", value: { paid: month } }, "resolution=merge-duplicates,return=minimal"); return; }
  const rows = []; R.cats.forEach(c => c.rows.slice(0, 3).forEach((o, i) => rows.push({ pilot: o.n, amount: MR_PRIZES[i], ref: `${month}:${c.id}:${i + 1}`, note: `${month} ${c.name.replace(/^\S+\s/, "")} #${i + 1}: ${o.txt}`, cat: c.name, txt: o.txt, rank: i })));
  if (DRY) { rows.forEach(r => log(r.ref, r.pilot, "+" + r.amount, r.txt)); return; }
  const paid = await sb("POST", "rpc/grant_month", { p_rows: rows.map(({ pilot, amount, ref, note }) => ({ pilot, amount, ref, note })) }) || [];
  log("paid", paid.length, "of", rows.length, "rewards for", month);
  let C = []; try { C = await sb("GET", "pilot_claims?status=eq.approved&select=discord_id,pilots(name)") || []; } catch (e) {}
  const did = n => { const c = C.find(x => x.pilots && x.pilots.name.toLowerCase() === String(n).toLowerCase()); return c && c.discord_id; };
  const medal = ["🥇", "🥈", "🥉"], label = new Date(month + "-01T00:00:00Z").toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  const desc = R.cats.map(c => `**${c.name}**${c.min > 1 ? ` (${c.min}+ pracs${c.before ? `, ${c.before}+ before the month` : ""})` : ""}\n` + (c.rows.slice(0, 3).map((o, i) => `${medal[i]} **${md(o.n)}** ${o.txt} · +${f(MR_PRIZES[i])}`).join("\n") || "nobody qualified")).join("\n\n");
  const ids = [...new Set(rows.map(r => did(r.pilot)).filter(Boolean))];
  if (HOOK && paid.length) {
    const r = await fetch(HOOK, { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(20000), body: JSON.stringify({ username: "Playbook",
      content: ids.length ? `🏅 ${label} prac rewards: ${ids.map(x => `<@${x}>`).join(" ")}` : undefined, allowed_mentions: { users: ids },
      embeds: [{ color: 0xffd400, title: `🏅 ${label}: monthly prac rewards`, url: SITE + "#pracrewards",
        description: desc + `\n\n${R.pilots} pilots played. Credits are in the winners' accounts. A new race started on the 1st: see the [standings](${SITE}#pracrewards).`.slice(0, 3900),
        footer: { text: "credits only · play money · full 4v4 pracs, 5+ min played · UTC months" } }] }) });
    if (!r.ok) log("webhook answered", r.status);
  }
  await sb("POST", "credits_settings?on_conflict=key", { key: "monthly_rewards", value: { paid: month, at: new Date(NOW).toISOString() } }, "resolution=merge-duplicates,return=minimal");
})().catch(e => { log("error:", e.message); process.exitCode = 0; });
