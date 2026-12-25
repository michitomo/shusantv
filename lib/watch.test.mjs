import test from "node:test";
import assert from "node:assert/strict";
import { MAX_WAIT_MS, POLL_MS, summarize, waitForNext } from "./watch.mjs";

const DAY = "2026-12-23";
const shu = (rows = "", d = "23") => `var jsty='2026'; var jstm='12'; var jstd='${d}'; <div id="todayList">${rows}</div><h2 id="tomorrow">`;
const row = (pill, name, attrs = '"') => `<div class="mtg"><span class="pill ${pill}">x</span><span class="tm">9:00</span><div><a class="name${attrs}>${name}</a></div></div>`;
const PROGRAM = '" data-msp-src="player?channel_hash=db2s0a1gjrms7117v7m0&amp;live_hash=dcl4bjepjtms7109kn6g"';
const san = (rows = "", d = 23) => `<div id="live_list"><caption>2026年12月${d}日の審議中継</caption>${rows}</div><div id="vod_list"><tr><td class="meeting_time">9:00</td></tr></div>`;

test("残りの会議: 予定・中継中・録画待ちは続け、録画済みだけや別の日の一覧では終える", () => {
  const pending = (a, b) => summarize(a, b, DAY).pending;
  assert.equal(pending(shu(), san()), false);
  assert.equal(pending(shu(row("sch", "本会議")), san()), true);
  assert.equal(pending(shu(row("adj", "内閣委員会", PROGRAM)), san()), true, "録画がまだ会議ページになっていない");
  assert.equal(pending(shu(row("adj", "内閣委員会", '" href="index.php?ex=VL&amp;deli_id=1"')), san()), false);
  assert.equal(pending(shu(row("sch", "本会議"), "22"), san()), false);
  const meeting = '<tr><td><a href="detail.php?sid=1">総務委員会</a></td><td class="meeting_time">10:00</td></tr>';
  assert.equal(pending(shu(), san(meeting)), true);
  assert.equal(pending(shu(), san(meeting, 24)), false, "夕方に翌日分へ切り替わった一覧");
});

const run = async (hm, snapshots, options = {}) => {
  let now = Date.parse(`${DAY}T${hm}:00+09:00`), slept = 0, i = 0;
  const result = await waitForNext({ ...options, now: () => now, sleep: async (ms) => { now += ms; slept += ms; },
    snapshot: async () => { const s = snapshots[Math.min(i++, snapshots.length - 1)]; if (!s) throw new Error("down"); return s; } });
  return { ...result, slept };
};
const A = { pending: true, signature: "a" }, B = { pending: true, signature: "b" };

test("変化があればすぐ、無ければ10分で次を呼ぶ", async () => {
  assert.deepEqual(await run("10:00", [A, A, B]), { next: true, reason: "一覧が変化", slept: POLL_MS * 2 });
  assert.deepEqual(await run("10:00", [A]), { next: true, reason: "定期更新", slept: MAX_WAIT_MS });
  assert.equal((await run("10:00", [null])).slept, MAX_WAIT_MS, "取得できなくても連鎖は切らない");
});

test("会議の無い日・深夜・連続失敗では止め、早朝は開始前まで待つ", async () => {
  assert.equal((await run("10:00", [{ pending: false, signature: "" }])).next, false);
  assert.equal((await run("23:45", [A])).next, false);
  assert.equal((await run("10:00", [A], { failures: 3 })).next, false);
  assert.equal((await run("10:00", [A, B], { failures: 1 })).slept, MAX_WAIT_MS, "失敗後は間隔を空ける");
  assert.deepEqual(await run("05:20", [A]), { next: true, reason: "開始前の待機終了", slept: 3 * 3600_000 });
  assert.ok((await run("00:10", [A])).slept < 6 * 3600_000);
});
