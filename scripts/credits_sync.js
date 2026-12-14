#!/usr/bin/env node
/* Credits → Supabase ledger (pilot test). For each pilot in CREDITS_PILOTS (default "Captor") it opens the live Playbook in
   headless Chrome with this checkout's prac.json/data.json (same way as boards.js), reads the XP the site computes from the
   logged pracs (credits(n).earned), and writes the difference to the ledger as an "earn" row, so earned in Supabase always
   equals XP. If XP ever drops (a rule change) it writes a visible "adjust" row instead of editing anything. Spends already
   in credits.json are copied once (unique key, re-runs are harmless). Never prints keys.
   Events: every pilot on the Season Two sign-up list (signups.json) is registered for each open event; pilots who leave the
   list are marked withdrawn. On or after an event's charge_at day it calls charge_event() once (the database charges each
   pilot in one transaction, skips exemptions, marks "short" when the balance is too low).
   Env: SUPABASE_URL · SUPABASE_SERVICE_KEY (GitHub secrets; a new sb_secret_ key or the legacy service_role key) ·
        CREDITS_PILOTS="all" (default: every ladder pilot + every signed-up pilot) or "Captor,Name2" · DRY=1 print only · SITE_URL · CHROME_PATH */
const fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, ".."), SITE = process.env.SITE_URL || "https://playbook.ssrl.gg/";
const URL_ = (process.env.SUPABASE_URL || "").replace(/\/$/, ""), KEY = process.env.SUPABASE_SERVICE_KEY || "", DRY = process.env.DRY === "1";
const PILOTS_RAW = (process.env.CREDITS_PILOTS || "all").trim(), ALL = /^all$/i.test(PILOTS_RAW);
const PILOTS = ALL ? [] : PILOTS_RAW.split(",").map(s => s.trim()).filter(Boolean);
const fmd = v => String(v).replace(/([\\*_~|`])/g, "\\$1");
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), "credits:", ...a);

async function readSite(names, pot) {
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
    let signed = []; try { signed = (JSON.parse(fs.readFileSync(file("signups.json"), "utf8")).names || []).map(x => x.n).filter(Boolean); } catch (e) {}
    return await page.evaluate(([N, all, signed, pot]) => {
      const canon = n => aliasOf(n);
      const seen = new Map(); (all ? [...(D.pracAll || []).map(x => x.p), ...signed] : N).map(canon).forEach(n => { const k = String(n).toLowerCase(); if (!seen.has(k)) seen.set(k, n); }); const names = [...seen.values()];
      const pilots = names.map(n => { try { const c = credits(n); return { n: canon(n), earned: c.earned }; } catch (e) { return { n: canon(n), err: String(e) }; } });
      // prac pot bonus (settings from credits_settings.prac_pot)
      const bonus = [];
      if (pot && pot.active) {
        const sec = t => { const [a, b] = String(t || "0:0").split(":").map(Number); return (a || 0) * 60 + (b || 0); };
        const lenF = m => { let f = 0; (pot.length || []).forEach(([min, v]) => { if (m >= min) f = v; }); return f; };
        PM().forEach(m => {
          if (!m.date || m.date < pot.from || !m.win) return;
          const side = { A: [], B: [] }; (m.P || []).forEach(r => { if (side[r[1]] && typeof r[14] === "number" && typeof r[15] === "number") side[r[1]].push({ n: canon(r[0]), rb: r[14] - r[15] }); });
          if (side.A.length !== 4 || side.B.length !== 4) return;
          let mins = sec(m.dur) / 60; if (m.ff) mins = mins * (pot.forfeit_projects_to || 12) / Math.max(1, Math.max(...(m.score || [1])));
          const lf = lenF(mins); if (!lf) return;
          const w = m.win, l = w === "A" ? "B" : "A", avg = L => L.reduce((a, x) => a + x.rb, 0) / L.length;
          const pw = 1 / (1 + Math.pow(10, -(avg(side[w]) - avg(side[l])) / (pot.rating_scale || 230)));
          const up = Math.max(pot.upset_min, Math.min(pot.upset_max, 2 * (1 - pw)));
          const total = [...side.A, ...side.B].reduce((a, x) => a + x.rb, 0) / pot.divisor;
          const wv = Math.round(total * pot.win_share / 4 * up * lf), lv = Math.round(total * (1 - pot.win_share) / 4 * lf);
          const note = `prac #${m.id} · ${m.score.join("–")} · ${Math.round(pw * 100)}% · ×${lf}`;
          side[w].forEach(x => wv > 0 && bonus.push({ n: x.n, id: String(m.id), v: wv, note: "won " + note }));
          side[l].forEach(x => lv > 0 && bonus.push({ n: x.n, id: String(m.id), v: lv, note: "played " + note }));
        });
      }
      return { pilots, signed: [...new Set(signed.map(canon))], bonus };
    }, [names, ALL, signed, pot]);
  } finally { await browser.close(); }
}
async function sb(method, p, body, prefer) {
  const r = await fetch(URL_ + "/rest/v1/" + p, { method, headers: Object.assign({ apikey: KEY, "content-type": "application/json", prefer: prefer || "return=representation" }, KEY.startsWith("sb_") ? {} : { authorization: "Bearer " + KEY }), body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
  const t = await r.text(); if (!r.ok) throw new Error(`${method} ${p.split("?")[0]} → ${r.status} ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null;
}
(async () => {
  if (!URL_ || !KEY) { log("SUPABASE_URL / SUPABASE_SERVICE_KEY not set, skipping"); return; }
  let pot = null; try { const r = await sb("GET", "credits_settings?key=eq.prac_pot&select=value"); pot = r && r[0] ? r[0].value : null; } catch (e) { log("no prac_pot settings yet"); }
  const R = await readSite(PILOTS, pot), site = R.pilots;
  let spends = []; try { spends = JSON.parse(fs.readFileSync(path.join(ROOT, "credits.json"), "utf8")).spends || []; } catch (e) {}
  const stamp = new Date().toISOString().slice(0, 16) + "Z", ids = {};
  // pilot rows for everyone in one call
  for (let i = 0; i < site.length; i += 200) { const got = DRY ? [] : await sb("POST", "pilots?on_conflict=name", site.slice(i, i + 200).map(s => ({ name: s.n })), "resolution=merge-duplicates,return=representation"); (got || []).forEach(p => ids[p.name.toLowerCase()] = p.id); }
  const sums = {}; if (!DRY) { let off = 0; for (;;) { const rows = await sb("GET", `credit_ledger?kind=in.(earn,adjust)&select=pilot_id,delta&order=id&offset=${off}&limit=1000`); rows.forEach(r => sums[r.pilot_id] = (sums[r.pilot_id] || 0) + r.delta); if (rows.length < 1000) break; off += 1000; } }
  let wrote = 0, changed = 0;
  for (const s of site) {
    if (s.err || !Number.isFinite(s.earned)) { log(s.n, "skipped:", s.err || "no XP"); continue; }
    const pilot = { id: ids[s.n.toLowerCase()] };
    if (!pilot.id && !DRY) { log(s.n, "no pilot id"); continue; }
    const have = sums[pilot.id] || 0, diff = s.earned - have;
    if (diff) { changed++; if (!ALL || Math.abs(diff) > 0) log(`${s.n}: site XP ${s.earned}, ledger earned ${have}, diff ${diff}`); }
    const add = [];
    if (diff > 0) add.push({ pilot_id: pilot.id, delta: diff, kind: "earn", ref_type: "xp_sync", ref_id: stamp, note: `XP total ${s.earned}` });
    if (diff < 0) add.push({ pilot_id: pilot.id, delta: diff, kind: "adjust", ref_type: "xp_sync", ref_id: stamp, note: `XP total went down to ${s.earned} (rule change)` });
    spends.filter(x => String(x.pilot || "").toLowerCase() === s.n.toLowerCase() && +x.cost > 0)
      .forEach(x => add.push({ pilot_id: pilot.id, delta: -Math.round(+x.cost), kind: "spend", ref_type: "credits_json", ref_id: `${x.date}|${x.item}|${x.cost}`, note: String(x.item || "") }));
    if (!add.length) continue;
    if (DRY) { log("DRY, would add:", JSON.stringify(add.map(a => ({ delta: a.delta, kind: a.kind, ref: a.ref_type })))); continue; }
    await sb("POST", "credit_ledger?on_conflict=kind,ref_type,ref_id,pilot_id", add, "resolution=ignore-duplicates,return=minimal");
    wrote += add.length;
  }
  log(`${site.length} pilots checked, ${changed} changed, ${wrote} row(s) written`);
  if (R.bonus.length) {
    const miss = [...new Set(R.bonus.map(b => b.n))].filter(n => !ids[n.toLowerCase()]);
    if (miss.length && !DRY) (await sb("POST", "pilots?on_conflict=name", miss.map(n => ({ name: n })), "resolution=merge-duplicates,return=representation")).forEach(p => ids[p.name.toLowerCase()] = p.id);
    const rows = R.bonus.filter(b => ids[b.n.toLowerCase()]).map(b => ({ pilot_id: ids[b.n.toLowerCase()], delta: b.v, kind: "bonus", ref_type: "prac_pot", ref_id: b.id, note: b.note }));
    if (DRY) log(`DRY, prac pot: ${rows.length} rows, e.g. ${JSON.stringify(R.bonus.slice(0, 3))}`);
    else for (let i = 0; i < rows.length; i += 500) await sb("POST", "credit_ledger?on_conflict=kind,ref_type,ref_id,pilot_id", rows.slice(i, i + 500), "resolution=ignore-duplicates,return=minimal");
    log(`prac pot: ${rows.length} bonus row(s) checked (pracs since ${pot.from})`);
  }
  if (DRY) return;
  // events: register signed-up pilots, withdraw those who left, charge on the day
  const evs = await sb("GET", "events?status=eq.open&select=id,name,fee,charge_at");
  for (const e of evs) {
    const want = new Set(R.signed.map(n => ids[n.toLowerCase()]).filter(Boolean));
    const cur = await sb("GET", `event_entries?event_id=eq.${encodeURIComponent(e.id)}&select=pilot_id,status,source`);
    const have = new Set(cur.map(x => x.pilot_id));
    const add = [...want].filter(id => !have.has(id)).map(id => ({ event_id: e.id, pilot_id: id, status: "registered", source: "signups" }));
    if (add.length) await sb("POST", "event_entries?on_conflict=event_id,pilot_id", add, "resolution=ignore-duplicates,return=minimal");
    const back = cur.filter(x => x.source === "signups" && x.status === "withdrawn" && want.has(x.pilot_id)).map(x => x.pilot_id);
    const gone = cur.filter(x => x.source === "signups" && x.status === "registered" && !want.has(x.pilot_id)).map(x => x.pilot_id);
    if (back.length) await sb("PATCH", `event_entries?event_id=eq.${encodeURIComponent(e.id)}&pilot_id=in.(${back.join(",")})`, { status: "registered", updated_at: new Date().toISOString() }, "return=minimal");
    if (gone.length) await sb("PATCH", `event_entries?event_id=eq.${encodeURIComponent(e.id)}&pilot_id=in.(${gone.join(",")})`, { status: "withdrawn", updated_at: new Date().toISOString() }, "return=minimal");
    log(`event ${e.id}: ${want.size} signed up, +${add.length} registered, ${back.length} back, ${gone.length} withdrawn`);
    if (e.charge_at && new Date().toISOString().slice(0, 10) >= e.charge_at) { const res = await sb("POST", "rpc/charge_event", { p_event: e.id, p_by: "system" }); log(`event ${e.id}: charged`, JSON.stringify(res)); }
  }
  // prac betting: markets nobody could settle are refunded after 3 hours
  if (!DRY) { try { const n = await sb("POST", "rpc/void_stale_markets", {}); if (n) log(`betting: ${n} stale market(s) voided and refunded`); } catch (e) { log("betting:", e.message.slice(0, 120)); } }
  // daily bankrupt floor: bettors under 100 credits (no open bets) back to 100, once per UTC day (014_daily_floor.sql)
  if (!DRY) { try { const L = await sb("POST", "rpc/daily_floor", { p_min: 100 }) || [];
    if (L.length) { log("floor:", L.map(x => `${x.pilot} +${x.added}`).join(", "));
      const HOOK = process.env.BETTING_WEBHOOK; if (HOOK) await fetch(HOOK, { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(20000),
        body: JSON.stringify({ username: "Playbook Bets", allowed_mentions: { parse: [] }, embeds: [{ color: 0x3dd68c, title: "🪙 Back in the game",
          description: `${L.map(x => "**" + fmd(x.pilot) + "**").join(", ")} ${L.length === 1 ? "was" : "were"} topped back up to **100 credits**. Everyone under 100 with no open bets gets this once a day.`,
          footer: { text: "credits only · play money, never real money · playbook.ssrl.gg" } }] }) }).catch(() => {}); } }
    catch (e) { if (!/daily_floor/.test(e.message)) log("floor:", e.message.slice(0, 120)); else log("floor: run supabase/014_daily_floor.sql"); } }
})().catch(e => { log("error:", e.message); process.exitCode = 0; });
