/* Every stats post to Discord ends with a clickable playbook.ssrl.gg link. Discord embed footers can't hold links,
   so a footer that names the Playbook becomes a small "-# [playbook.ssrl.gg](…) · …" line at the end of the last embed,
   and a last embed without any Playbook link gets that line added (its own footer stays). */
const SITE = "https://playbook.ssrl.gg/";
function linkify(body) {
  if (!body || !Array.isArray(body.embeds) || !body.embeds.length) return body;
  const out = { ...body, embeds: body.embeds.map(e => ({ ...e })) };
  out.embeds.forEach((e, i) => {
    const last = i === out.embeds.length - 1, ft = e.footer && e.footer.text || "";
    if (/playbook/i.test(ft)) {
      const rest = ft.replace(/^\s*playbook\.ssrl\.gg\s*·?\s*/i, "").trim();
      e.description = ((e.description || "") + `\n-# [playbook.ssrl.gg](${SITE})${rest ? " · " + rest : ""}`).trim();
      delete e.footer;
    } else if (last && !/playbook\.ssrl\.gg\]\(|\]\(https:\/\/playbook\.ssrl\.gg/i.test(e.description || "")) {
      e.description = ((e.description || "") + `\n-# [playbook.ssrl.gg](${SITE})`).trim();
    }
    if (e.description && e.description.length > 4096) e.description = e.description.slice(0, 4090) + "…";
  });
  return out;
}
module.exports = { linkify };
