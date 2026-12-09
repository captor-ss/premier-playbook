/* Igniter pracs: one rule for the Playbook (round 133 embeds this file) and the #zone-status posts (zone.js).
   After the zone has been quiet for IGN_HOURS (no prac started for that long), the first FULL Standard Fours prac is an
   Igniter prac: every pilot in it gets double XP for that game, at most one Igniter bonus per pilot per UTC day.
   Full = 8+ different pilots, 4+ on each side, and a normal finish (12 kills, no forfeit) or 10+ minutes.
   Prac data only (prac.json pracMatches), so it can always be recomputed; league games never count.
   Since 2026-12-09 03 UTC the Igniter must start within IGN_WINDOW_MIN of the first prac after the quiet;
   if no full prac starts in that window the zone is awake again and there is no Igniter this time.
   Start time = end time ("at") minus duration. Games without "at" (older than late Oct 2026) can't be timed. */
const IGN_HOURS = 8, IGN_WINDOW_MIN = 60, IGN_WINDOW_FROM = Date.parse("2026-12-09T03:00:00Z");
function IGN_compute(games, opt) {
  opt = opt || {};
  const H = (opt.hours || IGN_HOURS) * 3600e3;
  const hday = t => new Date(t).toISOString().slice(0, 10);   // UTC day
  const secs = d => { const [m, s] = String(d || "0:0").split(":").map(Number); return (m || 0) * 60 + (s || 0); };
  const G = (games || []).filter(g => g.at && !g.bf).map(g => { const end = Date.parse(String(g.at).replace(/Z$/, ":00Z")), durS = secs(g.dur); return { g, end, durS, start: end - durS * 1000 }; })
    .filter(x => isFinite(x.start)).sort((a, b) => a.start - b.start);
  const full = x => { const P = x.g.P || [], n = new Set(P.map(r => String(r[0]).toLowerCase())), side = s => new Set(P.filter(r => r[1] === s).map(r => String(r[0]).toLowerCase())).size;
    return n.size >= 8 && side("A") >= 4 && side("B") >= 4 && ((!x.g.ff && Math.max(...(x.g.score || [0])) >= 12) || x.durS >= 600); };
  const list = [], got = {}; let armed = false, quietFrom = null, wake = null, gap = 0, expired = null;
  for (let i = 0; i < G.length; i++) {
    const x = G[i], prev = G[i - 1];
    if (prev && x.start - prev.start >= H) { armed = true; quietFrom = prev.start; wake = x.start; gap = x.start - prev.start; }
    if (armed && wake >= IGN_WINDOW_FROM && x.start - wake > IGN_WINDOW_MIN * 6e4) { armed = false; expired = { wake, quietMs: gap }; }
    if (armed && full(x)) {
      armed = false; const d = hday(x.start), bonus = [], already = [];
      [...new Set((x.g.P || []).map(r => r[0]))].forEach(n => { const k = String(n).toLowerCase() + "|" + d; if (got[k]) already.push(n); else { got[k] = 1; bonus.push(n); } });
      list.push({ id: x.g.id, date: x.g.date, start: x.start, quietMs: wake >= IGN_WINDOW_FROM ? gap : x.start - quietFrom, pilots: bonus, already });
    }
  }
  const last = G[G.length - 1];
  return { hours: opt.hours || IGN_HOURS, list, ids: new Set(list.map(x => x.id)), armed, quietFrom: armed ? quietFrom : null, wake: armed ? wake : null, windowEnds: armed && wake >= IGN_WINDOW_FROM ? wake + IGN_WINDOW_MIN * 6e4 : null, expired, lastStart: last ? last.start : null,
    // pilot (lowercase) → game ids with their Igniter bonus
    byPilot: list.reduce((o, x) => { x.pilots.forEach(n => (o[String(n).toLowerCase()] = o[String(n).toLowerCase()] || []).push(x.id)); return o; }, {}) };
}
if (typeof module !== "undefined") module.exports = { IGN_compute, IGN_HOURS, IGN_WINDOW_MIN };
