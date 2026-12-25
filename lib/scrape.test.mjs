import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { getStreams, getShugiinVod, parseShugiinToday, parseShugiinVod, shugiinSessionDate } from "./scrape.mjs";

const require = createRequire(import.meta.url);
const { listingCurrent, streamsForGrid } = require("../public/listing.js");

// 2026-12-23 の実際のトップページの行。
const ROOM_A = "channel_hash=db2s0a1gjrms7117v7m0&amp;live_hash=dcl4bjepjtms7109kn6g";
const row = (cls, pill, label, time, name, attrs = "") => `
	<div class="mtg${cls}"><span class="pill ${pill}">${label}</span><span class="tm">${time}</span><div><a class="name${attrs}>${name}</a></div></div>`;
const player = (id, room) => ` play_live" href="/index.php?live_deli_id=${id}" data-msp-src="https://public.mediasp.jp/v1/player?${room}&amp;dvr=true&amp;forward_sec=10"`;
const live = (time, id, room, name) => row(" live", "live", "● 中継中", time, name, player(id, room));
const closing = (time, id, room, name) => row(" adj", "adj", "録画を見る", time, name, `${player(id, room)} data-msp-start="1740"`);
const recorded = (time, id, name) => row(" adj", "adj", "録画を見る", time, name, `" href="index.php?ex=VL&amp;deli_id=${id}"`);
const scheduled = (time, name) => row("", "sch", "中継予定", time, name, '"');
const PAGE = (rows, [y, m, d] = ["2026", "12", "23"]) => `<script>
var jsty='${y}';
var jstm='${m}';
var jstd='${d}';
</script><h2 class="sec-h" id="today">本日の中継</h2><div class="mtg-list" id="todayList">${rows}</div>
<h2 class="sec-h" id="tomorrow">次回の中継予定</h2>${scheduled("9:00", "翌日の委員会")}`;

test("衆院の一覧: 状態・会議ID・配信を行ごとに読み、同じ配信を使う会議を区別する", () => {
  const html = PAGE(scheduled("13:00", "本会議") + closing("9:00", 56661, ROOM_A, "決算行政監視委員会") + recorded("9:30", 56651, "文部科学委員会")
    + live("10:00", 56660, ROOM_A, "法務委員会") + row("", "cancel", "流会", "11:00", "流会委員会", '"'));
  assert.equal(shugiinSessionDate(html), "2026-12-23");
  const meetings = parseShugiinToday(html);
  assert.deepEqual(meetings.map(({ id, name, time, state, programUid }) => [id, name, time, state, programUid]), [
    [null, "本会議", "13:00", "scheduled", undefined],
    ["deli56661", "決算行政監視委員会", "9:00", "ended", "dcl4bjepjtms7109kn6g"],
    ["deli56651", "文部科学委員会", "9:30", "ended", undefined],
    ["deli56660", "法務委員会", "10:00", "live", "dcl4bjepjtms7109kn6g"],
  ]);
  assert.equal(meetings[3].m3u8, "https://msp-aa639d3414-live.mediasp.ipcasting.jp/live/db2s0a1gjrms7117v7m0.h/dcl4bjepjtms7109kn6g/index.m3u8");
  assert.deepEqual(parseShugiinToday('<h2 id="today"></h2><div class="no-bcast">本日の審議中継はありません。</div><h2 id="tomorrow">'), []);
});

const VOD = ({ id = 56639, name = "本会議", first = true, end = true } = {}) => `<h2 class="v-meta-ttl">${name}</h2><span class="v-meta-date">2026年12月23日（水）</span>
<script src="https://public.mediasp.jp/v1/player?hash=dcl1nosse2uc72if5op0&amp;forward_sec=10"></script>
<script type="application/json" id="msp-vod-data">{"deli_id":"${id}","start_sec":24044.8,"ends":{${end ? `"${id}":"26425.2"` : ""}},"skips":{"${id}":[{"s":"24377.6","e":"26417.4"}]},"opens":{"${id}":"24044.8"}}</script>
${first ? `<li class="sp-row"><a class="sp-time play_vod" href="/index.php?ex=VL&deli_id=${id}&time=24168.9">19時 12分</a></li>` : ""}`;

test("衆院の会議ページ: 録画の範囲・休憩・最初の発言を読む", () => {
  assert.deepEqual(parseShugiinVod(VOD(), "56639"), { house: "shugiin", id: "deli56639", date: "2026-12-23", name: "本会議",
    hash: "dcl1nosse2uc72if5op0", time: "19:12", speech: 24168.9, start: 24044.8, end: 26425.2, skips: [[24377.6, 26417.4]] });
  const early = parseShugiinVod(VOD({ first: false, end: false }), "56639");
  assert.equal("speech" in early || "end" in early || "time" in early, false);
  assert.equal(parseShugiinVod("<p>録画なし</p>", "1"), null);
});

test("衆院の録画収集: 対象日だけを読み、翌日以降に一度取り直したら以後は読まない", async () => {
  const pages = [];
  const fetchPage = async (url) => {
    pages.push(url.replace("https://www.shugiintv.go.jp/", ""));
    if (url.includes("calendar")) return '<a href="./index.php?ex=VL&date=2026-12-18"></a><a href="./index.php?ex=VL&date=2026-12-23"></a>';
    if (url.includes("date=2026-12-23")) return '<a class="ri-title" href="index.php?ex=VL&amp;deli_id=56639&amp;ret=x">本会議</a>';
    if (url.includes("date=")) return "";
    return VOD();
  };
  const run = async (known, today) => { pages.length = 0; return (await getShugiinVod(known, { today, fetchPage })).meetings; };
  const first = await run([], "2026-12-23");
  assert.equal(first[0].checked, "2026-12-23");
  assert.equal(pages.some((p) => p.includes("2026-12-18")), false, "字幕の無い日は読まない");
  assert.deepEqual(await run(first, "2026-12-23"), [], "当日は範囲が揃っていれば取り直さない");
  const again = await run(first, "2026-12-24");
  assert.equal(again[0].checked, "2026-12-24");
  assert.deepEqual(await run(again, "2026-12-25"), []);
  assert.deepEqual(pages, ["calendar.php", "index.php?ex=VL&date=2026-12-25&per_page=100"]);
});

test("2026-10-28 の streams.json は 11/5 の中継名に使わない", () => {
  const now = new Date("2026-11-05T00:40:00.000Z");
  const data = {
    updatedAt: "2026-10-28T05:39:20.595Z",
    streams: [
      { house: "shugiin", id: "room17", name: "文部科学委員会", time: "9:00" },
      { house: "shugiin", id: "room12", name: "経済産業委員会", time: "9:00" },
      { house: "sangiin", id: "sid9294", name: "沖縄・北方問題及び地方に関する特別委員会" },
    ],
  };
  assert.equal(listingCurrent(data, now), false);
  assert.deepEqual(streamsForGrid(data, now), []);
});

test("当日かつ2時間以内の一覧だけ委員会名を残す", () => {
  const now = new Date("2026-11-05T01:00:00.000Z"); // 10:00 JST
  const fresh = {
    updatedAt: "2026-11-05T00:40:00.000Z",
    sessionDate: "2026-11-05",
    streams: [{ house: "shugiin", id: "room17", name: "内閣委員会" }],
  };
  assert.equal(listingCurrent(fresh, now), true);
  assert.equal(streamsForGrid(fresh, now)[0].name, "内閣委員会");

  const staleSameDay = { ...fresh, updatedAt: "2026-11-04T22:00:00.000Z" }; // 7:00 JST, 3h ago
  assert.equal(listingCurrent(staleSameDay, now), false);

  const wrongSession = { ...fresh, sessionDate: "2026-11-04" };
  assert.equal(listingCurrent(wrongSession, now), false);
});

test("参院の公式一覧から確認したチャンネル集合を公開JSONに含める", async () => {
  const originalFetch = globalThis.fetch;
  const hash = "cpl6pa5632pig7l1fg4g", uid = "browserfixtureprogram001";
  let listingRequests = 0;
  globalThis.fetch = async (url) => {
    if (url.includes("www.shugiintv.go.jp")) return new Response(PAGE(""));
    if (url.includes("result_selecter.php")) { listingRequests++; return new Response(`<div id="live_list"><a href='detail.php?sid=9456' class='detail'>総務委員会</a></td><td class="meeting_time">13:00</td></div><div id="vod_list"></div>`); }
    if (url.includes("detail.php?sid=9456")) return new Response(`channel_hash=${hash}&live_hash=${uid}`);
    throw new Error(`Unexpected fixture URL ${url}`);
  };
  try {
    const data = await getStreams();
    assert.deepEqual(data.sangiinChannels, [hash]);
    assert.equal(data.streams[0].channelHash, hash);
    assert.equal(data.streams[0].id, "sid9456");
    assert.match(data.sangiinSessionDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(data.errors, []);
    assert.equal(listingRequests, 1);
    assert.equal("sid" in data.streams[0], false);
  } finally { globalThis.fetch = originalFetch; }
});

test("参院の中継詳細ページが失敗しても録画は残す", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (url.includes("www.shugiintv.go.jp")) return new Response(PAGE(""));
    if (url.includes("result_selecter.php")) return new Response(`<div id="live_list"><a href='detail.php?sid=1' class='detail'>委員会</a></td><td class="meeting_time">13:00</td><div id="vod_list"><a href='detail.php?sid=2' class='detail'>録画委員会</a>`);
    if (url.includes("sid=1")) throw Error("unavailable detail");
    if (url.includes("sid=2")) return new Response("public.mediasp.jp/v1/player?hash=vodfixture123");
    throw Error(`Unexpected URL ${url}`);
  };
  try {
    const data = await getStreams();
    assert.deepEqual(data.streams, []);
    // 日付リンクが無い録画は当日扱い。
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date());
    assert.deepEqual(data.vod, [{ house: "sangiin", id: "sid2", name: "録画委員会", hash: "vodfixture123", date: today }]);
    assert.deepEqual(data.errors, []);
  } finally { globalThis.fetch = originalFetch; }
});
