import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { jpDate, parseDetailMeta, backfillSangiinMonth, getSangiinVod } from "./scrape.mjs";
const { mergeArchive, backfilled, meetingsOn, find, dates } = createRequire(import.meta.url)("../public/vod-archive.js");

const m = (id, date, extra = {}) => ({ house: "sangiin", id, date, name: `会議${id}`, hash: `hash${id.slice(3)}xx`, ...extra });

test("mergeArchive validates, dedupes by id, prefers earlier sources and sorts newest first", () => {
  const merged = mergeArchive(
    [m("sid10", "2026-12-02", { name: "参院 sid10" }), { id: "room01", date: "2026-12-02", hash: "abcdef" }],
    { meetings: [m("sid10", "2026-12-02", { name: "総務委員会", time: "10:00" }), m("sid9", "2026-12-01"),
      { id: "sid8", date: "2026-13-40", hash: "abcdef" }, { id: "sid7", date: "2026-12-01", hash: "x/../" }] },
  );
  assert.deepEqual(merged.map((x) => x.id), ["sid10", "sid9"]);
  assert.equal(merged[0].name, "総務委員会");
  assert.equal(merged[0].time, "10:00");
  assert.equal(mergeArchive([{ id: "sid1", date: "2026-12-01", hash: "abcdef" }])[0].name, "参院 sid1");
});

test("meetingsOn returns one day in opening order; find and dates", () => {
  const archive = { meetings: [m("sid12", "2026-12-03", { time: "13:00" }), m("sid11", "2026-12-03", { time: "9:30" }), m("sid13", "2026-12-04")] };
  assert.deepEqual(meetingsOn(archive, "2026-12-03").map((x) => x.id), ["sid11", "sid12"]);
  assert.equal(find(archive, "sid13").date, "2026-12-04");
  assert.equal(find(archive, "sid99"), null);
  assert.deepEqual(dates(archive), ["2026-12-03", "2026-12-04"]);
  assert.deepEqual(backfilled({ backfilled: ["2026-12", "bad"] }, { backfilled: ["2026-12"] }, null), ["2026-12"]);
});

test("jpDate and parseDetailMeta read labelled detail pages", () => {
  assert.equal(jpDate("2026年12月1日（火）"), "2026-12-01");
  assert.equal(jpDate("なし"), null);
  const html = `<html><head><title>参議院インターネット審議中継</title></head><body>
    <div>今日は2026年12月16日</div>
    <dl><dt>開会日</dt><dd>2026年12月3日 (木)</dd><dt>会議名</dt><dd>厚生労働委員会 (10時00分)</dd><dt>開会時刻</dt><dd>10時00分</dd></dl>
    <iframe src="https://public.mediasp.jp/v1/player?hash=AbC123xyz"></iframe></body></html>`;
  assert.deepEqual(parseDetailMeta(html), { hash: "AbC123xyz", date: "2026-12-03", name: "厚生労働委員会", time: "10:00" });
  assert.equal(parseDetailMeta("<p>開会日 2026年12月3日</p>"), null, "no recording yet");
  assert.deepEqual(parseDetailMeta("<p>2026年12月4日 本会議</p> public.mediasp.jp/v1/player?hash=zz9988"),
    { hash: "zz9988", date: "2026-12-04", name: null, time: null });
});

test("backfillSangiinMonth walks down past the month start and up until pages stop", async () => {
  const pages = new Map([
    [100, "2026-11-28"], [101, "2026-11-30"], [102, "2026-12-01"], [103, "2026-12-01"],
    [105, "2026-12-02"], [106, "2026-12-15"],
  ]);
  const visited = [];
  const fetchDetail = async (sid) => {
    visited.push(sid);
    if (sid === 104) throw new Error("rejected");
    const d = pages.get(sid);
    if (!d) return "この画面が表示された場合は、再度操作をやり直してください。";
    const [y, mo, da] = d.split("-").map(Number);
    return `<dt>開会日</dt><dd>${y}年${mo}月${da}日</dd><dt>会議名</dt><dd>会議${sid}</dd> public.mediasp.jp/v1/player?hash=h${sid}xxxxx`;
  };
  const { meetings, stats } = await backfillSangiinMonth("2026-12", 105, { fetchDetail, delayMs: 0, stopAfter: 3 });
  assert.deepEqual(meetings.map((x) => x.id).sort(), ["sid102", "sid103", "sid105", "sid106"]);
  assert.equal(meetings.find((x) => x.id === "sid106").name, "会議106");
  assert.equal(stats.errors, 1);
  assert.ok(Math.min(...visited) >= 98 && Math.max(...visited) <= 109, `bounded: ${visited}`);
  const capped = await backfillSangiinMonth("2026-12", 105, { fetchDetail, delayMs: 0, stopAfter: 3, maxRequests: 2 });
  assert.equal(capped.stats.requests, 2);
});

test("getSangiinVod takes each recording's date from the listing's date link", async () => {
  const listing = Promise.resolve(`<div id="live_list"></div><div id="vod_list">
    <a href='detail.php?sid=20' class='detail'>2026年12月16日</a><a href='detail.php?sid=20' class='detail'>総務委員会</a>
    <a href='detail.php?sid=21' class='detail'>法務委員会</a></div>`);
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => new Response(`public.mediasp.jp/v1/player?hash=vod${String(url).match(/sid=(\d+)/)[1]}abc`);
  try {
    const vod = await getSangiinVod(listing);
    assert.deepEqual(vod.map((v) => [v.id, v.date, v.hash]), [["sid20", "2026-12-16", "vod20abc"], ["sid21", "2026-12-16", "vod21abc"]]);
  } finally { globalThis.fetch = original; }
});
