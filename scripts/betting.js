/* Prac betting for preview.js (credits only, play money).
   open(mt, I, msg)   "Match started" seen in #discobot: opens a market in Supabase with odds from prac ratings, posts it to #betting
   line(text, msg)    every #discobot line: the first kill line ("X kb Y (123 dmg)") of a match closes its market
   tick()             closes markets whose time ran out
   settle(g)          a finished game (8 pilots, winner): pays the bets on its market, posts the result to #betting
   Rules live in Supabase (credits_settings 'betting', rpc place_bet / settle_market). Bets after the first kill are refunded.
   Env: SUPABASE_URL, SUPABASE_SERVICE_KEY (service key), BETTING_WEBHOOK (#betting). Without Supabase it does nothing. */
const SITE = "https://playbook.ssrl.gg/";
const URL_ = (process.env.SUPABASE_URL || "").replace(/\/$/, ""), KEY = process.env.SUPABASE_SERVICE_KEY || "", HOOK = process.env.BETTING_WEBHOOK || "";
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), "betting:", ...a);
const md = s => String(s).replace(/([\\*_~`|>\[\]()])/g, "\\$1");
const on = () => !!(URL_ && KEY);
const B = { open: {}, set: null, setAt: 0, loaded: false };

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
async function post(embed) {
  if (!HOOK) return;
  try { const r = await fetch(HOOK, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "Playbook Bets", allowed_mentions: { parse: [] }, embeds: [{ color: 0xffd400, footer: { text: "credits only · play money, never real money · playbook.ssrl.gg" }, ...embed }] }), signal: AbortSignal.timeout(20000) });
    if (!r.ok) log("webhook answered", r.status); } catch (e) { log("post:", e.message); }
}
const lc = s => String(s).trim().toLowerCase();
async function load() {   // a new run picks up markets the last run left open
  if (B.loaded || !on()) return; B.loaded = true;
  try { const L = await sb("GET", `bet_markets?status=in.(open,closed)&opened_at=gte.${new Date(Date.now() - 2 * 36e5).toISOString()}&select=*`);
    (L || []).forEach(m => B.open[m.id] = { id: m.id, a: m.names_a.map(lc), b: m.names_b.map(lc), closes: Date.parse(m.closes_at), kill: !!m.first_kill_at, status: m.status, p: +m.p_a, oa: +m.odds_a, ob: +m.odds_b, na: m.names_a, nb: m.names_b });
    if (L && L.length) log("picked up", L.length, "open market(s)"); } catch (e) { log("load:", e.message); }
}
const odds = (p, s) => Math.round(Math.min(+s.max_odds || 6, Math.max(+s.min_odds || 1.05, (1 - (+s.margin || 0)) / Math.max(p, 0.01))) * 100) / 100;

async function open(mt, I, msg) {
  if (!on()) return; await load();
  const s = await settings(); if (!s || !s.open) return;
  const r = n => { const o = I.pl[I.key(n)]; return o && o.rating != null ? o.rating : null; };
  const ra = mt.A.map(r), rb = mt.B.map(r); if (ra.some(v => v == null) || rb.some(v => v == null)) return log("no market: a pilot has no rating");
  const av = L => L.reduce((x, y) => x + y, 0) / L.length, p = 1 / (1 + Math.pow(10, -(av(ra) - av(rb)) / (+s.rating_scale || 240)));
  const t0 = Date.parse(msg.timestamp) || Date.now(), closeMs = t0 + (+s.close_s || 90) * 1000;
  if (closeMs - Date.now() < 15000) return log("no market: seen too late");
  const id = "prac-" + msg.id, oa = odds(p, s), ob = odds(1 - p, s);
  const row = { id, queue: mt.queue, names_a: mt.A, names_b: mt.B, keys_a: mt.A.map(n => I.key(n)), keys_b: mt.B.map(n => I.key(n)), p_a: Math.round(p * 1000) / 1000, odds_a: oa, odds_b: ob, opened_at: new Date(t0).toISOString(), closes_at: new Date(closeMs).toISOString() };
  try { await sb("POST", "bet_markets?on_conflict=id", row, "resolution=ignore-duplicates,return=minimal"); } catch (e) { return log("open:", e.message); }
  B.open[id] = { id, a: mt.A.map(lc), b: mt.B.map(lc), closes: closeMs, kill: false, status: "open", p, oa, ob, na: mt.A, nb: mt.B };
  log("market", id, `A ${oa} / B ${ob}`);
  const q = (side, st) => `${SITE}#bet=${encodeURIComponent(id)}.${side}.${st}`;
  await post({ title: "🎲 Bets open · next prac", url: SITE + "#betting",
    description: [`**Team A ${Math.round(p * 100)}% – ${100 - Math.round(p * 100)}% Team B**`, "",
      `🅰 **Team A @ ${oa}**: ${mt.A.map(md).join(", ")}`, `🅱 **Team B @ ${ob}**: ${mt.B.map(md).join(", ")}`, "",
      `⚡ Quick bet: [A 50](${q("A", 50)}) · [A 100](${q("A", 100)}) · [A 250](${q("A", 250)})  |  [B 50](${q("B", 50)}) · [B 100](${q("B", 100)}) · [B 250](${q("B", 250)})`, "",
      `⏱ Closes at the **first kill** or <t:${Math.floor(closeMs / 1000)}:R>, whichever comes first. Bets after the first kill are refunded.`,
      "You can back your own team, never bet against it. Log in with Discord on the Playbook to bet."].join("\n") });
}
const KILL = /^(.+?)\s+kb\s+(.+?)\s*\(\d+\s*dmg\)/i;
async function line(text, msg) {
  if (!on()) return; const k = String(text).replace(/\*\*|__|`/g, "").trim().match(KILL); if (!k) return;
  const a = lc(k[1]), b = lc(k[2]), at = msg.timestamp || new Date().toISOString();
  for (const m of Object.values(B.open)) {
    if (m.kill || ![...m.a, ...m.b].some(n => n === a || n === b)) continue;
    m.kill = true; m.status = "closed";
    try { await sb("PATCH", `bet_markets?id=eq.${encodeURIComponent(m.id)}&first_kill_at=is.null`, { first_kill_at: at, status: "closed" }, "return=minimal"); log("first kill closes", m.id, at); } catch (e) { log("close:", e.message); }
  }
}
async function tick() {
  if (!on()) return; await load();
  for (const m of Object.values(B.open)) {
    if (m.status === "open" && Date.now() > m.closes) { m.status = "closed"; try { await sb("PATCH", `bet_markets?id=eq.${encodeURIComponent(m.id)}&status=eq.open`, { status: "closed" }, "return=minimal"); } catch (e) {} }
    if (Date.now() - m.closes > 2 * 36e5) delete B.open[m.id];
  }
}
async function settle(g) {
  if (!on() || !g || !g.win || !Array.isArray(g.P)) return; await load();
  const A = new Set(g.P.filter(r => r[1] === "A").map(r => lc(r[0]))), Bs = new Set(g.P.filter(r => r[1] === "B").map(r => lc(r[0])));
  let best = null;
  for (const m of Object.values(B.open)) {
    const same = m.a.filter(n => A.has(n)).length + m.b.filter(n => Bs.has(n)).length, flip = m.a.filter(n => Bs.has(n)).length + m.b.filter(n => A.has(n)).length;
    const sc = Math.max(same, flip); if (sc >= 6 && (!best || sc > best.sc || (sc === best.sc && m.closes > best.m.closes))) best = { m, sc, flip: flip > same };
  }
  if (!best) return;
  const m = best.m, win = best.flip ? (g.win === "A" ? "B" : "A") : g.win;
  let r; try { r = await sb("POST", "rpc/settle_market", { p_market: m.id, p_winner: win, p_game: g.id || null }); } catch (e) { return log("settle:", e.message); }
  delete B.open[m.id]; log("settled", m.id, "winner", win, JSON.stringify(r));
  if (r && r.already) return;
  let L = []; try { L = await sb("GET", `bets_public?market_id=eq.${encodeURIComponent(m.id)}&select=pilot,side,stake,odds,status,payout&order=payout.desc`) || []; } catch (e) {}
  if (!L.length) return post({ title: `🏁 Team ${win} won · no bets on this one`, url: SITE + "#betting", description: `🅰 ${m.na.map(md).join(", ")}\n🅱 ${m.nb.map(md).join(", ")}` });
  const f = v => Number(v).toLocaleString("en-US");
  const won = L.filter(b => b.status === "won"), lost = L.filter(b => b.status === "lost"), vd = L.filter(b => b.status === "void");
  await post({ title: `🏁 Team ${win} won @ ${win === "A" ? m.oa : m.ob}`, url: SITE + "#betting", color: 0x3ad17a,
    description: [`${L.length} bet${L.length === 1 ? "" : "s"} · ${f(L.reduce((x, b) => x + b.stake, 0))} credits staked · **${f(r.paid || 0)} paid out**`, "",
      ...won.slice(0, 10).map(b => `✅ **${md(b.pilot)}** ${f(b.stake)} → **+${f(b.payout)}**`),
      ...lost.slice(0, 10).map(b => `❌ ${md(b.pilot)} −${f(b.stake)} on Team ${b.side}`),
      ...vd.slice(0, 5).map(b => `↩️ ${md(b.pilot)} ${f(b.stake)} refunded (bet after the first kill)`)].join("\n") });
}
module.exports = { open, line, tick, settle, on, _B: B, KILL };
