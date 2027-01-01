// Tournament games for the Playbook's Events section.
// Reads events_config.json (squads, fixtures: edited by hand) and, for each event with a "reloadedType", pulls its games
// from Subspace Reloaded (same page data as prac_sync.js), then writes events.json = config + games + kill feeds.
// Run every population round; only new or unfinished games are fetched. DRY=1 prints instead of writing.
const fs = require("fs"), JSON5 = require("json5");
const BASE = "https://subspacereloaded.com", DRY = process.env.DRY === "1";
const load = (p, d) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) { return d; } };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), "events:", ...a);
const mss = s => { s = Math.floor(s); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
const rate = (mu, sg) => Math.round(10 * (mu - 3 * sg) + 100);
const r1 = x => Math.round(x * 10) / 10;

async function get(path) {
  const r = await fetch(BASE + path + (path.includes("?") ? "&" : "?") + "t=" + Date.now(), {
    headers: { "User-Agent": "premier-playbook-sync/1.0 (+https://playbook.ssrl.gg)" }, signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new Error(r.status + " " + path);
  return extract(await r.text());
}
function extract(html) {   // SvelteKit page data: `data: [ ... ]` inside kit.start(...)
  const i = html.indexOf("data: ["); if (i < 0) throw new Error("no page data");
  let d = 0, q = null, esc = false; const j = i + 6;
  for (let k = j; k < html.length; k++) {
    const c = html[k];
    if (q) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === "`") { q = c; continue; }
    if (c === "[" || c === "{") d++;
    else if (c === "]" || c === "}") { if (--d === 0) {
      const s = html.slice(j, k + 1).replace(/new Date\((-?\d+)\)/g, "$1").replace(/\bvoid 0\b/g, "null");
      const a = JSON5.parse(s); const node = a.filter(x => x && x.type === "data").pop(); return node ? node.data : null; } }
  }
  throw new Error("page data not closed");
}
// one game: same row layout as prac.json so the Playbook can reuse its prac code
// P rows: [name, side, K, D, A, repels, dmg dealt k, dmg taken k, eff, kill dmg k, gun%, bomb%, wasted reps, playing time, rating, rating ±, solo, wasted rockets]
function toGame(d, type) {
  const m = d.match, id = m.seq;   // gameType not checked: the page is fetched by its type-specific URL
  if (m.finalState && m.finalState !== "completed") return { pending: true };
  const T = (d.teams || []).slice().sort((a, b) => a.teamIndex - b.teamIndex);
  if (T.length !== 2) return { pending: true };
  const rows = [], dead = [0, 0];
  T.forEach((t, ti) => (t.players || []).forEach(p => {
    const M = p.metrics; if (!M) return; dead[ti] += M.deaths || 0;
    const dealt = (M.damageDealtGuns || 0) + (M.damageDealtBombs || 0), taken = (M.damageTakenGuns || 0) + (M.damageTakenBombs || 0);
    rows.push([p.displayName, ti ? "B" : "A", M.kills || 0, M.deaths || 0, M.assists || 0, r1(M.repelCredit || 0), Math.round(dealt / 1000), Math.round(taken / 1000),
      M.weaponEnergySpent ? Math.round(100 * dealt / M.weaponEnergySpent) / 100 : 0, r1((M.killDamage || 0) / 1000),
      M.firesBullet ? Math.round(100 * M.gunHits / M.firesBullet) : null, M.firesBomb ? Math.round(100 * M.bombHits / M.firesBomb) : 0,
      M.wastedRepels || 0, mss(M.playingTime || 0), p.ratingMuAfter != null ? rate(p.ratingMuAfter, p.ratingSigmaAfter) : null, null, M.soloKills || 0, M.wastedRockets || 0]);
  }));
  if (rows.length < 2) return { pending: true };
  const score = [dead[1], dead[0]], winT = T.find(t => t.rank === 1);
  const win = winT ? (winT.teamIndex === T[0].teamIndex ? "A" : "B") : (score[0] >= score[1] ? "A" : "B");
  const end = m.endedAt || m.startedAt;
  const feed = (d.timeline || []).filter(e => e.kind === "kill" && e.killer && e.player).map(e => [Math.floor(e.t), e.killer, e.player,
    (Array.isArray(e.credit) ? e.credit : []).filter(c => c && c.player).slice(0, 3).map(c => [c.player, Math.round(+c.damage || 0)]),
    e.killerShip != null ? +e.killerShip : null, e.ship != null ? +e.ship : null, e.knockout ? 1 : 0]);
  return { g: { id, at: new Date(end).toISOString().slice(0, 16) + "Z", dur: mss(m.durationSec || 0), score, win, P: rows }, feed };
}

(async () => {
  const C = load("events_config.json", null); if (!C) return log("no events_config.json");
  const OLD = load("events.json", { events: [] }), out = { updated: new Date().toISOString(), events: [] };
  for (const ev of C.events || []) {
    const prev = (OLD.events || []).find(x => x.id === ev.id) || {}, games = (prev.games || []).slice(), feed = { ...(prev.feed || {}) };   // copies: OLD must stay unchanged, or the "anything new?" check below never sees the new games
    if (ev.reloadedType) {
      try {
        const have = new Set(games.map(g => +g.id)), ids = [];
        let before = null;
        for (let page = 0; page < 4; page++) {
          const L = await get(`/matches?type=${ev.reloadedType}` + (before ? "&before=" + before : ""));
          const M = L.matches || [];   // the list is already filtered by the type in the URL
          M.forEach(x => { const n = +String(x.matchId).split("-").pop(); if (n && !have.has(n)) ids.push(n); });
          if (!L.nextCursor || !M.length) break; before = L.nextCursor;
        }
        for (const n of [...new Set(ids)].sort((a, b) => a - b).slice(0, 20)) {
          try { const r = toGame(await get(`/matches/${ev.reloadedType}-${n}`), ev.reloadedType);
            if (r.g) { games.push(r.g); feed[r.g.id] = r.feed; log(ev.id, "game", n, r.g.score.join("–")); } }
          catch (e) { log(ev.id, "game", n, "failed:", e.message); }
        }
      } catch (e) { log(ev.id, "list failed:", e.message); }
    }
    games.sort((a, b) => a.id - b.id);
    out.events.push({ ...ev, games, feed });
  }
  const s = JSON.stringify(out);
  if (DRY) return log("dry:", out.events.map(e => `${e.id}: ${e.games.length} games`).join(", "));
  const before = JSON.stringify({ ...OLD, updated: null }), after = JSON.stringify({ ...out, updated: null });
  if (before !== after) { fs.writeFileSync("events.json", s); log("events.json written:", out.events.map(e => `${e.id} ${e.games.length} games`).join(", ")); }
})().catch(e => { log("error:", e.message); process.exitCode = 0; });
