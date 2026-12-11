import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalContent, parseBaseline, formatBaseline, decideBothPresent, localChangedVsTombstone } from './cloud-sync-core.js';

const A = { image_file: 'HV-P01-001.webp', card_no: 'HV-P01-001', count: 3 };
const B = { image_file: 'HV-P01-002.webp', card_no: 'HV-P01-002', count: 2 };

test('同一副牌組只是卡片排列順序不同，內容視為相同', () => {
  const byNo    = { id: 'd1', name: '烏野', cards: [A, B], owned: {} };
  const byColor = { id: 'd1', name: '烏野', cards: [B, A], owned: {} };
  assert.equal(canonicalContent(byNo, null), canonicalContent(byColor, null));
});

test('張數不同就是不同內容', () => {
  const d1 = { id: 'd1', name: '烏野', cards: [A, B], owned: {} };
  const d2 = { id: 'd1', name: '烏野', cards: [A, { ...B, count: 3 }], owned: {} };
  assert.notEqual(canonicalContent(d1, null), canonicalContent(d2, null));
});

test('顏色標記不同就是不同內容', () => {
  const d = { id: 'd1', name: '烏野', cards: [A], owned: {} };
  assert.notEqual(canonicalContent(d, null), canonicalContent(d, { 'HV-P01-001.webp': { atk: 1 } }));
});

test('比對內容時不會改動傳入牌組的卡片順序', () => {
  const d = { id: 'd1', name: '烏野', cards: [B, A], owned: {} };
  canonicalContent(d, null);
  assert.deepEqual(d.cards, [B, A]);
});

// ── 兩邊都有這副牌組時要上傳還是下載 ──────────────────────────────────
const V2 = h => parseBaseline(formatBaseline(h));

test('回報的情境：電腦沒改過（沒有修改時間紀錄）、手機已上傳新版 → 下載，不可上傳舊資料', () => {
  // 舊版 baseline（排序敏感的雜湊）在新版一律視為無法比對
  const r = decideBothPresent({ localHash: 'pc-old', cloudHash: 'phone-new', baseline: parseBaseline('legacy-hash'), dirtyTs: undefined, cloudTs: 2000 });
  assert.equal(r.action, 'download');
});

test('兩邊都變了但本機沒有修改時間紀錄 → 信任雲端', () => {
  const r = decideBothPresent({ localHash: 'L', cloudHash: 'C', baseline: V2('B'), dirtyTs: undefined, cloudTs: 2000 });
  assert.equal(r.action, 'download');
});

test('兩邊內容相同 → 不動', () => {
  const r = decideBothPresent({ localHash: 'X', cloudHash: 'X', baseline: V2('B'), dirtyTs: 5, cloudTs: 9 });
  assert.equal(r.action, 'same');
});

test('只有本機改過 → 上傳', () => {
  const r = decideBothPresent({ localHash: 'L', cloudHash: 'B', baseline: V2('B'), dirtyTs: 1000, cloudTs: 500 });
  assert.equal(r.action, 'upload');
  assert.equal(r.lww, false);
});

test('只有雲端改過 → 下載', () => {
  const r = decideBothPresent({ localHash: 'B', cloudHash: 'C', baseline: V2('B'), dirtyTs: undefined, cloudTs: 500 });
  assert.equal(r.action, 'download');
});

test('兩邊都改過：本機修改時間較新 → 上傳', () => {
  const r = decideBothPresent({ localHash: 'L', cloudHash: 'C', baseline: V2('B'), dirtyTs: 3000, cloudTs: 2000 });
  assert.deepEqual(r, { action: 'upload', lww: true });
});

test('兩邊都改過：雲端修改時間較新 → 下載', () => {
  const r = decideBothPresent({ localHash: 'L', cloudHash: 'C', baseline: V2('B'), dirtyTs: 1000, cloudTs: 2000 });
  assert.deepEqual(r, { action: 'download', lww: true });
});

test('從沒同步過的裝置（沒有 baseline）且沒改過 → 信任雲端', () => {
  const r = decideBothPresent({ localHash: 'L', cloudHash: 'C', baseline: parseBaseline(undefined), dirtyTs: undefined, cloudTs: 0 });
  assert.equal(r.action, 'download');
});

test('舊版 baseline 但本機有修改時間紀錄 → 比時間', () => {
  const base = parseBaseline({ hash: 'legacy', snap: {} });
  assert.equal(decideBothPresent({ localHash: 'L', cloudHash: 'C', baseline: base, dirtyTs: 3000, cloudTs: 2000 }).action, 'upload');
  assert.equal(decideBothPresent({ localHash: 'L', cloudHash: 'C', baseline: base, dirtyTs: 1000, cloudTs: 2000 }).action, 'download');
});

test('baseline 格式：新版帶版本前綴，舊版字串與物件都歸為 legacy', () => {
  assert.deepEqual(parseBaseline(formatBaseline('abc')), { kind: 'v2', hash: 'abc' });
  assert.equal(parseBaseline('abc').kind, 'legacy');
  assert.equal(parseBaseline({ hash: 'abc' }).kind, 'legacy');
  assert.equal(parseBaseline(undefined).kind, 'none');
  assert.equal(parseBaseline(null).kind, 'none');
});

// ── 雲端已刪除、本機還有：本機有沒有改過 ─────────────────────────────
test('雲端已刪除：舊版 baseline 且沒有修改紀錄 → 視為沒改過（套用刪除，不復活）', () => {
  assert.equal(localChangedVsTombstone({ localHash: 'L', baseline: parseBaseline('legacy'), dirtyTs: undefined }), false);
});
test('雲端已刪除：本機有修改紀錄 → 視為改過（保留本機）', () => {
  assert.equal(localChangedVsTombstone({ localHash: 'L', baseline: parseBaseline('legacy'), dirtyTs: 10 }), true);
  assert.equal(localChangedVsTombstone({ localHash: 'L', baseline: V2('B'), dirtyTs: undefined }), true);
});
test('雲端已刪除：有修改紀錄但內容其實等於 baseline → 沒改過（不復活）', () => {
  assert.equal(localChangedVsTombstone({ localHash: 'B', baseline: V2('B'), dirtyTs: 10 }), false);
});
test('雲端已刪除：本機內容等於 baseline → 沒改過', () => {
  assert.equal(localChangedVsTombstone({ localHash: 'B', baseline: V2('B'), dirtyTs: undefined }), false);
});
test('雲端已刪除：本機從沒同步過這副 → 視為改過（維持原本保留本機的行為）', () => {
  assert.equal(localChangedVsTombstone({ localHash: 'L', baseline: parseBaseline(undefined), dirtyTs: undefined }), true);
});
