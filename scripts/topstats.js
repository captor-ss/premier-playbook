#!/usr/bin/env node
/* Top stats board in Discord (#top-stats): one message, edited in place once a day, never re-posted.
   Numbers come from scripts/topstats_core.js, the same file the Playbook's Home panel and Top stats page use.
   Env: TOPSTATS_WEBHOOK (channel webhook, secret) · TOPSTATS_HOUR (UTC hour to refresh, default 9)
        TOPSTATS_FORCE=1 refresh now · TOPSTATS_NEW=1 post a fresh message (old one is left as it is) · DRY=1 print only
   State: topstats_state.json {msg, day}. */
const { linkify } = require("./discord_link.js");
const fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, ".."), ST = path.join(ROOT, "topstats_state.json");
const { TS_compute } = require("./topstats_core.js");
const HOOK = process.env.TOPSTATS_WEBHOOK, HOUR = +(process.env.TOPSTATS_HOUR || 9), DRY = process.env.DRY === "1";
const SITE = "https://playbook.ssrl.gg/#topstats";
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), "topstats:", ...a);
const rd = f => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8")); } catch (e) { return null; } };

(async () => {
  if (!HOOK && !DRY) { log("no TOPSTATS_WEBHOOK, skipped"); return; }
  const S = rd("topstats_state.json") || {}, now = new Date(), day = now.toISOString().slice(0, 10);
  const due = process.env.TOPSTATS_FORCE === "1" || process.env.TOPSTATS_NEW === "1" || (S.day !== day && now.getUTCHours() >= HOUR);
  if (!due && !DRY) return;
  const P = rd("prac.json"), D = rd("data.json") || {};
  if (!P || !(P.pracMatches || []).length) { log("no prac.json"); return; }
  const hki = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Helsinki" }).format(now);
  const R = TS_compute(P.pracMatches, { aliases: D.aliases, ladder: P.pracAll, today: hki });
  const md = s => String(s).replace(/([*_`~|\\>])/g, "\\$1");
  // each embed gets its own link: Discord folds embeds of one message that share a link into one
  const embeds = R.cats.map((c, i) => ({
    title: `${c.e} ${c.t}`, url: SITE.replace("/#", `/?ts=${c.id}#`), color: [0xffe58a, 0x3dd68c, 0xff9f43, 0xff5c5c, 0x7aa7ff, 0x3dd6c6, 0xc084fc, 0x5865f2, 0xc9d1dc][i % 9],
    description: (c.rows.slice(0, 5).map(r => `\`${r.rank}.\` **${md(r.n)}** — ${md(r.v)} · ${md(r.x)}`).join("\n") || "_Not enough pracs yet_") + `\n-# ${md(c.sub)}`
  }));
  embeds[embeds.length - 1].footer = { text: `Updated ${hki} · full rankings on the Playbook` };
  embeds[0].description = `[Full rankings for every category →](${SITE})\n` + embeds[0].description;
  // Discord: at most 10 embeds and 6000 characters per message, so the board is split over as many messages as it needs
  const parts = []; let cur = [], len = 0;
  embeds.forEach(e => { const l = JSON.stringify(e).length; if (cur.length && (cur.length === 10 || len + l > 5500)) { parts.push(cur); cur = []; len = 0; } cur.push(e); len += l; });
  if (cur.length) parts.push(cur);
  if (DRY) { embeds.forEach(e => console.log("\n" + e.title + "\n" + e.description)); log("messages", parts.length, parts.map(p => p.length + " embeds")); return; }
  const call = async (method, url, b) => { const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(linkify(b)), signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(method + " " + r.status + " " + (await r.text()).slice(0, 200)); return r.status === 204 ? {} : r.json(); };
  const base = HOOK.split("?")[0];
  let ids = S.msgs || (S.msg ? [S.msg] : []);
  // a new message can only go below the old ones, so when the board needs more messages than before it is posted fresh
  if (process.env.TOPSTATS_NEW === "1" || ids.length !== parts.length) ids = [];
  try {
    for (let i = 0; i < parts.length; i++) {
      const body = { username: "Playbook", allowed_mentions: { parse: [] }, embeds: parts[i] };
      if (ids[i]) { try { await call("PATCH", `${base}/messages/${ids[i]}`, { embeds: parts[i] }); log("updated", ids[i]); continue; } catch (e) { if (!/404/.test(e.message)) throw e; } }
      const m = await call("POST", base + "?wait=true", body); ids[i] = m.id; log("posted", m.id);
    }
    S.msgs = ids; delete S.msg; S.day = day; fs.writeFileSync(ST, JSON.stringify(S));
  } catch (e) { log("failed:", e.message); }
})();
