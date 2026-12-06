#!/usr/bin/env node
/* Credits → Supabase ledger (pilot test). For each pilot in CREDITS_PILOTS (default "Captor") it opens the live Playbook in
   headless Chrome with this checkout's prac.json/data.json (same way as boards.js), reads the XP the site computes from the
   logged pracs (credits(n).earned), and writes the difference to the ledger as an "earn" row, so earned in Supabase always
   equals XP. If XP ever drops (a rule change) it writes a visible "adjust" row instead of editing anything. Spends already
   in credits.json are copied once (unique key, re-runs are harmless). Never prints keys.
   Env: SUPABASE_URL · SUPABASE_SERVICE_KEY (GitHub secrets; a new sb_secret_ key or the legacy service_role key) · CREDITS_PILOTS="Captor,Name2" · DRY=1 print only · SITE_URL · CHROME_PATH */
const fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, ".."), SITE = process.env.SITE_URL || "https://playbook.ssrl.gg/";
const URL_ = (process.env.SUPABASE_URL || "").replace(/\/$/, ""), KEY = process.env.SUPABASE_SERVICE_KEY || "", DRY = process.env.DRY === "1";
const PILOTS = (process.env.CREDITS_PILOTS || "Captor").split(",").map(s => s.trim()).filter(Boolean);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), "credits:", ...a);

async function readSite(names) {
  const { chromium } = require("playwright-core");
  const opts = { headless: true, args: ["--no-sandbox"] };
  if (process.env.CHROME_PATH) opts.executablePath = process.env.CHROME_PATH; else if (!process.env.NO_CHANNEL) opts.channel = "chrome";
  const browser = await chromium.launch(opts);
  try {
    const ctx = await browser.newContext({ serviceWorkers: "block" });
    const file = f => path.join(ROOT, f), host = new URL(SITE).hostname;
    await ctx.route("**/raw.githubusercontent.com/**", r => { const u = r.request().url(), f = /\/prac\.json/.test(u) ? "prac.json" : /\/data\.json/.test(u) ? "data.json" : /\/credits\.json/.test(u) ? "credits.json" : null;
      if (!f || !fs.existsSync(file(f))) return r.abort(); r.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: fs.readFileSync(file(f)) }); });
    await ctx.route(u => u.hostname !== host && u.hostname !== "raw.githubusercontent.com", r => r.abort());
    const page = await ctx.newPage();
    await page.addInitScript(() => { try { localStorage.setItem("pp-ui", JSON.stringify({ hangar: "off" })); sessionStorage.setItem("pp-gate-skip", "1"); localStorage.setItem("pp-sb-off", "1"); } catch (e) {} });
    await page.goto(SITE + "?credits=" + Date.now(), { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForFunction(() => typeof D !== "undefined" && D && D.box && typeof credits === "function", null, { timeout: 90000 });
    const want = (JSON.parse(fs.readFileSync(file("prac.json"), "utf8")).pracMatches || []).length;
    await page.waitForFunction(n => (D.pracMatches || []).length >= n, want, { timeout: 60000 });
    return await page.evaluate(N => N.map(n => { try { const c = credits(n); return { n: aliasOf(n), earned: c.earned, lv: c.lv }; } catch (e) { return { n, err: String(e) }; } }), names);
  } finally { await browser.close(); }
}
async function sb(method, p, body, prefer) {
  const r = await fetch(URL_ + "/rest/v1/" + p, { method, headers: Object.assign({ apikey: KEY, "content-type": "application/json", prefer: prefer || "return=representation" }, KEY.startsWith("sb_") ? {} : { authorization: "Bearer " + KEY }), body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
  const t = await r.text(); if (!r.ok) throw new Error(`${method} ${p.split("?")[0]} → ${r.status} ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null;
}
(async () => {
  if (!URL_ || !KEY) { log("SUPABASE_URL / SUPABASE_SERVICE_KEY not set, skipping"); return; }
  const site = await readSite(PILOTS);
  let spends = []; try { spends = JSON.parse(fs.readFileSync(path.join(ROOT, "credits.json"), "utf8")).spends || []; } catch (e) {}
  const stamp = new Date().toISOString().slice(0, 16) + "Z";
  for (const s of site) {
    if (s.err || !Number.isFinite(s.earned)) { log(s.n, "skipped:", s.err || "no XP"); continue; }
    const [pilot] = await sb("POST", "pilots?on_conflict=name", [{ name: s.n }], "resolution=merge-duplicates,return=representation");
    const rows = await sb("GET", `credit_ledger?pilot_id=eq.${pilot.id}&kind=in.(earn,adjust)&select=delta`);
    const have = rows.reduce((a, r) => a + r.delta, 0), diff = s.earned - have;
    log(`${s.n}: site XP ${s.earned}, ledger earned ${have}, diff ${diff}`);
    const add = [];
    if (diff > 0) add.push({ pilot_id: pilot.id, delta: diff, kind: "earn", ref_type: "xp_sync", ref_id: stamp, note: `XP total ${s.earned}` });
    if (diff < 0) add.push({ pilot_id: pilot.id, delta: diff, kind: "adjust", ref_type: "xp_sync", ref_id: stamp, note: `XP total went down to ${s.earned} (rule change)` });
    spends.filter(x => String(x.pilot || "").toLowerCase() === s.n.toLowerCase() && +x.cost > 0)
      .forEach(x => add.push({ pilot_id: pilot.id, delta: -Math.round(+x.cost), kind: "spend", ref_type: "credits_json", ref_id: `${x.date}|${x.item}|${x.cost}`, note: String(x.item || "") }));
    if (!add.length) continue;
    if (DRY) { log("DRY, would add:", JSON.stringify(add.map(a => ({ delta: a.delta, kind: a.kind, ref: a.ref_type })))); continue; }
    await sb("POST", "credit_ledger?on_conflict=kind,ref_type,ref_id,pilot_id", add, "resolution=ignore-duplicates,return=minimal");
    log(`${s.n}: wrote ${add.length} row(s)`);
  }
})().catch(e => { log("error:", e.message); process.exitCode = 0; });
