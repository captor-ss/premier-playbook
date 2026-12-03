#!/usr/bin/env node
/* Watches the Season Two rules on ssrl.gg and tells the council when the text changes.
   Reads the Chaos Draft League page and every same-site page it links to whose address or link text
   mentions rules/format/season (the season rules pages). Sign-up counters and pilot lists are ignored.
   On a change it posts the added and removed lines to the council forum (COUNCIL_WEBHOOK):
   into one thread when COUNCIL_THREAD_ID is set, otherwise as a new forum post.
   State: rules_state.json (text per page). First run only records. Env DRY=1 logs only.
   Runs hourly from population.yml. Node 18+, no dependencies. */
const fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, "..");
const STATE = path.join(ROOT, "rules_state.json");
const START = "https://ssrl.gg/chaos-draft-league", HOST = "https://ssrl.gg";
const HOOK = process.env.COUNCIL_WEBHOOK || "", THREAD = process.env.COUNCIL_THREAD_ID || "", DRY = process.env.DRY === "1";
const MAX_PAGES = 8, MAX_LINES = 25;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), "rules:", ...a);
const md = s => String(s).replace(/([\\*_~`|>\[\]()])/g, "\\$1");
const dec = s => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&nbsp;/g, " ");

async function get(u) {
  const r = await fetch(u, { headers: { "User-Agent": "premier-playbook-rules-watch/1.0" }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(u + " " + r.status); return r.text();
}
// page -> list of text lines, without scripts, sign-up blocks and live counters
function lines(html) {
  let h = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<nav[\s\S]*?<\/nav>|<footer[\s\S]*?<\/footer>/gi, "");
  const i = h.search(/Signed-up pilots/i), j = i < 0 ? -1 : h.slice(i).search(/>\s*Format\s*</i);
  if (i >= 0 && j > 0) h = h.slice(0, i) + h.slice(i + j);
  return dec(h.replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr|\/td|\/th|\/dt|\/dd)[^>]*>/gi, "\n").replace(/<[^>]+>/g, " "))
    .split("\n").map(s => s.replace(/\s+/g, " ").trim()).filter(s => s && !/signed up|SIGNED UP|willing to captain|sign-ups open|updated .*ago/i.test(s));
}
function links(html) {
  const out = new Set(); const re = /<a[^>]+href="([^"#]+)"[^>]*>([\s\S]*?)<\/a>/gi; let m;
  while ((m = re.exec(html))) { let u = m[1]; const t = m[2].replace(/<[^>]+>/g, " ");
    if (u.startsWith("/")) u = HOST + u; if (!u.startsWith(HOST)) continue;
    if (/rule|format|season/i.test(u + " " + t) && !/pilots\/|auth|login/i.test(u)) out.add(u.replace(/\/$/, "")); }
  return [...out];
}

// sign-ups moving is not a rules change: pilot names (alone or as a table row), "34 left", "Find 34 pilots", "Show all 34",
// the prize pool counter. Names come from signups.json (written by signups.js) and the old state
let PILOTS = new Set(); try { (JSON.parse(fs.readFileSync(path.join(ROOT, "signups.json"), "utf8")).names || []).forEach(x => PILOTS.add(String(x.n).toLowerCase())); } catch (e) {}
const noise = x => { const t = x.replace(/\s*[–-]\s*$/, "").trim().toLowerCase();
  return PILOTS.has(t) || /^\d+ left\b|^find \d+ pilots|^show all \d+|^\d+ pilots?$|prize pool \$|contribute on matcherino|^\$\d[\d,]* (of|raised)/i.test(x); };

(async () => {
  const first = await get(START), pages = { [START]: lines(first) };
  for (const u of links(first).filter(u => u !== START).slice(0, MAX_PAGES)) { try { pages[u] = lines(await get(u)); } catch (e) { log("skip", u, e.message); } }
  let S = null; try { S = JSON.parse(fs.readFileSync(STATE, "utf8")); } catch (e) {}
  const save = () => { if (!DRY) fs.writeFileSync(STATE, JSON.stringify({ at: new Date().toISOString(), pages })); };
  if (!S) { save(); return log("first run: recorded", Object.keys(pages).length, "pages"); }
  const ch = [];
  for (const [u, L] of Object.entries(pages)) {
    const old = S.pages[u]; if (!old) { ch.push({ u, add: L.slice(0, 5), del: [], isNew: true }); continue; }
    const o = new Set(old), n = new Set(L), add = L.filter(x => !o.has(x) && !noise(x)), del = old.filter(x => !n.has(x) && !noise(x));
    if (add.length || del.length) ch.push({ u, add, del });
  }
  for (const u of Object.keys(S.pages)) if (!pages[u]) ch.push({ u, add: [], del: ["(page no longer linked)"] });
  for (let i = ch.length - 1; i >= 0; i--) if (!ch[i].isNew && !ch[i].add.length && !ch[i].del.length) ch.splice(i, 1);
  if (!ch.length) { save(); return log("no changes in", Object.keys(pages).length, "pages"); }
  const body = ch.map(c => [`**${c.isNew ? "🆕 New page" : "✏️ Changed"}:** ${c.u}`,
    ...c.add.slice(0, MAX_LINES).map(x => `+ ${md(x).slice(0, 180)}`), ...c.del.slice(0, MAX_LINES).map(x => `− ${md(x).slice(0, 180)}`),
    (c.add.length + c.del.length > MAX_LINES * 2) ? "…more lines changed" : ""].filter(Boolean).join("\n")).join("\n\n");
  const embed = { title: "📜 ssrl.gg rules page changed", color: 0xffd400, description: (body + "\n\nWas this change approved in a council thread? If yes, add it to the Changelog.").slice(0, 4000), timestamp: new Date().toISOString(), footer: { text: "Rules watch · checks ssrl.gg every hour" } };
  log("changes:\n" + body);
  if (!HOOK || DRY) { save(); return log(HOOK ? "dry run" : "no COUNCIL_WEBHOOK: logged only"); }
  const base = HOOK.split("?")[0], url = THREAD ? `${base}?thread_id=${THREAD}` : base;
  const msg = { username: "Playbook", allowed_mentions: { parse: [] }, embeds: [embed], ...(THREAD ? {} : { thread_name: `📜 Rules changed ${new Date().toISOString().slice(0, 10)}` }) };
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(msg), signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error("Discord " + r.status + " " + (await r.text()).slice(0, 200));
  save(); log("posted");
})().catch(e => { console.error("rules watch failed:", e.message); process.exitCode = 1; });
