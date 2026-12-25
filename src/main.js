import './style.css';
import { pieceTypeToStringForBoard } from 'tsshogi';
import {
  ENGINE_CONFIGS,
  ENGINE_STORAGE_KEY,
  clearSharedEngineCaches,
  createEngineTransport,
  getEngineId,
  isOutOfMemoryError,
  loadAllEngineOptions,
} from './engine-client.js';
import { createEvalManagerModal } from './eval-manager-modal.js';
import {
  BUILTIN_MICRO_ID,
  isCustomEngineId,
  subscribeEvalStoreChanges,
} from './eval-store.js';
import {
  ANALYSIS_RELOAD_STATE_KEY,
  SAMPLE_GAME_KIF,
  STANDARD_STARTPOS_SFEN,
  buildPositionCommand,
  createInitialGameRecord,
  createRecordFromSfen,
  decodeKifuFileBuffer,
  deleteSavedKifuEntry,
  exportRecordToKif,
  extractMovesUpToCurrentPly,
  formatSavedKifuTimestamp,
  loadSavedKifus,
  parseKifuInput,
  saveKifuEntry,
} from './kifu-io.js';
import {
  DEFAULT_STRATEGY_ID,
  MIGISHIKEN_CONFIG,
  STRATEGY_OPTIONS,
  normalizeStrategyId,
} from './strategy/config.js';
import {
  hasAnyGuideMoveInCandidates,
  planStrategySearch,
  selectStrategicMove,
} from './strategy/selector.js';

const app = document.querySelector('#app');

let record = createInitialGameRecord();

const pieceNames = {
  pawn: '歩',
  lance: '香',
  knight: '桂',
  silver: '銀',
  gold: '金',
  bishop: '角',
  rook: '飛',
  king: '玉',
  promPawn: 'と',
  promLance: '杏',
  promKnight: '圭',
  promSilver: '全',
  horse: '馬',
  dragon: '龍'
};

const handTypes = [
  'rook', 'bishop', 'gold', 'silver', 'knight', 'lance', 'pawn'
];

const PROMOTED_PIECE_TYPES = new Set([
  'promPawn',
  'promLance',
  'promKnight',
  'promSilver',
  'horse',
  'dragon',
]);

const HOSHI_SQUARE_KEYS = new Set(['2,2', '2,5', '5,2', '5,5']);

let selectedSquare = null;
let selectedHandPiece = null;
let pendingPromotion = null;
let message = '先手の番です。動かす駒を選んでください。';
let selectedThinkTime = '1秒';

const GAME_SESSION_STORAGE_KEY = 'browser-strategy-shogi-ai-session';
const APP_SETTINGS_STORAGE_KEY =
  'browser-strategy-shogi-ai-settings';

const VALID_THINK_TIMES = [
  '0秒', '1秒', '2秒', '3秒', '4秒', '5秒',
];

function loadAppSettings() {
  try {
    const saved = JSON.parse(
      localStorage.getItem(APP_SETTINGS_STORAGE_KEY)
    );

    return {
      playerColor:
        saved?.playerColor === 'white' ? 'white' : 'black',
      thinkTime:
        VALID_THINK_TIMES.includes(saved?.thinkTime)
          ? saved.thinkTime
          : '1秒',
      strategy: normalizeStrategyId(saved?.strategy),
    };
  } catch {
    return {
      playerColor: 'black',
      thinkTime: '1秒',
      strategy: DEFAULT_STRATEGY_ID,
    };
  }
}

function saveAppSettings() {
  try {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        playerColor,
        thinkTime: selectedThinkTime,
        strategy: selectedStrategyId,
      })
    );
    return true;
  } catch (error) {
    console.error('対局設定の保存に失敗しました:', error);
    return false;
  }
}

const savedAppSettings = loadAppSettings();

selectedThinkTime = savedAppSettings.thinkTime;

const ENGINE_SWITCH_COOLDOWN_MS = 350;

let selectedEngineId = getEngineId();
let availableEngineOptions = [
  {
    id: BUILTIN_MICRO_ID,
    label: 'つようら王11micro（標準）',
    shortLabel: 'つようら王11micro',
    isCustom: false,
  },
];
let selectedStrategyId = savedAppSettings.strategy;
let gameStarted = false;
let playerColor = savedAppSettings.playerColor;
let engine = null;
let engineMessageListener = null;
let engineInitToken = 0;
let engineInitAbortController = null;
let engineSwitchTimer = null;
let engineSwitching = false;
let activeDisposePromise = Promise.resolve();
let engineReady = false;
let aiThinking = false;
let engineStage = 'loading';
let engineStatusText = 'AIエンジン：接続準備中';
let aiStatusText = 'AIの初期化中';
let evaluationText = '—';
let evaluationPerspectiveSign = 1;
let evaluationDepth = -1;
let appliedMultiPv = 1;
let activeAiSearch = null;
let moveHistory = [];
let ignoreNextBestmove = false;
let gameOver = false;
let gamePaused = false;
let pauseRequested = false;
let resumeRequestedAfterInit = false;
let pauseWatchdog = null;
let diagnosticsOpen = false;
let kifuInputText = '';
let kifuSaveTitle = '';
let kifuNotice = null;
let savedKifus = loadSavedKifus();
let hasLoadedKifu = false;

function terminateRawEngine(targetEngine, listener = null, { immediate = false } = {}) {
  if (!targetEngine) return Promise.resolve();

  try {
    if (listener && typeof targetEngine.removeMessageListener === 'function') {
      targetEngine.removeMessageListener(listener);
    }
  } catch {
    // リスナー解除エラーは無視する
  }

  try {
    if (!immediate && typeof targetEngine.disposeAsync === 'function') {
      return Promise.resolve(targetEngine.disposeAsync()).catch(() => {
        // Worker破棄エラーは無視する
      });
    }

    if (typeof targetEngine.terminate === 'function') {
      targetEngine.terminate();
    }
  } catch {
    // Worker破棄エラーは無視する
  }

  return Promise.resolve();
}

function disposeEngine({ immediate = false } = {}) {
  engineInitToken += 1;

  if (engineSwitchTimer !== null) {
    window.clearTimeout(engineSwitchTimer);
    engineSwitchTimer = null;
  }

  if (engineInitAbortController) {
    try {
      engineInitAbortController.abort();
    } catch {
      // ignore
    }
    engineInitAbortController = null;
  }

  if (pauseWatchdog !== null) {
    clearTimeout(pauseWatchdog);
    pauseWatchdog = null;
  }

  const currentEngine = engine;
  const currentListener = engineMessageListener;
  engine = null;
  engineMessageListener = null;

  const disposeTask = terminateRawEngine(currentEngine, currentListener, { immediate });
  clearSharedEngineCaches();

  engineReady = false;
  aiThinking = false;
  pauseRequested = false;
  ignoreNextBestmove = false;
  appliedMultiPv = 1;
  activeAiSearch = null;
  engineStage = 'disposed';

  activeDisposePromise = activeDisposePromise
    .catch(() => {})
    .then(() => disposeTask);

  return activeDisposePromise;
}
function savePausedGameSession() {
  const session = {
    version: 1,
    initialSfen: record.initialPosition.sfen,
    moves: [...moveHistory],
    playerColor,
    thinkTime: selectedThinkTime,
    engineId: selectedEngineId,
    strategy: selectedStrategyId,
    gameStarted: true,
    gamePaused: true,
  };

  try {
    localStorage.setItem(
      GAME_SESSION_STORAGE_KEY,
      JSON.stringify(session)
    );
    return true;
  } catch (error) {
    console.error('対局状態の保存に失敗しました:', error);
    return false;
  }
}

function loadPausedGameSession() {
  try {
    const raw = localStorage.getItem(GAME_SESSION_STORAGE_KEY);
    if (!raw) return null;

    const session = JSON.parse(raw);

    const validMoves =
      Array.isArray(session?.moves) &&
      session.moves.length <= 512 &&
      session.moves.every(
        (usi) =>
          typeof usi === 'string' &&
          /^(?:[1-9][a-i][1-9][a-i]\+?|[PLNSGBR]\*[1-9][a-i])$/.test(usi)
      );

    const validInitialSfen =
      session?.initialSfen === undefined ||
      (typeof session.initialSfen === 'string' &&
        session.initialSfen.trim().length > 0);

    const validStrategy =
      session?.strategy === undefined ||
      Object.hasOwn(STRATEGY_OPTIONS, session.strategy);

    const validEngineId =
      Object.hasOwn(ENGINE_CONFIGS, session?.engineId) ||
      isCustomEngineId(session?.engineId);

    if (
      session?.version !== 1 ||
      session.gameStarted !== true ||
      session.gamePaused !== true ||
      !validMoves ||
      !validInitialSfen ||
      !['black', 'white'].includes(session.playerColor) ||
      !VALID_THINK_TIMES.includes(session.thinkTime) ||
      !validEngineId ||
      !validStrategy
    ) {
      return null;
    }

    return session;
  } catch (error) {
    console.warn('保存された対局状態を読み込めません:', error);
    return null;
  }
}

function clearPausedGameSession() {
  try {
    localStorage.removeItem(GAME_SESSION_STORAGE_KEY);
    return true;
  } catch (error) {
    console.error('保存された対局状態の削除に失敗しました:', error);
    return false;
  }
}
function restorePausedGameSession() {
  const session = loadPausedGameSession();
  if (!session) return false;

  try {
    record = session.initialSfen
      ? createRecordFromSfen(session.initialSfen)
      : createInitialGameRecord();

    for (const usi of session.moves) {
      const move = record.position.createMoveByUSI(usi);

      if (!move || !record.append(move)) {
        throw new Error(`棋譜を再生できません: ${usi}`);
      }
    }

    moveHistory = [...session.moves];
    hasLoadedKifu =
      session.initialSfen !== undefined &&
      session.initialSfen !== STANDARD_STARTPOS_SFEN;
    playerColor = session.playerColor;
    selectedThinkTime = session.thinkTime;
    selectedEngineId = session.engineId;
    selectedStrategyId = normalizeStrategyId(session.strategy);

    gameStarted = true;
    gamePaused = true;
    pauseRequested = false;
    resumeRequestedAfterInit = false;
    aiThinking = false;
    engineReady = false;
    engine = null;
    engineStage = 'idle';

    clearSelection();

    message =
      '対局中断中です。エンジンを変更するか「対局再開」を押してください。';
    engineStatusText = 'AIエンジン：停止中';
    aiStatusText = '対局中断中';

    return true;
  } catch (error) {
    console.error('対局状態の復元に失敗しました:', error);

    record = createInitialGameRecord();
    moveHistory = [];
    hasLoadedKifu = false;
    gameStarted = false;
    gamePaused = false;
    pauseRequested = false;

    clearPausedGameSession();

    message =
      '保存された対局を復元できませんでした。新しい対局を開始してください。';

    return false;
  }
}
let gameOverTitle = '';
let gameOverDetail = '';

// 現在の手番に合法手が残っているか調べる
function hasLegalMove() {
  const position = record.position;
  const squares = position.board.squares;

  // 盤上の駒を移動する手を調べる
  for (let row = 0; row < 9; row++) {
    for (let col = 0; col < 9; col++) {
      const piece = squares[row * 9 + col];

      if (!piece || piece.color !== position.color) {
        continue;
      }

      const from = squareName(row, col);

      for (let toRow = 0; toRow < 9; toRow++) {
        for (let toCol = 0; toCol < 9; toCol++) {
          if (row === toRow && col === toCol) {
            continue;
          }

          const to = squareName(toRow, toCol);

          const normalMove =
            position.createMoveByUSI(from + to);

          if (
            normalMove &&
            position.isValidMove(normalMove)
          ) {
            return true;
          }

          const promotedMove =
            position.createMoveByUSI(from + to + '+');

          if (
            promotedMove &&
            position.isValidMove(promotedMove)
          ) {
            return true;
          }
        }
      }
    }
  }

  // 持ち駒を打つ手を調べる
  const dropLetters = {
    rook: 'R',
    bishop: 'B',
    gold: 'G',
    silver: 'S',
    knight: 'N',
    lance: 'L',
    pawn: 'P'
  };

  const hand = position.hand(position.color);

  for (const type of handTypes) {
    if (hand.count(type) <= 0) {
      continue;
    }

    for (let row = 0; row < 9; row++) {
      for (let col = 0; col < 9; col++) {
        if (squares[row * 9 + col]) {
          continue;
        }

        const usi =
          `${dropLetters[type]}*${squareName(row, col)}`;

        const move = position.createMoveByUSI(usi);

        if (move && position.isValidMove(move)) {
          return true;
        }
      }
    }
  }

  return false;
}

// 勝敗を確定する
function finishGame(winnerSource) {
  gameOver = true;
  gameStarted = false;
  aiThinking = false;
  engineStage = 'idle';
  gamePaused = false;
  pauseRequested = false;
  resumeRequestedAfterInit = false;
  clearPausedGameSession();

if (pauseWatchdog !== null) {
  clearTimeout(pauseWatchdog);
  pauseWatchdog = null;
}

  gameOverTitle =
    winnerSource === 'human'
      ? 'プレイヤーの勝ち'
      : 'AIの勝ち';

  gameOverDetail = '指せる手がありません。';

  clearSelection();

  message = gameOverTitle;
  setEngineStatus('AIエンジン：対局終了');
  setAIStatus('対局終了');

  addDiagnostic(`対局終了：${gameOverTitle}`);

  render();
}

// 終了画面から対局設定に戻る
function returnToGameSetup() {
  record = createInitialGameRecord();
  moveHistory = [];
  hasLoadedKifu = false;
  kifuNotice = null;
  setEvaluationText('—');

  clearSelection();

  gameOver = false;
  gameOverTitle = '';
  gameOverDetail = '';
  gameStarted = false;
  aiThinking = false;
  engineStage = 'idle';
  gamePaused = false;
  pauseRequested = false;
  resumeRequestedAfterInit = false;
  clearPausedGameSession();

if (pauseWatchdog !== null) {
  clearTimeout(pauseWatchdog);
  pauseWatchdog = null;
}

  message =
    '先手・後手を選んで「対局を開始」を押してください。';

  setAIStatus('対局開始待ち');
  render();
}
// 投了：対局開始前の状態に戻す
function resignGame() {
  if (!gameStarted || gamePaused || pauseRequested || gameOver) return;

  // AIが思考中なら停止し、遅れて届いた指し手を無視する
  if (aiThinking && engine) {
    ignoreNextBestmove = true;

    try {
      engine.postMessage('stop');
    } catch (error) {
      ignoreNextBestmove = false;
    }
  }

  aiThinking = false;
  activeAiSearch = null;
  engineStage = 'idle';
  gamePaused = false;
  pauseRequested = false;
  resumeRequestedAfterInit = false;
  setEvaluationText('—');
  clearPausedGameSession();

if (pauseWatchdog !== null) {
  clearTimeout(pauseWatchdog);
  pauseWatchdog = null;
}
  record = createInitialGameRecord();
  moveHistory = [];
  hasLoadedKifu = false;
  kifuNotice = null;
  clearSelection();
  gameStarted = false;

  message = '投了しました。先手・後手を選んで再び対局を開始できます。';
  setAIStatus('投了により対局終了');
  render();
}

// 待った：直前の人間とAIの着手を取り消す
function takeBack() {
  if (
  !gameStarted ||
  gamePaused ||
  pauseRequested ||
  aiThinking ||
  pendingPromotion ||
  gameOver
) {
  return;
}

  // 初期局面と同じ手番なら最低2手、逆手番なら初手も含めて最低3手必要
  const minimumMoves =
    record.initialPosition.color === playerColor ? 2 : 3;

  if (moveHistory.length < minimumMoves) {
    message = 'まだ取り消せる着手がありません。';
    render();
    return;
  }

  // 直前の2手を除いた棋譜を作る
  const movesToKeep = moveHistory.slice(0, -2);

  record.clear();

  // 初期局面から、残す棋譜を再生して盤面を復元する
  for (const usi of movesToKeep) {
    const move = record.position.createMoveByUSI(usi);

    if (!move || !record.append(move)) {
      record = createInitialGameRecord();
      moveHistory = [];
      hasLoadedKifu = false;
      clearSelection();
      gameStarted = false;

      message = '盤面を復元できなかったため、対局を初期状態に戻しました。';
      setAIStatus('待った処理に失敗');
      render();
      return;
    }
  }

  moveHistory = movesToKeep;
  setEvaluationText('—');
  clearSelection();

  message = '直前のプレイヤーとAIの着手を取り消しました。';
  setAIStatus('待ったを適用しました');
  render();
}
// === 診断ログ関連（完成後に削除可能） START ===
const DIAGNOSTIC_STORAGE_KEY =
  'browser-strategy-shogi-ai-diagnostics-v1';

function loadDiagnosticState() {
  try {
    const saved = JSON.parse(
      window.localStorage.getItem(DIAGNOSTIC_STORAGE_KEY) || 'null'
    );

    if (
      saved &&
      Number.isInteger(saved.bootCount) &&
      Array.isArray(saved.entries)
    ) {
      return saved;
    }
  } catch (error) {
    // 保存データを読み込めない場合は新規に開始する。
  }

  return {
    bootCount: 0,
    entries: []
  };
}

const diagnosticState = loadDiagnosticState();
diagnosticState.bootCount += 1;

function addDiagnostic(message) {
  const time = new Date().toLocaleTimeString('ja-JP', {
    hour12: false
  });

  diagnosticState.entries.push(
    `[起動${diagnosticState.bootCount} ${time}] ${message}`
  );

  // 直近16件だけを保持する。
  diagnosticState.entries =
    diagnosticState.entries.slice(-16);

  try {
    window.localStorage.setItem(
      DIAGNOSTIC_STORAGE_KEY,
      JSON.stringify(diagnosticState)
    );
  } catch (error) {
    // 保存できなくても、現在の画面には表示する。
  }

  const logElement = document.querySelector('#diagnostic-log');

  if (logElement) {
    logElement.textContent =
      diagnosticState.entries.join('\n');
  }
}

const navigationEntry =
  performance.getEntriesByType('navigation')[0];

addDiagnostic(
  `ページ起動; 種別=${navigationEntry?.type ?? '不明'}; ` +
  `クロスオリジン分離=${window.crossOriginIsolated}; ` +
  `SharedArrayBuffer=${typeof SharedArrayBuffer}; ` +
  `Service Worker=${
    navigator.serviceWorker?.controller
      ? 'controllerあり'
      : 'controllerなし'
  }`
);
// === 診断ログ関連（完成後に削除可能） END ===

function setEngineStatus(text) {
  engineStatusText = text;
  const summaryElement = document.querySelector('#engine-status-summary');
  if (summaryElement) summaryElement.textContent = text;

  const diagnosticElement = document.querySelector('#engine-status');
  if (diagnosticElement) diagnosticElement.textContent = text;
}

function formatStrategyStatusLabel() {
  const label = STRATEGY_OPTIONS[selectedStrategyId]?.label ?? '指定なし';
  if (selectedStrategyId !== 'none' && selectedThinkTime === '0秒') {
    return `${label}（0秒のため通常探索）`;
  }
  return label;
}

function getLastMoveDisplayText() {
  if (moveHistory.length === 0) return '—';
  const currentMove = record.current?.displayText;
  if (currentMove && currentMove !== '開始局面') {
    return currentMove;
  }
  return moveHistory[moveHistory.length - 1];
}

function renderMoveInformationHtml() {
  const plyCount = moveHistory.length;
  return `
    <h2 class="panel-heading">対局情報</h2>
    <dl class="info-list">
      <div class="info-row">
        <dt>手数</dt>
        <dd class="tabular-nums">${plyCount}手</dd>
      </div>
      <div class="info-row">
        <dt>直前の手</dt>
        <dd class="tabular-nums">${getLastMoveDisplayText()}</dd>
      </div>
      <div class="info-row">
        <dt>評価値（先手視点・歩=100）</dt>
        <dd class="tabular-nums"><span id="evaluation-value">${evaluationText}</span></dd>
      </div>
    </dl>
  `;
}

function setAIStatus(text) {
  aiStatusText = text;
  const element = document.querySelector('#move-information');

  if (element) {
    element.innerHTML = renderMoveInformationHtml();
  }
}

function setEvaluationText(text) {
  evaluationText = text;
  const element = document.querySelector('#evaluation-value');

  if (element) {
    element.textContent = text;
  }
}

function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function squareName(row, col) {
  return `${9 - col}${String.fromCharCode(97 + row)}`;
}

function parseUsiSquare(fileChar, rankChar) {
  const file = Number(fileChar);
  const row = rankChar.charCodeAt(0) - 97;
  const col = 9 - file;
  if (
    !Number.isInteger(file) ||
    file < 1 ||
    file > 9 ||
    row < 0 ||
    row > 8 ||
    col < 0 ||
    col > 8
  ) {
    return null;
  }
  return { row, col };
}

function getLastMoveCoordinates() {
  if (moveHistory.length === 0) return null;
  const usi = moveHistory[moveHistory.length - 1];
  if (typeof usi !== 'string') return null;

  const boardMoveMatch = usi.match(/^([1-9])([a-i])([1-9])([a-i])(\+)?$/);
  if (boardMoveMatch) {
    const from = parseUsiSquare(boardMoveMatch[1], boardMoveMatch[2]);
    const to = parseUsiSquare(boardMoveMatch[3], boardMoveMatch[4]);
    if (!from || !to) return null;
    return {
      from,
      to,
      isDrop: false,
      promoted: Boolean(boardMoveMatch[5]),
    };
  }

  const dropMoveMatch = usi.match(/^[PLNSGBR]\*([1-9])([a-i])$/);
  if (dropMoveMatch) {
    const to = parseUsiSquare(dropMoveMatch[1], dropMoveMatch[2]);
    if (!to) return null;
    return {
      from: null,
      to,
      isDrop: true,
      promoted: false,
    };
  }

  return null;
}

function getPiece(row, col) {
  return record.position.board.squares[row * 9 + col];
}

function isCurrentPlayerPiece(piece) {
  return piece && piece.color === record.position.color;
}

function currentPlayerName() {
  return record.position.color === 'black' ? '先手' : '後手';
}

function handFor(color) {
  return record.position.hand(color);
}

function clearSelection() {
  selectedSquare = null;
  selectedHandPiece = null;
  pendingPromotion = null;
}

function getSelectedLegalMoveSquares() {
  const legalTargets = new Set();

  if (
    !gameStarted ||
    gamePaused ||
    pauseRequested ||
    gameOver ||
    aiThinking ||
    pendingPromotion ||
    record.position.color !== playerColor
  ) {
    return legalTargets;
  }

  const position = record.position;
  const squares = position.board.squares;

  if (selectedHandPiece) {
    const dropLetters = {
      rook: 'R',
      bishop: 'B',
      gold: 'G',
      silver: 'S',
      knight: 'N',
      lance: 'L',
      pawn: 'P',
    };
    const letter = dropLetters[selectedHandPiece];

    if (!letter || handFor(playerColor).count(selectedHandPiece) <= 0) {
      return legalTargets;
    }

    for (let row = 0; row < 9; row++) {
      for (let col = 0; col < 9; col++) {
        if (squares[row * 9 + col]) {
          continue;
        }

        const move = position.createMoveByUSI(
          `${letter}*${squareName(row, col)}`
        );

        if (move && position.isValidMove(move)) {
          legalTargets.add(`${row},${col}`);
        }
      }
    }

    return legalTargets;
  }

  if (selectedSquare) {
    const movingPiece = getPiece(selectedSquare.row, selectedSquare.col);
    if (!isCurrentPlayerPiece(movingPiece)) {
      return legalTargets;
    }

    const from = squareName(selectedSquare.row, selectedSquare.col);

    for (let toRow = 0; toRow < 9; toRow++) {
      for (let toCol = 0; toCol < 9; toCol++) {
        if (toRow === selectedSquare.row && toCol === selectedSquare.col) {
          continue;
        }

        const targetPiece = squares[toRow * 9 + toCol];
        if (targetPiece && targetPiece.color === position.color) {
          continue;
        }

        const to = squareName(toRow, toCol);
        const normalMove = position.createMoveByUSI(from + to);
        if (normalMove && position.isValidMove(normalMove)) {
          legalTargets.add(`${toRow},${toCol}`);
          continue;
        }

        const promotedMove = position.createMoveByUSI(from + to + '+');
        if (promotedMove && position.isValidMove(promotedMove)) {
          legalTargets.add(`${toRow},${toCol}`);
        }
      }
    }
  }

  return legalTargets;
}

function finishMove() {
  clearSelection();
  message = `${currentPlayerName()}の番です。動かす駒を選んでください。`;
  render();
}

function commitMove(move, usi, source = 'human') {
  if (gamePaused || pauseRequested) {
  return false;
}
  if (!move || !record.position.isValidMove(move)) {
    message = 'その手は指せません。別のマスを選んでください。';
    render();
    return false;
  }

  if (!record.append(move)) {
    message = 'その手を記録できませんでした。';
    render();
    return false;
  }

  moveHistory.push(usi);

  // 着手後、次の手番に合法手がなければ対局終了
  if (!hasLegalMove()) {
    finishGame(source);
    return true;
  }

  finishMove();

  // プレイヤーの着手後は、AIに応手させる
  if (source === 'human' && engineReady && gameStarted) {
    requestAiMove();
  }

  return true;
}

function moveFromSquare(fromRow, fromCol, toRow, toCol, promote) {
  const from = squareName(fromRow, fromCol);
  const to = squareName(toRow, toCol);
  const usi = from + to + (promote ? '+' : '');
  const move = record.position.createMoveByUSI(usi);
  return commitMove(move, usi);
}

function isPromotablePiece(piece) {
  return piece && [
    'pawn', 'lance', 'knight', 'silver', 'bishop', 'rook'
  ].includes(piece.type);
}

function canPromote(fromRow, toRow, piece) {
  if (!isPromotablePiece(piece)) return false;

  // tsshogiではblackが先手、whiteが後手。
  const zoneReached = piece.color === 'black'
    ? fromRow <= 2 || toRow <= 2
    : fromRow >= 6 || toRow >= 6;

  return zoneReached;
}

function mustPromote(toRow, piece) {
  if (!piece) return false;

  // 先手（black）は盤面の上方向へ進む。
  if (piece.color === 'black') {
    if (piece.type === 'pawn' || piece.type === 'lance') {
      return toRow === 0;
    }
    if (piece.type === 'knight') {
      return toRow <= 1;
    }
  }

  // 後手（white）は盤面の下方向へ進む。
  if (piece.color === 'white') {
    if (piece.type === 'pawn' || piece.type === 'lance') {
      return toRow === 8;
    }
    if (piece.type === 'knight') {
      return toRow >= 7;
    }
  }

  return false;
}
function completePause() {
  if (pauseWatchdog !== null) {
    clearTimeout(pauseWatchdog);
    pauseWatchdog = null;
  }

  pauseRequested = false;
  aiThinking = false;
  activeAiSearch = null;
  engineStage = 'idle';
  gamePaused = true;

  clearSelection();

  if (!savePausedGameSession()) {
    gamePaused = false;

    message = '対局状態を保存できませんでした。中断を取り消します。';
    setEngineStatus('AIエンジン：対局を継続');
    setAIStatus('保存失敗');

    render();

    if (engineReady && record.position.color !== playerColor) {
      requestAiMove();
    }

    return false;
  }

  message = '対局を中断しました。エンジンを変更するか、対局を再開できます。';
  setEngineStatus('AIエンジン：停止確認済み');
  setAIStatus('対局中断中');

  render();
  return true;
}

function pauseGame() {
  if (!gameStarted || gameOver || gamePaused) return;

  clearSelection();

  if (!aiThinking) {
    completePause();
    return;
  }

  if (!engine) {
    message = 'エンジンの停止を確認できません。';
    render();
    return;
  }

  pauseRequested = true;
  message = 'AIエンジンの停止を待っています。';

  try {
    engine.postMessage('stop');
  } catch (error) {
  pauseRequested = false;
  message = `停止指示に失敗しました：${error.message}`;
  setEngineStatus('AIエンジン：停止指示失敗');
  render();
  return;
}

  if (pauseWatchdog !== null) {
    clearTimeout(pauseWatchdog);
  }

  pauseWatchdog = window.setTimeout(() => {
  if (!pauseRequested) return;

  pauseRequested = false;
  pauseWatchdog = null;

  message =
    '停止応答がありません。AIの思考は継続中です。「対局を中断」を押して再試行してください。';

  setEngineStatus('AIエンジン：停止応答待ち（再試行可能）');
  render();
}, 15000);

  render();
}
function resumeGame() {
  if (!gameStarted || !gamePaused || gameOver) return;

  if (!engineReady || !engine) {
  if (resumeRequestedAfterInit) return;

  resumeRequestedAfterInit = true;
    message = 'エンジンを起動しています。';
    setEngineStatus('AIエンジン：再接続中');
    setAIStatus('対局再開準備中');
    render();

    void startEngineSafely({ resumePausedGame: true });
    return;
  }

  if (!clearPausedGameSession()) {
  resumeRequestedAfterInit = false;
  message = '保存データを削除できないため、再開を中止しました。';
  render();
  return;
}

  if (pauseWatchdog !== null) {
    clearTimeout(pauseWatchdog);
    pauseWatchdog = null;
  }

  gamePaused = false;
  pauseRequested = false;
  resumeRequestedAfterInit = false;

  message = `${currentPlayerName()}の番です。`;

  setEngineStatus('AIエンジン：接続成功');
  setAIStatus('対局再開');

  if (record.position.color !== playerColor) {
    requestAiMove();
  } else {
    render();
  }
}
function handleSquareClick(row, col) {
  if (gameOver || gamePaused || pauseRequested) return;
  if (!gameStarted) {
  message = engineReady
    ? '「AIの初手を開始」を押してください。'
    : 'AIエンジンの準備中です。';

  render();
  return;
}
  if (aiThinking || record.position.color !== playerColor) {
  message = aiThinking
    ? 'AIの思考中です。'
    : 'AIの番です。応手をお待ちください。';

  render();
  return;
}
  if (pendingPromotion) return;

  const piece = getPiece(row, col);

  if (selectedHandPiece) {
    if (piece) {
      if (isCurrentPlayerPiece(piece)) {
        message = '持ち駒を打つ場合は空いているマスを選んでください。';
        render();
      }
      return;
    }

      const usiPiece = {
        pawn: 'P',
        lance: 'L',
        knight: 'N',
        silver: 'S',
        gold: 'G',
        bishop: 'B',
        rook: 'R'
      }[selectedHandPiece];

      const usi = `${usiPiece}*${squareName(row, col)}`;
      const move = record.position.createMoveByUSI(usi);
    commitMove(move,usi);
    return;
  }

    if (!selectedSquare) {
    if (isCurrentPlayerPiece(piece)) {
      selectedSquare = { row, col };
      message = '移動先のマスを選んでください。';
    } else {
      message = '動かす側の駒を選んでください。';
    }
    render();
    return;
  }

  if (selectedSquare.row === row && selectedSquare.col === col) {
    clearSelection();
    message = '駒の選択を解除しました。';
    render();
    return;
  }

  if (isCurrentPlayerPiece(piece)) {
    selectedSquare = { row, col };
    message = '移動先のマスを選んでください。';
    render();
    return;
  }

  const from = selectedSquare;
  const movingPiece = getPiece(from.row, from.col);

  if (!movingPiece) {
    clearSelection();
    render();
    return;
  }

    const fromSquare = squareName(from.row, from.col);
  const toSquare = squareName(row, col);

  if (canPromote(from.row, row, movingPiece)) {
    const normalMove = record.position.createMoveByUSI(
      fromSquare + toSquare
    );
    const promotedMove = record.position.createMoveByUSI(
      fromSquare + toSquare + '+'
    );

    const normalValid =
      normalMove != null &&
      record.position.isValidMove(normalMove);

    const promoteValid =
      promotedMove != null &&
      record.position.isValidMove(promotedMove);

    if (promoteValid) {
      pendingPromotion = {
        from,
        to: { row, col },
        normalValid
      };

      message = normalValid
        ? '成りますか？'
        : 'この移動では成る必要があります。';

      render();
      return;
    }
  }

  moveFromSquare(
    from.row,
    from.col,
    row,
    col,
    mustPromote(row, movingPiece)
  );
}

function selectHandPiece(color, type) {
  if (
  !gameStarted ||
  gamePaused ||
  pauseRequested ||
  aiThinking ||
  gameOver
) {
  return;
}
  if (color !== record.position.color) {
    message = '自分の番の持ち駒を選んでください。';
    render();
    return;
  }

  if (handFor(color).count(type) <= 0) return;

// 選択中の持ち駒をもう一度押したら選択解除
if (selectedHandPiece === type) {
  selectedHandPiece = null;
  message = '持ち駒の選択を解除しました。';
  render();
  return;
}

  selectedSquare = null;
  selectedHandPiece = type;
  pendingPromotion = null;
  message = `${pieceNames[type]}を打つ場所を選んでください。`;
  render();
}

function createHand(color, label, { isOpponent = false } = {}) {
  const isActiveTurn =
    gameStarted &&
    !gamePaused &&
    !gameOver &&
    record.position.color === color;
  const roleLabel = color === playerColor ? 'あなた' : 'AI';

  const section = makeElement(
    'section',
    `hand-area ${isOpponent ? 'hand-area--opponent' : 'hand-area--player'}${isActiveTurn ? ' is-active-turn' : ''}`
  );

  const header = makeElement('div', 'hand-header');
  header.appendChild(
    makeElement('h3', 'hand-title', `${label}（${roleLabel}）の持ち駒`)
  );
  if (isActiveTurn) {
    header.appendChild(makeElement('span', 'hand-turn-indicator', '手番'));
  }
  section.appendChild(header);

  const pieces = makeElement('div', 'hand-pieces');
  const hand = handFor(color);
  let hasPiece = false;

  for (const type of handTypes) {
    const count = hand.count(type);
    if (count <= 0) continue;

    hasPiece = true;
    const button = makeElement('button', 'hand-piece');
    button.type = 'button';
    button.setAttribute(
      'aria-label',
      `${label}の持ち駒 ${pieceNames[type]} ${count}枚`
    );
    button.disabled =
      color !== record.position.color ||
      color !== playerColor ||
      !gameStarted ||
      gamePaused ||
      pauseRequested ||
      aiThinking ||
      gameOver;

    if (selectedHandPiece === type && color === record.position.color) {
      button.classList.add('selected');
    }

    const komaChip = makeElement(
      'span',
      'hand-piece-koma',
      pieceNames[type]
    );
    komaChip.setAttribute('aria-hidden', 'true');
    const countSpan = makeElement('span', 'hand-piece-count tabular-nums', `×${count}`);
    button.appendChild(komaChip);
    button.appendChild(countSpan);

    button.addEventListener('click', () => selectHandPiece(color, type));
    pieces.appendChild(button);
  }

  if (!hasPiece) {
    pieces.appendChild(makeElement('span', 'empty-hand', '持ち駒なし'));
  }

  section.appendChild(pieces);
  return section;
}

function createBoard() {
  const board = makeElement('div', 'board');

  // 後手を選んだ場合は盤面を180度回転する
  if (playerColor === 'white') {
    board.classList.add('flipped');
  }

  const squares = record.position.board.squares;
  const lastMove = getLastMoveCoordinates();
  const legalMoveSquares = getSelectedLegalMoveSquares();

  for (let row = 0; row < 9; row++) {
    for (let col = 0; col < 9; col++) {
      const square = makeElement('button', 'square');
      square.type = 'button';

      const piece = squares[row * 9 + col];
      const isSelected =
        selectedSquare &&
        selectedSquare.row === row &&
        selectedSquare.col === col;
      const isLegalMove = legalMoveSquares.has(`${row},${col}`);
      const isLastTo =
        lastMove &&
        lastMove.to.row === row &&
        lastMove.to.col === col;
      const isLastFrom =
        lastMove &&
        lastMove.from &&
        lastMove.from.row === row &&
        lastMove.from.col === col;

      square.disabled =
        !gameStarted ||
        gamePaused ||
        pauseRequested ||
        gameOver ||
        aiThinking ||
        record.position.color !== playerColor;

      if (isSelected) {
        square.classList.add('selected');
      }
      if (isLastTo) {
        square.classList.add('last-move-to');
        if (lastMove.isDrop) {
          square.classList.add('last-move-drop');
        }
      }
      if (isLastFrom) {
        square.classList.add('last-move-from');
      }
      if (isLegalMove) {
        square.classList.add('legal-move');
        if (piece) {
          square.classList.add('legal-capture');
        }
      }

      const pieceName = piece
        ? (pieceNames[piece.type] ?? pieceTypeToStringForBoard(piece.type))
        : null;

      const labelParts = [`${9 - col}筋 ${row + 1}段`];
      if (piece) {
        labelParts.push(`${piece.color === 'black' ? '先手' : '後手'}の${pieceName}`);
      } else {
        labelParts.push('空き');
      }
      if (isLegalMove) {
        labelParts.push(piece ? '取れる駒（移動可能）' : '移動可能マス');
      }
      if (isLastTo) {
        labelParts.push('直前の移動先');
      } else if (isLastFrom) {
        labelParts.push('直前の移動元');
      }
      square.setAttribute('aria-label', labelParts.join(' '));

      if (HOSHI_SQUARE_KEYS.has(`${row},${col}`)) {
        const hoshi = makeElement('span', 'board-hoshi');
        hoshi.setAttribute('aria-hidden', 'true');
        square.appendChild(hoshi);
      }

      if (isLegalMove && !piece) {
        const legalMarker = makeElement('span', 'legal-move-marker');
        legalMarker.setAttribute('aria-hidden', 'true');
        square.appendChild(legalMarker);
      } else if (isLastFrom && !piece) {
        const fromMarker = makeElement('span', 'last-from-marker');
        fromMarker.setAttribute('aria-hidden', 'true');
        square.appendChild(fromMarker);
      }

      if (piece) {
        const pieceWrap = makeElement(
          'span',
          `piece-wrap${piece.color === 'white' ? ' gote' : ''}`
        );
        const pieceElement = makeElement(
          'span',
          `piece${PROMOTED_PIECE_TYPES.has(piece.type) ? ' is-promoted' : ''}`,
          pieceName
        );
        pieceWrap.appendChild(pieceElement);
        square.appendChild(pieceWrap);
      }

      square.addEventListener('click', () => handleSquareClick(row, col));
      board.appendChild(square);
    }
  }

  return board;
}

function createBoardFrame(boardArea) {
  const frame = makeElement('div', 'board-frame');

  const files =
    playerColor === 'white'
      ? ['1', '2', '3', '4', '5', '6', '7', '8', '9']
      : ['9', '8', '7', '6', '5', '4', '3', '2', '1'];

  const ranks =
    playerColor === 'white'
      ? ['九', '八', '七', '六', '五', '四', '三', '二', '一']
      : ['一', '二', '三', '四', '五', '六', '七', '八', '九'];

  const filesRow = makeElement('div', 'board-files');
  filesRow.setAttribute('aria-hidden', 'true');
  for (const f of files) {
    filesRow.appendChild(makeElement('span', 'board-coord-file', f));
  }

  const corner = makeElement('div', 'board-coord-corner');
  corner.setAttribute('aria-hidden', 'true');

  const ranksCol = makeElement('div', 'board-ranks');
  ranksCol.setAttribute('aria-hidden', 'true');
  for (const r of ranks) {
    ranksCol.appendChild(makeElement('span', 'board-coord-rank', r));
  }

  frame.appendChild(filesRow);
  frame.appendChild(corner);
  frame.appendChild(boardArea);
  frame.appendChild(ranksCol);

  return frame;
}

function getTurnStatusSummary() {
  if (gameOver) {
    return { label: '対局終了', tone: 'ended' };
  }
  if (gamePaused) {
    return { label: '対局中断中', tone: 'paused' };
  }
  if (pauseRequested) {
    return { label: '中断待機中', tone: 'paused' };
  }
  if (!gameStarted) {
    return { label: '対局準備中', tone: 'idle' };
  }
  if (aiThinking) {
    return { label: 'AI思考中', tone: 'thinking' };
  }
  if (record.position.color === playerColor) {
    return { label: `あなたの手番（${currentPlayerName()}）`, tone: 'player' };
  }
  return { label: `AIの手番（${currentPlayerName()}）`, tone: 'ai' };
}

function confirmLeaveDuringGame(event) {
  if (gameStarted && !gamePaused && !gameOver) {
    const shouldLeave = window.confirm(
      '対局中です。別ページに移動すると現在の対局は保存されず終了します。移動しますか？'
    );
    if (!shouldLeave) {
      event.preventDefault();
    }
  }
}

function createTopBar() {
  const header = makeElement('header', 'game-topbar');
  const inner = makeElement('div', 'game-topbar-inner');

  const brand = makeElement('a', 'topbar-brand home-link');
  brand.href = './index.html';
  brand.addEventListener('click', confirmLeaveDuringGame);
  const brandMark = makeElement('span', 'topbar-brand-mark', '将');
  brandMark.setAttribute('aria-hidden', 'true');
  brand.appendChild(brandMark);
  brand.appendChild(makeElement('span', 'topbar-brand-title', '戦型指定型将棋AI'));

  const nav = makeElement('nav', 'topbar-nav');
  nav.setAttribute('aria-label', 'メインナビゲーション');

  const homeNav = makeElement('a', 'topbar-nav-link', 'ホーム');
  homeNav.href = './index.html';
  homeNav.addEventListener('click', confirmLeaveDuringGame);

  const gameNav = makeElement('a', 'topbar-nav-link is-active', 'AI対局');
  gameNav.href = './game.html';
  gameNav.setAttribute('aria-current', 'page');

  const analysisNav = makeElement('a', 'topbar-nav-link', '棋譜解析');
  analysisNav.href = './analysis.html';
  analysisNav.addEventListener('click', confirmLeaveDuringGame);

  const aiMatchNav = makeElement('a', 'topbar-nav-link', 'AI対AI対局');
  aiMatchNav.href = './ai-match.html';
  aiMatchNav.addEventListener('click', confirmLeaveDuringGame);

  nav.appendChild(homeNav);
  nav.appendChild(gameNav);
  nav.appendChild(aiMatchNav);
  nav.appendChild(analysisNav);

  const actionLink = makeElement('a', 'topbar-action', '← ホームに戻る');
  actionLink.href = './index.html';
  actionLink.addEventListener('click', confirmLeaveDuringGame);

  inner.appendChild(brand);
  inner.appendChild(nav);
  inner.appendChild(actionLink);
  header.appendChild(inner);

  return header;
}

// === 診断ログUI（完成後に削除可能） START ===
function createDiagnosticSection() {
  const section = makeElement('section', 'diagnostic-section');
  section.setAttribute('data-diagnostic-section', '');

  const details = makeElement('details', 'diagnostic-details');
  details.open = diagnosticsOpen;
  details.addEventListener('toggle', () => {
    diagnosticsOpen = details.open;
  });

  const summary = makeElement(
    'summary',
    'diagnostic-summary',
    'システム診断・開発ログ（クリックで開閉）'
  );
  details.appendChild(summary);

  const body = makeElement('div', 'status diagnostic-body');
  body.innerHTML = `
    <div class="diagnostic-grid">
      <p id="browser-status"></p>
      <p id="base-status"></p>
      <p id="engine-status">${engineStatusText}</p>
      <p id="isolation-status"></p>
      <p id="wasm-status"></p>
      <p id="diagnostic-boot"></p>
    </div>
    <pre id="diagnostic-log" class="diagnostic-log"></pre>
  `;

  details.appendChild(body);
  section.appendChild(details);
  return section;
}

function syncDiagnosticSection() {
  const browserStatus = document.querySelector('#browser-status');
  if (browserStatus) {
    browserStatus.textContent =
      `ブラウザ：${navigator.userAgent.includes('Safari') ? 'Safari系ブラウザ' : '確認済み'}`;
  }

  const baseStatus = document.querySelector('#base-status');
  if (baseStatus) {
    baseStatus.textContent = `ページベース：${import.meta.env.BASE_URL}`;
  }

  const isolationStatus = document.querySelector('#isolation-status');
  if (isolationStatus) {
    isolationStatus.textContent =
      `クロスオリジン分離：${window.crossOriginIsolated ? '有効' : '無効'}`;
  }

  const wasmStatus = document.querySelector('#wasm-status');
  if (wasmStatus) {
    wasmStatus.textContent =
      `SharedArrayBuffer：${typeof SharedArrayBuffer !== 'undefined' ? '利用可能' : '利用不可'}`;
  }

  const diagnosticBoot = document.querySelector('#diagnostic-boot');
  if (diagnosticBoot) {
    diagnosticBoot.textContent =
      `起動回数（保存データ）：${diagnosticState.bootCount}`;
  }

  const diagnosticLog = document.querySelector('#diagnostic-log');
  if (diagnosticLog) {
    diagnosticLog.textContent = diagnosticState.entries.join('\n');
  }
}
// === 診断ログUI（完成後に削除可能） END ===

function createApp() {
  const pageShell = makeElement('div', 'game-page-shell');
  pageShell.appendChild(createTopBar());

  const container = makeElement('main', 'container');
  const workspace = makeElement('div', 'game-workspace');

  // --- 左カラム：持ち駒台 ＋ 座標付き将棋盤 ---
  const boardColumn = makeElement('div', 'board-column');

  if (playerColor === 'white') {
    boardColumn.appendChild(createHand('black', '先手', { isOpponent: true }));
  } else {
    boardColumn.appendChild(createHand('white', '後手', { isOpponent: true }));
  }

  const boardArea = makeElement('div', 'board-area');
  boardArea.appendChild(createBoard());

  if (gameOver) {
    const overlay = makeElement('section', 'game-over-overlay');
    overlay.setAttribute('role', 'status');
    overlay.setAttribute('aria-live', 'assertive');

    overlay.appendChild(makeElement('h2', 'game-over-title', gameOverTitle));
    overlay.appendChild(makeElement('p', 'game-over-detail', gameOverDetail));

    const overlayActions = makeElement('div', 'game-over-actions');

    const saveAfterGameButton = makeElement(
      'button',
      'game-over-save-button',
      'この棋譜を保存'
    );
    saveAfterGameButton.type = 'button';
    saveAfterGameButton.addEventListener('click', handleSaveCurrentKifu);

    const returnButton = makeElement(
      'button',
      'game-over-button',
      '対局設定に戻る'
    );
    returnButton.type = 'button';
    returnButton.addEventListener('click', returnToGameSetup);

    overlayActions.appendChild(saveAfterGameButton);
    overlayActions.appendChild(returnButton);
    overlay.appendChild(overlayActions);
    boardArea.appendChild(overlay);
  }

  if (pendingPromotion) {
    const choices = makeElement('div', 'promotion-choices');
    choices.appendChild(makeElement('span', 'promotion-label', '成りを選択'));

    const buttonsRow = makeElement('div', 'promotion-buttons');
    const promoteButton = makeElement('button', 'promotion-btn-promote', '成る');
    promoteButton.type = 'button';
    promoteButton.addEventListener('click', () => {
      const pending = pendingPromotion;
      pendingPromotion = null;
      moveFromSquare(
        pending.from.row,
        pending.from.col,
        pending.to.row,
        pending.to.col,
        true
      );
    });
    buttonsRow.appendChild(promoteButton);

    if (pendingPromotion.normalValid) {
      const normalButton = makeElement('button', 'promotion-btn-normal', '成らない');
      normalButton.type = 'button';
      normalButton.addEventListener('click', () => {
        const pending = pendingPromotion;
        pendingPromotion = null;
        moveFromSquare(
          pending.from.row,
          pending.from.col,
          pending.to.row,
          pending.to.col,
          false
        );
      });
      buttonsRow.appendChild(normalButton);
    }

    const cancelButton = makeElement('button', 'promotion-btn-cancel', 'キャンセル');
    cancelButton.type = 'button';
    cancelButton.addEventListener('click', () => {
      clearSelection();
      message = '駒の移動をキャンセルしました。';
      render();
    });
    buttonsRow.appendChild(cancelButton);

    choices.appendChild(buttonsRow);
    boardArea.appendChild(choices);
  }

  boardColumn.appendChild(createBoardFrame(boardArea));

  if (playerColor === 'white') {
    boardColumn.appendChild(createHand('white', '後手', { isOpponent: false }));
  } else {
    boardColumn.appendChild(createHand('black', '先手', { isOpponent: false }));
  }

  const boardLegend = makeElement('div', 'board-legend');
  boardLegend.innerHTML = `
    <span class="legend-item"><span class="legend-swatch legend-swatch--to" aria-hidden="true"></span>1手前の移動先</span>
    <span class="legend-item"><span class="legend-swatch legend-swatch--from" aria-hidden="true"></span>移動前のマス</span>
    <span class="legend-item"><span class="legend-swatch legend-swatch--selected" aria-hidden="true"></span>選択中</span>
    <span class="legend-item"><span class="legend-swatch legend-swatch--legal" aria-hidden="true"></span>移動可能マス</span>
  `;
  boardColumn.appendChild(boardLegend);

  // --- 右カラム：手番バナー・操作ボタン・対局情報・対局設定 ---
  const controlColumn = makeElement('aside', 'control-column');

  const statusActionCard = makeElement('section', 'panel-card status-action-card');
  const turnSummary = getTurnStatusSummary();
  const turnBanner = makeElement('div', `turn-banner is-${turnSummary.tone}`);
  turnBanner.appendChild(makeElement('div', 'turn-state-label', turnSummary.label));
  turnBanner.appendChild(makeElement('p', 'move-message', message));
  statusActionCard.appendChild(turnBanner);

  const startAiButton = makeElement(
    'button',
    `start-ai-button${gameStarted && !gamePaused ? ' is-pause-mode' : ''}`,
    gameStarted
      ? (gamePaused ? '対局再開' : '対局を中断')
      : '対局を開始'
  );
  startAiButton.type = 'button';
  startAiButton.disabled =
    gameOver ||
    engineSwitching ||
    ignoreNextBestmove ||
    resumeRequestedAfterInit ||
    (gameStarted
      ? pauseRequested
      : (!engineReady || aiThinking));

  startAiButton.addEventListener('click', () => {
    if (gameOver || engineSwitching) return;

    if (gameStarted) {
      if (gamePaused) {
        resumeGame();
      } else if (!pauseRequested) {
        pauseGame();
      }
      return;
    }

    if (!engineReady || aiThinking || ignoreNextBestmove) return;

    if (record.current.ply < record.length) {
      record.removeNextMove();
      moveHistory = extractMovesUpToCurrentPly(record);
    }

    if (!hasLegalMove()) {
      kifuNotice = {
        text: 'この局面は合法手がありません。手数を戻すか、別の棋譜を読み込んでください。',
        tone: 'error',
      };
      message = 'この局面は合法手がありません。手数を戻すか、初期局面に戻してください。';
      render();
      return;
    }

    setEvaluationText('—');
    gameStarted = true;

    if (record.position.color === playerColor) {
      message = `${playerColor === 'black' ? '先手' : '後手'}の番です。駒を選んでください。`;
      render();
      return;
    }

    message = 'AIが手を考えています。';
    render();
    requestAiMove();
  });
  statusActionCard.appendChild(startAiButton);

  const secondaryActions = makeElement('div', 'secondary-actions');

  const waitButton = makeElement('button', 'wait-button', '待った');
  waitButton.type = 'button';
  waitButton.disabled =
    !gameStarted ||
    gamePaused ||
    pauseRequested ||
    aiThinking ||
    pendingPromotion ||
    moveHistory.length < (record.initialPosition.color === playerColor ? 2 : 3) ||
    gameOver;
  waitButton.addEventListener('click', takeBack);
  secondaryActions.appendChild(waitButton);

  const resignButton = makeElement('button', 'resign-button', '投了');
  resignButton.type = 'button';
  resignButton.disabled =
    !gameStarted ||
    gamePaused ||
    pauseRequested ||
    gameOver;
  resignButton.addEventListener('click', resignGame);
  secondaryActions.appendChild(resignButton);

  statusActionCard.appendChild(secondaryActions);
  controlColumn.appendChild(statusActionCard);

  const information = makeElement('section', 'panel-card information');
  information.id = 'move-information';
  information.innerHTML = renderMoveInformationHtml();
  controlColumn.appendChild(information);

  const controls = makeElement('section', 'panel-card controls');
  controls.innerHTML = `
    <div class="controls-header">
      <h2 class="panel-heading">対局設定</h2>
      <span class="controls-lock-note">${
        gameStarted && !gamePaused && !gameOver ? '対局中は固定' : '変更可能'
      }</span>
    </div>
    <div class="controls-grid">
      <label class="control-field">
        <span>手番</span>
        <select id="turn-select">
          <option value="black">先手</option>
          <option value="white">後手</option>
        </select>
      </label>
      <label class="control-field">
        <span>戦型</span>
        <select id="strategy-select">
          <option value="none">指定なし</option>
          <option value="migishiken">右四間飛車</option>
        </select>
      </label>
      <label class="control-field">
        <span>エンジン</span>
        <div class="control-engine-row">
          <select id="engine-select"></select>
          <button
            type="button"
            id="open-eval-manager-btn"
            class="control-manage-button"
          >
            管理
          </button>
        </div>
      </label>
      <label class="control-field">
        <span>思考時間</span>
        <select id="think-time-select">
          <option>0秒</option>
          <option>1秒</option>
          <option>2秒</option>
          <option>3秒</option>
          <option>4秒</option>
          <option>5秒</option>
        </select>
      </label>
    </div>
  `;

  const engineSelect = controls.querySelector('#engine-select');
  for (const opt of availableEngineOptions) {
    const optionEl = document.createElement('option');
    optionEl.value = opt.id;
    optionEl.textContent = opt.label;
    engineSelect.appendChild(optionEl);
  }
  if (!availableEngineOptions.some((o) => o.id === selectedEngineId)) {
    selectedEngineId = BUILTIN_MICRO_ID;
  }
  engineSelect.value = selectedEngineId;
  engineSelect.disabled =
    engineSwitching ||
    (gameStarted && !gamePaused) ||
    resumeRequestedAfterInit ||
    pauseRequested ||
    ignoreNextBestmove ||
    gameOver;

  const manageEvalButton = controls.querySelector('#open-eval-manager-btn');
  manageEvalButton.disabled =
    engineSwitching ||
    (gameStarted && !gamePaused) ||
    aiThinking;
  manageEvalButton.addEventListener('click', () => {
    evalManagerModal.open();
  });

  engineSelect.addEventListener('change', () => {
    void switchEngineSelection(engineSelect.value);
  });

  const thinkTimeSelect = controls.querySelector('#think-time-select');
  thinkTimeSelect.value = selectedThinkTime;
  thinkTimeSelect.disabled =
    (gameStarted && !gamePaused) ||
    resumeRequestedAfterInit ||
    pauseRequested ||
    gameOver;

  thinkTimeSelect.addEventListener('change', () => {
    if (
      (gameStarted && !gamePaused) ||
      resumeRequestedAfterInit ||
      pauseRequested ||
      gameOver
    ) {
      thinkTimeSelect.value = selectedThinkTime;
      return;
    }

    selectedThinkTime = thinkTimeSelect.value;
    saveAppSettings();

    if (gamePaused) {
      if (!savePausedGameSession()) {
        message = '中断中の対局設定を保存できませんでした。';
        render();
      }
    }
  });

  const strategySelect = controls.querySelector('#strategy-select');
  strategySelect.value = selectedStrategyId;
  strategySelect.disabled = gameStarted || aiThinking || gameOver;

  strategySelect.addEventListener('change', () => {
    if (gameStarted || aiThinking || gameOver) {
      strategySelect.value = selectedStrategyId;
      return;
    }

    selectedStrategyId = normalizeStrategyId(strategySelect.value);
    saveAppSettings();

    message = `戦型「${STRATEGY_OPTIONS[selectedStrategyId].label}」を選択しました。`;
    render();
  });

  const turnSelect = controls.querySelector('#turn-select');
  turnSelect.value = playerColor;
  turnSelect.disabled = gameStarted || aiThinking || gameOver;

  turnSelect.addEventListener('change', () => {
    if (gameStarted || aiThinking || gameOver) return;

    playerColor = turnSelect.value;
    saveAppSettings();

    message = `${playerColor === 'black' ? '先手' : '後手'}を選択しました。`;
    render();
  });

  controlColumn.appendChild(controls);
  controlColumn.appendChild(createKifuPanel());

  workspace.appendChild(boardColumn);
  workspace.appendChild(controlColumn);
  container.appendChild(workspace);

  // === 診断ログ表示（完成後に削除可能） ===
  container.appendChild(createDiagnosticSection());

  pageShell.appendChild(container);
  return pageShell;
}

function canEditKifuAtSetup() {
  return (
    !aiThinking &&
    !pauseRequested &&
    !engineSwitching &&
    !ignoreNextBestmove &&
    !resumeRequestedAfterInit &&
    (!gameStarted || gamePaused || gameOver)
  );
}

function canNavigateKifuInSetup() {
  return (
    !gameStarted &&
    !gamePaused &&
    !gameOver &&
    !aiThinking &&
    !pauseRequested &&
    !engineSwitching &&
    record.length > 0
  );
}

function applyLoadedKifuResult(parsed, sourceLabel) {
  if (!canEditKifuAtSetup()) {
    kifuNotice = {
      text: '対局中は棋譜を読み込めません。中断または投了してから操作してください。',
      tone: 'error',
    };
    render();
    return false;
  }

  if (gamePaused || gameOver) {
    gameStarted = false;
    gamePaused = false;
    pauseRequested = false;
    resumeRequestedAfterInit = false;
    gameOver = false;
    gameOverTitle = '';
    gameOverDetail = '';
    clearPausedGameSession();
    if (pauseWatchdog !== null) {
      clearTimeout(pauseWatchdog);
      pauseWatchdog = null;
    }
  }

  record = parsed.record;
  moveHistory = [...parsed.moveHistory];
  hasLoadedKifu = true;
  clearSelection();
  setEvaluationText('—');

  const specialSuffix = parsed.stoppedAtSpecialMove
    ? `（※「${parsed.stoppedAtSpecialMove}」の手前まで読込）`
    : '';

  const baseNotice =
    parsed.totalMoves === 0
      ? `「${sourceLabel}」を読み込みました（${parsed.formatLabel}・開始局面 / 次は${currentPlayerName()}）。`
      : `「${sourceLabel}」を読み込みました（${parsed.formatLabel}・全${parsed.totalMoves}手 / 次は${currentPlayerName()}）。`;

  kifuNotice = {
    text: `${baseNotice}${specialSuffix}`,
    tone: 'success',
  };

  message =
    parsed.totalMoves === 0
      ? `局面を読み込みました（${currentPlayerName()}の番）。「対局を開始」で対局できます。`
      : `${parsed.totalMoves}手目まで読み込みました（次は${currentPlayerName()}の番）。手数を選んで「対局を開始」を押してください。`;

  setAIStatus('棋譜読み込み済み');
  addDiagnostic(`棋譜読込: ${sourceLabel} (${parsed.formatLabel}, ${parsed.totalMoves}手)`);
  render();
  return true;
}

function handleLoadKifuFromText(rawText = kifuInputText, sourceLabel = '入力テキスト') {
  if (!canEditKifuAtSetup()) {
    kifuNotice = {
      text: '対局中は棋譜を読み込めません。',
      tone: 'error',
    };
    render();
    return;
  }

  try {
    const parsed = parseKifuInput(rawText);
    applyLoadedKifuResult(parsed, sourceLabel);
  } catch (error) {
    kifuNotice = {
      text: `棋譜を読み込めませんでした：${error?.message || '形式を確認してください。'}`,
      tone: 'error',
    };
    render();
  }
}

async function handleLoadKifuFile(event) {
  const file = event.target?.files?.[0];
  if (!file) return;

  try {
    const buffer = await file.arrayBuffer();
    const text = decodeKifuFileBuffer(buffer);
    kifuInputText = text;
    const parsed = parseKifuInput(text);
    applyLoadedKifuResult(parsed, file.name);
  } catch (error) {
    kifuNotice = {
      text: `ファイルを読み込めませんでした：${error?.message || '形式を確認してください。'}`,
      tone: 'error',
    };
    render();
  } finally {
    if (event.target) {
      event.target.value = '';
    }
  }
}

function navigateLoadedKifu(targetPly) {
  if (!canNavigateKifuInSetup()) return;

  const clamped = Math.max(0, Math.min(record.length, Number(targetPly) || 0));
  record.goto(clamped);
  moveHistory = extractMovesUpToCurrentPly(record);
  clearSelection();
  setEvaluationText('—');

  message =
    clamped === 0
      ? `開始局面（${currentPlayerName()}の番）です。「対局を開始」を押してください。`
      : `${clamped}手目（${record.current.displayText}）に移動しました。次は${currentPlayerName()}の番です。`;

  render();
}

function resetToFlatBoard() {
  if (!canEditKifuAtSetup()) return;

  if (gamePaused || gameOver) {
    gameStarted = false;
    gamePaused = false;
    pauseRequested = false;
    resumeRequestedAfterInit = false;
    gameOver = false;
    gameOverTitle = '';
    gameOverDetail = '';
    clearPausedGameSession();
    if (pauseWatchdog !== null) {
      clearTimeout(pauseWatchdog);
      pauseWatchdog = null;
    }
  }

  record = createInitialGameRecord();
  moveHistory = [];
  hasLoadedKifu = false;
  clearSelection();
  setEvaluationText('—');

  kifuNotice = {
    text: '平手の初期局面に戻しました。',
    tone: 'info',
  };
  message = '先手・後手を選んで「対局を開始」を押してください。';
  setAIStatus('対局開始待ち');
  render();
}

function handleSaveCurrentKifu() {
  try {
    const { entry, entries } = saveKifuEntry({
      title: kifuSaveTitle,
      record,
      playerColor,
    });
    savedKifus = entries;
    kifuSaveTitle = '';
    kifuNotice = {
      text: `棋譜「${entry.title}」を保存しました。下のリストからいつでも呼び出せます。`,
      tone: 'success',
    };
  } catch (error) {
    kifuNotice = {
      text: `棋譜を保存できませんでした：${error?.message || String(error)}`,
      tone: 'error',
    };
  }
  render();
}

function handleRecallSavedKifu(entry) {
  if (!entry) return;
  kifuInputText = entry.kifText;
  handleLoadKifuFromText(entry.kifText, entry.title);
}

function handleDeleteSavedKifu(id) {
  try {
    savedKifus = deleteSavedKifuEntry(id);
    kifuNotice = {
      text: '保存された棋譜を削除しました。',
      tone: 'info',
    };
  } catch (error) {
    kifuNotice = {
      text: `削除に失敗しました：${error?.message || String(error)}`,
      tone: 'error',
    };
  }
  render();
}

async function handleCopyCurrentKif() {
  const kifText = exportRecordToKif(record);

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(kifText);
    } else {
      const temp = document.createElement('textarea');
      temp.value = kifText;
      temp.style.position = 'fixed';
      temp.style.opacity = '0';
      document.body.appendChild(temp);
      temp.select();
      document.execCommand('copy');
      temp.remove();
    }

    kifuNotice = {
      text: `現在の棋譜（${record.length}手）をKIF形式でコピーしました。`,
      tone: 'success',
    };
  } catch {
    kifuInputText = kifText;
    kifuNotice = {
      text: 'クリップボードにコピーできなかったため、下の入力欄にKIFを出力しました。',
      tone: 'info',
    };
  }

  render();
}

function handleDownloadCurrentKif() {
  try {
    const kifText = exportRecordToKif(record);
    const blob = new Blob([kifText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    link.href = url;
    link.download = `shogi-${stamp}.kif`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    kifuNotice = {
      text: `KIFファイル（shogi-${stamp}.kif）を保存しました。`,
      tone: 'success',
    };
  } catch (error) {
    kifuNotice = {
      text: `KIFファイルを作成できませんでした：${error?.message || String(error)}`,
      tone: 'error',
    };
  }
  render();
}

function handleOpenInAnalysis() {
  if (gameStarted && !gamePaused && !gameOver) {
    const shouldLeave = window.confirm(
      '対局中です。棋譜解析ページへ移動すると現在の対局は終了します。移動しますか？'
    );
    if (!shouldLeave) return;
  }

  try {
    const kifText = exportRecordToKif(record);
    sessionStorage.setItem(
      ANALYSIS_RELOAD_STATE_KEY,
      JSON.stringify({
        version: 1,
        wasLoaded: true,
        loadedKifuText: kifText,
        inputText: kifText,
      })
    );
  } catch (error) {
    console.warn('解析画面への棋譜引き継ぎに失敗しました:', error);
  }

  window.location.href = './analysis.html';
}

function createKifuPanel() {
  const panel = makeElement('section', 'panel-card kifu-card');
  const editable = canEditKifuAtSetup();
  const navigable = canNavigateKifuInSetup();

  const header = makeElement('div', 'kifu-card-header');
  header.appendChild(makeElement('h2', 'panel-heading', '棋譜の呼び出し・読み込み'));
  header.appendChild(
    makeElement(
      'span',
      'controls-lock-note',
      editable ? '読込・呼出可能' : '対局中は保存のみ'
    )
  );
  panel.appendChild(header);

  if (kifuNotice?.text) {
    const noticeEl = makeElement(
      'div',
      `kifu-notice kifu-notice--${kifuNotice.tone || 'info'}`,
      kifuNotice.text
    );
    noticeEl.setAttribute('role', 'status');
    noticeEl.setAttribute('aria-live', 'polite');
    panel.appendChild(noticeEl);
  }

  // --- 開始前の局面移動（棋譜が1手以上あるとき） ---
  if (navigable) {
    const navSection = makeElement('div', 'kifu-subsection');
    const navHeader = makeElement('div', 'kifu-subtitle-row');
    navHeader.appendChild(makeElement('h3', 'kifu-subtitle', '開始局面の選択'));
    navHeader.appendChild(
      makeElement(
        'span',
        'kifu-ply-summary tabular-nums',
        `${record.current.ply} / ${record.length}手目`
      )
    );
    navSection.appendChild(navHeader);

    const navButtons = makeElement('div', 'kifu-nav-grid');
    const firstBtn = makeElement('button', 'kifu-mini-btn', '最初');
    firstBtn.type = 'button';
    firstBtn.disabled = record.current.ply === 0;
    firstBtn.addEventListener('click', () => navigateLoadedKifu(0));

    const prevBtn = makeElement('button', 'kifu-mini-btn', '◀ 戻る');
    prevBtn.type = 'button';
    prevBtn.disabled = record.current.ply === 0;
    prevBtn.addEventListener('click', () =>
      navigateLoadedKifu(record.current.ply - 1)
    );

    const nextBtn = makeElement('button', 'kifu-mini-btn', '進む ▶');
    nextBtn.type = 'button';
    nextBtn.disabled = record.current.ply >= record.length;
    nextBtn.addEventListener('click', () =>
      navigateLoadedKifu(record.current.ply + 1)
    );

    const lastBtn = makeElement('button', 'kifu-mini-btn', '最後');
    lastBtn.type = 'button';
    lastBtn.disabled = record.current.ply >= record.length;
    lastBtn.addEventListener('click', () => navigateLoadedKifu(record.length));

    navButtons.append(firstBtn, prevBtn, nextBtn, lastBtn);
    navSection.appendChild(navButtons);

    const plySelect = makeElement('select', 'kifu-ply-select');
    plySelect.setAttribute('aria-label', '開始する手数を選択');
    for (const node of record.moves) {
      const opt = document.createElement('option');
      opt.value = String(node.ply);
      opt.textContent =
        node.ply === 0
          ? '0手目：開始局面'
          : `${node.ply}手目：${node.displayText}`;
      plySelect.appendChild(opt);
    }
    plySelect.value = String(record.current.ply);
    plySelect.addEventListener('change', () => {
      navigateLoadedKifu(Number(plySelect.value));
    });
    navSection.appendChild(plySelect);

    panel.appendChild(navSection);
  }

  // --- 現在の棋譜を保存・出力 ---
  const saveSection = makeElement('div', 'kifu-subsection');
  saveSection.appendChild(makeElement('h3', 'kifu-subtitle', '現在の棋譜を保存・出力'));

  const saveRow = makeElement('div', 'kifu-save-row');
  const titleInput = makeElement('input', 'kifu-text-input');
  titleInput.type = 'text';
  titleInput.id = 'kifu-save-title';
  titleInput.placeholder = '棋譜名（省略時は日時で保存）';
  titleInput.maxLength = 60;
  titleInput.value = kifuSaveTitle;
  titleInput.setAttribute('aria-label', '保存する棋譜の名前');
  titleInput.addEventListener('input', () => {
    kifuSaveTitle = titleInput.value;
  });

  const saveButton = makeElement('button', 'kifu-btn kifu-btn--accent', '保存');
  saveButton.type = 'button';
  saveButton.addEventListener('click', handleSaveCurrentKifu);
  saveRow.append(titleInput, saveButton);
  saveSection.appendChild(saveRow);

  const exportRow = makeElement('div', 'kifu-export-row');
  const copyBtn = makeElement('button', 'kifu-mini-btn', 'KIFコピー');
  copyBtn.type = 'button';
  copyBtn.addEventListener('click', handleCopyCurrentKif);

  const downloadBtn = makeElement('button', 'kifu-mini-btn', 'KIF保存');
  downloadBtn.type = 'button';
  downloadBtn.addEventListener('click', handleDownloadCurrentKif);

  const analyzeBtn = makeElement('button', 'kifu-mini-btn', '棋譜解析へ');
  analyzeBtn.type = 'button';
  analyzeBtn.addEventListener('click', handleOpenInAnalysis);

  exportRow.append(copyBtn, downloadBtn, analyzeBtn);
  saveSection.appendChild(exportRow);
  panel.appendChild(saveSection);

  // --- 保存した棋譜の呼び出し ---
  const recallSection = makeElement('div', 'kifu-subsection');
  const recallHeader = makeElement('div', 'kifu-subtitle-row');
  recallHeader.appendChild(makeElement('h3', 'kifu-subtitle', '保存した棋譜を呼び出す'));
  recallHeader.appendChild(
    makeElement('span', 'kifu-count-badge tabular-nums', `${savedKifus.length}件`)
  );
  recallSection.appendChild(recallHeader);

  if (savedKifus.length === 0) {
    recallSection.appendChild(
      makeElement(
        'p',
        'kifu-empty-note',
        '保存された棋譜はまだありません。「保存」から現在の棋譜を登録できます。'
      )
    );
  } else {
    const savedList = makeElement('div', 'kifu-saved-list');
    for (const entry of savedKifus) {
      const item = makeElement('div', 'kifu-saved-item');

      const metaBox = makeElement('div', 'kifu-saved-meta');
      metaBox.appendChild(makeElement('div', 'kifu-saved-title', entry.title));
      const ts = formatSavedKifuTimestamp(entry.savedAt);
      const subParts = [`${entry.plyCount}手`];
      if (ts) subParts.push(ts);
      metaBox.appendChild(
        makeElement('div', 'kifu-saved-sub tabular-nums', subParts.join(' · '))
      );

      const itemActions = makeElement('div', 'kifu-saved-actions');
      const recallBtn = makeElement('button', 'kifu-mini-btn kifu-mini-btn--accent', '呼出');
      recallBtn.type = 'button';
      recallBtn.disabled = !editable;
      recallBtn.setAttribute('aria-label', `${entry.title}を呼び出す`);
      recallBtn.addEventListener('click', () => handleRecallSavedKifu(entry));

      const deleteBtn = makeElement('button', 'kifu-mini-btn kifu-mini-btn--danger', '削除');
      deleteBtn.type = 'button';
      deleteBtn.setAttribute('aria-label', `${entry.title}を削除`);
      deleteBtn.addEventListener('click', () => handleDeleteSavedKifu(entry.id));

      itemActions.append(recallBtn, deleteBtn);
      item.append(metaBox, itemActions);
      savedList.appendChild(item);
    }
    recallSection.appendChild(savedList);
  }
  panel.appendChild(recallSection);

  // --- 棋譜の読み込み（ファイル / テキスト貼り付け） ---
  const loadSection = makeElement('div', 'kifu-subsection');
  loadSection.appendChild(makeElement('h3', 'kifu-subtitle', '棋譜を読み込む'));

  const fileRow = makeElement('div', 'kifu-file-row');
  const fileLabel = makeElement(
    'label',
    `kifu-file-label${editable ? '' : ' is-disabled'}`
  );
  fileLabel.textContent = 'ファイルから読込 (.kif / .csa / .jkf)';
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = '.kif,.kifu,.ki2,.csa,.jkf,.usi,.sfen,.txt';
  fileInput.className = 'kifu-file-input';
  fileInput.disabled = !editable;
  fileInput.addEventListener('change', handleLoadKifuFile);
  fileLabel.appendChild(fileInput);

  const resetBtn = makeElement('button', 'kifu-mini-btn', '平手に戻す');
  resetBtn.type = 'button';
  resetBtn.disabled =
    !editable || (!hasLoadedKifu && record.length === 0 && moveHistory.length === 0);
  resetBtn.addEventListener('click', resetToFlatBoard);

  fileRow.append(fileLabel, resetBtn);
  loadSection.appendChild(fileRow);

  const textarea = makeElement('textarea', 'kifu-textarea');
  textarea.id = 'kifu-load-input';
  textarea.rows = 4;
  textarea.spellcheck = false;
  textarea.disabled = !editable;
  textarea.placeholder =
    'KIF / KI2 / CSA / JKF / USI / SFEN を貼り付けて読み込めます';
  textarea.value = kifuInputText;
  textarea.setAttribute('aria-label', '読み込む棋譜テキスト');
  textarea.addEventListener('input', () => {
    kifuInputText = textarea.value;
  });
  loadSection.appendChild(textarea);

  const loadActions = makeElement('div', 'kifu-load-actions');
  const loadBtn = makeElement('button', 'kifu-btn kifu-btn--accent', '棋譜を読み込む');
  loadBtn.type = 'button';
  loadBtn.disabled = !editable;
  loadBtn.addEventListener('click', () => handleLoadKifuFromText());

  const sampleBtn = makeElement('button', 'kifu-mini-btn', 'サンプル');
  sampleBtn.type = 'button';
  sampleBtn.disabled = !editable;
  sampleBtn.addEventListener('click', () => {
    kifuInputText = SAMPLE_GAME_KIF;
    handleLoadKifuFromText(SAMPLE_GAME_KIF, 'サンプル棋譜');
  });

  const clearBtn = makeElement('button', 'kifu-mini-btn', 'クリア');
  clearBtn.type = 'button';
  clearBtn.disabled = !editable || !kifuInputText;
  clearBtn.addEventListener('click', () => {
    kifuInputText = '';
    kifuNotice = null;
    render();
  });

  loadActions.append(loadBtn, sampleBtn, clearBtn);
  loadSection.appendChild(loadActions);
  panel.appendChild(loadSection);

  return panel;
}

function render() {
  const activeEl = document.activeElement;
  const activeId = activeEl?.id;
  const shouldRestoreFocus =
    activeId === 'kifu-save-title' || activeId === 'kifu-load-input';
  const selectionStart = shouldRestoreFocus ? activeEl.selectionStart : null;
  const selectionEnd = shouldRestoreFocus ? activeEl.selectionEnd : null;

  app.replaceChildren(createApp());
  syncDiagnosticSection();

  if (shouldRestoreFocus) {
    const restored = document.getElementById(activeId);
    if (restored) {
      restored.focus({ preventScroll: true });
      if (
        typeof selectionStart === 'number' &&
        typeof selectionEnd === 'number' &&
        typeof restored.setSelectionRange === 'function'
      ) {
        restored.setSelectionRange(selectionStart, selectionEnd);
      }
    }
  }
}

restorePausedGameSession();
render();

function applyEngineMove(usiMove) {
  const move = record.position.createMoveByUSI(usiMove);

  if (!move || !record.position.isValidMove(move)) {
    setEngineStatus(`AIの指し手を反映できませんでした：${usiMove}`);
    setAIStatus('指し手の反映に失敗');
    render();
    return false;
  }

  const applied = commitMove(move, usiMove, 'ai');

  if (applied && !gameOver) {
  setEngineStatus(`AIの指し手を反映しました：${usiMove}`);
  setAIStatus('AIが1手指しました');
}

  return applied;
}

function parseUsiInfoLine(received) {
  if (/\b(?:lowerbound|upperbound)\b/.test(received)) {
    return null;
  }

  const depthMatch = received.match(/\bdepth\s+(\d+)\b/);
  const multiPvMatch = received.match(/\bmultipv\s+(\d+)\b/);
  const scoreMatch = received.match(/\bscore\s+(cp|mate)\s+(-?\d+)\b/);
  const pvMatch = received.match(/\bpv\s+(.+)$/);

  if (!depthMatch || !scoreMatch) {
    return null;
  }

  const depth = Number(depthMatch[1]);
  const multipv = multiPvMatch ? Number(multiPvMatch[1]) : 1;
  const scoreValue = Number(scoreMatch[2]);

  if (
    !Number.isSafeInteger(depth) ||
    depth < 0 ||
    !Number.isSafeInteger(multipv) ||
    multipv < 1 ||
    !Number.isSafeInteger(scoreValue)
  ) {
    return null;
  }

  const pv = pvMatch ? pvMatch[1].trim().split(/\s+/).filter(Boolean) : [];
  return {
    depth,
    multipv,
    scoreType: scoreMatch[1],
    scoreValue,
    rawScoreText: scoreMatch[2],
    pv,
    move: pv[0] || null,
  };
}

function formatEvaluationFromInfo(info, perspectiveSign) {
  if (!info) return '—';

  if (info.scoreType === 'cp') {
    const score = info.scoreValue * perspectiveSign;
    return (score > 0 ? '+' : '') + String(score);
  }

  const rawMateText = String(info.rawScoreText ?? info.scoreValue);
  const rawMate = Number(rawMateText);
  const engineWins = !rawMateText.startsWith('-');
  const senteWins = engineWins
    ? perspectiveSign === 1
    : perspectiveSign === -1;
  const mateDescription = rawMateText === '-0'
    ? 'エンジン側は既に詰み'
    : `エンジン視点のUSI mate値 ${rawMate > 0 ? '+' : ''}${rawMate}`;

  return (
    (senteWins ? '先手勝ち' : '後手勝ち') +
    `（${mateDescription}）`
  );
}

function sendMultiPvOption(targetMultiPv) {
  const normalized = Math.max(1, Number(targetMultiPv) || 1);
  if (!engine || normalized === appliedMultiPv) {
    return;
  }
  engine.postMessage(`setoption name MultiPV value ${normalized}`);
  appliedMultiPv = normalized;
  addDiagnostic(`USIオプション更新: MultiPV=${normalized}`);
}

function collectCandidatesFromMap(candidatesMap, source, fallbackUsiMove = null) {
  const list = Array.from(candidatesMap.values())
    .filter((item) => item && item.move)
    .sort((a, b) => a.multipv - b.multipv)
    .map((item) => ({
      ...item,
      source,
    }));

  if (
    list.length === 0 &&
    fallbackUsiMove &&
    !['resign', 'win', '(none)'].includes(fallbackUsiMove)
  ) {
    list.push({
      move: fallbackUsiMove,
      multipv: 1,
      depth: null,
      scoreType: 'cp',
      scoreValue: 0,
      rawScoreText: '0',
      pv: [fallbackUsiMove],
      source,
    });
  }

  return list;
}

function requestAiMove() {
  if (
    !engineReady ||
    !engine ||
    aiThinking ||
    gamePaused ||
    pauseRequested ||
    gameOver
  ) {
    return;
  }

  evaluationPerspectiveSign =
    record.position.color === 'black' ? 1 : -1;
  evaluationDepth = -1;
  setEvaluationText('—');

  const selectedTime = Number.parseInt(selectedThinkTime, 10) || 0;
  const searchPlan = planStrategySearch({
    position: record.position,
    moveHistory,
    strategyId: selectedStrategyId,
    aiColor: record.position.color,
    thinkSeconds: selectedTime,
    config: MIGISHIKEN_CONFIG,
  });

  const positionCommand = buildPositionCommand(record, moveHistory);

  activeAiSearch = {
    phase: 'primary',
    plan: searchPlan,
    positionCommand,
    selectedTime,
    candidatesByPv: new Map(),
    guideCandidatesByPv: new Map(),
  };

  aiThinking = true;
  engineStage = 'thinking';

  setEngineStatus('AIエンジン：思考中...');
  setAIStatus(
    searchPlan.useStrategy
      ? `AIが戦型（${STRATEGY_OPTIONS[selectedStrategyId].label}）で探索中`
      : 'AIが指し手を探索中'
  );
  render();

  try {
    if (selectedStrategyId !== 'none' && selectedTime === 0) {
      addDiagnostic('思考時間0秒のため戦型指定を適用せず通常探索（MultiPV=1）を実行します。');
    } else if (searchPlan.useStrategy) {
      addDiagnostic(
        `戦型探索開始: 戦型=${STRATEGY_OPTIONS[selectedStrategyId].label}; ` +
        `フェーズ=${searchPlan.phase}; MultiPV=${searchPlan.multiPv}`
      );
    }

    sendMultiPvOption(searchPlan.multiPv);
    engine.postMessage(positionCommand);

    if (selectedTime > 0) {
      const reserveGuideBudget =
        searchPlan.useStrategy && searchPlan.guideMoves.length > 0;
      const primaryMs = reserveGuideBudget
        ? Math.max(
            MIGISHIKEN_CONFIG.openingGuide.minPrimaryMsOnOneSec,
            selectedTime * 1000 - MIGISHIKEN_CONFIG.openingGuide.guideCheckMs
          )
        : selectedTime * 1000;
      engine.postMessage(`go movetime ${primaryMs}`);
    } else {
      engine.postMessage('go depth 1');
    }
  } catch (error) {
    aiThinking = false;
    activeAiSearch = null;
    engineStage = 'idle';

    setEngineStatus(
      `AIへの思考指示に失敗：${error.message || '詳細はコンソールを確認'}`
    );
    setAIStatus('思考開始に失敗');
    render();
  }
}

window.addEventListener('error', (event) => {
  const target = event.target;
  const targetSrc = target?.src || '';
  const filename = event.filename || '';
  const message = event.message || '';

  // エンジンの読み込みエラーと、実行時エラーを記録する。
  if (
    targetSrc.includes('yaneuraou.js') ||
    filename.includes('yaneuraou.js') ||
    message.includes('YaneuraOu') ||
    target === window
  ) {
    addDiagnostic(
      `ブラウザerrorイベント: ` +
      `target=${target?.tagName || 'window'}; ` +
      `src=${targetSrc || 'なし'}; ` +
      `message=${message || 'なし'}; ` +
      `file=${filename || 'なし'}; ` +
      `line=${event.lineno || 0}; ` +
      `column=${event.colno || 0}; ` +
      `error=${event.error?.stack || event.error?.message || '詳細なし'}`
    );
  }
}, true);

// PromiseやWASMの非同期処理で発生した未処理エラーも記録する。
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;

  addDiagnostic(
    `未処理Promiseエラー: ${
      reason?.stack || reason?.message || String(reason)
    }`
  );
});

function handleEngineRuntimeFailure(error) {
  disposeEngine();
  engineSwitching = false;
  resumeRequestedAfterInit = false;

  const errorMessage = error?.message || String(error);
  addDiagnostic(`エンジン接続エラー: ${errorMessage}`);
  console.error('AIエンジン接続エラー:', error);

  if (isOutOfMemoryError(error)) {
    setEngineStatus(
      'AIエンジン：メモリ不足（out of memory）のため停止しました。他のタブを閉じるか、標準の「つようら王11micro」をお試しください。'
    );
    setAIStatus('メモリ不足により停止');
  } else {
    setEngineStatus(`AIエンジン：接続失敗（${errorMessage}）`);
    setAIStatus('エンジン接続に失敗');
  }

  render();
}

function getEngineLabelById(id) {
  return (
    availableEngineOptions.find((o) => o.id === id)?.shortLabel ||
    ENGINE_CONFIGS[id]?.label ||
    'つようら王11micro'
  );
}

async function refreshEngineOptions({ reconnectIfChanged = false } = {}) {
  const options = await loadAllEngineOptions();
  availableEngineOptions = options;
  const stillExists = options.some((o) => o.id === selectedEngineId);
  if (!stillExists) {
    selectedEngineId = BUILTIN_MICRO_ID;
    try {
      localStorage.setItem(ENGINE_STORAGE_KEY, BUILTIN_MICRO_ID);
    } catch {
      // ignore
    }
    if (reconnectIfChanged && (!gameStarted || gamePaused)) {
      await switchEngineSelection(BUILTIN_MICRO_ID, { force: true });
      return;
    }
  }
  render();
}

async function switchEngineSelection(nextEngineId, { force = false } = {}) {
  if (
    !force &&
    (engineSwitching ||
      (gameStarted && !gamePaused) ||
      resumeRequestedAfterInit ||
      pauseRequested ||
      ignoreNextBestmove ||
      gameOver)
  ) {
    render();
    return;
  }

  const targetOption = availableEngineOptions.find((o) => o.id === nextEngineId);
  if (!targetOption) {
    render();
    return;
  }

  const previousEngineId = selectedEngineId;
  if (!force && nextEngineId === previousEngineId) {
    return;
  }

  try {
    localStorage.setItem(ENGINE_STORAGE_KEY, nextEngineId);
  } catch {
    message = 'エンジン設定を保存できませんでした。';
    render();
    return;
  }

  selectedEngineId = nextEngineId;

  if (gamePaused && !savePausedGameSession()) {
    selectedEngineId = previousEngineId;
    try {
      localStorage.setItem(ENGINE_STORAGE_KEY, previousEngineId);
    } catch {
      // ignore
    }
    message = '中断中の対局状態を保存できませんでした。';
    render();
    return;
  }

  engineSwitching = true;
  resumeRequestedAfterInit = false;
  setEvaluationText('—');

  const disposePromise = disposeEngine({ immediate: false });
  const scheduledToken = engineInitToken;

  engineStage = 'loading';
  setEngineStatus('AIエンジン：前エンジンを終了しています...');
  setAIStatus('メモリ解放待ち');
  render();

  await disposePromise;

  if (scheduledToken !== engineInitToken) {
    engineSwitching = false;
    render();
    return;
  }

  const nextLabel = targetOption.shortLabel || targetOption.label;

  if (gamePaused) {
    engineSwitching = false;
    engineStage = 'idle';
    setEngineStatus(
      `AIエンジン：${nextLabel}へ切り替え済み（対局再開で起動）`
    );
    setAIStatus('対局中断中');
    message = `エンジンを「${nextLabel}」に切り替えました。「対局再開」で続行できます。`;
    render();
    return;
  }

  setEngineStatus(`AIエンジン：${nextLabel}へ切り替え中...`);
  setAIStatus('エンジン切り替え中');
  render();

  engineSwitchTimer = window.setTimeout(() => {
    engineSwitchTimer = null;
    if (scheduledToken !== engineInitToken) {
      engineSwitching = false;
      render();
      return;
    }
    void startEngineSafely();
  }, ENGINE_SWITCH_COOLDOWN_MS);
}

const evalManagerModal = createEvalManagerModal({
  onChanged: ({ action, engineId, item } = {}) => {
    void (async () => {
      await refreshEngineOptions({ reconnectIfChanged: true });
      if (
        action === 'update' &&
        item?.engineId === selectedEngineId &&
        (!gameStarted || gamePaused)
      ) {
        await switchEngineSelection(selectedEngineId, { force: true });
      } else if (
        action === 'delete' &&
        engineId === selectedEngineId &&
        (!gameStarted || gamePaused)
      ) {
        await switchEngineSelection(BUILTIN_MICRO_ID, { force: true });
      }
    })();
  },
  onSelectEngine: (engineId) => {
    if (!gameStarted || gamePaused) {
      void switchEngineSelection(engineId, { force: true });
    }
  },
});

subscribeEvalStoreChanges(() => {
  void refreshEngineOptions({ reconnectIfChanged: false });
});

async function connectEngine() {
  const waitDispose = disposeEngine({ immediate: false });

  const currentInitToken = ++engineInitToken;
  const abortController = new AbortController();
  engineInitAbortController = abortController;

  try {
    await waitDispose;
    if (abortController.signal.aborted || currentInitToken !== engineInitToken) {
      return;
    }

    addDiagnostic(`エンジン接続処理開始 (${getEngineLabelById(selectedEngineId)})`);
    setEngineStatus('AIエンジン：JavaScript読み込み中...');

    const createdEngine = await createEngineTransport({
      engineId: selectedEngineId,
      fallbackToBuiltin: true,
      timeoutMs: 30000,
      signal: abortController.signal,
      onStage: (stage) => {
        if (currentInitToken !== engineInitToken) return;
        if (stage === 'loading-script') {
          setEngineStatus('AIエンジン：JavaScript読み込み中...');
        } else if (stage === 'loading-wasm') {
          setEngineStatus('AIエンジン：WASM初期化中...');
          addDiagnostic('WASM初期化開始');
        } else if (stage === 'loading-evaldata') {
          setEngineStatus('AIエンジン：評価データ読み込み中...');
        }
      },
      onDiagnostic: (text) => {
        if (currentInitToken !== engineInitToken || !text) return;
        addDiagnostic(text);
      },
      onFatalError: (error) => {
        if (currentInitToken !== engineInitToken) return;
        handleEngineRuntimeFailure(error);
      },
    });

    if (engineInitAbortController === abortController) {
      engineInitAbortController = null;
    }

    if (currentInitToken !== engineInitToken) {
      terminateRawEngine(createdEngine, null);
      return;
    }

    engine = createdEngine;
    const resolvedConfig = createdEngine.engineConfig || ENGINE_CONFIGS.micro;
    if (resolvedConfig.id !== selectedEngineId) {
      selectedEngineId = resolvedConfig.id;
      try {
        localStorage.setItem(ENGINE_STORAGE_KEY, selectedEngineId);
      } catch {
        // ignore
      }
    }

    addDiagnostic(
      `WASM初期化成功（実行方式=${createdEngine.isolationMode}, エンジン=${resolvedConfig.label}, FV_SCALE=${resolvedConfig.fvScale}）`
    );

    engineStage = 'usi';
    addDiagnostic('USI応答の待機を開始');

    engineMessageListener = (line) => {
      if (currentInitToken !== engineInitToken) return;

      const received = String(line).trim();
      console.log('[USI]', received);

      if (engineStage === 'thinking' && received.startsWith('info ')) {
        const parsedInfo = parseUsiInfoLine(received);

        if (parsedInfo) {
          if (activeAiSearch?.phase === 'guide-check') {
            const existingGuide = activeAiSearch.guideCandidatesByPv.get(parsedInfo.multipv);
            if (!existingGuide || parsedInfo.depth >= existingGuide.depth) {
              activeAiSearch.guideCandidatesByPv.set(parsedInfo.multipv, parsedInfo);
            }
          } else {
            if (activeAiSearch) {
              const existingPrimary = activeAiSearch.candidatesByPv.get(parsedInfo.multipv);
              if (!existingPrimary || parsedInfo.depth >= existingPrimary.depth) {
                activeAiSearch.candidatesByPv.set(parsedInfo.multipv, parsedInfo);
              }
            }

            if (parsedInfo.multipv === 1 && parsedInfo.depth >= evaluationDepth) {
              evaluationDepth = parsedInfo.depth;
              setEvaluationText(
                formatEvaluationFromInfo(parsedInfo, evaluationPerspectiveSign)
              );
            }
          }
        }
      }
  if (received.startsWith('bestmove') && ignoreNextBestmove) {
  ignoreNextBestmove = false;
  activeAiSearch = null;

  addDiagnostic('投了後の停止応答を確認。指し手を無視しました。');

  message = 'AIエンジンの停止を確認しました。新しい対局を開始できます。';
  render();
  return;
}
      if (engineStage === 'usi' && received.includes('usiok')) {
        engineStage = 'ready';

        addDiagnostic('USI応答: usiok');

        setEngineStatus(
          'AIエンジン：準備完了を確認中...'
        );

        const fvScale = Number.isFinite(Number(resolvedConfig.fvScale))
          ? Math.round(Number(resolvedConfig.fvScale))
          : 24;

        engine.postMessage('setoption name USI_Hash value 16');
        engine.postMessage('setoption name MultiPV value 1');
        appliedMultiPv = 1;
        engine.postMessage(`setoption name Threads value ${resolvedConfig.threads || 4}`);
        engine.postMessage('setoption name EvalDir value evaldata');
        engine.postMessage(`setoption name FV_SCALE value ${fvScale}`);
        engine.postMessage('setoption name MinimumThinkingTime value 1');
        engine.postMessage('setoption name RoundUpToFullSecond value false');

        engine.postMessage('isready');

        addDiagnostic('USIコマンド送信: isready');
        return;
      }

      if (
        engineStage === 'ready' &&
        received.includes('readyok')
      ) {
        engineStage = 'idle';
        engineReady = true;
        engineSwitching = false;
        appliedMultiPv = 1;

        addDiagnostic('USI応答: readyok。エンジン準備完了');

        setEngineStatus('AIエンジン：接続成功');
        setAIStatus('AIの準備完了');
        if (resumeRequestedAfterInit) {
          resumeGame();
          return;
        }

        render();
        return;
      }

      if (
        engineStage === 'thinking' &&
        received.startsWith('bestmove')
      ) {
        const match = received.match(/^bestmove\s+(\S+)/);
        const usiMove = match?.[1];

        if (pauseRequested) {
          aiThinking = false;
          activeAiSearch = null;
          engineStage = 'idle';
          addDiagnostic('中断要求後のbestmoveを受信。指し手を反映せず停止します。');
          completePause();
          return;
        }

        if (
          activeAiSearch &&
          activeAiSearch.phase === 'primary' &&
          activeAiSearch.plan.useStrategy &&
          activeAiSearch.plan.guideMoves.length > 0 &&
          usiMove &&
          !['resign', 'win', '(none)'].includes(usiMove)
        ) {
          const primaryCandidates = collectCandidatesFromMap(
            activeAiSearch.candidatesByPv,
            'multipv',
            usiMove
          );

          if (
            !hasAnyGuideMoveInCandidates(
              primaryCandidates,
              activeAiSearch.plan.guideMoves
            )
          ) {
            try {
              activeAiSearch.phase = 'guide-check';
              sendMultiPvOption(Math.min(3, activeAiSearch.plan.guideMoves.length));
              engine.postMessage(activeAiSearch.positionCommand);
              engine.postMessage(
                `go movetime ${MIGISHIKEN_CONFIG.openingGuide.guideCheckMs} ` +
                `searchmoves ${activeAiSearch.plan.guideMoves.join(' ')}`
              );
              addDiagnostic(
                `序盤ガイド確認を実行: 候補=${activeAiSearch.plan.guideMoves.join(' ')}`
              );
              return;
            } catch (guideError) {
              addDiagnostic(
                `序盤ガイド確認に失敗したため通常候補を使用します: ${guideError?.message || guideError}`
              );
            }
          }
        }

        const currentSearch = activeAiSearch;
        aiThinking = false;
        activeAiSearch = null;
        engineStage = 'idle';

        if (
          !usiMove ||
          ['resign', 'win', '(none)'].includes(usiMove)
        ) {
          if (currentSearch?.phase === 'guide-check') {
            const fallbackPrimary = collectCandidatesFromMap(
              currentSearch.candidatesByPv,
              'multipv',
              null
            );
            if (fallbackPrimary.length > 0) {
              const fallbackSelection = selectStrategicMove({
                position: record.position,
                candidates: fallbackPrimary,
                strategyId: selectedStrategyId,
                aiColor: record.position.color,
                moveHistory,
                thinkSeconds: currentSearch.selectedTime,
                phase: currentSearch.plan.phase,
                config: MIGISHIKEN_CONFIG,
              });
              const chosenFallback =
                fallbackSelection.selectedMove || fallbackPrimary[0].move;
              addDiagnostic(`AIの指し手を受信(ガイド省略): ${chosenFallback}`);
              applyEngineMove(chosenFallback);
              return;
            }
          }

          addDiagnostic(`通常の指し手を受信できず: ${received}`);

          setEngineStatus(
            `AIが通常の指し手を返しませんでした：${received}`
          );

          setAIStatus('指し手なし');
          render();
          return;
        }

        let finalUsiMove = usiMove;

        if (currentSearch) {
          const primaryCandidates = collectCandidatesFromMap(
            currentSearch.candidatesByPv,
            'multipv',
            currentSearch.phase === 'primary' ? usiMove : null
          );
          const guideCandidates =
            currentSearch.phase === 'guide-check'
              ? collectCandidatesFromMap(
                  currentSearch.guideCandidatesByPv,
                  'guide',
                  usiMove
                )
              : [];
          const mergedCandidates = [...primaryCandidates, ...guideCandidates];

          const selection = selectStrategicMove({
            position: record.position,
            candidates: mergedCandidates,
            strategyId: selectedStrategyId,
            aiColor: record.position.color,
            moveHistory,
            thinkSeconds: currentSearch.selectedTime,
            phase: currentSearch.plan.useStrategy
              ? currentSearch.plan.phase
              : null,
            config: MIGISHIKEN_CONFIG,
          });

          if (selection.selectedMove) {
            finalUsiMove = selection.selectedMove;
          }

          if (selection.selectedCandidate) {
            setEvaluationText(
              formatEvaluationFromInfo(
                selection.selectedCandidate,
                evaluationPerspectiveSign
              )
            );
          }

          if (selection.usedStrategy || selection.reason === 'mate-priority') {
            addDiagnostic(
              `戦略選定[${selection.phase}]: 採用=${finalUsiMove} (${selection.reason})`
            );
            for (const item of selection.evaluations) {
              const bd = item.breakdown;
              const detail = bd
                ? ` [成立=${bd.formation}, 貢献=${bd.targetContribution}, 実現=${bd.feasibility}, 主導=${bd.initiative}, 序盤=${bd.openingGuide}]`
                : '';
              addDiagnostic(
                `  候補 ${item.move}(${item.source}): engine=${item.engineScore}, strategy=${item.strategyScore}, final=${item.finalScore}${detail}${item.rejectedByGuardrail ? ' [安全除外]' : ''}`
              );
            }
          }
        }

        addDiagnostic(`AIの指し手を受信: ${finalUsiMove}`);
        applyEngineMove(finalUsiMove);
      }
    };

    engine.addMessageListener(engineMessageListener);

    engine.postMessage('usi');
    addDiagnostic('USIコマンド送信: usi');
  } catch (error) {
    if (engineInitAbortController === abortController) {
      engineInitAbortController = null;
    }

    if (error?.name === 'AbortError' || currentInitToken !== engineInitToken) {
      return;
    }

    handleEngineRuntimeFailure(error);
  }
}
async function startEngineSafely({ resumePausedGame = false } = {}) {
  if (gamePaused && !resumePausedGame) {
    engineSwitching = false;
    setEngineStatus('AIエンジン：対局中断中');
    setAIStatus('対局中断中');
    render();
    return;
  }
  

  const retryKey = 'browser-strategy-shogi-ai-coi-retry-v2';

  // 分離とSharedArrayBufferの両方が使える場合だけ起動する
  if (
    window.crossOriginIsolated === true &&
    typeof SharedArrayBuffer !== 'undefined'
  ) {
    try {
      sessionStorage.removeItem(retryKey);
    } catch (error) {
      // 保存領域が使えない場合も起動を続ける
    }

    addDiagnostic('分離状態を確認。エンジン起動を開始します。');
    await connectEngine();
    return;
  }

  addDiagnostic(
    '分離状態を確認できません。' +
    `crossOriginIsolated=${window.crossOriginIsolated}; ` +
    `SharedArrayBuffer=${typeof SharedArrayBuffer}; ` +
    `Service Worker=${
      navigator.serviceWorker?.controller
        ? 'controllerあり'
        : 'controllerなし'
    }`
  );

  let retryAttempted = false;

  try {
    retryAttempted = sessionStorage.getItem(retryKey) === '1';
  } catch (error) {
    addDiagnostic('再読み込み判定用の保存領域を利用できません。');
  }

  // Service Workerがページを制御している場合は、一度だけ再試行
  if (
    navigator.serviceWorker?.controller &&
    !retryAttempted
  ) {
    try {
      sessionStorage.setItem(retryKey, '1');
      addDiagnostic('分離状態を回復するため、一度再読み込みします。');
      disposeEngine({ immediate: true });
      window.location.reload();
      return;
    } catch (error) {
      addDiagnostic(
        `再読み込みの準備に失敗: ${error?.message || String(error)}`
      );
    }
  }

  // 分離できていない状態ではエンジンを起動しない
  engineSwitching = false;
  setEngineStatus(
    'AIエンジン：分離設定を確認できません。再読み込みが必要です。'
  );
  setAIStatus(
    'SharedArrayBufferが利用できないため、エンジンの起動を停止しました。'
  );
  if (resumePausedGame) {
    resumeRequestedAfterInit = false;
  }

  render();
}

window.addEventListener('pagehide', () => {
  disposeEngine({ immediate: true });
});

void (async () => {
  await refreshEngineOptions({ reconnectIfChanged: false });
  await startEngineSafely();
})();
