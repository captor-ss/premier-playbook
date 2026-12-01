#!/usr/bin/env node
/* Fills Season One league box scores that only have K/D/A and minutes (data.json box rows with dealt == null).
   League games are on Subspace Reloaded as svs-league-4v4-N (ssrl.gg links them as "Scoreboard on Reloaded").
   Walks N = 1.. until 15 misses in a row, matches each game to a data.json match by its pilots and the date
   (±1 day), and fills the missing columns per pilot. Rows that already have numbers are only compared, never
   changed: the log shows how close the computed numbers are, as a check of the column mapping.
   Box columns: [matchId, pilot, team, K, D, A, minutes, dealt_k, taken_k, gunHits, gunShots, bombHits, bombShots,
   forcedRepels, lethal, wastedRepels, wastedRockets, minesLaid, mineHits, subFlag]. Env DRY=1: log only. */
const fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, ".."), DATA = path.join(ROOT, "data.json");
const { get } = require("./prac_sync.js");
const DRY = process.env.DRY === "1", MAX_MISS = 15, MAX_N = 400;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), "backfill:", ...a);
const D = JSON.parse(fs.readFileSync(DATA, "utf8"));
const AL = {}; Object.entries(D.aliases || {}).forEach(([k, v]) => AL[k.toLowerCase()] = String(v).toLowerCase());
const key = n => { const k = String(n || "").toLowerCase(); return AL[k] || k; };
const res = {}; (D.results || []).forEach(r => res[r.id] = r);
const byMatch = {}; D.box.forEach(r => (byMatch[r[0]] = byMatch[r[0]] || []).push(r));
const need = new Set(D.box.filter(r => r[7] == null).map(r => r[0]));
const day = s => typeof s === "number" ? s : Date.parse(String(s).slice(0, 10));

function cols(M) {
  const dealt = (M.damageDealtGuns || 0) + (M.damageDealtBombs || 0), taken = (M.damageTakenGuns || 0) + (M.damageTakenBombs || 0);
  const r1 = v => Math.round(v * 10) / 10;
  return { 7: r1(dealt / 1000), 8: r1(taken / 1000), 9: M.gunHits ?? null, 10: M.firesBullet ?? null, 11: M.bombHits ?? null, 12: M.firesBomb ?? null,
    13: r1(M.repelCredit || 0), 14: Math.round(M.killDamage || 0), 15: M.wastedRepels || 0, 16: M.wastedRockets || 0,
    17: M.firesMine ?? M.minesLaid ?? 0, 18: M.mineHits ?? 0 };
}

(async () => {
  log("box rows", D.box.length, "· matches missing stats:", [...need].sort((a, b) => a - b).join(", "));
  let miss = 0, filled = 0, checked = 0, close = 0; const used = new Set();
  for (let n = 1; n <= MAX_N && miss < MAX_MISS; n++) {
    let d; try { d = await get("/matches/svs-league-4v4-" + n); } catch (e) { miss++; continue; }
    miss = 0;
    const T = (d && d.teams) || [], P = T.flatMap(t => (t.players || []).map(p => ({ n: p.displayName, M: p.metrics || {} })));
    if (!P.length) continue;
    const w0 = d.match && (d.match.endedAt || d.match.startedAt), when = w0 ? new Date(+w0 || w0).toISOString() : "";
    const ks = new Set(P.map(p => key(p.n)));
    // best data.json match: most shared pilots, date within a day
    let best = null;
    Object.entries(byMatch).forEach(([id, rows]) => { if (used.has(+id)) return; const r = res[id];
      if (r && when && Math.abs(day(r.date) - Date.parse(when)) > 864e5 * 1.5) return;
      const ov = rows.filter(x => ks.has(key(x[1]))).length; if (!best || ov > best.ov) best = { id: +id, ov, rows }; });
    if (!best || best.ov < Math.min(6, best.rows.length)) { log(`league-4v4-${n} (${when.slice(0, 10)}): no data.json match`); continue; }
    used.add(best.id);
    const isNeed = need.has(best.id); let f = 0;
    best.rows.forEach(row => { const p = P.find(x => key(x.n) === key(row[1])); if (!p) return; const c = cols(p.M);
      if (row[7] == null) { Object.entries(c).forEach(([i, v]) => { row[+i] = v; }); f++; }
      else { checked++; if (Math.abs((row[7] || 0) - c[7]) <= 1.5) close++; } });
    filled += f;
    log(`league-4v4-${n} → match ${best.id} (R${(res[best.id] || {}).rd}, ${(res[best.id] || {}).date})${isNeed ? `: filled ${f} rows` : ": complete already"}`);
  }
  log(`done: filled ${filled} rows · check on complete matches: ${close}/${checked} dealt within 1.5k`);
  const left = new Set(D.box.filter(r => r[7] == null).map(r => r[0]));
  log("still missing:", left.size ? [...left].join(", ") : "none");
  if (checked && close / checked < 0.8) { log("column check failed (<80% close): NOT saving"); process.exitCode = 1; return; }
  if (!DRY && filled) { fs.writeFileSync(DATA, JSON.stringify(D)); log("data.json saved"); }
})().catch(e => { console.error("backfill failed:", e.message); process.exitCode = 1; });
