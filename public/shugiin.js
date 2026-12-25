// 衆議院（2026-12-20〜の新サイト・mediasp配信）の中継と字幕の切り分け。
// 配信も録画も部屋単位で、開会の約30分前から始まり、同じ部屋の次の会議まで1本で続く。
// どの会議かは公式一覧、会議の範囲は公式の開始・終了位置と字幕中の開会宣言で決める。
(function (root, factory) {
  const node = typeof module === "object" && module.exports;
  const api = factory(node ? require("./sangiin-discovery.js") : root.shusantvSangiin);
  if (node) module.exports = api;
  else root.shusantvShugiin = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (shared) {
  // 同じ部屋で1時間以内に次の会議へ替わる。これより古い一覧の会議名は「何時時点」と付ける。
  const FRESH_LISTING_MS = 20 * 60 * 1000;
  const NAME_MAX_AGE_MS = 2 * 60 * 60 * 1000;
  const clock = (ms) => new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hour: "numeric", minute: "2-digit" }).format(new Date(ms));

  function today(data, now) {
    if (!shared.sameDayListing(data, now) || data.sessionDate !== shared.day(now) || !Array.isArray(data.shugiinMeetings))
      return { meetings: [], age: Infinity };
    return { meetings: data.shugiinMeetings, age: now - Date.parse(data.updatedAt) };
  }
  // 配信中の部屋で今どの会議が行われているか。null は「散会済み・次の予定なし」。
  function meetingOf(program, { meetings, age }) {
    const rows = meetings.filter((m) => m.programUid === program.programUid);
    const live = rows.filter((m) => m.state === "live").pop();
    if (live && age < NAME_MAX_AGE_MS) return live;
    // 散会後もしばらく配信は続く。一覧が新しいか、もう予定が無ければ終わったものとして扱う。
    if (rows.length && !live && (age < FRESH_LISTING_MS || !meetings.some((m) => m.state === "scheduled"))) return null;
    return undefined;
  }

  // 動画グリッド用。タイルは部屋（チャンネル）単位で、会議名が後から確定しても作り直さない。
  function gridStreams(data, discovery, now = Date.now()) {
    const listing = today(data, now), result = [], stale = listing.age >= FRESH_LISTING_MS;
    const named = (stream, m) => ({ ...stream, time: m.time || stream.time, nameConfirmed: !stale,
      name: stale ? `${m.name}（${clock(Date.parse(data.updatedAt))}時点）` : m.name });
    for (const program of discovery.streams) {
      const m = meetingOf(program, listing);
      if (m === null) continue;
      result.push(m ? named(program, m) : { ...program, name: `衆院・会議名確認中（${program.time}〜配信）` });
    }
    // 配信状態を確認できなかった部屋は、一覧の中継中をそのまま使う。
    if (listing.age < NAME_MAX_AGE_MS) for (const m of listing.meetings) {
      if (m.state !== "live" || !m.m3u8 || discovery.checkedChannels.has(m.channelHash)) continue;
      const { state, ...stream } = m;
      result.push(named({ ...stream, id: `shu-${m.channelHash}` }, m));
    }
    return result;
  }

  // 文字起こし用。会議（deli）単位。録画がまだ無い散会後の会議も、中継のプレイリストから読む。
  function transcriptEntries(data, discovery, now = Date.now()) {
    const listing = today(data, now), entries = new Map(), date = shared.day(now);
    const active = new Set(discovery.streams.map((s) => s.programUid));
    const at = (time) => (/^\d{1,2}:\d{2}$/.test(time || "") ? Date.parse(`${date}T${time.padStart(5, "0")}:00+09:00`) : null);
    const rows = listing.meetings.filter((m) => m.id && m.m3u8);
    for (const { state, ...m } of rows) {
      const live = state === "live" && (active.has(m.programUid) || !discovery.checkedChannels.has(m.channelHash));
      const from = at(m.time);
      const later = rows.filter((x) => x.programUid === m.programUid && x.id !== m.id).map((x) => at(x.time)).filter((t) => t > from);
      entries.set(m.id, { ...m, date, live, ...(!live && { ended: true }), from, next: later.length ? Math.min(...later) : null });
    }
    for (const program of discovery.streams) {
      if (meetingOf(program, listing) !== undefined || program.subtitleAvailable === false) continue;
      const id = `shu-${program.programUid}`;
      entries.set(id, { ...program, id, date, live: true, whole: true, name: `衆院・会議名確認中（${program.time}〜配信）` });
    }
    return entries;
  }

  // 会議の範囲（配信開始からの秒）。録画は公式の位置、中継は開会予定時刻から求める。
  const LEAD = 180;
  function windowOf(entry, startEpoch) {
    if (entry.hash) return {
      lower: entry.speech !== undefined ? Math.max(0, entry.speech - 6) : entry.start ?? 0,
      upper: entry.end ?? Infinity, skips: entry.skips || [], exact: entry.speech !== undefined,
    };
    const sec = (ms) => (ms && startEpoch ? (ms - startEpoch) / 1000 : null);
    const from = sec(entry.from), next = sec(entry.next);
    return { lower: from === null ? 0 : Math.max(0, from - LEAD), upper: Infinity, next, skips: [], whole: !!entry.whole };
  }
  // 範囲外の字幕セグメントは取得しない（本会議は開会前の待機だけで6時間を超えることがある）。
  function segmentsIn(playlist, win) {
    const MARGIN = 30, limit = win.next ? win.next + 1800 : win.upper;
    const picked = [];
    let t = 0, length = 0;
    for (const line of playlist.split(/\r?\n/).map((l) => l.trim())) {
      if (line.startsWith("#EXTINF:")) length = parseFloat(line.slice(8)) || 0;
      if (!line || line.startsWith("#")) continue;
      const end = t + length;
      if (end > win.lower - MARGIN && t < limit + MARGIN
        && !win.skips.some(([s, e]) => t > s + MARGIN && end < e - MARGIN)) picked.push(line);
      t = end;
    }
    return picked;
  }

  const OPENING = /会議を開きます|開会(?:いた)?します/;
  const RESUMED = /引き続き/; // 「休憩前に引き続き会議を開きます」は再開
  const CLOSING = /散会(?:を)?(?:いた)?します/;
  const SEARCH = 60, HOLD = 12;
  const opening = (cue) => OPENING.test(cue.text) && !RESUMED.test(cue.text);
  // 宣言と同じ字幕に開会前の会話が続けて入ることがあるので、宣言より前の文を落とす。
  function fromOpening(cues) {
    const [first, ...rest] = cues;
    const text = first.text.replace(/^[\s\S]*?(?=(?:これより|ただいまから|ただいまより)[、\s]*(?:\S{0,20}?)会議を開きます)/, "");
    if (text === first.text) return cues;
    if (first.opened?.text !== text) first.opened = { t: first.t, text };
    first.opened.end = first.end;
    return [first.opened, ...rest];
  }
  // 開会前・休憩中・散会後の会話を除く。settled は全セグメントを読み終えた終了済みの会議。
  function trim(cues, win, settled = false) {
    let out = cues.filter((c) => c.end > win.lower && c.t < win.upper && !win.skips.some(([s, e]) => c.t >= s && c.t < e));
    if (win.exact) {
      const k = out.slice(0, 8).findIndex(opening);
      return k < 0 ? out : fromOpening(out.slice(k));
    }
    const i = out.slice(0, SEARCH).findIndex(opening);
    // 宣言が見つからないまま発言が続くなら、欠落を避けて全部出す。数件のうちは開会前の会話とみて待つ。
    if (i < 0) out = out.length <= HOLD && !settled ? [] : out;
    else out = fromOpening(out.slice(i));
    if (win.whole) return out;
    if (win.next) {
      const j = out.findIndex((c, k) => k > 0 && c.t >= win.next - LEAD && opening(c));
      out = j > 0 ? out.slice(0, j) : out.filter((c) => c.t < win.next);
    }
    // 開会宣言を確認できたときだけ散会で閉じる（前の会議の散会で切らないため）。
    if (i >= 0) {
      const closing = out.find((c) => CLOSING.test(c.text));
      if (closing) out = out.filter((c) => c.t <= closing.end + 15);
    }
    return out;
  }
  return { gridStreams, transcriptEntries, windowOf, segmentsIn, trim };
});
