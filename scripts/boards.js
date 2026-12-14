#!/usr/bin/env node
/* Discord boards straight from the Playbook itself:
   - #challenger-levels: every pilot on the prac ladder with their rank and division, grouped by rank
   - #achievements: every legendary challenge and achievement, how many pilots have it and who
   - unlock feed: a short post when a pilot unlocks a legendary challenge (optional, off unless its webhook is set)
   It opens the live Playbook (playbook.ssrl.gg) in headless Chrome with this checkout's prac.json and data.json, and calls
   the page's own functions (extras(), rTier(), LEG, ACH), so Discord shows exactly what the site shows. Boards are edited in
   place, and only when something changed. Needs: npm install --no-save playwright-core (uses the runner's Chrome).
   Env: LEVELS_WEBHOOK · ACHIEVEMENTS_WEBHOOK · UNLOCKS_WEBHOOK (feed; empty = off) · UNLOCKS_ALL=1 also milestone achievements
        BOARDS_FORCE=1 redraw now · SITE_URL (default https://playbook.ssrl.gg/) · DRY=1 print only · CHROME_PATH
   State: boards_state.json {levels:{ids,hash}, ach:{ids,hash}, seen:{pilot:[ids]}} */
const { linkify } = require("./discord_link.js");
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const ROOT = path.resolve(__dirname, ".."), ST = path.join(ROOT, "boards_state.json");
const SITE = process.env.SITE_URL || "https://playbook.ssrl.gg/", LINK = SITE.replace(/\/$/, "");
const DRY = process.env.DRY === "1", FORCE = process.env.BOARDS_FORCE === "1";
const HOOK = { levels: process.env.LEVELS_WEBHOOK, ach: process.env.ACHIEVEMENTS_WEBHOOK, feed: process.env.UNLOCKS_WEBHOOK };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), "boards:", ...a);
const md = s => String(s).replace(/([*_`~|\\>])/g, "\\$1");
const sha = o => crypto.createHash("sha1").update(JSON.stringify(o)).digest("hex").slice(0, 12);

async function readSite() {
  const { chromium } = require("playwright-core");
  const opts = { headless: true, args: ["--no-sandbox"] };
  if (process.env.CHROME_PATH) opts.executablePath = process.env.CHROME_PATH; else if (!process.env.NO_CHANNEL) opts.channel = "chrome";
  const browser = await chromium.launch(opts);
  try {
    const ctx = await browser.newContext({ serviceWorkers: "block" });
    const file = f => path.join(ROOT, f), host = new URL(SITE).hostname;
    await ctx.route("**/raw.githubusercontent.com/**", r => { const u = r.request().url(), f = /\/prac\.json/.test(u) ? "prac.json" : /\/data\.json/.test(u) ? "data.json" : null;
      if (!f || !fs.existsSync(file(f))) return r.abort(); r.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: fs.readFileSync(file(f)) }); });
    await ctx.route(u => u.hostname !== host && u.hostname !== "raw.githubusercontent.com", r => r.abort());
    const page = await ctx.newPage();
    await page.addInitScript(() => { try { localStorage.setItem("pp-ui", JSON.stringify({ hangar: "off" })); sessionStorage.setItem("pp-gate-skip", "1"); } catch (e) {} });
    await page.goto(SITE + "?boards=" + Date.now(), { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForFunction(() => typeof D !== "undefined" && D && D.box && typeof X !== "undefined" && X.st && typeof extras === "function", null, { timeout: 90000 });
    const want = (JSON.parse(fs.readFileSync(file("prac.json"), "utf8")).pracMatches || []).length;
    await page.waitForFunction(n => (D.pracMatches || []).length >= n, want, { timeout: 60000 }).catch(() => log("prac.json not merged in time"));
    return await page.evaluate(() => {
      const L = (D.pracAll || []).filter(x => x.r != null).slice().sort((a, b) => b.r - a.r);
      const pilots = L.map(x => { try { const e = extras({ p: x.p }); return { n: x.p, leg: e.unlocked, ach: e.achd }; } catch (err) { return { n: x.p, leg: {}, ach: {} }; } });
      return { updated: D.pracUpdated || "", tiers: TIERS_R.map(t => t[0]), ladder: L.map(x => { const t = rTier(x.r) || {}; return { p: x.p, r: x.r, w: x.w, l: x.l, chg: x.chg, tier: t.n, div: t.div || "" }; }),
        LEG: LEG.map(a => a.slice(0, 4)), ACH: ACH.map(a => a.slice(0, 4)), pilots };
    });
  } finally { await browser.close(); }
}

// embeds → messages (Discord: 10 embeds and 6000 characters per message)
function pack(embeds) { const out = []; let cur = [], len = 0;
  embeds.forEach(e => { const l = JSON.stringify(e).length; if (cur.length && (cur.length === 10 || len + l > 5500)) { out.push(cur); cur = []; len = 0; } cur.push(e); len += l; });
  if (cur.length) out.push(cur); return out; }
// long lists → several embeds of at most ~3800 characters each
function chunked(title, color, lines, extra) { const E = []; let buf = [];
  const flush = () => { if (!buf.length) return; E.push({ title: E.length ? title + " (cont.)" : title, color, description: buf.join("\n") }); buf = []; };
  lines.forEach(l => { if ((buf.join("\n") + "\n" + l).length > 3800) flush(); buf.push(l); }); flush();
  if (extra && E.length) E[E.length - 1].footer = { text: extra }; return E; }

async function call(method, url, body) {
  const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(linkify(body)), signal: AbortSignal.timeout(20000) });
  if (r.status === 429) { const j = await r.json().catch(() => ({})); await new Promise(f => setTimeout(f, ((j.retry_after || 2) + 0.5) * 1000)); return call(method, url, body); }
  if (!r.ok) throw new Error(method + " " + r.status + " " + (await r.text()).slice(0, 200)); return r.status === 204 ? {} : r.json(); }
async function board(name, hook, S, embeds) {
  const parts = pack(embeds), h = sha(parts);
  if (DRY) { log(name, parts.length, "messages,", embeds.length, "embeds"); parts.forEach(p => p.forEach(e => console.log("\n## " + e.title + "\n" + e.description.slice(0, 600)))); return; }
  if (!hook) { log(name, "no webhook, skipped"); return; }
  const st = S[name] = S[name] || {}; if (st.hash === h && !FORCE) return;
  const base = hook.split("?")[0]; let ids = st.ids || [];
  if (ids.length !== parts.length) ids = [];   // can't insert a message between old ones: post the board fresh
  for (let i = 0; i < parts.length; i++) {
    if (ids[i]) { try { await call("PATCH", `${base}/messages/${ids[i]}`, { embeds: parts[i] }); continue; } catch (e) { if (!/404/.test(e.message)) throw e; } }
    const m = await call("POST", base + "?wait=true", { username: "Playbook", allowed_mentions: { parse: [] }, embeds: parts[i] }); ids[i] = m.id;
  }
  st.ids = ids; st.hash = h; log(name, "board", parts.length, "messages");
}

(async () => {
  if (!DRY && !HOOK.levels && !HOOK.ach && !HOOK.feed) { log("no webhooks set, skipped"); return; }
  const S = (() => { try { return JSON.parse(fs.readFileSync(ST, "utf8")); } catch (e) { return {}; } })();
  const V = await readSite(), N = V.pilots.length, stamp = `Updated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC · from the Playbook`;
  log("pilots", N, "· ladder", V.ladder.length, "· legendary", V.LEG.length, "· achievements", V.ACH.length);

  // ---- challenger levels: every pilot, grouped by rank, best first ----
  const TC = { Challenger: 0xffe58a, Grandmaster: 0xff5c5c, Master: 0xc084fc, Diamond: 0x7aa7ff, Platinum: 0x3dd6c6, Gold: 0xffd400, Silver: 0xc9d1dc, Bronze: 0xc08457, Iron: 0x8a8f98 };
  const lv = [{ title: "🏆 Challenger levels: the full prac ladder", color: 0xffe58a, url: LINK + "/#hub",
    description: `Every pilot on the ranked prac ladder, with rank and division. Ranks: Iron <100 · Bronze 100 · Silver 150 · Gold 200 · Platinum 250 · Diamond 300 · Master 350 · Grandmaster 400 · Challenger 450+. Each rank has divisions IV–I, one every 12.5 rating.\n[Your road to Challenger on the Playbook →](${LINK}/#hub)` }];
  let rank = 0;
  V.tiers.slice().reverse().forEach(t => { const P = V.ladder.filter(x => x.tier === t); if (!P.length) return;
    lv.push(...chunked(`${t} · ${P.length} pilot${P.length === 1 ? "" : "s"}`, TC[t] || 0x888888, P.map(x => { rank++; return `\`${String(rank).padStart(3)}\` **${md(x.p)}** · ${x.r}${x.div ? ` · ${t} ${x.div}` : ""}${x.chg ? ` (${x.chg > 0 ? "+" : ""}${x.chg})` : ""}${x.w != null ? ` · ${x.w}–${x.l}` : ""}`; }))); });
  lv[lv.length - 1].footer = { text: stamp };
  await board("levels", HOOK.levels, S, lv);

  // ---- achievements: every legendary challenge and achievement, with counts and who has it ----
  const cnt = (kind, id) => V.pilots.filter(p => p[kind][id]);
  const line = (kind, [id, nm, txt, xp]) => { const W = cnt(kind, id), pct = N ? W.length / N * 100 : 0, rare = W.length && pct <= 5 ? "💎 " : "";
    const who = W.sort((a, b) => String(a[kind][id].date).localeCompare(String(b[kind][id].date))).map(p => md(p.n)), show = who.slice(0, 12).join(" · ") + (who.length > 12 ? ` · +${who.length - 12} more` : "");
    return `${rare}**${md(nm)}** · ${xp} XP\n${md(txt)}\n🏆 ${W.length ? `Earned by ${W.length} pilot${W.length === 1 ? "" : "s"} (${pct < 1 && W.length ? "<1" : Math.round(pct)}%)${show ? ": " + show : ""}` : "Nobody yet"}\n`; };
  const byRare = kind => (a, b) => cnt(kind, a[0]).length - cnt(kind, b[0]).length;
  const ac = [{ title: "🏅 Playbook achievements", color: 0xffd400, url: LINK + "/#practice",
    description: `Every challenge and achievement the Playbook checks automatically from logged pracs, how many of the ${N} ladder pilots have it and who (first to unlock first). 💎 = rare (5% or fewer).\n[Your own on the Training camp page →](${LINK}/#practice)` }];
  // earned ones rarest first; the ones nobody has yet go to one short list at the end
  const got = (L, kind) => L.filter(a => cnt(kind, a[0]).length).sort(byRare(kind)), none = (L, kind) => L.filter(a => !cnt(kind, a[0]).length);
  ac.push(...chunked("💀 Legendary challenges · rarest first", 0xff5c5c, got(V.LEG, "leg").map(a => line("leg", a))));
  ac.push(...chunked("🎖 Achievements · rarest first", 0x3dd68c, got(V.ACH, "ach").map(a => line("ach", a))));
  const locked = none(V.LEG, "leg").map(a => ["💀", a]).concat(none(V.ACH, "ach").map(a => ["🎖", a]));
  if (locked.length) ac.push(...chunked(`🔒 Nobody has these yet · ${locked.length}`, 0x8a8f98, locked.map(([e, [, nm, txt, xp]]) => `${e} **${md(nm)}** · ${xp} XP · ${md(txt)}`)));
  ac[ac.length - 1].footer = { text: stamp };
  await board("ach", HOOK.ach, S, ac);

  // ---- unlock feed: new legendary challenges (and milestones with UNLOCKS_ALL=1) since the last run ----
  const seenBefore = !!S.seen; S.seen = S.seen || {}; const fresh = [];
  V.pilots.forEach(p => { const k = p.n.toLowerCase(), was = new Set(S.seen[k] || []);
    const now = Object.keys(p.leg).map(id => "leg:" + id).concat(Object.keys(p.ach).map(id => "ach:" + id));
    if (seenBefore) now.filter(id => !was.has(id)).forEach(id => fresh.push({ p, id })); S.seen[k] = now; });
  // one combined post per run (it used to be one embed per unlock, 10+ posts at a time)
  const all = fresh.filter(f => f.id.startsWith("leg:") || process.env.UNLOCKS_ALL === "1"), feed = all.slice(0, 25);
  if (feed.length) {
    const L = feed.map(({ p, id }) => { const [kind, key] = id.split(":"), def = (kind === "leg" ? V.LEG : V.ACH).find(a => a[0] === key) || [key, key, "", 0], W = cnt(kind, key).length;
      return `${kind === "leg" ? "💀" : "🎖"} [${md(p.n)}](${LINK}/?u=${encodeURIComponent(id)}#player/${encodeURIComponent(p.n)}) unlocked **${md(def[1])}** · ${md(def[2])} · ${def[3]} XP · ${W <= 1 ? "**first pilot ever!**" : `${W} pilots (${Math.round(W / N * 100)}%)`}`; });
    const E = { color: 0xff5c5c, title: `💀 ${all.length} new unlock${all.length === 1 ? "" : "s"}`, url: `${LINK}/#quests`,
      description: (L.join("\n") + (all.length > feed.length ? `\n…and ${all.length - feed.length} more on the Playbook` : "")).slice(0, 4000), footer: { text: "playbook.ssrl.gg · achievements and legendary challenges" } };
    if (DRY) log("feed", E.title, "\n" + E.description); else if (HOOK.feed) { await call("POST", HOOK.feed.split("?")[0], { username: "Playbook", allowed_mentions: { parse: [] }, embeds: [E] }); log("feed posted", feed.length); }
  } else if (!seenBefore) log("feed: first run, current unlocks recorded without posting");
  if (!DRY) fs.writeFileSync(ST, JSON.stringify(S));
})().catch(e => { console.error("boards failed:", e.message); process.exitCode = 1; });
