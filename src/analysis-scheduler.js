export const PARALLEL_WORKER_COUNT = 2;
export const SINGLE_WORKER_COUNT = 1;
export const PARALLEL_CORE_MARGIN = 2;

/**
 * 実行環境から論理コア数を安全に取得します（Node環境でも動作します）。
 */
export function getDefaultHardwareConcurrency() {
  if (typeof globalThis !== 'undefined' && globalThis.navigator) {
    return globalThis.navigator.hardwareConcurrency;
  }

  return undefined;
}

/**
 * 論理コア数とエンジンのスレッド数から、使用するエンジン台数を自動判定します。
 * しきい値：threads * 2 + PARALLEL_CORE_MARGIN（水匠: 4, つようら王: 10）
 */
export function determineWorkerCount({
  threads = 1,
  hardwareConcurrency = getDefaultHardwareConcurrency(),
  positionCount = Infinity,
} = {}) {
  const normalizedThreads =
    Number.isInteger(threads) && threads >= 1 ? threads : 1;

  const requiredCores =
    normalizedThreads * PARALLEL_WORKER_COUNT + PARALLEL_CORE_MARGIN;

  const hasValidCores =
    typeof hardwareConcurrency === 'number' &&
    Number.isFinite(hardwareConcurrency) &&
    hardwareConcurrency >= 1;

  const availableCores = hasValidCores ? hardwareConcurrency : null;

  let maxWorkersByCore = SINGLE_WORKER_COUNT;
  let reason = 'unavailable';

  if (hasValidCores) {
    if (hardwareConcurrency >= requiredCores) {
      maxWorkersByCore = PARALLEL_WORKER_COUNT;
      reason = 'parallel';
    } else {
      maxWorkersByCore = SINGLE_WORKER_COUNT;
      reason = 'low-cores';
    }
  }

  let workerCount = maxWorkersByCore;

  if (Number.isInteger(positionCount) && positionCount >= 0) {
    if (positionCount === 0) {
      workerCount = 0;
    } else if (positionCount < workerCount) {
      workerCount = positionCount;

      if (maxWorkersByCore > SINGLE_WORKER_COUNT) {
        reason = 'single-position';
      }
    }
  }

  return {
    workerCount,
    maxWorkersByCore,
    requiredCores,
    hardwareConcurrency: availableCores,
    threads: normalizedThreads,
    reason,
  };
}

/**
 * 解析対象局面を手数昇順で管理するキュー（取り合い方式用）。
 */
export class PositionQueue {
  constructor(positions = []) {
    this.items = [...positions].sort((a, b) => a.ply - b.ply);
  }

  takeNext() {
    if (this.items.length === 0) {
      return null;
    }

    return this.items.shift();
  }

  requeue(position) {
    if (!position || !Number.isInteger(position.ply)) {
      return;
    }

    if (this.items.some((item) => item.ply === position.ply)) {
      return;
    }

    const insertIndex = this.items.findIndex(
      (item) => item.ply > position.ply
    );

    if (insertIndex === -1) {
      this.items.push(position);
    } else {
      this.items.splice(insertIndex, 0, position);
    }
  }

  get remaining() {
    return this.items.length;
  }

  isEmpty() {
    return this.items.length === 0;
  }
}

/**
 * 解析結果を「手数 → 結果」の Map で集約し、手数順配列を返します。
 */
export class ResultAggregator {
  constructor() {
    this.byPly = new Map();
  }

  set(result) {
    if (!result || !Number.isInteger(result.ply)) {
      throw new TypeError('解析結果には整数の ply が必要です。');
    }

    this.byPly.set(result.ply, result);
  }

  get(ply) {
    return this.byPly.get(ply);
  }

  has(ply) {
    return this.byPly.has(ply);
  }

  get size() {
    return this.byPly.size;
  }

  getByPlyMap() {
    return new Map(this.byPly);
  }

  toSortedArray() {
    return Array.from(this.byPly.values()).sort(
      (a, b) => a.ply - b.ply
    );
  }
}

/**
 * 複数エンジンによる取り合い方式の並列棋譜解析スケジューラ。
 */
export class AnalysisScheduler {
  constructor({
    positions,
    workerCount = SINGLE_WORKER_COUNT,
    createWorker,
    analyzePosition,
    disposeWorker = null,
    onProgress = () => {},
    onWorkerEvent = () => {},
  }) {
    if (!Array.isArray(positions)) {
      throw new TypeError('positions には配列を指定してください。');
    }

    if (typeof createWorker !== 'function') {
      throw new TypeError('createWorker 関数を指定してください。');
    }

    if (typeof analyzePosition !== 'function') {
      throw new TypeError('analyzePosition 関数を指定してください。');
    }

    this.queue = new PositionQueue(positions);
    this.aggregator = new ResultAggregator();
    this.totalPositions = this.queue.remaining;

    const normalizedCount =
      Number.isInteger(workerCount) && workerCount >= 1
        ? workerCount
        : SINGLE_WORKER_COUNT;

    this.workerCount =
      this.totalPositions === 0
        ? 0
        : Math.min(normalizedCount, this.totalPositions);

    this.createWorker = createWorker;
    this.analyzePosition = analyzePosition;
    this.disposeWorker =
      typeof disposeWorker === 'function' ? disposeWorker : null;
    this.onProgress = onProgress;
    this.onWorkerEvent = onWorkerEvent;

    this.workers = new Map();
    this.inFlight = new Map();
    this.waiters = new Set();

    this.started = false;
    this.running = false;
    this.cancelled = false;
    this.fatalError = null;
    this.stopPromise = null;

    this._resolveCancel = () => {};
    this.cancelPromise = new Promise((resolve) => {
      this._resolveCancel = resolve;
    });

    this._resolveWorkDone = () => {};
    this.workDonePromise = new Promise((resolve) => {
      this._resolveWorkDone = resolve;
    });
  }

  disposeWorkerSafely(workerState) {
    if (!workerState || workerState.disposed) return;

    const instance = workerState.instance;
    workerState.disposed = true;
    workerState.instance = null;

    if (!instance) return;

    try {
      if (this.disposeWorker) {
        this.disposeWorker(instance, workerState.index);
      } else if (typeof instance.dispose === 'function') {
        instance.dispose();
      }
    } catch {
      // 破棄処理での例外でスケジューラを止めない
    }
  }

  wakeWaiters() {
    for (const resolve of this.waiters) {
      resolve();
    }
    this.waiters.clear();
  }

  waitForQueueChange() {
    return new Promise((resolve) => {
      this.waiters.add(resolve);
    });
  }

  getActiveWorkerCount() {
    let count = 0;

    for (const workerState of this.workers.values()) {
      if (
        workerState.status === 'initializing' ||
        workerState.status === 'idle' ||
        workerState.status === 'analyzing'
      ) {
        count += 1;
      }
    }

    return count;
  }

  getFailedWorkerCount() {
    let count = 0;

    for (const workerState of this.workers.values()) {
      if (workerState.status === 'failed') {
        count += 1;
      }
    }

    return count;
  }

  hasLivingWorker() {
    return this.getActiveWorkerCount() > 0;
  }

  hasUnfinishedWork() {
    return !this.queue.isEmpty() || this.inFlight.size > 0;
  }

  checkWorkCompletion() {
    if (!this.hasUnfinishedWork()) {
      this._resolveWorkDone();
    }
  }

  handleWorkerFailure(workerState, error, failedPosition = null) {
    if (failedPosition) {
      this.queue.requeue(failedPosition);
    }

    workerState.status = 'failed';
    workerState.error = error;
    this.disposeWorkerSafely(workerState);

    try {
      this.onWorkerEvent({
        type: 'worker-failed',
        workerIndex: workerState.index,
        ply: failedPosition?.ply ?? null,
        error,
        activeWorkers: this.getActiveWorkerCount(),
      });
    } catch {
      // 通知コールバック側のエラーでスケジューラを止めない
    }

    if (!this.hasLivingWorker() && this.hasUnfinishedWork()) {
      this.fatalError = error;
    }

    this.wakeWaiters();
  }

  async runWorker(workerIndex) {
    const workerState = {
      index: workerIndex,
      instance: null,
      status: 'initializing',
      error: null,
      disposed: false,
    };

    this.workers.set(workerIndex, workerState);

    let worker;

    try {
      const createPromise = Promise.resolve().then(() =>
        this.createWorker(workerIndex)
      );

      const createResult = await Promise.race([
        createPromise,
        this.cancelPromise.then(() => ({ __cancelled: true })),
        this.workDonePromise.then(() => ({ __workDone: true })),
      ]);

      if (
        this.cancelled ||
        createResult?.__cancelled ||
        createResult?.__workDone
      ) {
        workerState.status = this.cancelled ? 'stopped' : 'done';
        createPromise
          .then((lateWorker) => {
            if (!lateWorker) return;
            workerState.instance = lateWorker;
            this.disposeWorkerSafely(workerState);
          })
          .catch(() => {});
        return;
      }

      worker = createResult;
      workerState.instance = worker;

      const initResult = await Promise.race([
        Promise.resolve()
          .then(() => worker.initialize())
          .then(
            () => ({ ok: true }),
            (error) => ({ ok: false, error })
          ),
        this.cancelPromise.then(() => ({ ok: false, cancelled: true })),
        this.workDonePromise.then(() => ({ ok: false, workDone: true })),
      ]);

      if (initResult.cancelled || this.cancelled) {
        workerState.status = 'stopped';
        this.disposeWorkerSafely(workerState);
        return;
      }

      if (initResult.workDone) {
        workerState.status = 'done';
        this.disposeWorkerSafely(workerState);
        return;
      }

      if (!initResult.ok) {
        this.handleWorkerFailure(workerState, initResult.error, null);
        return;
      }
    } catch (error) {
      if (this.cancelled) {
        workerState.status = 'stopped';
        this.disposeWorkerSafely(workerState);
        return;
      }

      this.handleWorkerFailure(workerState, error, null);
      return;
    }

    workerState.status = 'idle';

    try {
      this.onWorkerEvent({
        type: 'worker-ready',
        workerIndex,
        activeWorkers: this.getActiveWorkerCount(),
      });
    } catch {
      // 通知コールバック側のエラーでスケジューラを止めない
    }

    while (!this.cancelled) {
      const position = this.queue.takeNext();

      if (!position) {
        if (this.inFlight.size > 0) {
          await this.waitForQueueChange();
          continue;
        }

        break;
      }

      this.inFlight.set(workerIndex, position);
      workerState.status = 'analyzing';

      try {
        this.onWorkerEvent({
          type: 'position-start',
          workerIndex,
          ply: position.ply,
          activeWorkers: this.getActiveWorkerCount(),
        });
      } catch {
        // 通知コールバック側のエラーでスケジューラを止めない
      }

      try {
        const outcome = await this.analyzePosition(worker, position, {
          workerIndex,
          isCancelled: () => this.cancelled,
        });

        this.inFlight.delete(workerIndex);

        if (this.cancelled || outcome?.cancelled) {
          workerState.status = 'stopped';
          this.wakeWaiters();
          return;
        }

        const result = outcome?.result ?? outcome;

        if (result && Number.isInteger(result.ply)) {
          this.aggregator.set(result);
        }

        workerState.status = 'idle';
        this.checkWorkCompletion();
        this.wakeWaiters();

        this.onProgress({
          completedCount: this.aggregator.size,
          totalCount: this.totalPositions,
          lastPly: position.ply,
          workerIndex,
          activeWorkers: this.getActiveWorkerCount(),
          results: this.aggregator.toSortedArray(),
          resultsByPly: this.aggregator.getByPlyMap(),
        });
      } catch (error) {
        this.inFlight.delete(workerIndex);

        if (this.cancelled) {
          workerState.status = 'stopped';
          this.wakeWaiters();
          return;
        }

        this.handleWorkerFailure(workerState, error, position);
        return;
      }
    }

    workerState.status = this.cancelled ? 'stopped' : 'done';
    this.checkWorkCompletion();
  }

  async run() {
    if (this.started) {
      throw new Error('AnalysisScheduler は同じインスタンスを再実行できません。');
    }

    this.started = true;

    if (this.totalPositions === 0 || this.workerCount === 0) {
      this._resolveWorkDone();

      return {
        results: [],
        resultsByPly: new Map(),
        completedCount: 0,
        totalCount: 0,
        workerCount: 0,
        failedWorkers: 0,
        cancelled: false,
      };
    }

    this.running = true;

    try {
      const workerPromises = [];

      for (let index = 0; index < this.workerCount; index++) {
        workerPromises.push(this.runWorker(index));
      }

      await Promise.allSettled(workerPromises);

      if (this.fatalError && !this.cancelled) {
        throw this.fatalError;
      }

      return {
        results: this.aggregator.toSortedArray(),
        resultsByPly: this.aggregator.getByPlyMap(),
        completedCount: this.aggregator.size,
        totalCount: this.totalPositions,
        workerCount: this.workerCount,
        failedWorkers: this.getFailedWorkerCount(),
        cancelled: this.cancelled,
      };
    } finally {
      this.running = false;
    }
  }

  stop() {
    if (this.stopPromise) {
      return this.stopPromise;
    }

    this.cancelled = true;
    this._resolveCancel();
    this.wakeWaiters();

    const stopCalls = [];

    for (const workerState of this.workers.values()) {
      const instance = workerState.instance;

      if (instance && typeof instance.stop === 'function') {
        stopCalls.push(Promise.resolve().then(() => instance.stop()));
      }
    }

    this.stopPromise = Promise.allSettled(stopCalls);
    return this.stopPromise;
  }
}
