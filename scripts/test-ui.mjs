// Offline regression tests. Add --browser for Chromium; numeric layout checks use DOM mode.
import assert from 'node:assert/strict';
import { createHarness } from './ui-harness.mjs';
import { delay } from './ui-fixture.mjs';
import { runCaptionTests } from './test-captions.mjs';
import { runProofreadingTests } from './test-proofreading.mjs';
import { runNanoTests } from './test-nano.mjs';
const browserMode = process.argv.includes('--browser');
const harness = await createHarness(browserMode), { state } = harness;
let page;
const check = async (expression, expected = true) => assert.deepEqual(await page.eval(expression), expected, expression);
async function until(condition) {
  for (let i = 0; i < 500; i++) { if (await page.eval(condition)) return; await delay(10); }
  assert.fail(`Timed out: ${condition}`);
}
async function refresh(changes, expression) {
  Object.assign(state, changes);
  state.now += 61000;
  await page.tick();
  await page.eval(expression);
}
try {
  page = await harness.open('transcript.html', '?id=sid9456');
  await until("document.querySelector('.cue') !== null");
  await check("document.querySelectorAll('.cue').length", 1);
  await check('select.value', 'sid9456');
  await check('entries.get("sid9456").name.includes("確認中")');
  await check('entries.has("sid65535")', false);
  await page.eval('window.originalSession=session; document.getElementById("summary").textContent="保存中の要約";');
  await refresh({ listed: true, listingFails: false }, 'refreshMeetings()');
  await check('select.value', 'sid9456');
  await check('entries.get("sid9456").name', '総務委員会');
  await check('session === window.originalSession');
  await check("document.getElementById('summary').textContent", '保存中の要約');
  // 配信停止を公式一覧より先に検知しても、録画が載るまでは「終了・録画準備中」で残す。
  await refresh({ active: false }, 'refreshMeetings()');
  await check('entries.get("sid9456").ended');
  await check('!entries.get("sid9456").retained');
  await check(`[...document.querySelectorAll('optgroup')].some(g => g.label === '終了・録画準備中' && g.querySelector('option[value="sid9456"]'))`);
  await check('session === window.originalSession');
  await refresh({ active: false, vod: true }, 'refreshMeetings()');
  await check('!entries.get("sid9456").ended');
  await check(`document.querySelectorAll('option[value="sid9456"]').length`, 1);
  await check('session === window.originalSession');
  await refresh({ vod: false, listed: false }, 'refreshMeetings()');
  await check('select.value', 'sid9456');
  await check('entries.get("sid9456").retained');
  await check("document.querySelectorAll('.cue').length", 1);
  await page.eval('select.value=""; select.dispatchEvent(new Event("change"));');
  await check('session', null);
  await check('window.originalSession.alive', false);
  await check("document.getElementById('summary').textContent", '');
  await check("['dlTxt','dlVtt','aiBtn'].every(id => document.getElementById(id).disabled)");
  console.log('PASS listing: discovery/deep link, sentinel rejection, label update, session/summary retention, VOD dedupe, deselect cleanup');
  await page.close();

  // 過去の録画: ?id= だけの直リンクは開会日へ移動し、日付を変えても読んでいる字幕は残す。
  Object.assign(state, { listed: false, listingFails: false, vod: false, active: false, archive: { meetings: [
    { house: 'sangiin', id: 'sid9400', date: '2026-11-05', name: '厚生労働委員会', hash: 'pastvod001', time: '10:00' },
    { house: 'sangiin', id: 'sid9401', date: '2026-11-05', name: '本会議', hash: 'pastvod002' },
  ] } });
  page = await harness.open('transcript.html', '?id=sid9400');
  await until("document.querySelector('.cue') !== null");
  await check('select.value', 'sid9400');
  await check('document.getElementById("date").value', '2026-11-05');
  await check('document.getElementById("date").min', '2026-11-05');
  await check('JSON.stringify([...entries.keys()])', '["sid9400","sid9401"]');
  await check(`document.querySelector('optgroup').label`, '11月5日の録画');
  await page.eval('window.pastSession=session; const d=document.getElementById("date"); d.value="2026-11-10"; d.dispatchEvent(new Event("change"));');
  await check('session === window.pastSession');
  await check('entries.get("sid9400").retained');
  await check(`JSON.stringify([...document.querySelectorAll('optgroup')].map(g => g.label))`, '["選択中（別の日）"]');
  await check('new URL(location.href).searchParams.get("date")', null);
  await page.close();
  page = await harness.open('transcript.html', '?date=2026-11-04');
  await until("document.getElementById('message')?.textContent.includes('見つかりません')");
  await check("document.getElementById('message').textContent.includes('2026/11/05 以降')");
  await check('select.options[0].textContent', '11月4日の録画はありません');
  console.log('PASS archive: past deep link opens its date, date switch keeps the session, empty day message');
  await page.close();
  Object.assign(state, { archive: null, active: true, listingFails: true });

  // 衆院: 同じ配信で続く2つの会議。グリッドは部屋単位、文字起こしは会議単位で切り替わる。
  {
    const saved = { now: state.now, fetch: null };
    const ch = 'db2s0a1gjrms7117v7m0', uid = 'dcl4bjepjtms7109kn6g', origin = 'https://msp-aa639d3414-live.mediasp.ipcasting.jp';
    const program = `${origin}/live/${ch}.h/${uid}`;
    const row = (id, name, time, rowState) => ({ house: 'shugiin', id, name, time, state: rowState, channelHash: ch, programUid: uid, m3u8: `${program}/index.m3u8`, channelInfo: `${program}/channel-info.json` });
    state.now = Date.parse('2026-12-23T00:05:00Z');
    const iso = () => new Date(state.now).toISOString();
    const vtt = cues => cues.map(([m, s, text]) => `00:${m}:${s}.000 --> 00:${m}:${s + 3}.000\n${text}\n`).join('\n');
    state.shugiin = url => {
      if (!url.pathname.includes(ch)) return new Response('', { status: 502 });
      if (url.pathname.endsWith('channel-info.json')) return Response.json({ config: { published: 'public' }, schedules: [], status: { output: 'active', program_id: 56661, program_uid: uid,
        program_start: '2026-12-23T08:31:13+09:00', date: iso(), latest_pts: iso(), subtitle: 'active' } });
      if (url.pathname.endsWith('/index.m3u8')) return new Response('#EXTM3U\n#EXT-X-MEDIA:TYPE=SUBTITLES,URI="index-19.webvtt.m3u8"\n');
      if (url.pathname.endsWith('webvtt.m3u8')) return new Response('#EXTM3U\r\n#EXTINF:1700.0,\r\n/segments/' + ch + '/a.vtt\r\n#EXTINF:300.0,\r\n/segments/' + ch + '/b.vtt\r\n#EXTINF:3400.0,\r\n/segments/' + ch + '/c.vtt\r\n');
      if (url.pathname.endsWith('a.vtt')) return new Response(`WEBVTT\n\n${vtt([[10, 10, '待機中の会話です']])}`);
      if (url.pathname.endsWith('b.vtt')) return new Response(`WEBVTT\n\n${vtt([[29, 21, '開会前の会話です'], [29, 51, 'おはようございます。これより会議を開きます。'], [33, 10, '本日はこれにて散会いたします。']])}`);
      return new Response(`WEBVTT\n\n${vtt([[40, 10, '散会後の会話です']])}\n01:29:40.000 --> 01:29:43.000\nこれより会議を開きます。法務の件です。\n`);
    };
    state.listing = { updatedAt: iso(), sessionDate: '2026-12-23', sangiinSessionDate: '2026-12-23', streams: [], vod: [], shugiinMeetings: [row('deli56661', '決算行政監視委員会', '9:00', 'live')] };
    page = await harness.open('transcript.html', '?id=deli56661');
    await until("document.querySelector('.cue') !== null");
    await until('!session.loader.stats().pending');
    const lines = "JSON.stringify([...document.querySelectorAll('.cue .txt')].map(n => n.textContent))";
    await check(lines, '["これより会議を開きます。","本日はこれにて散会いたします。"]');
    await check("document.querySelector('.cue .t').textContent", '09:01:04');
    await check(`document.querySelector('option[value="deli56661"]').textContent`, '🔴 衆 決算行政監視委員会 9:00');
    await page.eval('window.shuSession=session');
    state.listing = { ...state.listing, shugiinMeetings: [row('deli56661', '決算行政監視委員会', '9:00', 'ended'), row('deli56660', '法務委員会', '10:00', 'live')] };
    state.now = Date.parse('2026-12-23T01:03:00Z'); state.listing.updatedAt = iso(); await page.tick();
    await page.eval('refreshMeetings()');
    await check('session === window.shuSession && !session.entry.live');
    await check(lines, '["これより会議を開きます。","本日はこれにて散会いたします。"]');
    await page.eval('select.value="deli56660"; select.dispatchEvent(new Event("change"));');
    await until("document.querySelector('.cue .txt')?.textContent.includes('法務')");
    await check(lines, '["これより会議を開きます。法務の件です。"]');
    await page.close();
    // 録画: 会議の開会からの経過時刻で表示する。
    state.listing = { ...state.listing, shugiinMeetings: [] };
    state.archive = { meetings: [{ house: 'shugiin', id: 'deli56639', date: '2026-12-22', name: '本会議', hash: 'shuvod001', time: '19:12', start: 0, speech: 1, end: 10 }] };
    page = await harness.open('transcript.html', '?id=deli56639');
    await until("document.querySelector('.cue') !== null");
    await check("document.querySelector('.cue .t').textContent", '0:00:00');
    await check('document.getElementById("date").value', '2026-12-22');
    await page.close();

    state.archive = null; state.now = Date.parse('2026-12-23T00:05:00Z');
    state.listing = { ...state.listing, updatedAt: iso(), shugiinMeetings: [row('deli56661', '決算行政監視委員会', '9:00', 'live')] };
    page = await harness.open('index.html');
    await until(`!!tiles.get("shu-${ch}")`);
    await check(`tiles.get("shu-${ch}").stream.name`, '決算行政監視委員会');
    await page.eval(`window.shuTile=tiles.get("shu-${ch}")`);
    state.now = Date.parse('2026-12-23T01:03:00Z'); await page.tick();
    state.listing = { ...state.listing, updatedAt: iso(), shugiinMeetings: [row('deli56661', '決算行政監視委員会', '9:00', 'ended'), row('deli56660', '法務委員会', '10:00', 'live')] };
    await page.eval('refresh()');
    await check(`tiles.get("shu-${ch}") === window.shuTile`);
    await check("[...document.querySelectorAll('.nfull')].some(n => n.textContent.includes('法務委員会'))");
    console.log('PASS shugiin: shared-program split, pre-opening/after-closing removal, listing switch, VOD, grid tile retention');
    await page.close();
    Object.assign(state, { now: saved.now, shugiin: null, listing: null, archive: null });
  }

  Object.assign(state, { active: true, listingFails: true });
  page = await harness.open('index.html');
  await until("document.querySelector('.tile') !== null");
  await check("document.querySelectorAll('.tile').length", 1);
  if (!browserMode) await check('!!tiles.get("sid9456").stopCaptions');
  // LinkeDOM has no media playback; Chromium exercises the actual focus click handler.
  await page.eval(browserMode ? 'clickTile("sid9456")' : 'focusedId="sid9456"');
  await page.eval('window.originalTile=tiles.get("sid9456");');
  await refresh({ listed: true, listingFails: false }, 'refresh()');
  await check("document.querySelector('.nfull').textContent.includes('総務委員会')");
  await check('focusedId', 'sid9456');
  await check('tiles.get("sid9456") === window.originalTile');
  await refresh({ uid: 'browserfixtureprogram002' }, 'refresh()');
  await check('tiles.get("sid9456").hls.sources.length', 2);
  await check('focusedId', 'sid9456');
  await refresh({ active: false }, 'refresh()');
  await check("document.querySelectorAll('.tile').length", 0);
  console.log('PASS grid: listing failure, labels, focus/tile retention, HLS source update, idle removal');
  await page.close();
  page = null;

  if (!browserMode) {
    Object.assign(state, { active: true, listingFails: true });
    page = await harness.open('transcript.html', '?id=sid9456');
    await until("document.querySelector('.cue') !== null");
    await page.eval(`clearTimeout(session.renderTimer); session.renderTimer=null;
      session.cues=[{t:100,end:102,text:"latest match"}];
      document.getElementById("follow").checked=false;
      reconcileCues(session);
      window.keptRow=session.cues[0].row; window.keptRow.dataset.annotation="keep";
      window.scrollY=20;
      document.getElementById("summary").textContent="preserved summary";
      session.cues=shusantvTranscript.mergeCues(session.cues,[{t:10,end:12,text:"old match"}]);
      reconcileCues(session);`);
    await check('window.scrollY', 54);
    await check('session.cues[1].row === window.keptRow');
    await check('session.cues[1].row.dataset.annotation', 'keep');
    await check("document.getElementById('summary').textContent", 'preserved summary');
    await page.eval(`document.getElementById("filter").value="match";
      for(const row of transcriptEl.querySelectorAll(".cue")) applyFilterToRow(row,"match");
      session.cues=shusantvTranscript.mergeCues(session.cues,[{t:50,end:52,text:"middle match"},{t:1,end:2,text:"hidden"}]);
      reconcileCues(session);`);
    await check("document.querySelectorAll('.cue mark').length", 3);
    await check("document.querySelectorAll('.cue.hidden').length", 1);
    assert.deepEqual(Array.from(await page.eval("[...document.querySelectorAll('.cue .txt')].map(n=>n.textContent)")), ['hidden','old match','middle match','latest match']);
    await page.eval('document.getElementById("follow").checked=true; reconcileCues(session);');
    await check('window.scrollY === document.body.scrollHeight');
    await page.eval(`document.getElementById("transcript").hidden=true; window.scrollY=9;
      session.cues=shusantvTranscript.mergeCues(session.cues,[{t:150,end:152,text:"new"}]); reconcileCues(session);`);
    await check('window.scrollY', 9);
    await page.eval(`localStorage.setItem(CFG_KEY,JSON.stringify({key:"fixture",model:"fixture"}));
      window.summaryCalls=0; window.summaryPending=[];
      callChunk=async () => { window.summaryCalls++; await new Promise(r=>window.summaryPending.push(r)); return {qa:[],turns:[],cost:0}; };
      session.cues=[{t:1,end:2,text:"first snapshot"}];
      window.summaryFirst=summarize(); summarize(); void 0;`);
    await until('window.summaryCalls > 0');
    await check('window.summaryCalls', 1);
    await page.eval('refreshActions()');
    await check("document.getElementById('aiBtn').disabled");
    await page.eval('window.summaryPending.shift()();');
    await page.eval('window.summaryFirst');
    await page.eval('session.cues=[{t:9,end:10,text:"different same-size snapshot"}]; window.summarySecond=summarize(); void 0;');
    await until('window.summaryCalls === 2');
    await page.eval('window.summaryPending.shift()();');
    await page.eval('window.summarySecond');
    await check('session.summarizing', false);
    console.log('PASS transcript: chronological prepend, retained rows/annotations, scroll anchor/follow/filter, hidden summary, snapshot cache, duplicate guard');
  }
  assert.deepEqual(harness.errors, []);
} finally { await page?.close(); await harness.close(); }

if (!browserMode) { await runCaptionTests(); await runProofreadingTests(); await runNanoTests(); }
