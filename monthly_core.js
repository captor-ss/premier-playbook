/* Monthly prac rewards: one rule for the Playbook (round 170 embeds this file) and the payout (scripts/monthly_rewards.js).
   Every UTC month the top 3 in each category get credits. Counted: full 4v4 pracs where the pilot played 5+ minutes.
   Month = the UTC month of the prac's end time ("at", else its date). Aliases count for the main pilot.
     pracs    most pracs played                         (tie: more wins)
     climb    biggest prac rating gain, 15+ pracs, 30+ pracs before the month (new pilots' ratings settle fast) (tie: more pracs)
     winrate  best win %, 30+ pracs                      (tie: more wins) */
const MR_PRIZES = [5000, 3000, 1500];
const MR_CATS = [
  { id: "pracs", name: "🏃 Most pracs", min: 1, val: o => o.g, fmt: o => `${o.g} pracs`, tie: (a, b) => b.w - a.w },
  { id: "climb", name: "📈 Biggest climb", min: 15, before: 30, val: o => o.rc, fmt: o => `${o.rc >= 0 ? "+" : ""}${o.rc} rating in ${o.g} pracs`, tie: (a, b) => b.g - a.g },
  { id: "winrate", name: "🏆 Best win %", min: 30, val: o => o.w / o.g, fmt: o => `${Math.round(o.w / o.g * 100)}% (${o.w}–${o.g - o.w})`, tie: (a, b) => b.w - a.w }];
function MR_month(m) { const a = m && m.at ? String(m.at) : String((m && m.date) || ""); return a.slice(0, 7); }
function MR_compute(games, month, alias) {
  alias = alias || (n => n);
  const mins = s => { const [a, b] = String(s || "0:0").split(":").map(Number); return (a || 0) + (b || 0) / 60; };
  const T = {}, prior = {};
  (games || []).forEach(m => {
    if (m && Array.isArray(m.P) && MR_month(m) && MR_month(m) < month) m.P.forEach(r => { const k = String(alias(r[0])).toLowerCase(); prior[k] = (prior[k] || 0) + 1; });
    if (!m || !Array.isArray(m.P) || m.P.length !== 8 || !m.win || MR_month(m) !== month) return;
    m.P.forEach(r => { if (mins(r[13]) < 5) return; const n = alias(r[0]), k = String(n).toLowerCase();
      const o = T[k] = T[k] || { n, g: 0, w: 0, rc: 0 }; o.g++; if (r[1] === m.win) o.w++; o.rc += +r[15] || 0; });
  });
  const L = Object.values(T);
  return { month, pilots: L.length, cats: MR_CATS.map(c => ({ id: c.id, name: c.name, min: c.min,
    before: c.before || 0, rows: L.filter(o => o.g >= c.min && (prior[String(o.n).toLowerCase()] || 0) >= (c.before || 0)).sort((a, b) => c.val(b) - c.val(a) || c.tie(a, b) || String(a.n).localeCompare(String(b.n))).slice(0, 10).map(o => ({ ...o, txt: c.fmt(o) })) })) };
}
if (typeof module !== "undefined") module.exports = { MR_compute, MR_month, MR_PRIZES, MR_CATS };
