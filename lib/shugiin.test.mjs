import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { gridStreams, transcriptEntries, windowOf, segmentsIn, trim } = require("../public/shugiin.js");
const { HOUSES, candidateFromInfo, createDiscovery } = require("../public/sangiin-discovery.js");
const { mergeArchive } = require("../public/vod-archive.js");

const CH = "db2s0a1gjrms7117v7m0", UID = "dcl4bjepjtms7109kn6g";
const T = (hm) => Date.parse(`2026-12-23T${hm}:00+09:00`);
const info = (now, extra = {}) => ({ config: { published: "public" }, schedules: [], status: { output: "active", program_id: 56661, program_uid: UID,
  program_start: "2026-12-23T08:31:13+09:00", date: new Date(now).toISOString(), latest_pts: new Date(now).toISOString(), subtitle: "active", ...extra } });
const base = `${HOUSES.shugiin.origin}/live/${CH}.h/${UID}`;
const meeting = (id, name, time, state) => ({ house: "shugiin", id, name, time, state, channelHash: CH, programUid: UID, m3u8: `${base}/index.m3u8`, channelInfo: `${base}/channel-info.json` });
const KESSAN = (state) => meeting("deli56661", "決算行政監視委員会", "9:00", state), HOMU = (state) => meeting("deli56660", "法務委員会", "10:00", state);
const PLAN = { house: "shugiin", id: null, name: "本会議", time: "13:00", state: "scheduled" };
const listing = (hm, ...shugiinMeetings) => ({ updatedAt: new Date(T(hm)).toISOString(), sessionDate: "2026-12-23", sangiinSessionDate: "2026-12-23", shugiinMeetings });
const on = (hm) => ({ streams: [candidateFromInfo(CH, info(T(hm)), T(hm), "shugiin")], checkedChannels: new Set([CH]) });
const OFF = { streams: [], checkedChannels: new Set([CH]) };
const names = (data, disc, hm) => gridStreams(data, disc, T(hm)).map((s) => [s.id, s.name, s.nameConfirmed]);

test("衆院の検知は衆院ホストの既知チャンネルだけを確認し、部屋単位のIDを付ける", async () => {
  const urls = [], now = T("09:10");
  const discovery = createDiscovery({ house: "shugiin", storage: null, now: () => now, fetch: async (url) => { urls.push(url); return url.includes(CH) ? Response.json(info(now)) : new Response("", { status: 502 }); } });
  const { streams, checkedChannels } = await discovery.poll({ shugiinChannels: ["newroom000000000001"] });
  assert.ok(urls.every((u) => u.startsWith(HOUSES.shugiin.origin)));
  assert.ok(urls.some((u) => u.includes("newroom000000000001")));
  assert.deepEqual(streams.map((s) => [s.house, s.id, s.m3u8]), [["shugiin", `shu-${CH}`, `${base}/index.m3u8`]]);
  assert.deepEqual([...checkedChannels], [CH]);
});

test("グリッド: 新しい一覧の会議名だけを確定扱いにし、古ければ時点を付ける", () => {
  assert.deepEqual(names(listing("09:05", KESSAN("live"), PLAN), on("09:10"), "09:10"), [[`shu-${CH}`, "決算行政監視委員会", true]]);
  assert.deepEqual(names(listing("09:05", KESSAN("live"), PLAN), on("10:10"), "10:10"), [[`shu-${CH}`, "決算行政監視委員会（9:05時点）", false]]);
  assert.match(names(listing("09:05", KESSAN("live"), PLAN), on("11:30"), "11:30")[0][1], /^衆院・会議名確認中/);
  assert.match(names({}, on("09:10"), "09:10")[0][1], /^衆院・会議名確認中（08:31〜配信）/);
});

test("グリッド: 同じ配信で続く次の会議に切り替え、散会後の配信は出さない", () => {
  assert.equal(names(listing("10:02", KESSAN("ended"), HOMU("live")), on("10:03"), "10:03")[0][1], "法務委員会");
  assert.deepEqual(names(listing("09:15", KESSAN("ended"), PLAN), on("09:20"), "09:20"), []);
  assert.equal(names(listing("09:15", KESSAN("ended"), PLAN), on("10:05"), "10:05").length, 1, "予定が残る古い一覧では次の会議を見落とさない");
  assert.deepEqual(names(listing("12:00", KESSAN("ended"), HOMU("ended")), on("13:00"), "13:00"), []);
  assert.deepEqual(names(listing("09:05", KESSAN("live")), OFF, "09:10"), [], "配信停止を確認した部屋");
  assert.equal(names(listing("09:05", KESSAN("live")), { streams: [], checkedChannels: new Set() }, "09:10").length, 1, "確認失敗時は一覧を使う");
});

test("文字起こし: 会議ごとに範囲を持ち、散会後も中継から読める。別の日の一覧は使わない", () => {
  const entries = transcriptEntries(listing("10:02", KESSAN("ended"), HOMU("live"), PLAN), on("10:03"), T("10:03"));
  assert.deepEqual([...entries.keys()], ["deli56661", "deli56660"]);
  const [a, b] = [...entries.values()];
  assert.deepEqual([a.live, a.ended, a.from, a.next], [false, true, T("09:00"), T("10:00")]);
  assert.deepEqual([b.live, b.ended, b.next], [true, undefined, null]);
  const unknown = transcriptEntries({}, on("09:10"), T("09:10"));
  assert.deepEqual([...unknown.values()].map((e) => [e.id, e.live, e.whole]), [[`shu-${UID}`, true, true]]);
  assert.equal(transcriptEntries({ ...listing("10:02", KESSAN("ended")), sessionDate: "2026-12-22" }, OFF, T("10:03")).size, 0);
});

const cue = (t, text) => ({ t, end: t + 4, text });
const START = T("08:31") + 13000;
// 12月23日の実際の並び（9:00 決算行政監視 → 10:00 法務）。
const ROOM = [cue(1000, "昼は何を食べますか"), cue(1761, "あなたはどうする。やっぱり"), cue(1783, "いいですか。あと1分あるけどね。"),
  cue(1791, "おはようございます。これより会議を開きます。"), cue(1796, "閉会中審査に関する件についてお諮りいたします。"), cue(1985, "本日はこれにて散会をいたします。"),
  cue(2100, "このあとどこへ行きますか"), cue(5377, "はい、おはようございます。"), cue(5380, "これより会議を開きます。この際ご報告いたします。"), cue(5600, "本日はこれにて散会いたします。")];
const texts = (cues) => cues.map((c) => c.text);

test("中継の切り分け: 開会前・散会後の会話と、同じ配信の別の会議を除く", () => {
  const a = windowOf({ from: T("09:00"), next: T("10:00") }, START), b = windowOf({ from: T("10:00") }, START);
  assert.deepEqual(texts(trim(ROOM, a)), ["これより会議を開きます。", "閉会中審査に関する件についてお諮りいたします。", "本日はこれにて散会をいたします。"]);
  assert.deepEqual(texts(trim(ROOM, b)), ["これより会議を開きます。この際ご報告いたします。", "本日はこれにて散会いたします。"]);
  assert.equal(ROOM[3].text, "おはようございます。これより会議を開きます。", "元の字幕は書き換えない");
  // 一覧がまだ次の会議を知らなくても、散会で閉じる。
  assert.equal(trim(ROOM, windowOf({ from: T("09:00") }, START)).length, 3);
  // 会議名が未確認の配信は、最初の開会以降をすべて出す。
  assert.equal(trim(ROOM, windowOf({ whole: true }, START)).length, 7);
});

test("開会宣言が見つからないときは、開会前は待ち、発言が続けば全部出す", () => {
  const win = windowOf({ from: T("09:00") }, START);
  assert.deepEqual(trim(ROOM.slice(0, 3), win), []);
  assert.equal(trim(ROOM.slice(0, 3), win, true).length, 2, "読み終えた終了済みの会議は隠さない");
  const missed = Array.from({ length: 20 }, (_, i) => cue(1800 + i * 5, `発言${i}`));
  assert.equal(trim(missed, win).length, 20);
  const resumed = [...missed.slice(0, 5), cue(2000, "休憩前に引き続き会議を開きます。"), ...missed.slice(5).map((c) => cue(c.t + 300, c.text))];
  assert.equal(trim(resumed, win).length, 21, "再開の宣言では切らない");
});

test("録画の切り分け: 公式の範囲と休憩を使い、必要なセグメントだけ取得する", () => {
  const win = windowOf({ hash: "x", start: 24044.8, speech: 24168.9, end: 26425.2, skips: [[24377.6, 26417.4]] });
  const cues = [cue(24100, "開会前"), cue(24165, "人工心臓の話。これより会議を開きます。"), cue(24312, "この際、暫時休憩いたします。"), cue(25000, "休憩中の会話"), cue(26430, "範囲外")];
  assert.deepEqual(texts(trim(cues, win)), ["これより会議を開きます。", "この際、暫時休憩いたします。"]);
  const playlist = `#EXTM3U\n${Array.from({ length: 6615 }, (_, i) => `#EXTINF:4.004000,\r\n${i}.vtt\r`).join("\n")}\n#EXT-X-ENDLIST`;
  const segs = segmentsIn(playlist, win);
  assert.ok(segs.length > 50 && segs.length < 110, String(segs.length));
  assert.ok(segs.every((s) => /^\d+\.vtt$/.test(s)));
  assert.ok(segs.includes("6036.vtt") && !segs.includes("6300.vtt"));
  // 最初の発言者がまだ載っていない録画は、公式の開始位置と開会宣言で決める。
  assert.deepEqual(texts(trim(ROOM, windowOf({ hash: "x", start: 1653.1, end: 1993.1 }))).length, 3);
});

test("アーカイブは衆院の録画と会議の範囲を保持し、不正な値を捨てる", () => {
  const [m] = mergeArchive([{ id: "deli56639", date: "2026-12-23", name: "本会議", hash: "dcl1nosse2uc72if5op0", start: 1, speech: "2", end: 9, skips: [[3, 4], [5, 5], "x"], checked: "2026-12-24" }]);
  assert.deepEqual(m, { house: "shugiin", id: "deli56639", date: "2026-12-23", name: "本会議", hash: "dcl1nosse2uc72if5op0", start: 1, end: 9, skips: [[3, 4]], checked: "2026-12-24" });
  assert.equal(mergeArchive([{ id: "deli1", date: "2026-12-23", hash: "abcdef" }])[0].name, "衆院 deli1");
});
