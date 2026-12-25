import { DEFAULT_FV_SCALE, WASM_RUNTIMES, normalizeFvScale } from './nn-parser.js';

export const BUILTIN_MICRO_ID = 'micro';
export const CUSTOM_ID_PREFIX = 'custom:';
export const EVAL_STORE_CHANGED_EVENT = 'shogi-eval-store-changed';

const DB_NAME = 'browser-strategy-shogi-ai-evals';
const DB_VERSION = 1;
const STORE_NAME = 'evaluations';
const BROADCAST_CHANNEL_NAME = 'browser-strategy-shogi-ai-eval-store';

let dbPromise = null;
let broadcastChannel = null;

export function isCustomEngineId(engineId) {
  return typeof engineId === 'string' && engineId.startsWith(CUSTOM_ID_PREFIX);
}

export function extractCustomEvalRecordId(engineId) {
  if (!isCustomEngineId(engineId)) return null;
  const raw = engineId.slice(CUSTOM_ID_PREFIX.length).trim();
  return raw || null;
}

export function makeCustomEngineId(recordId) {
  return `${CUSTOM_ID_PREFIX}${recordId}`;
}

function getBroadcastChannel() {
  if (broadcastChannel) return broadcastChannel;
  if (typeof BroadcastChannel === 'function') {
    try {
      broadcastChannel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    } catch {
      broadcastChannel = null;
    }
  }
  return broadcastChannel;
}

function notifyEvalStoreChanged(detail = {}) {
  try {
    window.dispatchEvent(
      new CustomEvent(EVAL_STORE_CHANGED_EVENT, { detail })
    );
  } catch {
    // ignore
  }

  try {
    getBroadcastChannel()?.postMessage({
      type: 'eval-store-changed',
      ...detail,
    });
  } catch {
    // ignore
  }
}

export function subscribeEvalStoreChanges(handler) {
  if (typeof handler !== 'function') return () => {};

  const onWindowEvent = (event) => handler(event?.detail || {});
  window.addEventListener(EVAL_STORE_CHANGED_EVENT, onWindowEvent);

  const channel = getBroadcastChannel();
  const onChannelMessage = (event) => {
    if (event?.data?.type === 'eval-store-changed') {
      handler(event.data);
    }
  };
  channel?.addEventListener('message', onChannelMessage);

  return () => {
    window.removeEventListener(EVAL_STORE_CHANGED_EVENT, onWindowEvent);
    channel?.removeEventListener('message', onChannelMessage);
  };
}

function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `eval-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function openEvalDb() {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(
      new Error('このブラウザ環境では IndexedDB を利用できません。')
    );
  }

  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(
        request.error ||
          new Error('IndexedDB データベースの初期化に失敗しました。')
      );
    };
  });

  return dbPromise;
}

function stripBytes(record) {
  if (!record || typeof record !== 'object') return null;
  const runtime = WASM_RUNTIMES[record.runtimeId] || null;
  return {
    id: record.id,
    engineId: makeCustomEngineId(record.id),
    name: record.name || 'カスタム評価関数',
    fileName: record.fileName || 'nn.bin',
    fileSize: Number(record.fileSize) || 0,
    runtimeId: record.runtimeId,
    runtimeLabel: runtime?.shortLabel || record.runtimeId || '不明',
    architecture: record.architecture || '',
    versionHex: record.versionHex || '—',
    hashHex: record.hashHex || '—',
    fvScale: normalizeFvScale(record.fvScale, DEFAULT_FV_SCALE),
    createdAt: Number(record.createdAt) || 0,
    updatedAt: Number(record.updatedAt) || Number(record.createdAt) || 0,
  };
}

export async function listCustomEvaluations() {
  const db = await openEvalDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const request = store.getAll();

    request.onsuccess = () => {
      const rows = Array.isArray(request.result) ? request.result : [];
      const metas = rows
        .map(stripBytes)
        .filter((item) => item && WASM_RUNTIMES[item.runtimeId])
        .sort((a, b) => b.createdAt - a.createdAt);
      resolve(metas);
    };

    request.onerror = () => {
      reject(request.error || new Error('評価関数一覧の取得に失敗しました。'));
    };
  });
}

export async function getCustomEvaluation(recordId) {
  const normalizedId = isCustomEngineId(recordId)
    ? extractCustomEvalRecordId(recordId)
    : recordId;
  if (!normalizedId) return null;

  const db = await openEvalDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(normalizedId);

    request.onsuccess = () => {
      const record = request.result;
      if (!record || !WASM_RUNTIMES[record.runtimeId]) {
        resolve(null);
        return;
      }
      resolve({
        ...stripBytes(record),
        nnBytes:
          record.nnBytes instanceof ArrayBuffer
            ? record.nnBytes
            : record.nnBytes?.buffer instanceof ArrayBuffer
              ? record.nnBytes.buffer
              : null,
      });
    };

    request.onerror = () => {
      reject(request.error || new Error('評価関数データの読み込みに失敗しました。'));
    };
  });
}

export async function getCustomEvaluationMeta(recordId) {
  const normalizedId = isCustomEngineId(recordId)
    ? extractCustomEvalRecordId(recordId)
    : recordId;
  if (!normalizedId) return null;

  const db = await openEvalDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(normalizedId);

    request.onsuccess = () => {
      const record = request.result;
      if (!record || !WASM_RUNTIMES[record.runtimeId]) {
        resolve(null);
        return;
      }
      resolve(stripBytes(record));
    };

    request.onerror = () => {
      reject(request.error || new Error('評価関数情報の取得に失敗しました。'));
    };
  });
}

export async function saveCustomEvaluation({
  name,
  fileName,
  fileSize,
  runtimeId,
  architecture,
  versionHex,
  hashHex,
  fvScale = DEFAULT_FV_SCALE,
  nnBytes,
}) {
  if (!WASM_RUNTIMES[runtimeId]) {
    throw new Error(`未対応のランタイムです: ${runtimeId}`);
  }

  const buffer =
    nnBytes instanceof ArrayBuffer
      ? nnBytes
      : nnBytes?.buffer instanceof ArrayBuffer
        ? nnBytes.buffer.slice(
            nnBytes.byteOffset,
            nnBytes.byteOffset + nnBytes.byteLength
          )
        : null;

  if (!buffer || buffer.byteLength === 0) {
    throw new Error('評価関数のバイナリデータが空です。');
  }

  const now = Date.now();
  const cleanName = String(name || '').trim() || 'カスタム評価関数';
  const record = {
    id: generateId(),
    name: cleanName.slice(0, 60),
    fileName: String(fileName || 'nn.bin').slice(0, 120),
    fileSize: Number(fileSize) || buffer.byteLength,
    runtimeId,
    architecture: String(architecture || ''),
    versionHex: String(versionHex || '—'),
    hashHex: String(hashHex || '—'),
    fvScale: normalizeFvScale(fvScale, DEFAULT_FV_SCALE),
    nnBytes: buffer,
    createdAt: now,
    updatedAt: now,
  };

  const db = await openEvalDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(tx.error || new Error('IndexedDB への保存に失敗しました。'));
    tx.onabort = () =>
      reject(tx.error || new Error('IndexedDB への保存が中断されました。'));
  });

  const meta = stripBytes(record);
  notifyEvalStoreChanged({ action: 'save', engineId: meta.engineId });
  return meta;
}

export async function updateCustomEvaluation(recordId, { name, fvScale }) {
  const normalizedId = isCustomEngineId(recordId)
    ? extractCustomEvalRecordId(recordId)
    : recordId;
  if (!normalizedId) {
    throw new Error('更新対象の評価関数IDが指定されていません。');
  }

  const db = await openEvalDb();
  const updated = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const getReq = store.get(normalizedId);

    getReq.onsuccess = () => {
      const existing = getReq.result;
      if (!existing) {
        reject(new Error('対象の評価関数が見つかりません。'));
        return;
      }

      const nextName =
        typeof name === 'string' && name.trim()
          ? name.trim().slice(0, 60)
          : existing.name;
      const nextFvScale =
        fvScale !== undefined
          ? normalizeFvScale(fvScale, existing.fvScale)
          : existing.fvScale;

      const nextRecord = {
        ...existing,
        name: nextName,
        fvScale: nextFvScale,
        updatedAt: Date.now(),
      };

      const putReq = store.put(nextRecord);
      putReq.onsuccess = () => {
        tx.oncomplete = () => resolve(stripBytes(nextRecord));
      };
      putReq.onerror = () =>
        reject(putReq.error || new Error('評価関数の更新に失敗しました。'));
    };

    getReq.onerror = () =>
      reject(getReq.error || new Error('評価関数の読み込みに失敗しました。'));
  });

  notifyEvalStoreChanged({ action: 'update', engineId: updated.engineId });
  return updated;
}

export async function deleteCustomEvaluation(recordId) {
  const normalizedId = isCustomEngineId(recordId)
    ? extractCustomEvalRecordId(recordId)
    : recordId;
  if (!normalizedId) return;

  const db = await openEvalDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(normalizedId);
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(tx.error || new Error('評価関数の削除に失敗しました。'));
  });

  notifyEvalStoreChanged({
    action: 'delete',
    engineId: makeCustomEngineId(normalizedId),
  });
}
