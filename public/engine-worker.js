'use strict';

(() => {
  const searchParams = (() => {
    try {
      return new URL(self.location.href).searchParams;
    } catch {
      return new URLSearchParams();
    }
  })();

  const scriptParam = searchParams.get('script') || '';

  // Emscripten pthreads (tsuyouraou-mini / micro) launch sub-workers using
  // _scriptName (which inherits this host worker's URL) and name="em-pthread-N".
  if (typeof self.name === 'string' && self.name.startsWith('em-pthread')) {
    if (!scriptParam) {
      throw new Error('pthread用エンジンスクリプトURLが指定されていません。');
    }

    const resolvedScript = new URL(scriptParam, self.location.href);
    if (resolvedScript.origin !== self.location.origin) {
      throw new Error('異なるオリジンのスクリプトは読み込めません。');
    }

    importScripts(resolvedScript.href);
    return;
  }

  const EVAL_FILES = ['nn.bin', 'progress.bin', 'eval_options.txt', 'tag.json'];

  let engineInstance = null;
  let loadedScriptUrl = null;
  let loadedFactoryName = null;
  let disposed = false;

  function isNestedWorkerError(error) {
    const text = String(error?.message || error || '');
    return /Worker is not defined|Can't find variable: Worker|SharedArrayBuffer|nested/i.test(
      text
    );
  }

  function postError(requestId, error, code = 'worker-error') {
    try {
      self.postMessage({
        type: 'error',
        requestId,
        code,
        message: error?.message || String(error),
      });
    } catch {
      // Worker終了直前の送信エラーは無視する
    }
  }

  function postStage(stage, message) {
    try {
      self.postMessage({ type: 'stage', stage, message });
    } catch {
      // ignore
    }
  }

  function postDiagnostic(message) {
    try {
      self.postMessage({ type: 'diagnostic', message });
    } catch {
      // ignore
    }
  }

  function isSameOriginUrl(rawUrl) {
    const parsed = new URL(rawUrl, self.location.href);
    if (parsed.origin !== self.location.origin) {
      throw new Error(`異なるオリジンのURLは許可されていません: ${rawUrl}`);
    }
    return parsed.href;
  }

  function terminateEngineInstance() {
    const target = engineInstance;
    engineInstance = null;

    if (target) {
      try {
        if (typeof target.terminate === 'function') {
          target.terminate();
        } else if (typeof target.postMessage === 'function') {
          target.postMessage('quit');
        }
      } catch {
        // ignore
      }

      for (const prop of [
        'wasmMemory',
        'buffer',
        'HEAP8',
        'HEAP16',
        'HEAP32',
        'HEAPU8',
        'HEAPU16',
        'HEAPU32',
        'HEAPF32',
        'HEAPF64',
        'FS',
        'PThread',
        'asm',
      ]) {
        try {
          if (prop in target) {
            target[prop] = null;
          }
        } catch {
          // ignore read-only module properties
        }
      }
    }

    if (loadedFactoryName) {
      try {
        self[loadedFactoryName] = undefined;
      } catch {
        // ignore
      }
      loadedFactoryName = null;
    }
    loadedScriptUrl = null;
  }

  async function loadEvalFiles(evalDataBaseUrl) {
    if (!engineInstance?.FS?.writeFile) {
      throw new Error('WASMのファイルシステムを利用できません。');
    }

    try {
      engineInstance.FS.stat('/evaldata');
    } catch {
      engineInstance.FS.mkdir('/evaldata');
    }

    const baseUrl = isSameOriginUrl(evalDataBaseUrl);
    const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;

    for (const file of EVAL_FILES) {
      if (disposed) return;

      const fileUrl = new URL(file, normalizedBase).href;
      const response = await fetch(fileUrl, { cache: 'no-store' });

      if (!response.ok) {
        throw new Error(
          `評価ファイルの取得に失敗しました: ${file} (HTTP ${response.status})`
        );
      }

      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length === 0) {
        throw new Error(`評価ファイルが空です: ${file}`);
      }

      if (disposed) return;

      engineInstance.FS.writeFile(`/evaldata/${file}`, bytes);
      postDiagnostic(`評価ファイル読み込み成功: ${file} (${bytes.length} bytes)`);
    }
  }

  async function handleInit(payload) {
    const {
      requestId,
      scriptUrl: rawScriptUrl,
      factoryName,
      evalDataBaseUrl,
      requiresMainScriptUrlOrBlob,
    } = payload;

    if (typeof SharedArrayBuffer === 'undefined') {
      const err = new Error('Worker内でSharedArrayBufferを利用できません。');
      err.code = 'nested-worker-unsupported';
      throw err;
    }

    if (typeof Worker === 'undefined') {
      const err = new Error(
        'このブラウザのWorker内では追加スレッドを起動できません。'
      );
      err.code = 'nested-worker-unsupported';
      throw err;
    }

    const scriptUrl = isSameOriginUrl(rawScriptUrl);

    if (!loadedScriptUrl) {
      postStage('loading-script', 'エンジンのJavaScriptを読み込んでいます。');
      importScripts(scriptUrl);
      loadedScriptUrl = scriptUrl;
      loadedFactoryName = factoryName;
    }

    if (disposed) return;

    const factory = self[factoryName];
    if (typeof factory !== 'function') {
      throw new Error(`エンジン初期化関数(${factoryName})が見つかりません。`);
    }

    postStage('loading-wasm', 'WASMを初期化しています。');

    const moduleOptions = {
      locateFile: (file) => new URL(file, scriptUrl).href,
    };

    if (requiresMainScriptUrlOrBlob) {
      moduleOptions.mainScriptUrlOrBlob = scriptUrl;
    }

    try {
      engineInstance = await factory(moduleOptions);
    } catch (error) {
      if (isNestedWorkerError(error) && !/out of memory/i.test(String(error))) {
        error.code = 'nested-worker-unsupported';
      }
      throw error;
    }

    if (disposed) {
      terminateEngineInstance();
      return;
    }

    if (
      typeof engineInstance?.postMessage !== 'function' ||
      typeof engineInstance?.addMessageListener !== 'function'
    ) {
      throw new Error('エンジンとのUSI通信機能を利用できません。');
    }

    if (evalDataBaseUrl) {
      postStage('loading-evaldata', 'エンジンの評価データを読み込んでいます。');
      await loadEvalFiles(evalDataBaseUrl);
    }

    if (disposed) {
      terminateEngineInstance();
      return;
    }

    engineInstance.addMessageListener((line) => {
      if (disposed) return;
      self.postMessage({
        type: 'usi-line',
        line: String(line),
      });
    });

    self.postMessage({
      type: 'init-ok',
      requestId,
    });
  }

  self.addEventListener('error', (event) => {
    if (disposed) return;
    const msg =
      event?.error?.message ||
      event?.message ||
      'エンジンWorkerで実行時エラーが発生しました。';
    self.postMessage({
      type: 'fatal-error',
      message: msg,
    });
  });

  self.addEventListener('unhandledrejection', (event) => {
    if (disposed) return;
    const reason = event?.reason;
    const msg = reason?.message || String(reason || 'Unhandled rejection');
    self.postMessage({
      type: 'fatal-error',
      message: msg,
    });
  });

  self.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'init') {
      handleInit(data).catch((error) => {
        postError(data.requestId, error, error?.code || 'init-error');
      });
      return;
    }

    if (data.type === 'usi-command') {
      if (disposed || !engineInstance) return;
      try {
        engineInstance.postMessage(String(data.command));
      } catch (error) {
        self.postMessage({
          type: 'fatal-error',
          message: error?.message || String(error),
        });
      }
      return;
    }

    if (data.type === 'dispose') {
      disposed = true;
      terminateEngineInstance();
      try {
        self.postMessage({
          type: 'disposed',
          requestId: data.requestId ?? null,
        });
      } catch {
        // ignore
      }
      try {
        self.close();
      } catch {
        // ignore
      }
    }
  });
})();
