import {
  BUILTIN_MICRO_ID,
  getCustomEvaluation,
  getCustomEvaluationMeta,
  isCustomEngineId,
  listCustomEvaluations,
} from './eval-store.js';
import {
  DEFAULT_FV_SCALE,
  WASM_RUNTIMES,
  normalizeFvScale,
} from './nn-parser.js';

export const ENGINE_CONFIGS = Object.freeze({
  micro: {
    id: BUILTIN_MICRO_ID,
    label: 'つようら王11micro',
    scriptPath: 'engine/tsuyouraou-micro/yaneuraou.js',
    factoryName: 'YaneuraOu_micro',
    evalDataPath: 'engine/tsuyouraou-micro/evaldata',
    threads: 4,
    fvScale: DEFAULT_FV_SCALE,
    requiresMainScriptUrlOrBlob: false,
    isCustom: false,
    runtimeId: 'sfnn-2048',
  },
});

export const ENGINE_STORAGE_KEY = 'browser-strategy-shogi-ai-engine';

const DEFAULT_TIMEOUT_MS = 30_000;
const EVAL_FILES = ['nn.bin', 'progress.bin', 'eval_options.txt', 'tag.json'];

const sharedScriptLoads = new Map();
const sharedEvalDataLoads = new Map();
const sharedProgressLoads = new Map();

export function getEngineId() {
  try {
    const saved = localStorage.getItem(ENGINE_STORAGE_KEY);
    if (!saved) return BUILTIN_MICRO_ID;
    if (Object.hasOwn(ENGINE_CONFIGS, saved) || isCustomEngineId(saved)) {
      return saved;
    }
    return BUILTIN_MICRO_ID;
  } catch {
    return BUILTIN_MICRO_ID;
  }
}

export function setStoredEngineId(engineId) {
  const normalized =
    Object.hasOwn(ENGINE_CONFIGS, engineId) || isCustomEngineId(engineId)
      ? engineId
      : BUILTIN_MICRO_ID;
  localStorage.setItem(ENGINE_STORAGE_KEY, normalized);
  return normalized;
}

export async function loadAllEngineOptions() {
  const builtin = [
    {
      id: BUILTIN_MICRO_ID,
      label: 'つようら王11micro（標準）',
      shortLabel: 'つようら王11micro',
      isCustom: false,
      runtimeId: 'sfnn-2048',
      runtimeLabel: 'SFNN-2048',
      fvScale: DEFAULT_FV_SCALE,
      threads: ENGINE_CONFIGS.micro.threads,
    },
  ];

  let customMetas = [];
  try {
    customMetas = await listCustomEvaluations();
  } catch (error) {
    console.warn('IndexedDB からの評価関数一覧取得に失敗しました:', error);
  }

  const custom = customMetas.map((item) => ({
    id: item.engineId,
    label: `${item.name} (${item.runtimeLabel} / FV:${item.fvScale})`,
    shortLabel: item.name,
    isCustom: true,
    runtimeId: item.runtimeId,
    runtimeLabel: item.runtimeLabel,
    fvScale: item.fvScale,
    threads: WASM_RUNTIMES[item.runtimeId]?.threads ?? 4,
    meta: item,
  }));

  return [...builtin, ...custom];
}

export async function resolveEngineMetadata(engineId, { fallbackToBuiltin = true } = {}) {
  if (!isCustomEngineId(engineId)) {
    const cfg = ENGINE_CONFIGS[engineId] || ENGINE_CONFIGS.micro;
    return {
      ...cfg,
      id: BUILTIN_MICRO_ID,
      shortLabel: cfg.label,
      isCustom: false,
    };
  }

  const meta = await getCustomEvaluationMeta(engineId).catch(() => null);
  if (!meta) {
    if (fallbackToBuiltin) {
      return {
        ...ENGINE_CONFIGS.micro,
        id: BUILTIN_MICRO_ID,
        shortLabel: ENGINE_CONFIGS.micro.label,
        isCustom: false,
      };
    }
    throw new Error('選択された評価関数が IndexedDB に見つかりません。');
  }

  const runtime = WASM_RUNTIMES[meta.runtimeId];
  if (!runtime) {
    throw new Error(`未対応のランタイムです: ${meta.runtimeId}`);
  }

  return {
    id: meta.engineId,
    label: meta.name,
    shortLabel: meta.name,
    scriptPath: runtime.scriptPath,
    factoryName: runtime.factoryName,
    evalDataPath: null,
    progressDataPath: runtime.progressDataPath,
    threads: runtime.threads,
    fvScale: normalizeFvScale(meta.fvScale, DEFAULT_FV_SCALE),
    requiresMainScriptUrlOrBlob: Boolean(runtime.requiresMainScriptUrlOrBlob),
    isCustom: true,
    runtimeId: runtime.id,
    architecture: meta.architecture,
    meta,
  };
}

export function isOutOfMemoryError(error) {
  const text = String(error?.message || error || '');
  return /out of memory|cannot enlarge memory|could not allocate|oom/i.test(text);
}

export function clearSharedEngineCaches() {
  sharedEvalDataLoads.clear();
  sharedProgressLoads.clear();
}

function makeAbortError(message = 'エンジン初期化中に破棄されました。') {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

function loadScriptShared(scriptUrl, timeoutMs = DEFAULT_TIMEOUT_MS) {
  if (sharedScriptLoads.has(scriptUrl)) {
    return sharedScriptLoads.get(scriptUrl);
  }

  const loadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    let settled = false;
    const timeoutId = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      script.onload = null;
      script.onerror = null;
      script.remove();
      reject(new Error('エンジンJavaScriptの読み込みが30秒でタイムアウトしました。'));
    }, timeoutMs);

    script.src = scriptUrl;
    script.async = true;
    script.onload = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      script.remove();
      resolve();
    };
    script.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      script.remove();
      reject(new Error(`エンジンJavaScriptを読み込めませんでした: ${scriptUrl}`));
    };
    document.head.appendChild(script);
  }).catch((error) => {
    sharedScriptLoads.delete(scriptUrl);
    throw error;
  });

  sharedScriptLoads.set(scriptUrl, loadPromise);
  return loadPromise;
}

function loadEvalDataShared(evalDataPath) {
  const baseHref = new URL(
    `${import.meta.env.BASE_URL}${evalDataPath}`,
    window.location.origin
  ).href;

  if (sharedEvalDataLoads.has(baseHref)) {
    return sharedEvalDataLoads.get(baseHref);
  }

  const fetchPromise = (async () => {
    const files = [];

    for (const file of EVAL_FILES) {
      const url = new URL(
        `${import.meta.env.BASE_URL}${evalDataPath}/${file}`,
        window.location.origin
      ).href;
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) {
        throw new Error(
          `評価ファイルの取得に失敗しました: ${file} (HTTP ${response.status})`
        );
      }

      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length === 0) {
        throw new Error(`評価ファイルが空です: ${file}`);
      }
      files.push({ file, bytes });
    }

    return files;
  })().catch((error) => {
    sharedEvalDataLoads.delete(baseHref);
    throw error;
  });

  sharedEvalDataLoads.set(baseHref, fetchPromise);
  return fetchPromise;
}

function loadProgressFileShared(progressUrl) {
  if (sharedProgressLoads.has(progressUrl)) {
    return sharedProgressLoads.get(progressUrl);
  }

  const fetchPromise = (async () => {
    const response = await fetch(progressUrl, { cache: 'default' });
    if (!response.ok) {
      throw new Error(
        `補助ファイル progress.bin の取得に失敗しました (HTTP ${response.status})`
      );
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length === 0) {
      throw new Error('補助ファイル progress.bin が空です。');
    }
    return bytes;
  })().catch((error) => {
    sharedProgressLoads.delete(progressUrl);
    throw error;
  });

  sharedProgressLoads.set(progressUrl, fetchPromise);
  return fetchPromise;
}

function terminateRawEngine(rawEngine, listener) {
  if (!rawEngine) return;

  try {
    if (listener && typeof rawEngine.removeMessageListener === 'function') {
      rawEngine.removeMessageListener(listener);
    }
  } catch {
    // ignore
  }

  try {
    if (typeof rawEngine.postMessage === 'function') {
      rawEngine.postMessage('quit');
    }
  } catch {
    // ignore
  }

  try {
    if (typeof rawEngine.terminate === 'function') {
      rawEngine.terminate();
    }
  } catch {
    // ignore
  }
}

async function createWorkerTransport({
  engineId,
  config,
  scriptUrl,
  evalDataBaseUrl,
  customEvalPayload,
  timeoutMs,
  signal,
  onStage,
  onDiagnostic,
  onFatalError,
}) {
  if (typeof Worker !== 'function') {
    const error = new Error('このブラウザではWeb Workerを利用できません。');
    error.code = 'nested-worker-unsupported';
    throw error;
  }

  if (signal?.aborted) {
    throw makeAbortError();
  }

  const workerUrl = new URL(
    `${import.meta.env.BASE_URL}engine-worker.js`,
    window.location.origin
  );
  workerUrl.searchParams.set('engine', engineId);
  workerUrl.searchParams.set('script', scriptUrl);

  let worker;
  try {
    worker = new Worker(workerUrl.href, {
      name: `engine-host-${engineId}`,
    });
  } catch (error) {
    const wrapped = new Error(
      `分離Workerを起動できませんでした: ${error?.message || String(error)}`
    );
    wrapped.code = 'nested-worker-unsupported';
    throw wrapped;
  }

  const listeners = new Set();
  let terminated = false;
  let initialized = false;
  let disposePromise = null;

  const terminate = () => {
    if (terminated) return;
    terminated = true;
    listeners.clear();
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;

    try {
      worker.terminate();
    } catch {
      // ignore
    }
  };

  const disposeAsync = ({ timeoutMs: disposeTimeoutMs = 700 } = {}) => {
    if (terminated) {
      return disposePromise || Promise.resolve();
    }
    if (disposePromise) {
      return disposePromise;
    }

    const disposeRequestId = Date.now();
    listeners.clear();

    disposePromise = new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        terminate();
        resolve();
      };

      const timer = window.setTimeout(finish, disposeTimeoutMs);

      worker.onmessage = (event) => {
        const data = event.data;
        if (
          data &&
          typeof data === 'object' &&
          data.type === 'disposed' &&
          (data.requestId === disposeRequestId || data.requestId == null)
        ) {
          finish();
        }
      };

      worker.onerror = finish;
      worker.onmessageerror = finish;

      try {
        worker.postMessage({ type: 'dispose', requestId: disposeRequestId });
      } catch {
        finish();
      }
    });

    return disposePromise;
  };

  await new Promise((resolve, reject) => {
    const requestId = 1;
    let settled = false;

    const cleanupInitHandlers = () => {
      window.clearTimeout(timeoutId);
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const failInit = (error) => {
      if (settled) return;
      settled = true;
      cleanupInitHandlers();
      terminate();
      reject(error);
    };

    const succeedInit = () => {
      if (settled) return;
      settled = true;
      initialized = true;
      cleanupInitHandlers();
      resolve();
    };

    const onAbort = () => {
      failInit(makeAbortError());
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const timeoutId = window.setTimeout(() => {
      failInit(new Error('WASMの初期化が30秒以内に完了しませんでした。'));
    }, timeoutMs);

    worker.onmessage = (event) => {
      if (terminated) return;
      const data = event.data;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'stage') {
        const messageMap = {
          'loading-script': `${config.label}のJavaScriptを読み込んでいます。`,
          'loading-wasm': `${config.label}のWASMを初期化しています。`,
          'loading-evaldata': 'エンジンの評価データを読み込んでいます。',
        };
        onStage(data.stage, messageMap[data.stage] || data.message || '');
        return;
      }

      if (data.type === 'diagnostic') {
        onDiagnostic(data.message || '');
        return;
      }

      if (data.type === 'init-ok' && data.requestId === requestId) {
        onDiagnostic('分離WorkerでのWASM初期化成功');
        succeedInit();
        return;
      }

      if (data.type === 'error') {
        const error = new Error(
          data.message || 'エンジンWorkerの初期化に失敗しました。'
        );
        if (data.code) {
          error.code = data.code;
        }
        if (!initialized) {
          failInit(error);
        } else {
          onFatalError(error);
        }
        return;
      }

      if (data.type === 'fatal-error') {
        const error = new Error(
          data.message || 'エンジンWorkerで実行時エラーが発生しました。'
        );
        if (!initialized) {
          failInit(error);
        } else {
          onFatalError(error);
        }
        return;
      }

      if (data.type === 'usi-line') {
        for (const listener of Array.from(listeners)) {
          try {
            listener(data.line);
          } catch (error) {
            console.error('USIメッセージ処理エラー:', error);
          }
        }
      }
    };

    worker.onerror = (event) => {
      const error = new Error(
        event?.message || '分離エンジンWorkerでエラーが発生しました。'
      );
      if (!initialized) {
        failInit(error);
      } else {
        onFatalError(error);
      }
    };

    worker.onmessageerror = () => {
      const error = new Error('エンジンWorkerからのメッセージ受信に失敗しました。');
      if (!initialized) {
        failInit(error);
      } else {
        onFatalError(error);
      }
    };

    onDiagnostic(`分離Worker起動: ${workerUrl.href}`);

    const transferList = [];
    if (customEvalPayload?.nnBuffer instanceof ArrayBuffer) {
      transferList.push(customEvalPayload.nnBuffer);
    }

    worker.postMessage(
      {
        type: 'init',
        requestId,
        scriptUrl,
        factoryName: config.factoryName,
        evalDataBaseUrl,
        customEval: customEvalPayload,
        requiresMainScriptUrlOrBlob: Boolean(config.requiresMainScriptUrlOrBlob),
      },
      transferList
    );
  });

  if (signal?.aborted) {
    terminate();
    throw makeAbortError();
  }

  return {
    isolationMode: 'worker',
    engineConfig: config,
    get disposed() {
      return terminated;
    },
    postMessage(command) {
      if (terminated) {
        throw new Error('エンジンWorkerはすでに破棄されています。');
      }
      worker.postMessage({
        type: 'usi-command',
        command: String(command),
      });
    },
    addMessageListener(listener) {
      if (typeof listener === 'function') {
        listeners.add(listener);
      }
    },
    removeMessageListener(listener) {
      listeners.delete(listener);
    },
    terminate,
    disposeAsync,
  };
}

async function createDirectTransport({
  config,
  scriptUrl,
  customEvalPayload,
  timeoutMs,
  signal,
  onStage,
  onDiagnostic,
}) {
  if (signal?.aborted) {
    throw makeAbortError();
  }

  onStage('loading-script', `${config.label}のJavaScriptを読み込んでいます。`);
  onDiagnostic(`エンジンJS読み込み開始(直接実行): ${scriptUrl}`);

  if (typeof window[config.factoryName] !== 'function') {
    await loadScriptShared(scriptUrl, timeoutMs);
  }

  if (signal?.aborted) {
    throw makeAbortError();
  }

  const factory = window[config.factoryName];
  if (typeof factory !== 'function') {
    throw new Error('エンジン初期化関数が見つかりません。');
  }

  onStage('loading-wasm', `${config.label}のWASMを初期化しています。`);

  let timeoutId;
  let createdEngine = null;
  const onAbortPromise = new Promise((_, reject) => {
    if (!signal) return;
    if (signal.aborted) {
      reject(makeAbortError());
      return;
    }
    signal.addEventListener('abort', () => reject(makeAbortError()), {
      once: true,
    });
  });

  try {
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = window.setTimeout(
        () => reject(new Error('WASMの初期化が30秒以内に完了しませんでした。')),
        timeoutMs
      );
    });

    createdEngine = await Promise.race([
      factory({ locateFile: (file) => new URL(file, scriptUrl).href }),
      timeoutPromise,
      onAbortPromise,
    ]);
  } finally {
    window.clearTimeout(timeoutId);
  }

  if (signal?.aborted) {
    terminateRawEngine(createdEngine, null);
    throw makeAbortError();
  }

  if (
    typeof createdEngine?.postMessage !== 'function' ||
    typeof createdEngine?.addMessageListener !== 'function'
  ) {
    terminateRawEngine(createdEngine, null);
    throw new Error('エンジンとのUSI通信機能を利用できません。');
  }

  if (customEvalPayload || config.evalDataPath) {
    onStage('loading-evaldata', 'エンジンの評価データを読み込んでいます。');
    if (!createdEngine?.FS?.writeFile) {
      terminateRawEngine(createdEngine, null);
      throw new Error('WASMのファイルシステムを利用できません。');
    }

    try {
      createdEngine.FS.stat('/evaldata');
    } catch {
      createdEngine.FS.mkdir('/evaldata');
    }

    try {
      if (customEvalPayload) {
        const nnBytes = new Uint8Array(customEvalPayload.nnBuffer);
        const progressBytes = await loadProgressFileShared(
          customEvalPayload.progressUrl
        );
        if (signal?.aborted) {
          terminateRawEngine(createdEngine, null);
          throw makeAbortError();
        }
        const encoder = new TextEncoder();
        createdEngine.FS.writeFile('/evaldata/nn.bin', nnBytes);
        createdEngine.FS.writeFile('/evaldata/progress.bin', progressBytes);
        createdEngine.FS.writeFile(
          '/evaldata/eval_options.txt',
          encoder.encode(`FV_SCALE ${customEvalPayload.fvScale}\n`)
        );
        createdEngine.FS.writeFile(
          '/evaldata/tag.json',
          encoder.encode(
            JSON.stringify({
              arch: customEvalPayload.architecture || '',
              name: customEvalPayload.label || 'カスタム評価関数',
            })
          )
        );
      } else {
        const files = await loadEvalDataShared(config.evalDataPath);
        if (signal?.aborted) {
          terminateRawEngine(createdEngine, null);
          throw makeAbortError();
        }
        for (const { file, bytes } of files) {
          createdEngine.FS.writeFile(`/evaldata/${file}`, bytes);
          onDiagnostic(`評価ファイル読み込み成功: ${file} (${bytes.length} bytes)`);
        }
      }
    } catch (error) {
      terminateRawEngine(createdEngine, null);
      throw error;
    }
  }

  onDiagnostic('メインスレッドでのWASM初期化成功(fallback)');

  let terminated = false;
  const registeredListeners = new Set();

  return {
    isolationMode: 'main-fallback',
    engineConfig: config,
    get disposed() {
      return terminated;
    },
    postMessage(command) {
      if (terminated) {
        throw new Error('エンジンはすでに破棄されています。');
      }
      createdEngine.postMessage(String(command));
    },
    addMessageListener(listener) {
      if (typeof listener === 'function') {
        registeredListeners.add(listener);
        createdEngine.addMessageListener(listener);
      }
    },
    removeMessageListener(listener) {
      registeredListeners.delete(listener);
      if (typeof createdEngine.removeMessageListener === 'function') {
        createdEngine.removeMessageListener(listener);
      }
    },
    terminate() {
      if (terminated) return;
      terminated = true;
      for (const listener of registeredListeners) {
        try {
          createdEngine.removeMessageListener?.(listener);
        } catch {
          // ignore
        }
      }
      registeredListeners.clear();
      terminateRawEngine(createdEngine, null);
    },
    disposeAsync() {
      this.terminate();
      return Promise.resolve();
    },
  };
}

export async function createEngineTransport({
  engineId = getEngineId(),
  threadsOverride = null,
  fallbackToBuiltin = true,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal = null,
  onStage = () => {},
  onDiagnostic = () => {},
  onFatalError = () => {},
} = {}) {
  if (
    window.crossOriginIsolated !== true ||
    typeof SharedArrayBuffer === 'undefined'
  ) {
    throw new Error(
      'SharedArrayBufferを利用できません。COOP・COEP設定を確認してページを再読み込みしてください。'
    );
  }

  let config;
  let customEvalPayload = null;

  if (isCustomEngineId(engineId)) {
    const customRecord = await getCustomEvaluation(engineId);
    if (!customRecord || !customRecord.nnBytes) {
      if (!fallbackToBuiltin) {
        throw new Error(
          '選択されたカスタム評価関数がブラウザに保存されていません。評価関数管理から再登録してください。'
        );
      }
      config = { ...ENGINE_CONFIGS.micro };
    } else {
      const runtime = WASM_RUNTIMES[customRecord.runtimeId];
      if (!runtime) {
        throw new Error(`未対応のランタイムです: ${customRecord.runtimeId}`);
      }
      const progressUrl = new URL(
        `${import.meta.env.BASE_URL}${runtime.progressDataPath}`,
        window.location.origin
      ).href;

      const fvScale = normalizeFvScale(customRecord.fvScale, DEFAULT_FV_SCALE);
      config = {
        id: customRecord.engineId,
        label: customRecord.name,
        scriptPath: runtime.scriptPath,
        factoryName: runtime.factoryName,
        evalDataPath: null,
        progressDataPath: runtime.progressDataPath,
        threads:
          Number.isInteger(threadsOverride) && threadsOverride >= 1
            ? threadsOverride
            : runtime.threads,
        fvScale,
        requiresMainScriptUrlOrBlob: Boolean(runtime.requiresMainScriptUrlOrBlob),
        isCustom: true,
        runtimeId: runtime.id,
        architecture: customRecord.architecture,
      };

      // Clone ArrayBuffer so transferring it to Worker never mutates shared references
      customEvalPayload = {
        nnBuffer: customRecord.nnBytes.slice(0),
        progressUrl,
        fvScale,
        label: customRecord.name,
        architecture: customRecord.architecture,
      };
    }
  } else {
    const baseCfg = ENGINE_CONFIGS[engineId] || ENGINE_CONFIGS.micro;
    config = {
      ...baseCfg,
      threads:
        Number.isInteger(threadsOverride) && threadsOverride >= 1
          ? threadsOverride
          : baseCfg.threads,
    };
  }

  if (signal?.aborted) {
    throw makeAbortError();
  }

  const scriptUrl = new URL(
    `${import.meta.env.BASE_URL}${config.scriptPath}`,
    window.location.origin
  ).href;
  const evalDataBaseUrl = config.evalDataPath
    ? new URL(
        `${import.meta.env.BASE_URL}${config.evalDataPath}/`,
        window.location.origin
      ).href
    : null;

  try {
    return await createWorkerTransport({
      engineId: config.id,
      config,
      scriptUrl,
      evalDataBaseUrl,
      customEvalPayload,
      timeoutMs,
      signal,
      onStage,
      onDiagnostic,
      onFatalError,
    });
  } catch (error) {
    if (
      signal?.aborted ||
      isOutOfMemoryError(error) ||
      error?.code !== 'nested-worker-unsupported'
    ) {
      throw error;
    }

    onDiagnostic(
      `分離Workerでのスレッド起動に非対応のため直接実行へ切り替えます: ${error.message}`
    );

    return createDirectTransport({
      config,
      scriptUrl,
      customEvalPayload,
      timeoutMs,
      signal,
      onStage,
      onDiagnostic,
    });
  }
}
