/* Money leaderboard for #betting.
   - build(sb, hours): one embed with the best bettors by hit rate (settled bets, at least MIN_BETS) and the credits top 10.
     hours = null → all settled bets; a number → only bets placed in the last <hours> hours (the daily post).
   - Run as a script (population.yml): posts the daily board once a day after POST_HOUR UTC (last 24 h + credits top 10).
     The day already posted is kept in credits_settings (key money_board), so repeated rounds never post twice.
   Env: SUPABASE_URL, SUPABASE_SERVICE_KEY, BETTING_WEBHOOK. DRY=1 logs only. FORCE=1 posts now. */
const SITE = "https://playbook.ssrl.gg/";
const POST_HOUR = +(process.env.MONEY_BOARD_HOUR || 6);   // UTC: after the night's pracs
const f = v => Number(v).toLocaleString("en-US");
const md = s => String(s).replace(/([\\*_~`|>\[\]()])/g, "\\$1");
const medal = i => ["🥇", "🥈", "🥉"][i] || `${i + 1}.`;

async function build(sb, hours) {
  const since = hours ? `&created_at=gte.${new Date(Date.now() - hours * 36e5).toISOString()}` : "";
  const min = hours ? 3 : 5;
  const [L, C] = await Promise.all([
    sb("GET", `bets_public?status=in.(won,lost)${since}&select=pilot,stake,payout,status&limit=20000`),
    sb("GET", "pilot_credits?select=name,balance&order=balance.desc&limit=10")]);
  const T = {};
  (L || []).forEach(b => { const o = T[b.pilot] = T[b.pilot] || { n: b.pilot, bets: 0, won: 0, net: 0 };
    o.bets++; if (b.status === "won") o.won++; o.net += (b.status === "won" ? (b.payout || 0) : 0) - b.stake; });
  const A = Object.values(T).filter(o => o.bets >= min).map(o => ({ ...o, hit: o.won / o.bets }))
    .sort((a, b) => b.hit - a.hit || b.net - a.net).slice(0, 5);
  const N = Object.values(T).sort((a, b) => b.net - a.net).slice(0, 3).filter(o => o.net > 0);
  const lines = ["🎯 **Best hit rate**" + ` (at least ${min} settled bets)`];
  lines.push(A.length ? A.map((o, i) => `${medal(i)} **${md(o.n)}** ${Math.round(o.hit * 100)}% · ${o.won}/${o.bets} won · ${o.net >= 0 ? "+" : ""}${f(o.net)}`).join("\n") : "nobody yet");
  if (hours && N.length) lines.push("", "💰 **Biggest profit**", N.map((o, i) => `${medal(i)} **${md(o.n)}** +${f(o.net)}`).join("\n"));
  lines.push("", "🏦 **Credits top 10**", (C || []).map((o, i) => `${medal(i)} **${md(o.name)}** ${f(o.balance)}`).join("\n") || "–");
  const n = (L || []).length;
  lines.push("", `${f(n)} settled bets${hours ? " in the last 24 h" : " in total"}, ${Object.keys(T).length} bettors.`);
  return { title: hours ? "💸 Money leaderboard · last 24 h" : "💸 Money leaderboard", url: SITE + "#betstats", color: 0xffd400, description: lines.join("\n").slice(0, 4000) };
}
module.exports = { build, POST_HOUR };

if (require.main === module) {
  const URL_ = (process.env.SUPABASE_URL || "").replace(/\/$/, ""), KEY = process.env.SUPABASE_SERVICE_KEY || "", HOOK = process.env.BETTING_WEBHOOK || "", DRY = process.env.DRY === "1", FORCE = process.env.FORCE === "1";
  const log = (...a) => console.log(new Date().toISOString().slice(11, 19), "money board:", ...a);
  async function sb(method, p, body, prefer) {
    const h = { apikey: KEY, "content-type": "application/json" }; if (!KEY.startsWith("sb_")) h.authorization = "Bearer " + KEY; if (prefer) h.prefer = prefer;
    const r = await fetch(URL_ + "/rest/v1/" + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
    const t = await r.text(); if (!r.ok) throw new Error(`supabase ${r.status}: ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null;
  }
  (async () => {
    if (!URL_ || !KEY) return log("no Supabase secrets: nothing to do");
    const now = new Date(), day = now.toISOString().slice(0, 10);
    const st = ((await sb("GET", "credits_settings?key=eq.money_board&select=value")) || [])[0];
    if (!FORCE && ((st && st.value && st.value.day === day) || now.getUTCHours() < POST_HOUR)) return;
    const s = ((await sb("GET", "credits_settings?key=eq.betting&select=value")) || [])[0]; if (!s || !s.value || !s.value.open) return log("betting is closed");
    const embed = await build(sb, 24);
    if (DRY || !HOOK) return log(DRY ? "dry:" : "no BETTING_WEBHOOK:", embed.title, "\n" + embed.description);
    const r = await fetch(HOOK, { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(20000),
      body: JSON.stringify({ username: "Playbook Bets", allowed_mentions: { parse: [] }, embeds: [{ footer: { text: "credits only · play money, never real money · playbook.ssrl.gg · !top in game or Discord" }, ...embed }] }) });
    if (!r.ok) return log("webhook answered", r.status);
    await sb("POST", "credits_settings?on_conflict=key", { key: "money_board", value: { day }, note: "last daily money leaderboard post (scripts/money_board.js)" }, "resolution=merge-duplicates,return=minimal");
    log("posted for", day);
  })().catch(e => { log("error:", e.message); process.exitCode = 0; });
}
