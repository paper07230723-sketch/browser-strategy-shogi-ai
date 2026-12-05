import {
  ENGINE_CONFIGS,
  clearSharedEngineCaches,
  createEngineTransport,
  getEngineId,
  isOutOfMemoryError,
} from './engine-client.js';
import { BUILTIN_MICRO_ID, isCustomEngineId } from './eval-store.js';

const TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 10_000;

function normalizeEngineSelection(engineId) {
  if (Object.hasOwn(ENGINE_CONFIGS, engineId) || isCustomEngineId(engineId)) {
    return engineId;
  }
  return BUILTIN_MICRO_ID;
}

function cleanupEngineInstance(engine, messageListener, { immediate = false } = {}) {
  if (!engine) return Promise.resolve();

  try {
    if (messageListener && typeof engine.removeMessageListener === 'function') {
      engine.removeMessageListener(messageListener);
    }
  } catch {
    // 破棄時のリスナー解除失敗は無視する
  }

  try {
    if (!immediate && typeof engine.disposeAsync === 'function') {
      return engine.disposeAsync().catch(() => {});
    }
    if (typeof engine.terminate === 'function') {
      engine.terminate();
    }
  } catch {
    // Worker破棄失敗は無視する
  }

  return Promise.resolve();
}

function parseInfo(line) {
  if (/\b(?:lowerbound|upperbound)\b/.test(line)) return null;

  const depth = line.match(/\bdepth\s+(\d+)\b/);
  const multiPv = line.match(/\bmultipv\s+(\d+)\b/);
  const score = line.match(/\bscore\s+(cp|mate)\s+(-?\d+)\b/);
  const pv = line.match(/\bpv\s+(.+)$/);

  // MultiPVの第1候補以外は使用しない
  if (multiPv && Number(multiPv[1]) !== 1) return null;

  // 評価値を含まないinfo行は解析結果として扱わない
  if (!score) return null;

  const depthValue = depth ? Number(depth[1]) : null;
  const scoreValue = Number(score[2]);

  if (!Number.isSafeInteger(scoreValue)) return null;

  if (
    depthValue !== null &&
    (!Number.isSafeInteger(depthValue) || depthValue < 0)
  ) {
    return null;
  }

  return {
    depth: depthValue,
    score: {
      type: score[1],
      value: scoreValue,
    },
    pv: pv ? pv[1].trim().split(/\s+/) : [],
    raw: line,
  };
}

/** 解析画面専用。importしただけではエンジンを起動しません。 */
export class AnalysisEngine {
  constructor({ engineId = getEngineId(), onStatus = () => {}, onInfo = () => {} } = {}) {
    this.engineId = normalizeEngineSelection(engineId);
    this.resolvedConfig = ENGINE_CONFIGS.micro;
    this.onStatus = onStatus;
    this.onInfo = onInfo;
    this.engine = null;
    this.messageListener = null;
    this.initAbortController = null;
    this.ready = false;
    this.disposed = false;
    this.phase = 'idle';
    this.initializing = null;
    this.handshake = null;
    this.search = null;
  }

  report(stage, message = '') {
    if (this.disposed) return;

    try {
      this.onStatus({ stage, message, engineId: this.engineId });
    } catch (error) {
      console.error('解析エンジンの状態通知に失敗しました:', error);
    }
  }

  initialize() {
    if (this.disposed) {
      return Promise.reject(new Error('エンジンは破棄済みです。'));
    }
    if (this.ready) return Promise.resolve();
    if (this.initializing) return this.initializing;
    if (this.phase === 'error') {
      return Promise.reject(new Error('エンジンを再初期化できません。解析画面を開き直してください。'));
    }

    this.initializing = this.initializeInternal().catch((error) => {
      cleanupEngineInstance(this.engine, this.messageListener);
      this.engine = null;
      this.messageListener = null;
      this.ready = false;

      if (!this.disposed) {
        this.phase = 'error';
        this.report('error', error?.message || String(error));
      }

      throw error;
    }).finally(() => {
      this.initializing = null;
    });

    return this.initializing;
  }

  async initializeInternal() {
    const abortController = new AbortController();
    this.initAbortController = abortController;

    let createdEngine = null;
    try {
      createdEngine = await createEngineTransport({
        engineId: this.engineId,
        fallbackToBuiltin: false,
        timeoutMs: TIMEOUT_MS,
        signal: abortController.signal,
        onStage: (stage, message) => {
          this.report(stage, message);
        },
        onFatalError: (error) => {
          this.handleFatalWorkerError(error);
        },
      });
    } finally {
      if (this.initAbortController === abortController) {
        this.initAbortController = null;
      }
    }

    if (this.disposed) {
      cleanupEngineInstance(createdEngine, null);
      throw new Error('エンジン初期化中に破棄されました。');
    }

    this.engine = createdEngine;
    this.resolvedConfig = createdEngine.engineConfig || ENGINE_CONFIGS.micro;

    this.messageListener = (line) => this.handleMessage(line);
    this.engine.addMessageListener(this.messageListener);
    this.report('handshake', 'USI通信を初期化しています。');
    await this.startHandshake();

    if (this.disposed) {
      throw new Error('エンジン初期化中に破棄されました。');
    }

    this.ready = true;
    this.phase = 'idle';
    this.report('ready', `${this.resolvedConfig.label}の準備が完了しました。`);
  }

  handleFatalWorkerError(error) {
    if (this.disposed) return;

    const normalizedError =
      error instanceof Error ? error : new Error(String(error));

    if (this.handshake) {
      this.phase = 'error';
      const handshake = this.handshake;
      this.handshake = null;
      handshake.reject(normalizedError);
      return;
    }

    if (this.search) {
      this.failSearch(this.search, normalizedError);
      return;
    }

    this.ready = false;
    this.phase = 'error';
    cleanupEngineInstance(this.engine, this.messageListener);
    this.engine = null;
    this.messageListener = null;
    this.report('error', normalizedError.message);
  }

  startHandshake() {
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.handshake = null;
        if (!this.disposed) {
          this.phase = 'error';
        }
        reject(new Error('USI初期化の応答が30秒以内に返りませんでした。'));
      }, TIMEOUT_MS);

      this.handshake = {
        resolve: () => {
          window.clearTimeout(timer);
          this.handshake = null;
          resolve();
        },
        reject: (error) => {
          window.clearTimeout(timer);
          this.handshake = null;
          reject(error);
        },
      };

      this.phase = 'usi';
      try {
        this.engine.postMessage('usi');
      } catch (error) {
        this.handshake?.reject(error);
      }
    });
  }

  handleMessage(rawLine) {
    const line = String(rawLine).trim();
    if (!line || this.disposed || this.phase === 'error' || this.phase === 'disposed') return;

    if (this.phase === 'usi' && line === 'usiok') {
      this.phase = 'waiting-ready';
      const config = this.resolvedConfig || ENGINE_CONFIGS.micro;
      const fvScale = Number.isFinite(Number(config.fvScale))
        ? Math.round(Number(config.fvScale))
        : 24;
      try {
        this.engine.postMessage('setoption name USI_Hash value 16');
        this.engine.postMessage(`setoption name Threads value ${config.threads || 4}`);
        this.engine.postMessage('setoption name EvalDir value evaldata');
        this.engine.postMessage(`setoption name FV_SCALE value ${fvScale}`);
        this.engine.postMessage('setoption name MinimumThinkingTime value 1');
        this.engine.postMessage('setoption name RoundUpToFullSecond value false');
        this.engine.postMessage('isready');
      } catch (error) {
        this.handshake?.reject(error);
        this.phase = 'error';
      }
      return;
    }

    if (this.phase === 'waiting-ready' && line === 'readyok') {
      this.phase = 'idle';
      this.handshake?.resolve();
      return;
    }

    const search = this.search;
    if (!search) return;

    if (line.startsWith('info ')) {
      const info = parseInfo(line);

      if (info) {
        const previousDepth = search.lastInfo?.depth ?? -1;
        const nextDepth = info.depth ?? -1;

        // 有効な評価値を保持し、浅い探索結果で上書きしない
        if (!search.lastInfo || nextDepth >= previousDepth) {
          search.lastInfo = info;

          try {
            search.onInfo(info);
          } catch (error) {
            console.error('解析情報の通知に失敗しました:', error);
          }
        }
      }

      return;
    }

    if (line.startsWith('bestmove')) {
      const match = line.match(/^bestmove\s+(\S+)(?:\s+ponder\s+(\S+))?/);
      const result = {
        bestmove: match?.[1] && !['(none)', 'resign', 'win'].includes(match[1]) ? match[1] : null,
        ponder: match?.[2] || null,
        cancelled: search.cancelled,
        info: search.lastInfo,
        raw: line,
      };

      window.clearTimeout(search.timeoutId);
      window.clearTimeout(search.stopTimer);
      this.search = null;
      this.phase = 'idle';
      search.resolve(result);
      this.report('ready', '局面の解析が終了しました。');
    }
  }

  analyze(positionCommand, thinkSeconds, { onInfo = this.onInfo } = {}) {
    if (this.disposed || !this.ready || this.phase !== 'idle') {
      return Promise.reject(new Error('解析エンジンの準備が完了していません。'));
    }
    if (typeof positionCommand !== 'string' || !/^position\s+(?:startpos|sfen)\b/.test(positionCommand.trim())) {
      return Promise.reject(new Error('局面コマンドの形式が正しくありません。'));
    }

    const seconds = Number(thinkSeconds);
    if (![1, 3, 5].includes(seconds)) {
      return Promise.reject(new Error('解析時間は1秒・3秒・5秒から選択してください。'));
    }

    let resolveSearch;
    let rejectSearch;
    const promise = new Promise((resolve, reject) => {
      resolveSearch = resolve;
      rejectSearch = reject;
    });
    const search = {
      resolve: resolveSearch,
      reject: rejectSearch,
      onInfo,
      promise,
      lastInfo: null,
      cancelled: false,
      timeoutId: null,
      stopTimer: null,
    };

    this.search = search;
    this.phase = 'thinking';
    this.report('thinking', `${seconds}秒間、局面を解析しています。`);
    search.timeoutId = window.setTimeout(() => {
      this.requestStop(search, '解析の応答が遅れているため停止を要求しています。');
    }, seconds * 1000 + TIMEOUT_MS);

    try {
      this.engine.postMessage(positionCommand.trim());
      this.engine.postMessage(`go movetime ${seconds * 1000}`);
    } catch (error) {
      this.failSearch(search, error);
    }
    return promise;
  }

  requestStop(search, message) {
    if (this.disposed || this.search !== search) return;
    window.clearTimeout(search.timeoutId);
    search.cancelled = true;
    this.report('stopping', message);
    try {
      this.engine.postMessage('stop');
    } catch (error) {
      this.failSearch(search, error);
      return;
    }
    search.stopTimer = window.setTimeout(() => {
      if (this.disposed || this.search !== search) return;
      this.failSearch(
        search,
        new Error('エンジンが停止応答を返しませんでした。解析画面を開き直してください。')
      );
    }, STOP_TIMEOUT_MS);
  }

  stop() {
    const search = this.search;
    if (!search || this.disposed) return Promise.resolve(null);
    this.requestStop(search, '解析を停止しています。');
    return search.promise;
  }

  failSearch(search, error) {
    if (this.search !== search) return;
    window.clearTimeout(search.timeoutId);
    window.clearTimeout(search.stopTimer);
    this.search = null;
    this.ready = false;
    this.phase = 'error';
    cleanupEngineInstance(this.engine, this.messageListener);
    this.engine = null;
    this.messageListener = null;
    search.reject(error);
  }

  dispose(reason = 'エンジンを破棄しました。') {
    if (this.disposed) return;

    this.disposed = true;
    this.ready = false;
    this.phase = 'disposed';

    if (this.initAbortController) {
      try {
        this.initAbortController.abort();
      } catch {
        // ignore
      }
      this.initAbortController = null;
    }

    if (this.handshake) {
      const handshake = this.handshake;
      this.handshake = null;
      handshake.reject(new Error(reason));
    }

    if (this.search) {
      const search = this.search;
      this.search = null;
      window.clearTimeout(search.timeoutId);
      window.clearTimeout(search.stopTimer);
      search.cancelled = true;
      search.resolve({
        bestmove: null,
        ponder: null,
        cancelled: true,
        info: search.lastInfo,
        raw: '',
      });
    }

    this.disposePromise = cleanupEngineInstance(this.engine, this.messageListener);
    this.engine = null;
    this.messageListener = null;
    this.initializing = null;
  }

  disposeAsync(reason = 'エンジンを破棄しました。') {
    this.dispose(reason);
    return this.disposePromise || Promise.resolve();
  }
}

export {
  ENGINE_CONFIGS,
  clearSharedEngineCaches,
  getEngineId,
  isOutOfMemoryError,
};
