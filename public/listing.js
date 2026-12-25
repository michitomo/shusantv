// 衆議院の配信チャンネル（部屋）は委員会に固定ではない。
// 同じ部屋で同じ日に別の会議が続き、別の日には別の委員会が入る。
// チャンネルから委員会名を推測せず、当日の公式一覧だけを使う。
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.shusantvListing = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  // 同じ部屋で委員会が入れ替わる。最終取得からこれ以上古い衆院名は使わない。
  const SHU_NAME_MAX_AGE_MS = 2 * 60 * 60 * 1000;

  function jstDay(d) {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  }

  // streams.json の委員会名を今の中継に使ってよいか。
  // 別日、掲載日の不一致、または最終取得から2時間超は部屋の割り当てが変わり得る。
  function listingCurrent(data, now = new Date()) {
    if (!data?.updatedAt) return false;
    const updated = new Date(data.updatedAt);
    if (Number.isNaN(updated.getTime())) return false;
    const today = jstDay(now);
    if (jstDay(updated) !== today) return false;
    if (data.sessionDate && data.sessionDate !== today) return false;
    return now.getTime() - updated.getTime() < SHU_NAME_MAX_AGE_MS;
  }

  // 古い一覧の衆参は捨てる。別の日の会議名が、同じ部屋の今の会議に付くのを防ぐ。
  function streamsForGrid(data, now = new Date()) {
    const streams = Array.isArray(data?.streams) ? data.streams.slice() : [];
    if (listingCurrent(data, now)) return streams;
    return streams.filter((s) => s.house !== "shugiin" && s.house !== "sangiin");
  }

  return { SHU_NAME_MAX_AGE_MS, jstDay, listingCurrent, streamsForGrid };
});
