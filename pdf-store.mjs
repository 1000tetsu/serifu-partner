// 読み込んだPDFを、この端末のブラウザの中だけに保存する。
const NAME = 'serifuPartner';
const STORE = 'files';

function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run(mode, action) {
  try {
    const db = await open();
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = action(transaction.objectStore(STORE));
      transaction.oncomplete = () => { db.close(); resolve(request.result ?? null); };
      transaction.onerror = () => { db.close(); reject(transaction.error); };
      transaction.onabort = transaction.onerror;
    });
  } catch {
    return null; // プライベートモードなど、保存できない環境でも稽古は続けられる
  }
}

export const savePdf = file => run('readwrite', store => store.put({ blob: file, name: file.name }, 'pdf'));
export const loadPdf = () => run('readonly', store => store.get('pdf'));
export const deletePdf = () => run('readwrite', store => store.delete('pdf'));
