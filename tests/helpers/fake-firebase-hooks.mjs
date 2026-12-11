// node 模組載入掛鉤：把 js/cloud-sync.js 從 CDN import 的 Firebase SDK 換成測試提供的假物件
// （globalThis.__hvFakeFirebase，見 tests/cloud-sync-reconcile.test.js）。不連任何真實服務。
const CDN = 'https://www.gstatic.com/firebasejs/';
const NAMES = {
  'firebase-app.js': ['initializeApp'],
  'firebase-auth.js': ['getAuth', 'GoogleAuthProvider', 'signInWithPopup', 'signOut', 'onAuthStateChanged', 'setPersistence', 'browserLocalPersistence'],
  'firebase-firestore.js': ['getFirestore', 'collection', 'doc', 'getDoc', 'getDocs', 'setDoc', 'deleteDoc', 'writeBatch', 'runTransaction', 'serverTimestamp']
};

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(CDN)) {
    return { url: 'hvfake:' + specifier.slice(specifier.lastIndexOf('/') + 1), shortCircuit: true };
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.startsWith('hvfake:')) {
    const names = NAMES[url.slice('hvfake:'.length)] || [];
    const source = names.map(n => `export const ${n} = globalThis.__hvFakeFirebase.${n};`).join('\n');
    return { format: 'module', source, shortCircuit: true };
  }
  return nextLoad(url, context);
}
