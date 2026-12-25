// 衆参の録画（字幕つき VOD。衆院は2026-12-20以降）を日付ごとに貯めた vod-archive.json の検証・統合・日付別取り出し。
// Actions（scripts/scrape.mjs）とブラウザ（transcript.html）で共用する。
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.shusantvArchive = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const MAX_MEETINGS = 5000;
  const validDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
  const seconds = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0;
  const placeholder = (id) => `${id.startsWith("deli") ? "衆院" : "参院"} ${id}`;
  function clean(m) {
    if (!m || typeof m !== "object") return null;
    if (typeof m.id !== "string" || !/^(sid|deli)\d{1,9}$/.test(m.id)) return null;
    const shugiin = m.id.startsWith("deli");
    if (!validDate(m.date)) return null;
    if (typeof m.hash !== "string" || !/^[A-Za-z0-9]{6,64}$/.test(m.hash)) return null;
    const name = typeof m.name === "string" ? m.name.replace(/\s+/g, " ").trim().slice(0, 200) : "";
    const out = { house: shugiin ? "shugiin" : "sangiin", id: m.id, date: m.date, name: name || placeholder(m.id), hash: m.hash };
    if (typeof m.time === "string" && /^\d{1,2}:\d{2}$/.test(m.time.trim())) out.time = m.time.trim();
    if (shugiin) {
      // 1本の録画を複数の会議で共有するため、会議ごとの範囲（秒）を持つ。
      for (const key of ["start", "speech", "end"]) if (seconds(m[key])) out[key] = m[key];
      if (Array.isArray(m.skips)) {
        const skips = m.skips.filter((r) => Array.isArray(r) && r.length === 2 && r.every(seconds) && r[0] < r[1]);
        if (skips.length) out.skips = skips;
      }
      if (validDate(m.checked)) out.checked = m.checked;
    }
    return out;
  }
  const idNumber = (id) => Number(id.replace(/^\D+/, ""));
  // 先に渡したものほど優先（新しい取得結果 → 前回公開分 → リポジトリのコピー）。
  // 仮の名前（参院 sid…など）しかない側は、後ろの情報源に正式名があればそちらで補う。
  function mergeArchive(...sources) {
    const byId = new Map();
    for (const source of sources) {
      const list = Array.isArray(source) ? source : Array.isArray(source?.meetings) ? source.meetings : [];
      for (const raw of list) {
        const m = clean(raw);
        if (!m) continue;
        const have = byId.get(m.id);
        if (!have) byId.set(m.id, m);
        else {
          if (have.name === placeholder(have.id) && m.name !== placeholder(m.id)) have.name = m.name;
          if (!have.time && m.time) have.time = m.time;
        }
      }
    }
    return [...byId.values()]
      .sort((a, b) => b.date.localeCompare(a.date) || idNumber(b.id) - idNumber(a.id))
      .slice(0, MAX_MEETINGS);
  }
  function backfilled(...sources) {
    const months = sources.flatMap((s) => Array.isArray(s?.backfilled) ? s.backfilled : []);
    return [...new Set(months.filter((m) => typeof m === "string" && /^\d{4}-\d{2}$/.test(m)))].sort();
  }
  // 指定日の録画を開会順（ID 昇順）で返す。
  function meetingsOn(archive, date) {
    return mergeArchive(archive).filter((m) => m.date === date)
      .sort((a, b) => (a.time || "99:99").padStart(5, "0").localeCompare((b.time || "99:99").padStart(5, "0")) || idNumber(a.id) - idNumber(b.id));
  }
  function find(archive, id) {
    return mergeArchive(archive).find((m) => m.id === id) || null;
  }
  function dates(archive) {
    return [...new Set(mergeArchive(archive).map((m) => m.date))].sort();
  }
  return { mergeArchive, backfilled, meetingsOn, find, dates, validDate };
});
