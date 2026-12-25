// 衆参の開催中会議一覧スクレイピングと m3u8 解決。
// ローカルサーバ (server.js) と GitHub Actions (scripts/scrape.mjs) の双方から使う。
import { createRequire } from "node:module";
const { day, knownChannels, channelsOf, HOUSES } = createRequire(import.meta.url)("../public/sangiin-discovery.js");
const UA = "Mozilla/5.0 (shusantv viewer)";

export async function fetchText(url, encoding = "utf-8") {
  const res = await fetch(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const buf = await res.arrayBuffer();
  return new TextDecoder(encoding).decode(buf);
}

// ページ先頭の JS が示す「今日」(JST)。一覧の部屋→委員会は当日分だけ有効。
export function shugiinSessionDate(html) {
  const y = html.match(/var jsty='(\d{4})'/);
  const mo = html.match(/var jstm='(\d{2})'/);
  const d = html.match(/var jstd='(\d{2})'/);
  if (!y || !mo || !d) return null;
  return `${y[1]}-${mo[1]}-${d[1]}`;
}

const SHUGIIN = "https://www.shugiintv.go.jp";

// 衆議院トップの「本日の中継」(#todayList) を読む。2026-12-20のリニューアル後の形。
// 行の状態は 中継予定(sch)・中継中(live)・録画を見る(adj)。流会など(cancel)は載せない。
// 配信は部屋単位で、同じ部屋で続く会議は channel_hash も live_hash も同じになる
// （2026-12-23: 9:00 決算行政監視と10:00 法務）。会議の区別は deli_id で行う。
export function parseShugiinToday(html) {
  const section = html.match(/id="todayList"([\s\S]*?)(?:id="tomorrow"|$)/)?.[1] ?? "";
  const meetings = [];
  for (const row of section.split(/<div class="mtg(?=[ "])/).slice(1)) {
    const pill = row.match(/class="pill (\w+)"/)?.[1];
    const state = { live: "live", adj: "ended", sch: "scheduled" }[pill];
    const name = row.match(/<a class="name[^>]*>([^<]*)<\/a>/)?.[1].replace(/[\s\u3000]+/g, " ").trim();
    if (!state || !name) continue;
    const time = row.match(/class="tm">\s*(\d{1,2}:\d{2})/)?.[1] ?? "";
    const deli = row.match(/[?&;](?:live_)?deli_id=(\d+)/)?.[1];
    const program = row.match(/channel_hash=([a-z0-9]{12,64})&(?:amp;)?live_hash=([a-z0-9]{12,64})/);
    const base = program && `${HOUSES.shugiin.origin}/live/${program[1]}.h/${program[2]}`;
    meetings.push({ house: "shugiin", id: deli ? `deli${deli}` : null, name, time, state,
      ...(program && { channelHash: program[1], programUid: program[2], m3u8: `${base}/index.m3u8`, channelInfo: `${base}/channel-info.json` }) });
  }
  return meetings;
}

export async function getShugiinLive() {
  const html = await fetchText(`${SHUGIIN}/index.php`);
  const meetings = parseShugiinToday(html);
  return { sessionDate: shugiinSessionDate(html), meetings,
    streams: meetings.filter((m) => m.state === "live" && m.id && m.m3u8).map(({ state, ...m }) => m) };
}

// 衆議院の会議ページ(VOD)から、録画の hash とその会議の範囲を読む。
// 1本の録画を同じ部屋の複数の会議で共有する。opens は開会の約2分前、最初の発言者の時刻がほぼ開会宣言。
export function parseShugiinVod(html, id) {
  const hash = html.match(/public\.mediasp\.jp\/v1\/player\?hash=([a-zA-Z0-9]+)/)?.[1];
  const date = jpDate(html.match(/class="v-meta-date">([^<]*)/)?.[1] ?? "");
  const name = html.match(/class="v-meta-ttl">([^<]*)/)?.[1].trim();
  if (!hash || !date || !name) return null;
  let range = {};
  try { range = JSON.parse(html.match(/id="msp-vod-data">([^<]*)</)?.[1] ?? "{}"); } catch {}
  const num = (v) => (v === undefined || v === null || v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v));
  const first = html.match(/class="sp-time[^>]*[?&;]time=([\d.]+)[^>]*>\s*(\d{1,2})時\s*(\d{1,2})分/);
  const start = num(range.opens?.[id]) ?? num(range.start_sec), end = num(range.ends?.[id]);
  const skips = (Array.isArray(range.skips?.[id]) ? range.skips[id] : []).map((r) => [num(r?.s), num(r?.e)]).filter((r) => r[0] < r[1]);
  return { house: "shugiin", id: `deli${id}`, date, name, hash,
    ...(first && { time: `${Number(first[2])}:${first[3].padStart(2, "0")}`, speech: Number(first[1]) }),
    ...(start !== undefined && { start }), ...(end !== undefined && { end }), ...(skips.length && { skips }) };
}

// 字幕のある衆議院の録画を集める。known は貯めてある録画で、確認済みの会議・日は取り直さない。
// 当日に取った範囲は散会後の編集で変わり得るため、翌日以降に一度だけ取り直す(checked = 最後に確認した日)。
export const SHUGIIN_CAPTIONS_FROM = "2026-12-20";
export async function getShugiinVod(known = [], { today = day(Date.now()), fetchPage = fetchText, maxDetails = 60 } = {}) {
  const mine = known.filter((m) => m.house === "shugiin");
  const months = mine.length && Number(today.slice(8)) > 3 ? [""] : ["", "?C_Month=-1"];
  const calendars = await Promise.all(months.map((q) => fetchPage(`${SHUGIIN}/calendar.php${q}`)));
  const settled = (m) => m.checked > m.date;
  const dates = [...new Set([today, ...calendars.flatMap((html) => [...html.matchAll(/[?&;]date=(\d{4}-\d{2}-\d{2})/g)].map((m) => m[1]))])]
    .filter((d) => d >= SHUGIIN_CAPTIONS_FROM && d <= today)
    .filter((d) => { const have = mine.filter((m) => m.date === d); return d === today || !have.length || !have.every(settled); });
  const ids = new Set();
  for (const date of dates) {
    const html = await fetchPage(`${SHUGIIN}/index.php?ex=VL&date=${date}&per_page=100`);
    for (const m of html.matchAll(/class="ri-title"[^>]*[?&;]deli_id=(\d+)/g)) {
      const have = mine.find((x) => x.id === `deli${m[1]}`);
      if (have && (settled(have) || (date === today && have.end !== undefined && have.speech !== undefined))) continue;
      ids.add(m[1]);
    }
  }
  const queue = [...ids].slice(0, maxDetails), found = [], errors = [];
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
    while (queue.length) {
      const id = queue.shift();
      try {
        const meeting = parseShugiinVod(await fetchPage(`${SHUGIIN}/index.php?ex=VL&deli_id=${id}`), id);
        if (meeting) found.push({ ...meeting, checked: today });
      } catch (e) { errors.push(String(e)); }
    }
  }));
  return { meetings: found, errors };
}

function sangiinListing() {
  return fetchText(`https://www.webtv.sangiin.go.jp/webtv/result_selecter.php?mode=today_reload&absdate=${day(Date.now())}`);
}

async function resolveSangiin(entries, parseDetail) {
  const results = await Promise.all(entries.map(async ({ sid, ...entry }) => {
    try {
      const html = await fetchText(`https://www.webtv.sangiin.go.jp/webtv/detail.php?sid=${sid}`);
      const detail = parseDetail(html);
      return detail && { house: "sangiin", id: `sid${sid}`, ...entry, ...detail };
    } catch { return null; }
  }));
  return results.filter(Boolean);
}

// 参議院: 当日一覧 (live_list) から sid を取得し、detail ページで m3u8 を解決
export async function getSangiinLive(listing = sangiinListing()) {
  const html = await listing;
  const liveSection = html.split('id="vod_list"')[0];
  const entries = [];
  const rowRe =
    /detail\.php\?sid=(\d+)[^>]*class='detail'>([^<]+)<\/a><\/td>\s*<td class="meeting_time">([\d:]+)/g;
  const seen = new Set();
  for (const m of liveSection.matchAll(rowRe)) {
    const [, sid, rawName, time] = m;
    if (seen.has(sid)) continue;
    seen.add(sid);
    entries.push({
      sid,
      time,
      pending: rawName.includes("お待ちください"),
      name: rawName.replace(/（※[^）]*）/g, "").trim(),
    });
  }
  return resolveSangiin(entries, (detail) => {
    const pm = detail.match(/channel_hash=([a-z0-9]+)&live_hash=([a-z0-9]+)/);
    if (!pm) return null;
    const base = `https://sangiin-live.live.ipcasting.jp/live/${pm[1]}.h/${pm[2]}`;
    return { m3u8: `${base}/index.m3u8`, channelInfo: `${base}/channel-info.json`, channelHash: pm[1] };
  });
}

// 参議院: 当日一覧の vod_list (録画済み) から sid を取得し、detail ページで mediasp の VOD hash を解決。
// 字幕(WebVTT)入りの VOD m3u8 はこの hash からブラウザ側で辿れる(mediasp/ipcasting は CORS 開放済み)
export async function getSangiinVod(listing = sangiinListing()) {
  const html = await listing;
  const vodSection = html.split('id="vod_list"')[1];
  if (!vodSection) return [];
  const entries = [];
  const seen = new Set();
  // 各行は日付リンクと会議名リンクの2つが同じ sid を指す。日付の方は読み飛ばす
  const rowRe = /detail\.php\?sid=(\d+)[^>]*class=['"]detail['"]>([^<]+)<\/a>/g;
  const dates = new Map();
  for (const m of vodSection.matchAll(rowRe)) {
    const [, sid, rawName] = m;
    const name = rawName.trim();
    const date = jpDate(name);
    if (/^\d{4}年/.test(name)) { if (date) dates.set(sid, date); continue; }
    if (seen.has(sid)) continue;
    seen.add(sid);
    entries.push({ sid, name });
  }
  // 録画一覧の日付リンクから開会日を取る。取れなければ録画欄の最初の日付、最後に当日。
  // 中継欄の見出しは夕方に翌日分へ切り替わるので使わない。
  const fallback = jpDate(vodSection) ?? day(Date.now());
  for (const entry of entries) entry.date = dates.get(entry.sid) ?? fallback;
  return resolveSangiin(entries, (detail) => {
    const hash = mediaspHash(detail);
    return hash && { hash };
  });
}

const mediaspHash = (html) => html.match(/public\.mediasp\.jp\/v1\/player\?hash=([a-zA-Z0-9]+)/)?.[1] ?? null;

// 「2026年12月1日」形式の最初の日付を YYYY-MM-DD にする。
export function jpDate(text) {
  const m = String(text).match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : null;
}

const htmlText = (html) => String(html)
  .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
  .replace(/<br\s*\/?>|<\/(?:p|div|dd|dt|li|tr|td|th|h\d|span)>/gi, "\n")
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
  .split("\n").map((l) => l.replace(/[\s\u3000]+/g, " ").trim()).filter(Boolean);

// 参院 detail ページから録画の hash・開会日・会議名を読む（過去分の補完用）。
// 録画がまだ無い（中継中・未公開）ページは null。
export function parseDetailMeta(html) {
  const hash = mediaspHash(html);
  if (!hash) return null;
  const lines = htmlText(html);
  const text = lines.join("\n");
  const labelled = (label) => {
    const i = lines.findIndex((l) => l.replace(/\s/g, "").startsWith(label));
    if (i < 0) return null;
    const rest = lines[i].replace(/\s/g, "").slice(label.length).replace(/^[:：]/, "");
    return rest || lines[i + 1] || null;
  };
  const date = jpDate(labelled("開会日") ?? "") ?? jpDate(text);
  let name = labelled("会議名");
  if (name) name = name.replace(/[（(]\s*\d{1,2}時\d{1,2}分\s*[）)]/g, "").replace(/（※[^）]*）/g, "").trim();
  const time = (labelled("開会時刻") ?? labelled("開始時刻") ?? "").match(/(\d{1,2})[:：時](\d{2})/);
  return { hash, date, name: name || null, time: time ? `${Number(time[1])}:${time[2]}` : null };
}

// 指定月（YYYY-MM）の参院録画を sid の連番で補完する。Actions から月1回だけ走らせる想定。
// 起点 sid から下へは「月初より前の開会日」が続いたら、上へは該当ページなしが続いたら止める。
// 参院サイトの共有リンク（index.php?sid=…）は detail.php?sid=…&direct=1 を POST で開く。
// GET で録画が見えないときだけ同じ形で取り直す。
async function fetchDetailPage(sid) {
  const base = `https://www.webtv.sangiin.go.jp/webtv/detail.php?sid=${sid}`;
  const html = await fetchText(base);
  if (mediaspHash(html)) return html;
  const res = await fetch(`${base}&direct=1`, { method: "POST", headers: { "User-Agent": UA, "Referer": "https://www.webtv.sangiin.go.jp/webtv/index.php" } });
  if (!res.ok) return html;
  const posted = await res.text();
  return mediaspHash(posted) ? posted : html;
}

export async function backfillSangiinMonth(month, seedSid, {
  fetchDetail = fetchDetailPage,
  delayMs = 250, maxRequests = 400, stopAfter = 15, log = () => {},
} = {}) {
  const found = [];
  const stats = { requests: 0, pages: 0, unparsed: 0, errors: 0, sample: null, missSample: null };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function visit(sid) {
    stats.requests++;
    if (stats.requests > 1 && delayMs) await sleep(delayMs);
    let html;
    try { html = await fetchDetail(sid); } catch { stats.errors++; return "miss"; }
    const meta = parseDetailMeta(html);
    if (!meta) { stats.missSample ??= `sid${sid}: ${htmlText(html).join(" / ").slice(0, 200)}`; return "miss"; }
    stats.pages++;
    if (!meta.date) {
      stats.unparsed++;
      stats.sample ??= htmlText(html).join(" / ").slice(0, 400);
      return "miss";
    }
    const ym = meta.date.slice(0, 7);
    if (ym === month) found.push({ id: `sid${sid}`, date: meta.date, name: meta.name, hash: meta.hash, time: meta.time });
    return ym < month ? "before" : ym > month ? "after" : "hit";
  }
  // 下方向: 起点より前の会議。前月の開会日が stopAfter 件続いたら終わり。
  for (let sid = seedSid, run = 0; sid > 0 && run < stopAfter && stats.requests < maxRequests; sid--) {
    const r = await visit(sid);
    run = r === "hit" || r === "after" ? 0 : run + 1;
  }
  // 上方向: 起点より後の会議。該当なし（未来の sid・翌月）が stopAfter 件続いたら終わり。
  for (let sid = seedSid + 1, run = 0; run < stopAfter && stats.requests < maxRequests; sid++) {
    const r = await visit(sid);
    run = r === "hit" || r === "before" ? 0 : run + 1;
  }
  log(`backfill ${month} from sid${seedSid}: ${found.length} meetings, ${JSON.stringify(stats)}`);
  return { meetings: found, stats };
}

export async function getStreams() {
  const listing = sangiinListing();
  const [shu, san, vod] = await Promise.allSettled([
    getShugiinLive(),
    getSangiinLive(listing),
    getSangiinVod(listing),
  ]);
  const shuVal = shu.status === "fulfilled" ? shu.value : null;
  return {
    updatedAt: new Date().toISOString(),
    sessionDate: shuVal?.sessionDate ?? null,
    sangiinSessionDate: day(Date.now()),
    shugiinMeetings: shuVal?.meetings ?? [],
    shugiinChannels: shuVal ? channelsOf("shugiin", { streams: shuVal.meetings }) : [],
    sangiinChannels: san.status === "fulfilled" ? knownChannels({ streams: san.value }) : [],
    streams: [
      ...(shuVal ? shuVal.streams : []),
      ...(san.status === "fulfilled" ? san.value : []),
    ],
    vod: vod.status === "fulfilled" ? vod.value : [],
    errors: [shu, san, vod].filter((r) => r.status === "rejected").map((r) => String(r.reason)),
  };
}
