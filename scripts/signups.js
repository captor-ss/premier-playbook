#!/usr/bin/env node
/* Season Two sign-ups from ssrl.gg (Chaos Draft League page) -> signups.json + one live Discord board.
   Goal: 100+ pilots and at least 8 squads (minimums, no caps: more squads if sign-ups allow). Runs every round in population.yml.
   - signups.json: { at, count, names[{n, id, cap}], captains, goal, teams, src }  (read by the Playbook)
   - Discord (SIGNUPS_WEBHOOK): one board message that is edited in place (progress bar, captains,
     newest pilots), plus a new message only at milestones (every 8 pilots, every new captain level,
     goal reached). State in signups_state.json (board message id, last count, milestones done).
   Env: SIGNUPS_WEBHOOK, DRY=1 (log only), HTML=<file> (parse a saved page instead of fetching). */
const fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "signups.json"), STATE = path.join(ROOT, "signups_state.json");
const SRC = "https://ssrl.gg/chaos-draft-league", SITE = "https://playbook.ssrl.gg/";
const HOOK = process.env.SIGNUPS_WEBHOOK || "", DRY = process.env.DRY === "1";
const GOAL = 100, TEAMS = 8, STEP = 10;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), "signups:", ...a);
const md = s => String(s).replace(/([\\*_~`|>\[\]()])/g, "\\$1");
const dec = s => String(s).replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&nbsp;/g, " ").trim();
const bar = (v, max, w = 20) => { const f = Math.max(0, Math.min(w, Math.round(v / max * w))); return "█".repeat(f) + "░".repeat(w - f); };

function parse(html) {
  const out = { count: null, names: [] };
  const c = html.replace(/<[^>]+>/g, " ").match(/(\d+)\s*signed up/i); if (c) out.count = +c[1];
  // the signed-up block: from "Signed-up pilots" to the next section ("Format")
  const i = html.search(/Signed-up pilots/i), j = i < 0 ? -1 : html.slice(i).search(/>\s*(Season format|Format|Full rules|League rules)\s*</i);
  const block = i < 0 ? "" : html.slice(i, j > 0 ? i + j : i + 60000);
  const seen = new Set();
  // pilot links: <a href="/pilots/12">Name ... (trophy icon)</a>
  const re = /<a[^>]+href="\/pilots\/(\d+)"[^>]*>([\s\S]*?)<\/a>/gi; let m;
  while ((m = re.exec(block))) {
    const inner = m[2], n = dec(inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));
    if (!n || seen.has(n.toLowerCase())) continue; seen.add(n.toLowerCase());
    out.names.push({ n, id: +m[1], cap: /captain|trophy|🏆|crown/i.test(m[0]) || /<svg/i.test(inner) });
  }
  if (!out.names.length && block) {   // fallback: text cells of the block
    dec(block.replace(/<[^>]+>/g, "\n")).split(/\n+/).map(s => s.trim()).filter(s => s && !/signed-up pilots|willing to captain|^\d+$/i.test(s))
      .forEach(n => { if (!seen.has(n.toLowerCase()) && n.length <= 24) { seen.add(n.toLowerCase()); out.names.push({ n, id: null, cap: false }); } });
  }
  const cw = html.replace(/<[^>]+>/g, " ").match(/(\d+)\s*willing to captain/i); out.captains = cw ? +cw[1] : out.names.filter(x => x.cap).length;
  // the list ends where the page's next section starts; keep only as many names as the page counts
  out.names = out.names.filter(x => !/^</.test(x.n) && !/^(season format|format|full rules|league rules|matches|squads|top|single|elimination|best of|playoff.*|v|·|pilots minimum)$/i.test(x.n));
  if (out.count != null && out.names.length > out.count) out.names = out.names.slice(0, out.count);
  if (out.count == null) out.count = out.names.length;
  return out;
}

async function hook(method, url, body) {
  const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`Discord ${method} ${r.status}`);
  return r.status === 204 ? {} : r.json();
}

(async () => {
  let html;
  if (process.env.HTML) html = fs.readFileSync(process.env.HTML, "utf8");
  else { const r = await fetch(SRC, { headers: { "User-Agent": "premier-playbook-signups/1.0" }, signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error("ssrl.gg " + r.status); html = await r.text(); }
  const P = parse(html);
  if (!P.count) return log("no sign-ups found on the page");
  let S = {}; try { S = JSON.parse(fs.readFileSync(STATE, "utf8")); } catch (e) {}
  const prev = new Set((S.names || []).map(n => n.toLowerCase()));
  const fresh = S.names ? P.names.filter(x => !prev.has(x.n.toLowerCase())).map(x => x.n) : [];
  const J = { at: new Date().toISOString(), count: P.count, captains: P.captains, goal: GOAL, teams: TEAMS, names: P.names, src: SRC };
  if (!DRY) fs.writeFileSync(OUT, JSON.stringify(J));
  log(`${P.count} signed up, ${P.captains} captains, ${P.names.length} names parsed${fresh.length ? ", new: " + fresh.join(", ") : ""}`);

  const perSq = (P.count / TEAMS).toFixed(1), capsNeed = Math.max(0, TEAMS - P.captains);
  const board = {
    title: `🚀 Season Two sign-ups: ${P.count} / ${GOAL}`, url: SRC, color: P.count >= GOAL ? 0x3ad17a : 0xffd400,
    description: [
      `\`${bar(P.count, GOAL)}\` **${Math.round(P.count / GOAL * 100)}%**`,
      `🏆 Willing to captain: **${P.captains}** · league ops and the council pick the captains (${TEAMS}+ squads)${capsNeed ? ` · at least ${capsNeed} more candidates wanted` : ""}`,
      `👥 **${perSq} pilots per squad** at the minimum ${TEAMS} squads · goal **${GOAL}+ pilots**, more squads if we get them`,
      P.count < GOAL ? `**${GOAL - P.count} more pilots** to reach the goal. Bring a friend back to Subspace!` : `🎉 **Goal reached!** ${P.count - GOAL ? `+${P.count - GOAL} over, keep them coming!` : ""}`,
      "", `**Signed up:** ${P.names.map(x => md(x.n) + (x.cap ? " 🏆" : "")).join(", ")}`.slice(0, 3000),
      "", `👉 [Sign up on ssrl.gg](${SRC}) · [See the pilots' stats on the Playbook](${SITE}#signups)`].join("\n"),
    footer: { text: "updates automatically · ssrl.gg Chaos Draft League" }, timestamp: J.at };

  if (!HOOK || DRY) { log("board:\n" + board.title + "\n" + board.description); if (!DRY) { S.names = P.names.map(x => x.n); S.count = P.count; fs.writeFileSync(STATE, JSON.stringify(S)); } return; }
  const base = HOOK.split("?")[0];
  // live board: edit the same message; post it once if missing
  const changed = S.count !== P.count || S.captains !== P.captains;
  if (!S.msg) { const m = await hook("POST", base + "?wait=true", { username: "Playbook", allowed_mentions: { parse: [] }, embeds: [board] }); S.msg = m.id; log("board posted", m.id); }
  else if (changed) { try { await hook("PATCH", `${base}/messages/${S.msg}`, { embeds: [board] }); log("board updated"); }
    catch (e) { if (/404/.test(e.message)) { const m = await hook("POST", base + "?wait=true", { username: "Playbook", allowed_mentions: { parse: [] }, embeds: [board] }); S.msg = m.id; log("board re-posted"); } else throw e; } }
  // milestones: every STEP pilots, each captain added, goal
  S.done = S.done || [];
  const ms = [];
  for (let v = STEP; v <= P.count; v += STEP) if (!S.done.includes("p" + v) && S.count != null) { S.done.push("p" + v); if (v > (S.count || 0)) ms.push(v === GOAL ? `🎉 **${v} pilots signed up – goal reached!** Keep them coming.` : v > GOAL ? `🎉 **${v} pilots signed up!** ${v - GOAL} over the goal.` : `📣 **${v} pilots signed up!** ${(v / TEAMS).toFixed(1)} per squad with ${TEAMS} squads · ${GOAL - v} to go.`); }
    else if (S.count == null) S.done.includes("p" + v) || S.done.push("p" + v);
  if (S.captains != null && P.captains > S.captains) ms.push(`🏆 **${P.captains} pilots willing to captain** · league ops and the council pick the captains for ${TEAMS}+ squads${capsNeed ? ` · more candidates welcome: tick "captain" when you sign up` : ""}`);
  if (fresh.length && ms.length) ms.push(`Welcome aboard: ${fresh.map(md).join(", ")}`);
  if (ms.length) await hook("POST", base, { username: "Playbook", allowed_mentions: { parse: [] }, content: ms.join("\n") + `\n${SRC}` });
  S.names = P.names.map(x => x.n); S.count = P.count; S.captains = P.captains;
  fs.writeFileSync(STATE, JSON.stringify(S));
})().catch(e => { console.error("signups failed:", e.message); process.exitCode = 1; });
