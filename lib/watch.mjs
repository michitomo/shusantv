// 一覧の自動更新の連鎖。GitHub Actions の schedule は間引かれ、開始も数時間遅れる
// （5分間隔の設定で1日2〜3回）。会議のある日は、公開が終わるたびに次の実行を自分で呼び出す。
import { fetchText, jpDate, parseShugiinToday, shugiinSessionDate } from "./scrape.mjs";

export const POLL_MS = 2 * 60_000;        // 公式一覧の確認間隔
export const MAX_WAIT_MS = 10 * 60_000;   // 変化が無くても公開し直す間隔（会議名の有効期限20分より短く）
const MAX_SLEEP_MS = 5.4 * 3600_000;      // ジョブの上限は6時間
const OPEN = 8 * 60 + 20, CLOSE = 23 * 60 + 40; // 監視する時間帯（JST、分）
export const MAX_FAILURES = 3;

const jst = (ms) => new Date(ms + 9 * 3600_000);
const dayOf = (ms) => jst(ms).toISOString().slice(0, 10);
const minuteOf = (ms) => jst(ms).getUTCHours() * 60 + jst(ms).getUTCMinutes();

// 両院の今日の一覧から、残りの会議の有無と、変化を見つけるための署名を作る。
export function summarize(shugiinHtml, sangiinHtml, today) {
  const shu = shugiinSessionDate(shugiinHtml) === today ? parseShugiinToday(shugiinHtml) : [];
  // 参院の中継欄は夕方に翌日分へ切り替わるので、見出しの日付を確かめる。
  const section = sangiinHtml.split('id="vod_list"')[0];
  const san = jpDate(section) === today
    ? [...section.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].filter((m) => /class=["']meeting_time["']/.test(m[1]))
      .map((m) => `${m[1].match(/sid=(\d+)/)?.[1] ?? ""}${m[1].replace(/<[^>]+>|\s+/g, "")}`) : [];
  return {
    // 散会後も、録画の会議ページに替わるまでは続ける（録画を一覧に載せるため）。
    pending: san.length > 0 || shu.some((m) => m.state !== "ended" || m.programUid),
    signature: JSON.stringify([shu.map((m) => [m.id, m.name, m.time, m.state, m.programUid]), san]),
  };
}

async function fetchSnapshot(today) {
  const [shu, san] = await Promise.all([
    fetchText("https://www.shugiintv.go.jp/index.php"),
    fetchText(`https://www.webtv.sangiin.go.jp/webtv/result_selecter.php?mode=today_reload&absdate=${today}`),
  ]);
  return summarize(shu, san, today);
}

// 次の実行を呼び出すべき時まで待つ。会議が無い・終わった日と深夜は連鎖を終える（翌日は schedule が始める）。
export async function waitForNext({ failures = 0, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), snapshot = fetchSnapshot, log = () => {} } = {}) {
  const read = async () => { try { return await snapshot(dayOf(now())); } catch (e) { log(`一覧を取得できません: ${e.message}`); return null; } };
  if (failures >= MAX_FAILURES) return { next: false, reason: `${failures}回続けて失敗` };
  if (minuteOf(now()) >= CLOSE) return { next: false, reason: "監視時間外" };
  const first = await read();
  if (first && !first.pending) return { next: false, reason: "残りの会議なし" };
  const early = (OPEN - minuteOf(now())) * 60_000;
  if (early > 0) {
    log(`会議開始前: ${Math.round(Math.min(early, MAX_SLEEP_MS) / 60_000)}分待機`);
    await sleep(Math.min(early, MAX_SLEEP_MS));
    return { next: true, reason: "開始前の待機終了" };
  }
  const until = now() + MAX_WAIT_MS;
  while (now() < until) {
    await sleep(Math.min(POLL_MS, until - now()));
    const current = await read();
    // 失敗直後は変化があっても急がず、間隔を空ける。
    if (!failures && first && current && current.signature !== first.signature) return { next: true, reason: "一覧が変化" };
  }
  return { next: true, reason: "定期更新" };
}
