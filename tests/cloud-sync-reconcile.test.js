'use strict';
// 牌組雲端同步（js/cloud-sync.js 的 autoReconcile）跨裝置情境測試。
// 用記憶體版的假 Firestore 取代 CDN 的 Firebase SDK（tests/helpers/fake-firebase-hooks.mjs），
// 每台「裝置」有自己的 localStorage 與牌組陣列，共用同一份假雲端。沒有任何真實讀寫。
// 純判斷邏輯的細項在 js/cloud-sync-core.test.js，這裡驗的是整條同步流程的結果。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { register } = require('node:module');
const { pathToFileURL } = require('node:url');

const UID = 'user-1';
const clone = v => JSON.parse(JSON.stringify(v));

// ── 假時鐘（修改時間的先後由測試決定）──
let now = 1_000_000;
Date.now = () => now;
const tick = (ms = 1000) => { now += ms; };

// ── 假 Firestore ──
const cloudStore = new Map(); // path -> data
let duringFetch = null;       // 測試用：在「等雲端回應」的當下插入動作
const ref = (...segs) => ({ path: segs.join('/'), id: segs[segs.length - 1] });
const write = (r, data, opts) => {
  const prev = opts && opts.merge ? (cloudStore.get(r.path) || {}) : {};
  cloudStore.set(r.path, { ...prev, ...clone(data) });
};
const snapOf = r => ({ exists: () => cloudStore.has(r.path), data: () => clone(cloudStore.get(r.path)) });
globalThis.__hvFakeFirebase = {
  initializeApp: () => ({}),
  getAuth: () => ({ currentUser: null }),
  GoogleAuthProvider: class {},
  signInWithPopup: async () => {},
  signOut: async () => {},
  onAuthStateChanged: () => {},
  setPersistence: async () => {},
  browserLocalPersistence: {},
  getFirestore: () => ({}),
  collection: (db, ...segs) => ref(...segs),
  doc: (db, ...segs) => ref(...segs),
  getDoc: async r => snapOf(r),
  getDocs: async col => (duringFetch && duringFetch(), {
    docs: [...cloudStore.keys()]
      .filter(p => p.startsWith(col.path + '/') && !p.slice(col.path.length + 1).includes('/'))
      .map(p => ({ id: p.slice(col.path.length + 1), data: () => clone(cloudStore.get(p)) }))
  }),
  setDoc: async (r, data, opts) => write(r, data, opts),
  deleteDoc: async r => { cloudStore.delete(r.path); },
  writeBatch: () => {
    const ops = [];
    return {
      set: (r, data, opts) => ops.push(() => write(r, data, opts)),
      delete: r => ops.push(() => cloudStore.delete(r.path)),
      commit: async () => ops.forEach(op => op())
    };
  },
  runTransaction: async (db, fn) => fn({ get: async r => snapOf(r), set: (r, data) => write(r, data) }),
  serverTimestamp: () => ({ __serverTs: now })
};

// ── 假瀏覽器環境 ──
function makeStorage() {
  const m = new Map();
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: k => { m.delete(k); }
  };
}
globalThis.window = { dispatchEvent() {} };
globalThis.CustomEvent = class { constructor(type) { this.type = type; } };
globalThis.localStorage = makeStorage();

// 一台裝置：自己的 localStorage＋牌組；sync() 比照 index.html hvRunAutoSync 套用同步結果
function makeDevice(sync) {
  const dev = {
    storage: makeStorage(),
    decks: [],
    colors: {},
    use() { globalThis.localStorage = dev.storage; },
    edit(id, fn) {
      dev.use();
      fn(dev.decks.find(d => d.id === id));
      sync.markDirty(UID, id);
    },
    async sync(opts) {
      dev.use();
      const r = await sync.autoReconcile(UID, dev.decks, dev.colors, opts);
      r.applyRemoveLocal.forEach(id => { dev.decks = dev.decks.filter(d => d.id !== id); delete dev.colors[id]; });
      r.applyDownload.forEach(({ id, deck, color }) => {
        const i = dev.decks.findIndex(d => d.id === id);
        if (i >= 0) dev.decks[i] = deck; else dev.decks.push(deck);
        if (color != null) dev.colors[id] = color; else delete dev.colors[id];
      });
      const ids = [...r.applyDownload.map(d => d.id), ...r.applyRemoveLocal];
      if (ids.length) await sync.commitLocalBaseline(UID, dev.decks, dev.colors, ids);
      return r;
    },
    deck(id) { return dev.decks.find(d => d.id === id); }
  };
  return dev;
}

const card = (n, count) => ({ image_file: `HV-P01-00${n}.webp`, card_no: `HV-P01-00${n}`, count });
const total = deck => deck.cards.reduce((s, c) => s + c.count, 0);
const cloudDeck = id => cloudStore.get(`users/${UID}/decks/${id}`);
const reorder = deck => { deck.cards.reverse(); }; // 開頁重排／換排序方式：內容沒變，只有順序變

let sync;
test.before(async () => {
  register(pathToFileURL(path.join(__dirname, 'helpers', 'fake-firebase-hooks.mjs')));
  const src = process.env.HV_CLOUD_SYNC_SRC || path.join(__dirname, '..', 'js', 'cloud-sync.js');
  await import(pathToFileURL(src).href);
  sync = globalThis.window.hvCloudSync;
});
test.beforeEach(() => { cloudStore.clear(); duringFetch = null; tick(); });

// 兩台裝置都同步好同一副牌組的起點
async function twoSyncedDevices() {
  const pc = makeDevice(sync), phone = makeDevice(sync);
  pc.decks = [{ id: 'd1', name: '烏野', cards: [card(1, 3), card(2, 2)], owned: {} }];
  await pc.sync();
  tick();
  await phone.sync(); // 手機從雲端拿到這副
  assert.equal(total(phone.deck('d1')), 5);
  tick();
  return { pc, phone };
}

test('手機改完同步後，電腦只是重新開頁（卡片被重排）→ 電腦拿到手機的版本，雲端不被舊資料蓋掉', async () => {
  const { pc, phone } = await twoSyncedDevices();
  phone.edit('d1', d => { d.cards[0].count = 4; });
  await phone.sync();
  tick(60_000);

  reorder(pc.deck('d1')); // 回家開電腦：頁面載入時重排，沒有任何修改
  await pc.sync();

  assert.equal(total(pc.deck('d1')), 6, '電腦應該變成手機改過的 6 張');
  assert.equal(total(cloudDeck('d1').deck), 6, '雲端應該還是手機的版本');
});

test('同上，但電腦的同步紀錄是舊版格式（升級後第一次同步）', async () => {
  const { pc, phone } = await twoSyncedDevices();
  // 舊版 baseline：沒有版本前綴的雜湊字串
  const key = `hv_cloud_sync_state:${UID}`;
  const st = JSON.parse(pc.storage.getItem(key));
  st.baseline.d1 = 'a'.repeat(64);
  pc.storage.setItem(key, JSON.stringify(st));

  phone.edit('d1', d => { d.cards[0].count = 4; });
  await phone.sync();
  tick(60_000);
  reorder(pc.deck('d1'));
  await pc.sync();

  assert.equal(total(pc.deck('d1')), 6);
  assert.equal(total(cloudDeck('d1').deck), 6);
});

test('只是重排卡片順序，不會被當成修改上傳', async () => {
  const { pc } = await twoSyncedDevices();
  const revBefore = cloudDeck('d1').rev;
  reorder(pc.deck('d1'));
  await pc.sync();
  assert.equal(cloudDeck('d1').rev, revBefore);
});

test('兩台都改過：比較晚改的那台贏', async () => {
  const { pc, phone } = await twoSyncedDevices();
  pc.edit('d1', d => { d.cards[1].count = 1; });   // 電腦先改（還沒同步）
  tick(60_000);
  phone.edit('d1', d => { d.cards[0].count = 4; }); // 手機後改
  await phone.sync();
  tick();
  const r = await pc.sync();
  assert.equal(r.lwwOverwriteCount, 1);
  assert.deepEqual(pc.deck('d1').cards.map(c => c.count).sort(), [2, 4], '手機比較晚改，電腦應換成手機版本');
});

test('兩台都改過：電腦比較晚改 → 電腦的版本上雲端，手機再同步會拿到', async () => {
  const { pc, phone } = await twoSyncedDevices();
  phone.edit('d1', d => { d.cards[0].count = 4; });
  await phone.sync();
  tick(60_000);
  pc.edit('d1', d => { d.cards[1].count = 1; });
  await pc.sync();
  assert.deepEqual(cloudDeck('d1').deck.cards.map(c => c.count).sort(), [1, 3]);
  tick();
  await phone.sync();
  assert.deepEqual(phone.deck('d1').cards.map(c => c.count).sort(), [1, 3]);
});

test('只有這台改過 → 上傳，另一台同步後拿到', async () => {
  const { pc, phone } = await twoSyncedDevices();
  phone.edit('d1', d => { d.cards[0].count = 4; });
  await phone.sync();
  tick();
  await pc.sync();
  assert.equal(total(pc.deck('d1')), 6);
});

test('另一台刪除的牌組：這台沒改過（即使被重排、同步紀錄是舊版格式）→ 跟著刪除，不復活', async () => {
  const { pc, phone } = await twoSyncedDevices();
  const key = `hv_cloud_sync_state:${UID}`;
  const st = JSON.parse(pc.storage.getItem(key));
  st.baseline.d1 = 'a'.repeat(64);
  pc.storage.setItem(key, JSON.stringify(st));

  phone.use();
  sync.queuePendingDelete(UID, 'd1');
  phone.decks = [];
  await phone.sync({ pushDeletes: true });
  assert.equal(cloudDeck('d1').deleted, true);
  tick();
  reorder(pc.deck('d1'));
  await pc.sync();
  assert.equal(pc.deck('d1'), undefined);
  assert.equal(cloudDeck('d1').deleted, true);
});

test('新裝置只有空的同 id 牌組、雲端有內容 → 下載雲端，不拿空牌組蓋掉', async () => {
  const { pc } = await twoSyncedDevices();
  void pc;
  const fresh = makeDevice(sync);
  fresh.decks = [{ id: 'd1', name: '烏野', cards: [], owned: {} }];
  await fresh.sync();
  assert.equal(total(fresh.deck('d1')), 5);
  assert.equal(total(cloudDeck('d1').deck), 5);
});

test('同步時只對齊真的下載的牌組：等著上傳的另一副不會被當成已同步', async () => {
  const { pc, phone } = await twoSyncedDevices();
  // 手機新增第二副並同步；電腦同時改了 d1 但還沒同步
  phone.use();
  phone.decks.push({ id: 'd2', name: '音駒', cards: [card(3, 1)], owned: {} });
  sync.markDirty(UID, 'd2');
  await phone.sync();
  tick();
  pc.edit('d1', d => { d.cards[0].count = 1; });
  await pc.sync(); // 下載 d2、上傳 d1
  assert.equal(total(cloudDeck('d1').deck), 3, '電腦對 d1 的修改應該已上傳');
  tick();
  await phone.sync();
  assert.equal(total(phone.deck('d1')), 3);
});

test('同步等雲端回應時使用者清空了牌組：清空保護的紀錄不會被這一輪同步沖掉，自動同步不上傳空牌組', async () => {
  const { pc } = await twoSyncedDevices();
  duringFetch = () => {
    duringFetch = null;
    pc.deck('d1').cards = [];
    sync.markDirty(UID, 'd1');
    sync.markRisky(UID, 'd1');
  };
  await pc.sync();
  tick();
  await pc.sync(); // 之後的自動同步
  assert.equal(total(cloudDeck('d1').deck), 5, '沒有手動確認前，雲端不該被清空');
  await pc.sync({ pushDeletes: true });
  assert.equal(total(cloudDeck('d1').deck), 0, '手動同步才確認清空');
});

test('另一台刪除的牌組：這台有修改紀錄但內容沒變（只是被重排時連帶記到）→ 跟著刪除', async () => {
  const { pc, phone } = await twoSyncedDevices();
  phone.use();
  sync.queuePendingDelete(UID, 'd1');
  phone.decks = [];
  await phone.sync({ pushDeletes: true });
  tick();
  pc.edit('d1', reorder);
  await pc.sync();
  assert.equal(pc.deck('d1'), undefined);
});
