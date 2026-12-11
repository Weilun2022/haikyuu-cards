// 牌組雲端同步的純判斷邏輯（不碰 DOM／Firebase，供 node:test 覆蓋，見 cloud-sync-core.test.js）。
// cloud-sync.js 負責讀寫 Firestore 與 localStorage，「這副牌組該上傳還是下載」一律問這裡。

export function stableStringify(obj) {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return '[' + obj.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(obj).sort().map(k => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',') + '}';
}

// 判斷「內容有沒有變」用的標準字串：卡片順序不算內容。
// 卡片順序只是顯示方式——加卡時依面板排序選單存檔、開頁時又一律改排成卡號順序，
// 把順序算進去會讓沒改過的牌組被當成「本機改過」，進而拿舊資料蓋掉別台裝置的新資料。
export function canonicalContent(deck, color) {
  let d = deck;
  if (deck && Array.isArray(deck.cards)) {
    const cards = deck.cards.map(c => ({ key: stableStringify(c), c }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map(x => x.c);
    d = { ...deck, cards };
  }
  return stableStringify({ deck: d, color: color ?? null });
}

// baseline＝這台裝置上次同步成功時的內容雜湊。
// 'v2:' 開頭才是用 canonicalContent 算的；舊版（純字串或 { hash, snap } 物件）是把卡片順序
// 算進去的雜湊，跟新版對不起來，一律歸為 legacy（知道同步過，但無法拿來比對有沒有變）。
const BASELINE_PREFIX = 'v2:';
export function formatBaseline(hash) { return BASELINE_PREFIX + hash; }
export function parseBaseline(entry) {
  if (entry == null) return { kind: 'none', hash: undefined };
  if (typeof entry === 'string' && entry.startsWith(BASELINE_PREFIX)) {
    return { kind: 'v2', hash: entry.slice(BASELINE_PREFIX.length) };
  }
  return { kind: 'legacy', hash: undefined };
}

// 本機與雲端都有這副牌組時的決定。
// dirtyTs：本機最後一次修改的時間（沒有紀錄就是 undefined）；cloudTs：雲端那份的修改時間。
// 回傳 { action: 'same' | 'upload' | 'download', lww }，lww＝兩邊都改過、靠比時間決定。
//
// 鐵則：沒有修改時間紀錄，就不能主張「本機比較新」。舊版在這種情況把本機當成「現在才改」，
// 結果是久沒同步的裝置一開頁就蓋掉雲端的新資料。
export function decideBothPresent({ localHash, cloudHash, baseline, dirtyTs, cloudTs }) {
  if (localHash === cloudHash) return { action: 'same', lww: false };
  const hasDirty = typeof dirtyTs === 'number';

  if (baseline.kind === 'v2') {
    const localChanged = localHash !== baseline.hash;
    const cloudChanged = cloudHash !== baseline.hash;
    if (localChanged && !cloudChanged) return { action: 'upload', lww: false };
    if (!localChanged && cloudChanged) return { action: 'download', lww: false };
  }
  // 兩邊都變了，或沒有可比對的 baseline（新裝置／舊版 baseline）
  if (!hasDirty) return { action: 'download', lww: false };
  return { action: dirtyTs >= (cloudTs || 0) ? 'upload' : 'download', lww: true };
}

// 雲端已刪除（tombstone）而本機還有這副牌組：本機有沒有改過？
// 改過 → 保留本機並重新上傳；沒改過 → 套用刪除。
export function localChangedVsTombstone({ localHash, baseline, dirtyTs }) {
  // 有可比對的 baseline 就只看內容：修改紀錄可能是改了又改回來留下的
  if (baseline.kind === 'v2') return localHash !== baseline.hash;
  if (typeof dirtyTs === 'number') return true;
  // 舊版 baseline 且沒有修改紀錄：當成沒改過，不然升級後第一次同步會把別台刪掉的牌組全部復活
  return baseline.kind === 'none';
}
