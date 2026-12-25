// GitHub Actions から実行: public/streams.json と public/vod-archive.json を生成する
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getStreams, getShugiinVod, backfillSangiinMonth } from "../lib/scrape.mjs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { HOUSES, SEED_CHANNELS, knownChannels, channelsOf, day } = require("../public/sangiin-discovery.js");
const { mergeArchive, backfilled } = require("../public/vod-archive.js");

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "public", "streams.json");
const archiveOut = path.join(root, "public", "vod-archive.json");
const archiveRepo = path.join(root, "data", "vod-archive.json");

async function previousJson(url) {
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000), cache: "no-store" });
    if (res.ok) return await res.json();
    if (res.status !== 404) console.warn(`Previous ${url}: HTTP ${res.status}`);
  } catch (e) { console.warn(`Previous ${url} unavailable: ${e.message}`); }
  return null;
}

const data = await getStreams();
// 過去に公式一覧で確認したチャンネルを次回デプロイにも引き継ぐ。
// 失敗しても当日のスクレイプは公開し、公開JSON以外への探索は行わない。
const previousStreams = await previousJson(process.env.PREVIOUS_STREAMS_URL);
data.sangiinChannels = knownChannels(data, previousStreams ? knownChannels(previousStreams) : [], SEED_CHANNELS);
data.shugiinChannels = channelsOf("shugiin", data, previousStreams ? channelsOf("shugiin", previousStreams) : [], HOUSES.shugiin.seeds);

// ---- 録画アーカイブ ----
// 前回公開分と、毎朝リポジトリにコミットするコピーの和集合に当日の録画を足す。
// 公開分が一度欠けてもリポジトリ側から戻せる。
const previousArchive = await previousJson(process.env.PREVIOUS_STREAMS_URL?.replace(/streams\.json$/, "vod-archive.json"));
let repoArchive = null;
try { repoArchive = JSON.parse(await readFile(archiveRepo, "utf8")); } catch {}
// 衆院の録画は会議ページから。失敗しても参院と中継一覧の公開は続ける。
let shugiinVod = [];
try {
  const { meetings, errors } = await getShugiinVod(mergeArchive(previousArchive, repoArchive));
  shugiinVod = meetings;
  data.errors.push(...errors);
} catch (e) { data.errors.push(`衆院録画: ${e}`); }
const archive = {
  updatedAt: data.updatedAt,
  meetings: mergeArchive(shugiinVod, data.vod, previousArchive, repoArchive),
  backfilled: backfilled(previousArchive, repoArchive),
  backfillTried: { ...(repoArchive?.backfillTried || {}), ...(previousArchive?.backfillTried || {}) },
};

data.vod.push(...archive.meetings.filter((m) => m.house === "shugiin" && m.date === day(Date.now())));
await writeFile(out, JSON.stringify(data, null, 1));
console.log(`${data.streams.length} streams, ${data.vod.length} vod -> ${out}`);
if (data.errors.length) console.error("errors:", data.errors);

// BACKFILL_MONTHS（例 "2026-12"）の月を、未完了なら sid の連番で1回だけ補完する。
// 取れなかった（遮断など）場合も、同じ日には再試行しない。
const today = day(Date.now());
const sids = [...archive.meetings, ...data.streams, ...data.vod]
  .filter((m) => m.house === "sangiin" || /^sid\d+$/.test(m.id ?? ""))
  .map((m) => Number(String(m.id).replace(/^sid/, ""))).filter((n) => Number.isSafeInteger(n) && n > 0 && n !== 65535);
// 起点は一覧で実在を確かめた sid。固定の BACKFILL_SEED は手動の強制実行でだけ使う
// （会議前の朝の実行で、実在しない起点のまま「試行済み」にしないため）。
const seed = sids.length ? Math.max(...sids) : process.env.BACKFILL_FORCE ? Number(process.env.BACKFILL_SEED || 0) : 0;
for (const month of (process.env.BACKFILL_MONTHS || "").split(/[,\s]+/).filter((m) => /^\d{4}-\d{2}$/.test(m))) {
  if (archive.backfilled.includes(month)) continue;
  if (archive.backfillTried[month] === today && !process.env.BACKFILL_FORCE) continue;
  if (!seed) { console.warn(`backfill ${month}: no seed sid yet`); continue; }
  archive.backfillTried[month] = today;
  const { meetings, stats } = await backfillSangiinMonth(month, seed, { log: console.log });
  archive.meetings = mergeArchive(archive.meetings, meetings);
  if (meetings.length > 0) archive.backfilled = [...new Set([...archive.backfilled, month])].sort();
  if (stats.sample) console.warn(`backfill ${month}: date not found, sample: ${stats.sample}`);
}
await writeFile(archiveOut, JSON.stringify(archive, null, 1));
console.log(`${archive.meetings.length} archived meetings (backfilled: ${archive.backfilled.join(",") || "none"}) -> ${archiveOut}`);
