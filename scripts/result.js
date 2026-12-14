#!/usr/bin/env node
/* Prac results for Discord (#prac-preview): the follow-up to each preview.
   preview.js calls embed() itself within about 30 s of a game ending (that is the normal path).
   Run on its own, for every new Standard Fours prac in prac.json it posts the score, the pre-game win chance against
   the result (favourite won or upset) and the MVP of the winning side. Runs in population.yml right
   after prac_sync.js. State: result_state.json (last posted prac id).

   Win chance: same model as preview.js, 1/(1+10^(-(ra-rb)/240)) on the sides' average rating before
   the game (rating after the game minus its change).
   MVP: best kills + 0.7 × assists − 0.4 × deaths + 0.3 × solo kills on the winning side.

   Env:  PREVIEW_WEBHOOK  webhook of #prac-preview. Without it the post is only logged.
         DRY=1            log only, state not saved
   No dependencies: Node 18+. */
const { linkify } = require("./discord_link.js");
const fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, "..");
const PRAC = path.join(ROOT, "prac.json"), DATA = path.join(ROOT, "data.json"), STATE = path.join(ROOT, "result_state.json");
const SITE = "https://playbook.ssrl.gg/";
const HOOK = process.env.PREVIEW_WEBHOOK || "", DRY = process.env.DRY === "1";
const SCALE = 240, MAX_AGE_H = 3, MAX_POST = 6;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), "result:", ...a);
const md = s => String(s).replace(/([\\*_~`|>\[\]()])/g, "\\$1");
const link = (n, page) => `[**${md(n)}**](${SITE}#player/${encodeURIComponent(page || n)})`;   // shown name, Playbook page
const mvpScore = r => (+r[2] || 0) + 0.7 * (+r[4] || 0) - 0.4 * (+r[3] || 0) + 0.3 * (+r[16] || 0);

// replay page: /replay/<replay id> when the match data names one, else the match redirect. ?t= is in 1/100 s.
const REPLAY = (id, rid) => rid ? `https://replays.subspacereloaded.com/replay/${rid}` : `https://subspacereloaded.com/matches/svs-4v4-${id}`;
const clock = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
// the go-ahead kill: after it the winners led for the rest of the game
function decider(m, feed) {
  if (!Array.isArray(feed) || !feed.length) return null;
  const side = sideMap(m);
  let lead = 0, pick = null;
  feed.slice().sort((a, b) => a[0] - b[0]).forEach(([t, k, v]) => {
    const ks = side[k], vs = side[v]; if (!ks || !vs || ks === vs) return;
    lead += (ks === m.win ? 1 : -1);
    if (ks === m.win && lead === 1) pick = { t: +t, k, v };
  });
  return pick;
}

const SHIPS = ["Warbird", "Javelin", "Spider", "Leviathan", "Terrier", "Weasel", "Lancaster", "Shark"];
const ship = i => i != null && SHIPS[+i] ? SHIPS[+i] : null;
const CLIP_LEAD = 10;   // replay starts this many seconds before the knockout
// box score as a fixed-width table: forced reps, damage, efficiency, exchange, lethal, accuracy, waste, time, rating
function box(L, nm) {
  const pad = (v, n, r) => { v = String(v == null ? "–" : v); return r ? v.padStart(n) : v.padEnd(n); };
  const nmS = r => String(nm(r[0])).slice(0, 9);
  const xch = r => (+r[6] || 0) + (+r[7] || 0) ? Math.round(100 * r[6] / (+r[6] + +r[7])) + "%" : "–";
  const rat = r => r[14] != null ? `${r[14]}${r[15] != null ? (+r[15] >= 0 ? "+" : "") + r[15] : ""}` : "–";
  const t1 = r => pad(nmS(r), 10) + pad(r[5], 4, 1) + pad(`${r[6]}/${r[7]}`, 7, 1) + pad(xch(r), 5, 1) + pad(r[8], 5, 1) + pad(r[9], 5, 1);
  const t2 = r => pad(nmS(r), 10) + pad(r[10] != null ? r[10] + "%" : "–", 5, 1) + pad(r[11] != null ? r[11] + "%" : "–", 5, 1) + pad(`${r[12] || 0}/${r[17] || 0}`, 6, 1) + pad(r[13], 6, 1) + pad(rat(r), 7, 1);
  return { t1, t2,
    h1: pad("Pilot", 10) + pad("Rep", 4, 1) + pad("Dmg", 7, 1) + pad("Xch", 5, 1) + pad("Eff", 5, 1) + pad("Leth", 5, 1),
    h2: pad("Pilot", 10) + pad("Gun", 5, 1) + pad("Bomb", 5, 1) + pad("W.R/K", 6, 1) + pad("Time", 6, 1) + pad("Rating", 7, 1) };
}
// the first pilot out (third death): who, by whom, in what, with how much damage
// deciding kill = the LAST knockout (3rd death) that put the eventual winners a pilot up from level numbers:
// 4v4 → 4v3 if they never lose the lead; after a comeback (4v3 → 3v3 → 3v2) it's the 3v2 kill; at 11–11 (1v1) it's the last kill.
// On a teamkill the winner who did the most damage to the knocked-out pilot gets it. No knockouts in the feed (some forfeits): none.
// side of a pilot by name, also when the kill feed spells the name in other letter case
function sideMap(m) { const S = {}; m.P.forEach(r => { S[r[0]] = r[1]; S[String(r[0]).toLowerCase()] = r[1]; }); return new Proxy(S, { get: (t, k) => typeof k === "string" ? (t[k] !== undefined ? t[k] : t[k.toLowerCase()]) : t[k] }); }
function decidingKO(m, feed) {
  if (!Array.isArray(feed) || !feed.length || !m.win) return null;
  const side = sideMap(m);
  // same-second trades (both die at 1v1): the winners' loss first, so the last word is theirs
  const F = feed.slice().sort((a, b) => a[0] - b[0] || (side[b[2]] === m.win) - (side[a[2]] === m.win)), D = {}, up = { A: 4, B: 4 }; let best = null;
  for (const e of F) { const v = side[e[2]]; if (!v) continue; D[e[2]] = (D[e[2]] || 0) + 1;
    if (!(e[6] === 1 || D[e[2]] === 3) || D[e[2]] > 3) continue;
    const was = up.A - up.B; up[v]--;
    if (was === 0 && v !== m.win) best = { e, from: { ...up, [v]: up[v] + 1 }, to: { ...up } }; }
  if (!best) return null;
  const fo0 = firstOut(m, feed), e = best.e, cr = Array.isArray(e[3]) ? e[3] : [], tk = side[e[1]] !== m.win;
  const foes = cr.filter(c => side[c[0]] === m.win).sort((a, b) => b[1] - a[1]);
  return { ...best, hero: tk ? (foes[0] || [null])[0] : e[1], tk, foes, later: F.indexOf(e) !== F.indexOf(fo0), comeback: !!fo0 && side[fo0[2]] === m.win };
}
function firstOut(m, feed) {
  if (!Array.isArray(feed) || !feed.length) return null;
  const F = feed.slice().sort((a, b) => a[0] - b[0]), D = {};
  for (const e of F) { D[e[2]] = (D[e[2]] || 0) + 1; if (e[6] === 1 || D[e[2]] === 3) return e; }
  return null;
}

// game story from the kill feed: biggest deficit the winners came back from, clutch 1vN wins
function story(m, feed) {
  if (!Array.isArray(feed) || !feed.length) return {};
  const side = sideMap(m);
  const W = m.win, L = W === "A" ? "B" : "A", pts = { A: 0, B: 0 }, deaths = {}, out = { A: new Set(), B: new Set() };
  let worst = 0, clutch = null;
  feed.slice().sort((a, b) => a[0] - b[0]).forEach(e => {
    const v = e[2], vs = side[v], ks = side[e[1]]; if (!vs) return;
    pts[vs === "A" ? "B" : "A"]++;   // a death is a point for the other side
    deaths[v] = (deaths[v] || 0) + 1; if (e[6] === 1 || deaths[v] >= 3) out[vs].add(v);
    worst = Math.max(worst, pts[L] - pts[W]);
    const aliveW = m.P.filter(r => r[1] === W && !out[W].has(r[0])), aliveL = 4 - out[L].size;
    if (!clutch && aliveW.length === 1 && aliveL >= 2) clutch = { n: aliveW[0][0], vs: aliveL, t: e[0] };
  });
  return { back: worst >= 4 ? worst : 0, clutch };   // 4+ down: about 4 % of pracs
}

function embed(m, AL, feed) {
  const nameOf = n => AL[String(n).toLowerCase()] || n;
  const side = s => m.P.filter(r => r[1] === s);
  const pre = r => r[14] != null ? (+r[14]) - (+r[15] || 0) : null;
  const avg = L => { const v = L.map(pre).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const A = side("A"), B = side("B"), ra = avg(A), rb = avg(B);
  const pa = ra != null && rb != null ? 1 / (1 + Math.pow(10, -(ra - rb) / SCALE)) : null;
  const W = m.win === "A" ? A : B, pw = pa == null ? null : m.win === "A" ? pa : 1 - pa, pct = pw == null ? null : Math.round(pw * 100);
  const sc = m.score || [], wl = m.win === "A" ? `${sc[0]}–${sc[1]}` : `${sc[1]}–${sc[0]}`;
  let head;
  if (pct == null) head = `**Team ${m.win} won ${wl}**`;
  else if (pct >= 47 && pct <= 53) head = `🪙 Coin flip → **Team ${m.win} won ${wl}**`;
  else if (pct > 53) head = `✅ Favourite **Team ${m.win}** (${pct}%) won ${wl}`;
  else head = `😱 **Upset!** Team ${m.win} had a ${pct}% chance and won ${wl}`;
  // pilots who left early: played a minute+ less than the game and were not knocked out
  const dur = (s => { const [a, b] = String(s || "0:0").split(":").map(Number); return a * 60 + b; });
  const left = m.P.filter(r => dur(m.dur) && dur(r[13]) < dur(m.dur) - 60 && (+r[3] || 0) < 3);
  const st = story(m, feed || m.feed);
  // MVP: the game's own MVP (from the match page) when known, else the Playbook's (best score on the winning side)
  const gm = m.gameMvp && m.P.find(r => String(r[0]).toLowerCase() === String(m.gameMvp).toLowerCase());
  const mvp = gm || W.slice().sort((x, y) => mvpScore(y) - mvpScore(x) || (+y[15] || 0) - (+x[15] || 0))[0];
  const row = L => L.map(r => `${link(r[0], nameOf(r[0]))} ${r[2]}/${r[3]}/${r[4]}${r[15] != null ? ` (${+r[15] >= 0 ? "+" : ""}${r[15]})` : ""}`).join(" · ");
  const lines = [head, "", `**Team A**${m.win === "A" ? " 🏆" : ""}: ${row(A)}`, `**Team B**${m.win === "B" ? " 🏆" : ""}: ${row(B)}`];
  const bx = box(null, n => n);
  lines.push("```", bx.h1, ...A.map(bx.t1), "", ...B.map(bx.t1), "```", "```", bx.h2, ...A.map(bx.t2), "", ...B.map(bx.t2), "```");
  // deciding kill (see decidingKO()). The replay link starts CLIP_LEAD s before it.
  const dk = decidingKO(m, feed || m.feed);
  if (dk) {
    const e = dk.e, hero = dk.hero, dmg = hero ? (dk.foes.find(c => c[0] === hero) || [])[1] : null;
    const help = dk.foes.filter(c => c[0] !== hero).map(c => `${md(c[0])} ${c[1]}`).join(", ");
    const ks = ship(e[4]), vs = ship(e[5]), at = Math.max(0, e[0] - CLIP_LEAD), W = m.win, Lz = W === "A" ? "B" : "A";
    const url = m.replayId ? REPLAY(m.id, m.replayId) + "?t=" + Math.round(at * 100) : REPLAY(m.id);
    const who = hero ? `${link(hero, nameOf(hero))}${!dk.tk && ks ? ` (${ks})` : ""}` : "a teamkill";
    lines.push("", `🎯 **Deciding kill ${clock(e[0])}:** ${who} knocked out ${md(e[2])}${vs ? ` (${vs})` : ""}, ${dk.from[W]}v${dk.from[Lz]} → **${dk.to[W]}v${dk.to[Lz]}**${dk.later ? (dk.comeback ? " after the comeback" : " after it was level again") : ""}` +
      `${dk.tk ? ` (teamkill by ${md(e[1])}${hero ? `, ${md(hero)} did the most damage` : ""})` : ""}${dmg ? ` · ${dmg} dmg` : ""}${help ? ` · assist ${help}` : ""}` +
      ` · [🎬 watch from ${clock(at)}](${url})${hero ? ` · pick **${md(hero)}** in the player menu` : ""}`);
  } else lines.push("", `[🎬 Replay](${REPLAY(m.id, m.replayId)})`);
  if (st.back) lines.push("", `🔄 **Comeback:** Team ${m.win} was down by **${st.back}** and still won.`);
  if (st.clutch) lines.push(`🦸 **Clutch 1v${st.clutch.vs}:** ${link(st.clutch.n, nameOf(st.clutch.n))} was the last pilot standing for Team ${m.win} at ${clock(st.clutch.t)} and won it.`);
  if (left.length) lines.push("", `🚪 **Left early:** ${left.map(r => `${md(r[0])} (played ${r[13]} of ${m.dur})`).join(", ")} · stats count as played`);
  if (mvp) lines.push("", `⭐ **MVP:** ${link(mvp[0], nameOf(mvp[0]))} ${mvp[2]}/${mvp[3]}/${mvp[4]} (${mvp[2]} kill${+mvp[2] === 1 ? "" : "s"}, ${mvp[3]} death${+mvp[3] === 1 ? "" : "s"}, ${mvp[4]} assist${+mvp[4] === 1 ? "" : "s"}${+mvp[16] ? `, ${mvp[16]} solo` : ""})`);
  // LVP: the lowest MVP score of all 8 (same formula), ties: bigger rating loss. Prac bets settle on this too.
  const lv = lvpOf(m, feed || m.feed), lvp = lv && m.P.find(r => r[0] === lv.n);
  if (lvp) lines.push(`🐌 **LVP:** ${link(lvp[0], nameOf(lvp[0]))} ${lvp[2]}/${lvp[3]}/${lvp[4]}${lv.first ? " · first one out" : ""} (lowest score of all 8: kills + assists − deaths, first out −${LVP_FIRST_OUT})`);
  return { title: `Result · ${m.dur || ""}`.trim(), url: SITE + "#prac", description: lines.join("\n").slice(0, 3500), color: pct != null && pct < 47 ? 0xff5a5a : 0x3ad17a, footer: { text: "K/D/A (rating ±) · Rep forced repels · Dmg dealt/taken k · Eff efficiency · Xch dmg exchange · Leth lethal k · W.R/K wasted repels/rockets · playbook.ssrl.gg" } };
}

function main() {
  if (!fs.existsSync(PRAC)) return log("no prac.json");
  const P = JSON.parse(fs.readFileSync(PRAC, "utf8"));
  let AL = {}; try { Object.entries(JSON.parse(fs.readFileSync(DATA, "utf8")).aliases || {}).forEach(([k, v]) => AL[k.toLowerCase()] = v); } catch (e) {}
  const M = (P.pracMatches || []).filter(m => m && Array.isArray(m.P) && m.P.length === 8 && m.win).sort((a, b) => +a.id - +b.id);
  if (!M.length) return;
  let S = null; try { S = JSON.parse(fs.readFileSync(STATE, "utf8")); } catch (e) {}
  const top = +M[M.length - 1].id;
  if (!S) { S = { lastId: top }; if (!DRY) fs.writeFileSync(STATE, JSON.stringify(S)); return log("first run: starting after prac", top); }
  const cut = new Date(Date.now() - MAX_AGE_H * 36e5).toISOString().slice(0, 16);
  const fresh = M.filter(m => +m.id > S.lastId && (process.env.ALL === "1" || (m.at || "") >= cut)).slice(-MAX_POST);
  const save = () => { S.lastId = Math.max(S.lastId, top); if (!DRY) fs.writeFileSync(STATE, JSON.stringify(S)); };
  if (!fresh.length) return save();
  const embeds = fresh.map(m => embed(m, AL, (P.pracFeed || {})[String(m.id)]));
  embeds.forEach(e => { log("##", e.title); e.description.split("\n").forEach(l => log("  ", l)); });
  if (!HOOK || DRY) { save(); return log(HOOK ? "dry run" : "no PREVIEW_WEBHOOK: logged only"); }
  return fetch(HOOK, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(linkify({ username: "Playbook", allowed_mentions: { parse: [] }, embeds })), signal: AbortSignal.timeout(20000) })
    .then(r => { if (!r.ok) throw new Error("Discord answered " + r.status); save(); log("posted", embeds.length); })
    .catch(e => { console.error("result: post failed, will retry:", e.message); process.exitCode = 1; });
}
// LVP: the lowest score of all 8 = MVP score, and the first pilot knocked out loses LVP_FIRST_OUT more. Ties: bigger rating loss.
const LVP_FIRST_OUT = 1.5;
function lvpOf(m, feed) {
  const fo = firstOut(m, feed), out = fo ? fo[2] : null, sc = r => mvpScore(r) - (r[0] === out ? LVP_FIRST_OUT : 0);
  const r = m.P.slice().sort((x, y) => sc(x) - sc(y) || (+x[15] || 0) - (+y[15] || 0))[0];
  return r ? { n: r[0], first: r[0] === out } : null;
}
// what bets settle on: MVP (as in the post) and the deciding kill (last knockout that put the winners a pilot up, see decidingKO)
function outcome(m, feed) {
  const W = m.P.filter(r => r[1] === m.win);
  const gm = m.gameMvp && m.P.find(r => String(r[0]).toLowerCase() === String(m.gameMvp).toLowerCase());
  const mvp = gm || W.slice().sort((x, y) => mvpScore(y) - mvpScore(x) || (+y[15] || 0) - (+x[15] || 0))[0];
  const dk = decidingKO(m, feed), dkill = dk ? dk.hero : null;
  return { mvp: mvp ? mvp[0] : null, dkill, hasFeed: Array.isArray(feed) && feed.length > 0 };
}
module.exports = { embed, mvpScore, story, outcome, lvpOf, decidingKO };
if (require.main === module) Promise.resolve().then(main).catch(e => { console.error("result failed:", e.message); process.exitCode = 1; });
