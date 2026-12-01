export const ENGINE_CONFIGS = Object.freeze({
  suishou: {
    label: '水匠',
    scriptPath: 'engine/sse42/yaneuraou.js',
    factoryName: 'YaneuraOu_sse42',
    evalDataPath: null,
    threads: 1,
    requiresMainScriptUrlOrBlob: true,
  },
  mini: {
    label: 'つようら王11mini',
    scriptPath: 'engine/tsuyouraou-mini/yaneuraou.js',
    factoryName: 'YaneuraOu_mini',
    evalDataPath: 'engine/tsuyouraou-mini/evaldata',
    threads: 4,
    requiresMainScriptUrlOrBlob: false,
  },
  micro: {
    label: 'つようら王11micro',
    scriptPath: 'engine/tsuyouraou-micro/yaneuraou.js',
    factoryName: 'YaneuraOu_micro',
    evalDataPath: 'engine/tsuyouraou-micro/evaldata',
    threads: 4,
    requiresMainScriptUrlOrBlob: false,
  },
});

export const ENGINE_STORAGE_KEY = 'browser-strategy-shogi-ai-engine';

const DEFAULT_TIMEOUT_MS = 30_000;
const EVAL_FILES = ['nn.bin', 'progress.bin', 'eval_options.txt', 'tag.json'];

const sharedScriptLoads = new Map();
const sharedEvalDataLoads = new Map();

export function getEngineId() {
  try {
    const saved = localStorage.getItem(ENGINE_STORAGE_KEY);
    return Object.hasOwn(ENGINE_CONFIGS, saved) ? saved : 'suishou';
  } catch {
    return 'suishou';
  }
}

export function isOutOfMemoryError(error) {
  const text = String(error?.message || error || '');
  return /out of memory|cannot enlarge memory|could not allocate|oom/i.test(text);
}

export function clearSharedEngineCaches() {
  sharedEvalDataLoads.clear();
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
    worker.postMessage({
      type: 'init',
      requestId,
      scriptUrl,
      factoryName: config.factoryName,
      evalDataBaseUrl,
      requiresMainScriptUrlOrBlob: Boolean(config.requiresMainScriptUrlOrBlob),
    });
  });

  if (signal?.aborted) {
    terminate();
    throw makeAbortError();
  }

  return {
    isolationMode: 'worker',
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

  if (config.evalDataPath) {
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
      const files = await loadEvalDataShared(config.evalDataPath);
      if (signal?.aborted) {
        terminateRawEngine(createdEngine, null);
        throw makeAbortError();
      }
      for (const { file, bytes } of files) {
        createdEngine.FS.writeFile(`/evaldata/${file}`, bytes);
        onDiagnostic(`評価ファイル読み込み成功: ${file} (${bytes.length} bytes)`);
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

  const normalizedId = Object.hasOwn(ENGINE_CONFIGS, engineId)
    ? engineId
    : 'suishou';
  const config = ENGINE_CONFIGS[normalizedId];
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
      engineId: normalizedId,
      config,
      scriptUrl,
      evalDataBaseUrl,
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
      timeoutMs,
      signal,
      onStage,
      onDiagnostic,
    });
  }
}
