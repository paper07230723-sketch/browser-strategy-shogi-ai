import './ai-match.css';
import {
  Color,
  Record,
  RecordMetadataKey,
  SpecialMoveType,
  Square,
  exportKIF,
  pieceTypeToStringForBoard,
} from 'tsshogi';
import {
  ENGINE_CONFIGS,
  clearSharedEngineCaches,
  createEngineTransport,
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
if (!app) {
  throw new Error('AI対AI対局画面の表示先が見つかりません。');
}

const MATCH_SETTINGS_STORAGE_KEY = 'browser-strategy-shogi-ai-match-settings-v1';
const PENDING_ANALYSIS_KIF_KEY = 'browser-strategy-shogi-ai-pending-analysis-kif';
const VALID_THINK_TIMES = ['0秒', '1秒', '2秒', '3秒', '4秒', '5秒'];
const VALID_MAX_MOVES = [256, 512, 0]; // 0 = 無制限
const HAND_TYPES = ['rook', 'bishop', 'gold', 'silver', 'knight', 'lance', 'pawn'];
const PROMOTED_PIECE_TYPES = new Set([
  'promPawn',
  'promLance',
  'promKnight',
  'promSilver',
  'horse',
  'dragon',
]);
const HOSHI_SQUARE_KEYS = new Set(['2,2', '2,5', '5,2', '5,5']);

const DROP_LETTERS = {
  rook: 'R',
  bishop: 'B',
  gold: 'G',
  silver: 'S',
  knight: 'N',
  lance: 'L',
  pawn: 'P',
};

function loadMatchSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(MATCH_SETTINGS_STORAGE_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      return {
        blackEngineId: saved.blackEngineId || BUILTIN_MICRO_ID,
        whiteEngineId: saved.whiteEngineId || BUILTIN_MICRO_ID,
        blackStrategy: normalizeStrategyId(saved.blackStrategy),
        whiteStrategy: normalizeStrategyId(saved.whiteStrategy),
        blackThinkTime: VALID_THINK_TIMES.includes(saved.blackThinkTime)
          ? saved.blackThinkTime
          : '1秒',
        whiteThinkTime: VALID_THINK_TIMES.includes(saved.whiteThinkTime)
          ? saved.whiteThinkTime
          : '1秒',
        lowMemoryMode: Boolean(saved.lowMemoryMode),
        maxMoves: VALID_MAX_MOVES.includes(Number(saved.maxMoves))
          ? Number(saved.maxMoves)
          : 512,
        hasExplicitSaved: true,
      };
    }
  } catch {
    // ignore
  }
  return {
    blackEngineId: BUILTIN_MICRO_ID,
    whiteEngineId: BUILTIN_MICRO_ID,
    blackStrategy: DEFAULT_STRATEGY_ID,
    whiteStrategy: 'none',
    blackThinkTime: '1秒',
    whiteThinkTime: '1秒',
    lowMemoryMode: false,
    maxMoves: 512,
    hasExplicitSaved: false,
  };
}

const initialSettings = loadMatchSettings();

const state = {
  availableEngines: [
    {
      id: BUILTIN_MICRO_ID,
      label: 'つようら王11micro（標準）',
      shortLabel: 'つようら王11micro',
      isCustom: false,
    },
  ],
  black: {
    engineId: initialSettings.blackEngineId,
    strategyId: initialSettings.blackStrategy,
    thinkTime: initialSettings.blackThinkTime,
    scoreText: '—',
    depthText: '—',
    npsText: '—',
    stageText: '待機中',
  },
  white: {
    engineId: initialSettings.whiteEngineId,
    strategyId: initialSettings.whiteStrategy,
    thinkTime: initialSettings.whiteThinkTime,
    scoreText: '—',
    depthText: '—',
    npsText: '—',
    stageText: '待機中',
  },
  lowMemoryMode: initialSettings.lowMemoryMode,
  maxMoves: initialSettings.maxMoves,
  hasExplicitSaved: initialSettings.hasExplicitSaved,
  boardFlipped: false,
  matchStatus: 'idle', // 'idle' | 'booting' | 'running' | 'stepping' | 'pausing' | 'paused' | 'ended'
  autoPlay: false,
  statusTone: 'idle',
  statusLabel: '観戦待機中',
  statusMessage:
    '先手・後手の評価関数を選んで「対局開始」または「1手進める」を押してください。',
  resultSummary: null,
  kifNotice: '',
  moveHistory: [],
  moveEntries: [], // { ply, color, usi, displayText, scoreText, depth, nps }
  viewPly: 0,
  livePly: 0,
  repetitionCounts: new Map(),
};

const record = new Record();

function saveSettings() {
  state.hasExplicitSaved = true;
  try {
    localStorage.setItem(
      MATCH_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        blackEngineId: state.black.engineId,
        whiteEngineId: state.white.engineId,
        blackStrategy: state.black.strategyId,
        whiteStrategy: state.white.strategyId,
        blackThinkTime: state.black.thinkTime,
        whiteThinkTime: state.white.thinkTime,
        lowMemoryMode: state.lowMemoryMode,
        maxMoves: state.maxMoves,
      })
    );
  } catch {
    // ignore
  }
}

// === Engine Slot Manager ===
const enginePool = {
  black: null, // { transport, engineId, fvScale, threads, appliedMultiPv, listener }
  white: null,
};

let activeSessionToken = 0;
let activeBootAbortController = null;
let activeSearch = null;
let pauseWatchdogTimer = null;
let nextMoveTimer = null;
let disposeQueue = Promise.resolve();

function getEngineLabel(engineId) {
  return (
    state.availableEngines.find((opt) => opt.id === engineId)?.shortLabel ||
    ENGINE_CONFIGS[engineId]?.label ||
    'つようら王11micro'
  );
}

function getConcurrentThreadsPerEngine() {
  if (state.lowMemoryMode) {
    return Math.max(1, Math.min(4, navigator.hardwareConcurrency || 4));
  }
  const hw = Number(navigator.hardwareConcurrency) || 4;
  return Math.max(1, Math.min(2, Math.floor(hw / 2)));
}

async function disposeSlot(color, { immediate = false } = {}) {
  const slot = enginePool[color];
  enginePool[color] = null;
  if (!slot) return;

  try {
    if (slot.listener && typeof slot.transport?.removeMessageListener === 'function') {
      slot.transport.removeMessageListener(slot.listener);
    }
  } catch {
    // ignore
  }

  try {
    if (!immediate && typeof slot.transport?.disposeAsync === 'function') {
      await slot.transport.disposeAsync();
    } else if (typeof slot.transport?.terminate === 'function') {
      slot.transport.terminate();
    }
  } catch {
    // ignore
  }
}

function disposeAllEngines({ immediate = false } = {}) {
  activeSessionToken += 1;

  if (nextMoveTimer !== null) {
    window.clearTimeout(nextMoveTimer);
    nextMoveTimer = null;
  }
  if (pauseWatchdogTimer !== null) {
    window.clearTimeout(pauseWatchdogTimer);
    pauseWatchdogTimer = null;
  }
  if (activeBootAbortController) {
    try {
      activeBootAbortController.abort();
    } catch {
      // ignore
    }
    activeBootAbortController = null;
  }
  activeSearch = null;

  const task = Promise.allSettled([
    disposeSlot('black', { immediate }),
    disposeSlot('white', { immediate }),
  ]).then(() => {
    clearSharedEngineCaches();
  });

  disposeQueue = disposeQueue.catch(() => {}).then(() => task);
  return disposeQueue;
}

function resetRepetitionMap() {
  state.repetitionCounts.clear();
  const key = getRepetitionKey(record.position);
  state.repetitionCounts.set(key, 1);
}

function getRepetitionKey(position) {
  return String(position.sfen || '').split(' ').slice(0, 3).join(' ');
}

function syncRecordMetadata() {
  record.metadata.setStandardMetadata(
    RecordMetadataKey.BLACK_NAME,
    getEngineLabel(state.black.engineId)
  );
  record.metadata.setStandardMetadata(
    RecordMetadataKey.WHITE_NAME,
    getEngineLabel(state.white.engineId)
  );
}

resetRepetitionMap();
syncRecordMetadata();

// === DOM Scaffold ===
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

app.innerHTML = `
  <div class="game-page-shell">
    <header class="game-topbar">
      <div class="game-topbar-inner">
        <a class="topbar-brand" href="./index.html">
          <span class="topbar-brand-mark" aria-hidden="true">将</span>
          <span>戦型指定型将棋AI</span>
        </a>
        <nav class="topbar-nav" aria-label="メインナビゲーション">
          <a class="topbar-nav-link" href="./index.html">ホーム</a>
          <a class="topbar-nav-link" href="./game.html">AI対局</a>
          <a class="topbar-nav-link is-active" href="./ai-match.html" aria-current="page">AI対AI対局</a>
          <a class="topbar-nav-link" href="./analysis.html">棋譜解析</a>
        </nav>
        <a class="topbar-action" href="./analysis.html">棋譜解析へ →</a>
      </div>
    </header>

    <main class="ai-match-container">
      <div class="ai-match-workspace">
        <section class="board-column" aria-label="観戦盤面">
          <div class="ai-board-toolbar">
            <span id="ai-board-meta" class="ai-board-meta tabular-nums">開始局面 / 0手</span>
            <button type="button" id="ai-flip-board-btn" class="ai-board-flip-btn">
              盤面反転
            </button>
          </div>

          <div id="ai-hand-top" class="hand-area"></div>

          <div class="board-frame">
            <div id="ai-board-files" class="board-files" aria-hidden="true"></div>
            <div aria-hidden="true"></div>
            <div class="board-area">
              <div id="ai-board-grid" class="board" role="grid" aria-label="将棋盤"></div>
              <div id="ai-game-over-overlay" class="game-over-overlay" hidden>
                <h2 id="ai-over-title" class="game-over-title">対局終了</h2>
                <p id="ai-over-detail" class="game-over-detail"></p>
                <button type="button" id="ai-over-reset-btn" class="game-over-button">
                  新規対局へ
                </button>
              </div>
            </div>
            <div id="ai-board-ranks" class="board-ranks" aria-hidden="true"></div>
          </div>

          <div id="ai-hand-bottom" class="hand-area"></div>

          <div class="ai-replay-bar">
            <div class="ai-replay-buttons">
              <button type="button" id="ai-nav-first" class="ai-nav-btn" aria-label="初手へ">|&lt;</button>
              <button type="button" id="ai-nav-prev" class="ai-nav-btn" aria-label="1手戻る">&lt;</button>
              <button type="button" id="ai-nav-next" class="ai-nav-btn" aria-label="1手進む">&gt;</button>
              <button type="button" id="ai-nav-last" class="ai-nav-btn" aria-label="最新局面へ">&gt;|</button>
            </div>
            <span id="ai-replay-status" class="ai-replay-status tabular-nums">最新局面を表示中</span>
          </div>
        </section>

        <aside class="ai-control-column" aria-label="観戦操作と設定">
          <section class="panel-card">
            <div id="ai-turn-banner" class="turn-banner">
              <div id="ai-turn-label" class="turn-state-label">観戦待機中</div>
              <p id="ai-status-message" class="move-message"></p>
            </div>

            <div class="ai-primary-actions">
              <button type="button" id="ai-start-pause-btn" class="start-ai-button">
                対局開始
              </button>
              <button type="button" id="ai-step-btn" class="ai-step-button">
                1手進める
              </button>
            </div>

            <div class="ai-utility-actions">
              <button type="button" id="ai-reset-btn" class="ai-btn-secondary">
                新規対局（リセット）
              </button>
              <button type="button" id="ai-manage-eval-btn" class="ai-btn-secondary">
                評価関数（nn.bin）管理
              </button>
            </div>

            <div class="ai-sides-status">
              <div id="ai-stat-black" class="ai-side-stat-box">
                <div class="ai-side-stat-title">
                  <span>☗ 先手</span>
                  <span id="ai-black-stage">待機中</span>
                </div>
                <div id="ai-black-name" class="ai-side-stat-name"></div>
                <div id="ai-black-metrics" class="ai-side-stat-metrics tabular-nums">
                  評価値: — / 深さ: —<br />NPS: —
                </div>
              </div>

              <div id="ai-stat-white" class="ai-side-stat-box">
                <div class="ai-side-stat-title">
                  <span>☖ 後手</span>
                  <span id="ai-white-stage">待機中</span>
                </div>
                <div id="ai-white-name" class="ai-side-stat-name"></div>
                <div id="ai-white-metrics" class="ai-side-stat-metrics tabular-nums">
                  評価値: — / 深さ: —<br />NPS: —
                </div>
              </div>
            </div>
          </section>

          <section class="panel-card">
            <div class="controls-header">
              <h2 class="panel-heading">対戦AI設定</h2>
              <button type="button" id="ai-swap-sides-btn" class="control-manage-button">
                先手 / 後手を入れ替え
              </button>
            </div>

            <div class="ai-matchup-grid">
              <div class="ai-player-config-box">
                <h3 class="ai-player-config-title">
                  <span>☗ 先手AI</span>
                  <span class="ai-player-badge">先手</span>
                </h3>
                <label class="ai-field-stack">
                  <span>評価関数</span>
                  <select id="ai-black-engine"></select>
                </label>
                <label class="ai-field-stack">
                  <span>戦型</span>
                  <select id="ai-black-strategy">
                    <option value="none">指定なし</option>
                    <option value="migishiken">右四間飛車</option>
                  </select>
                </label>
                <label class="ai-field-stack">
                  <span>思考時間</span>
                  <select id="ai-black-time">
                    <option>0秒</option>
                    <option>1秒</option>
                    <option>2秒</option>
                    <option>3秒</option>
                    <option>4秒</option>
                    <option>5秒</option>
                  </select>
                </label>
              </div>

              <div class="ai-player-config-box">
                <h3 class="ai-player-config-title">
                  <span>☖ 後手AI</span>
                  <span class="ai-player-badge is-gote">後手</span>
                </h3>
                <label class="ai-field-stack">
                  <span>評価関数</span>
                  <select id="ai-white-engine"></select>
                </label>
                <label class="ai-field-stack">
                  <span>戦型</span>
                  <select id="ai-white-strategy">
                    <option value="none">指定なし</option>
                    <option value="migishiken">右四間飛車</option>
                  </select>
                </label>
                <label class="ai-field-stack">
                  <span>思考時間</span>
                  <select id="ai-white-time">
                    <option>0秒</option>
                    <option>1秒</option>
                    <option>2秒</option>
                    <option>3秒</option>
                    <option>4秒</option>
                    <option>5秒</option>
                  </select>
                </label>
              </div>
            </div>

            <div class="ai-match-extra-options">
              <label class="ai-checkbox-label" title="2台のWASMを同時に起動せず、手番ごとに切り替えてメモリ使用量を抑えます">
                <input type="checkbox" id="ai-low-memory-toggle" />
                <span>省メモリモード（1台ずつ起動）</span>
              </label>

              <label class="ai-max-moves-wrap">
                <span>最大手数</span>
                <select id="ai-max-moves-select">
                  <option value="256">256手</option>
                  <option value="512">512手</option>
                  <option value="0">無制限</option>
                </select>
              </label>
            </div>
          </section>

          <section class="panel-card">
            <div class="ai-moves-header">
              <h2 class="panel-heading">棋譜・KIF出力</h2>
              <span id="ai-move-count-label" class="controls-lock-note tabular-nums">0手</span>
            </div>

            <div id="ai-move-list" class="ai-move-list" role="listbox" aria-label="対局棋譜"></div>

            <div class="ai-kif-actions">
              <button type="button" id="ai-copy-kif-btn" class="ai-kif-btn">
                KIFをコピー
              </button>
              <button type="button" id="ai-download-kif-btn" class="ai-kif-btn">
                .kif を保存
              </button>
              <button type="button" id="ai-send-analysis-btn" class="ai-kif-btn ai-kif-btn--accent">
                棋譜解析へ送る
              </button>
            </div>
            <p id="ai-kif-notice" class="ai-kif-notice" hidden></p>
          </section>
        </aside>
      </div>
    </main>
  </div>
`;

// === Element Refs ===
const dom = {
  boardMeta: document.querySelector('#ai-board-meta'),
  flipBoardBtn: document.querySelector('#ai-flip-board-btn'),
  handTop: document.querySelector('#ai-hand-top'),
  handBottom: document.querySelector('#ai-hand-bottom'),
  boardFiles: document.querySelector('#ai-board-files'),
  boardRanks: document.querySelector('#ai-board-ranks'),
  boardGrid: document.querySelector('#ai-board-grid'),
  gameOverOverlay: document.querySelector('#ai-game-over-overlay'),
  overTitle: document.querySelector('#ai-over-title'),
  overDetail: document.querySelector('#ai-over-detail'),
  overResetBtn: document.querySelector('#ai-over-reset-btn'),
  navFirst: document.querySelector('#ai-nav-first'),
  navPrev: document.querySelector('#ai-nav-prev'),
  navNext: document.querySelector('#ai-nav-next'),
  navLast: document.querySelector('#ai-nav-last'),
  replayStatus: document.querySelector('#ai-replay-status'),
  turnBanner: document.querySelector('#ai-turn-banner'),
  turnLabel: document.querySelector('#ai-turn-label'),
  statusMessage: document.querySelector('#ai-status-message'),
  startPauseBtn: document.querySelector('#ai-start-pause-btn'),
  stepBtn: document.querySelector('#ai-step-btn'),
  resetBtn: document.querySelector('#ai-reset-btn'),
  manageEvalBtn: document.querySelector('#ai-manage-eval-btn'),
  statBlack: document.querySelector('#ai-stat-black'),
  blackStage: document.querySelector('#ai-black-stage'),
  blackName: document.querySelector('#ai-black-name'),
  blackMetrics: document.querySelector('#ai-black-metrics'),
  statWhite: document.querySelector('#ai-stat-white'),
  whiteStage: document.querySelector('#ai-white-stage'),
  whiteName: document.querySelector('#ai-white-name'),
  whiteMetrics: document.querySelector('#ai-white-metrics'),
  swapSidesBtn: document.querySelector('#ai-swap-sides-btn'),
  blackEngine: document.querySelector('#ai-black-engine'),
  blackStrategy: document.querySelector('#ai-black-strategy'),
  blackTime: document.querySelector('#ai-black-time'),
  whiteEngine: document.querySelector('#ai-white-engine'),
  whiteStrategy: document.querySelector('#ai-white-strategy'),
  whiteTime: document.querySelector('#ai-white-time'),
  lowMemoryToggle: document.querySelector('#ai-low-memory-toggle'),
  maxMovesSelect: document.querySelector('#ai-max-moves-select'),
  moveCountLabel: document.querySelector('#ai-move-count-label'),
  moveList: document.querySelector('#ai-move-list'),
  copyKifBtn: document.querySelector('#ai-copy-kif-btn'),
  downloadKifBtn: document.querySelector('#ai-download-kif-btn'),
  sendAnalysisBtn: document.querySelector('#ai-send-analysis-btn'),
  kifNotice: document.querySelector('#ai-kif-notice'),
};

// === Rendering Helpers ===
function renderBoardCoordinates() {
  const files = state.boardFlipped
    ? ['1', '2', '3', '4', '5', '6', '7', '8', '9']
    : ['9', '8', '7', '6', '5', '4', '3', '2', '1'];
  const ranks = state.boardFlipped
    ? ['九', '八', '七', '六', '五', '四', '三', '二', '一']
    : ['一', '二', '三', '四', '五', '六', '七', '八', '九'];

  dom.boardFiles.replaceChildren(...files.map((f) => el('span', 'board-coord-file', f)));
  dom.boardRanks.replaceChildren(...ranks.map((r) => el('span', 'board-coord-rank', r)));
}

function getViewedMoveHighlight() {
  if (state.viewPly <= 0 || state.viewPly > state.moveEntries.length) {
    return null;
  }
  const entry = state.moveEntries[state.viewPly - 1];
  if (!entry) return null;
  const move = record.current.move;
  if (!move || !(move.to instanceof Square)) return null;

  return {
    to: { file: move.to.file, rank: move.to.rank },
    from:
      move.from instanceof Square
        ? { file: move.from.file, rank: move.from.rank }
        : null,
    isDrop: !(move.from instanceof Square),
  };
}

function renderHandArea(container, color, { isOpponent }) {
  const isTurn =
    state.matchStatus !== 'ended' &&
    state.viewPly === state.livePly &&
    record.position.color === color;
  container.className = `hand-area ${
    isOpponent ? 'hand-area--opponent' : 'hand-area--player'
  }${isTurn ? ' is-active-turn' : ''}`;

  const header = el('div', 'hand-header');
  const titleText = color === 'black' ? '☗ 先手の持ち駒' : '☖ 後手の持ち駒';
  header.appendChild(el('h3', 'hand-title', titleText));

  const right = el('div', 'hand-header-right');
  const badge = el('span', 'hand-engine-badge', getEngineLabel(state[color].engineId));
  badge.title = getEngineLabel(state[color].engineId);
  right.appendChild(badge);
  if (isTurn) {
    right.appendChild(el('span', 'hand-turn-indicator', '手番'));
  }
  header.appendChild(right);

  const piecesRow = el('div', 'hand-pieces');
  const hand = record.position.hand(color);
  let hasAny = false;

  for (const type of HAND_TYPES) {
    const count = hand.count(type);
    if (count <= 0) continue;
    hasAny = true;

    const badgeBtn = el('span', 'hand-piece is-static');
    badgeBtn.appendChild(
      el('span', 'hand-piece-koma', pieceTypeToStringForBoard(type))
    );
    if (count > 1) {
      badgeBtn.appendChild(el('span', 'hand-piece-count tabular-nums', `×${count}`));
    }
    piecesRow.appendChild(badgeBtn);
  }

  if (!hasAny) {
    piecesRow.appendChild(el('span', 'empty-hand', 'なし'));
  }

  container.replaceChildren(header, piecesRow);
}

function renderBoardAndHands() {
  // 盤面描画時は表示手数に合わせる
  record.goto(Math.min(state.viewPly, record.length));

  renderBoardCoordinates();
  dom.boardGrid.classList.toggle('flipped', state.boardFlipped);

  const position = record.position;
  const highlight = getViewedMoveHighlight();
  const fragment = document.createDocumentFragment();

  for (let row = 0; row < 9; row++) {
    for (let col = 0; col < 9; col++) {
      const file = 9 - col;
      const rank = row + 1;
      const piece = position.board.at(new Square(file, rank));
      const square = el('div', 'square');
      square.setAttribute('role', 'gridcell');

      const isLastTo =
        highlight && highlight.to.file === file && highlight.to.rank === rank;
      const isLastFrom =
        highlight?.from &&
        highlight.from.file === file &&
        highlight.from.rank === rank;

      if (isLastTo) {
        square.classList.add('last-move-to');
        if (highlight.isDrop) {
          square.classList.add('last-move-drop');
        }
      }
      if (isLastFrom) {
        square.classList.add('last-move-from');
        if (!piece) {
          square.appendChild(el('span', 'last-from-marker'));
        }
      }

      if (piece) {
        const pieceWrap = el(
          'div',
          `piece-wrap${piece.color === Color.WHITE ? ' gote' : ''}`
        );
        const pieceNode = el(
          'div',
          `piece${PROMOTED_PIECE_TYPES.has(piece.type) ? ' is-promoted' : ''}`,
          pieceTypeToStringForBoard(piece.type)
        );
        pieceWrap.appendChild(pieceNode);
        square.appendChild(pieceWrap);
      }

      if (HOSHI_SQUARE_KEYS.has(`${row},${col}`)) {
        const hoshi = el('span', 'board-hoshi');
        hoshi.setAttribute('aria-hidden', 'true');
        square.appendChild(hoshi);
      }

      fragment.appendChild(square);
    }
  }

  dom.boardGrid.replaceChildren(fragment);

  const topColor = state.boardFlipped ? 'black' : 'white';
  const bottomColor = state.boardFlipped ? 'white' : 'black';
  renderHandArea(dom.handTop, topColor, { isOpponent: true });
  renderHandArea(dom.handBottom, bottomColor, { isOpponent: false });

  // 終了オーバーレイ（最新局面表示かつ終局時のみ）
  const showOverlay =
    state.matchStatus === 'ended' &&
    Boolean(state.resultSummary) &&
    state.viewPly === state.livePly;
  dom.gameOverOverlay.hidden = !showOverlay;
  if (showOverlay) {
    dom.overTitle.textContent = state.resultSummary.title;
    dom.overDetail.textContent = state.resultSummary.detail;
  }

  // 盤面メタ情報 & リプレイナビ
  const currentEntry =
    state.viewPly > 0 ? state.moveEntries[state.viewPly - 1] : null;
  const moveLabel = currentEntry ? currentEntry.displayText : '開始局面';
  dom.boardMeta.textContent = `${moveLabel} / ${state.viewPly}手（全${state.livePly}手）`;

  const canBrowse = !isEngineBusy();
  dom.navFirst.disabled = !canBrowse || state.viewPly <= 0;
  dom.navPrev.disabled = !canBrowse || state.viewPly <= 0;
  dom.navNext.disabled = !canBrowse || state.viewPly >= state.livePly;
  dom.navLast.disabled = !canBrowse || state.viewPly >= state.livePly;
  dom.replayStatus.textContent =
    state.viewPly === state.livePly
      ? '最新局面を表示中'
      : `${state.viewPly}手目を閲覧中`;
}

function isEngineBusy() {
  return ['booting', 'running', 'stepping', 'pausing'].includes(state.matchStatus);
}

function populateEngineSelect(selectEl, currentValue) {
  selectEl.replaceChildren();
  for (const opt of state.availableEngines) {
    const option = document.createElement('option');
    option.value = opt.id;
    option.textContent = opt.label;
    selectEl.appendChild(option);
  }
  const exists = state.availableEngines.some((o) => o.id === currentValue);
  selectEl.value = exists ? currentValue : BUILTIN_MICRO_ID;
  return selectEl.value;
}

function renderStatusAndControls() {
  dom.turnBanner.className = `turn-banner is-${state.statusTone}`;
  dom.turnLabel.textContent = state.statusLabel;
  dom.statusMessage.textContent = state.statusMessage;

  // プライマリ操作ボタン
  if (state.matchStatus === 'running' || state.matchStatus === 'booting') {
    dom.startPauseBtn.textContent = '一時停止';
    dom.startPauseBtn.classList.add('is-pause-mode');
    dom.startPauseBtn.disabled = false;
  } else if (state.matchStatus === 'pausing') {
    dom.startPauseBtn.textContent = '停止待機中...';
    dom.startPauseBtn.classList.add('is-pause-mode');
    dom.startPauseBtn.disabled = true;
  } else if (state.matchStatus === 'stepping') {
    dom.startPauseBtn.textContent = '思考中...';
    dom.startPauseBtn.classList.remove('is-pause-mode');
    dom.startPauseBtn.disabled = true;
  } else if (state.matchStatus === 'paused') {
    dom.startPauseBtn.textContent = '対局再開';
    dom.startPauseBtn.classList.remove('is-pause-mode');
    dom.startPauseBtn.disabled = false;
  } else if (state.matchStatus === 'ended') {
    dom.startPauseBtn.textContent = '対局終了';
    dom.startPauseBtn.classList.remove('is-pause-mode');
    dom.startPauseBtn.disabled = true;
  } else {
    dom.startPauseBtn.textContent = '対局開始';
    dom.startPauseBtn.classList.remove('is-pause-mode');
    dom.startPauseBtn.disabled = false;
  }

  dom.stepBtn.disabled =
    isEngineBusy() || state.matchStatus === 'ended';

  dom.resetBtn.disabled =
    state.matchStatus === 'pausing' ||
    (state.livePly === 0 && state.matchStatus === 'idle');

  const settingsLocked = isEngineBusy();
  dom.manageEvalBtn.disabled = settingsLocked;
  dom.swapSidesBtn.disabled = settingsLocked || state.livePly > 0;
  dom.blackEngine.disabled = settingsLocked;
  dom.whiteEngine.disabled = settingsLocked;
  dom.blackStrategy.disabled = settingsLocked;
  dom.whiteStrategy.disabled = settingsLocked;
  dom.blackTime.disabled = settingsLocked;
  dom.whiteTime.disabled = settingsLocked;
  dom.lowMemoryToggle.disabled = settingsLocked;
  dom.maxMovesSelect.disabled = settingsLocked;

  // 各Select値同期
  state.black.engineId = populateEngineSelect(dom.blackEngine, state.black.engineId);
  state.white.engineId = populateEngineSelect(dom.whiteEngine, state.white.engineId);
  dom.blackStrategy.value = state.black.strategyId;
  dom.whiteStrategy.value = state.white.strategyId;
  dom.blackTime.value = state.black.thinkTime;
  dom.whiteTime.value = state.white.thinkTime;
  dom.lowMemoryToggle.checked = state.lowMemoryMode;
  dom.maxMovesSelect.value = String(state.maxMoves);

  // 両AIライブステータス
  record.goto(state.livePly);
  const activeTurnColor =
    state.matchStatus !== 'ended' ? record.position.color : null;
  dom.statBlack.classList.toggle(
    'is-active',
    isEngineBusy() && activeTurnColor === 'black'
  );
  dom.statWhite.classList.toggle(
    'is-active',
    isEngineBusy() && activeTurnColor === 'white'
  );

  dom.blackName.textContent = getEngineLabel(state.black.engineId);
  dom.whiteName.textContent = getEngineLabel(state.white.engineId);
  dom.blackStage.textContent = state.black.stageText;
  dom.whiteStage.textContent = state.white.stageText;

  dom.blackMetrics.innerHTML =
    `評価値: ${escapeHtml(state.black.scoreText)} / 深さ: ${escapeHtml(state.black.depthText)}<br />NPS: ${escapeHtml(state.black.npsText)}`;
  dom.whiteMetrics.innerHTML =
    `評価値: ${escapeHtml(state.white.scoreText)} / 深さ: ${escapeHtml(state.white.depthText)}<br />NPS: ${escapeHtml(state.white.npsText)}`;

  // KIF出力ボタン
  const hasKif = state.livePly > 0 || state.matchStatus === 'ended';
  dom.copyKifBtn.disabled = !hasKif;
  dom.downloadKifBtn.disabled = !hasKif;
  dom.sendAnalysisBtn.disabled = state.livePly === 0 || isEngineBusy();

  if (state.kifNotice) {
    dom.kifNotice.textContent = state.kifNotice;
    dom.kifNotice.hidden = false;
  } else {
    dom.kifNotice.hidden = true;
  }
}

function renderMoveList() {
  dom.moveCountLabel.textContent = `${state.livePly}手`;

  if (state.moveEntries.length === 0) {
    dom.moveList.replaceChildren(
      el('div', 'ai-move-empty', '対局を開始すると、ここに指し手と評価値が記録されます。')
    );
    return;
  }

  const fragment = document.createDocumentFragment();
  const canClick = !isEngineBusy();

  for (const entry of state.moveEntries) {
    const row = el(
      'button',
      `ai-move-row${entry.ply === state.viewPly ? ' is-current' : ''}`
    );
    row.type = 'button';
    row.disabled = !canClick;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(entry.ply === state.viewPly));

    row.appendChild(el('span', 'ai-move-ply tabular-nums', `${entry.ply}`));
    row.appendChild(el('span', 'ai-move-text', entry.displayText));
    row.appendChild(el('span', 'ai-move-score tabular-nums', entry.scoreText || '—'));
    row.appendChild(
      el(
        'span',
        'ai-move-depth tabular-nums',
        entry.depth != null ? `d${entry.depth}` : ''
      )
    );

    row.addEventListener('click', () => {
      if (isEngineBusy()) return;
      state.viewPly = entry.ply;
      renderBoardAndHands();
      renderMoveList();
    });

    fragment.appendChild(row);
  }

  dom.moveList.replaceChildren(fragment);

  // 最新手へ自動スクロール（最新表示時のみ）
  if (state.viewPly === state.livePly) {
    dom.moveList.scrollTop = dom.moveList.scrollHeight;
  }
}

function renderAll() {
  renderStatusAndControls();
  renderBoardAndHands();
  renderMoveList();
}

function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// === USI Info & Shogi Helpers ===
function parseUsiInfoLine(received) {
  if (/\b(?:lowerbound|upperbound)\b/.test(received)) {
    return null;
  }

  const depthMatch = received.match(/\bdepth\s+(\d+)\b/);
  const multiPvMatch = received.match(/\bmultipv\s+(\d+)\b/);
  const scoreMatch = received.match(/\bscore\s+(cp|mate)\s+(-?\d+)\b/);
  const npsMatch = received.match(/\bnps\s+(\d+)\b/);
  const pvMatch = received.match(/\bpv\s+(.+)$/);

  if (!depthMatch || !scoreMatch) {
    return null;
  }

  const depth = Number(depthMatch[1]);
  const multipv = multiPvMatch ? Number(multiPvMatch[1]) : 1;
  const scoreValue = Number(scoreMatch[2]);
  const nps = npsMatch ? Number(npsMatch[1]) : null;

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
    nps,
    pv,
    move: pv[0] || null,
  };
}

function formatScoreSentePerspective(info, sideColor) {
  if (!info) return '—';
  const sign = sideColor === 'black' ? 1 : -1;

  if (info.scoreType === 'cp') {
    const cp = info.scoreValue * sign;
    return `${cp > 0 ? '+' : ''}${cp}`;
  }

  const rawMateText = String(info.rawScoreText ?? info.scoreValue);
  const engineWins = !rawMateText.startsWith('-');
  const senteWins = engineWins ? sign === 1 : sign === -1;
  const dist = Math.abs(Number(rawMateText) || 0);
  return senteWins ? `先手詰+${dist}` : `後手詰-${dist}`;
}

function formatNps(nps) {
  if (!Number.isFinite(nps) || nps <= 0) return '—';
  if (nps >= 1_000_000) return `${(nps / 1_000_000).toFixed(2)}M`;
  if (nps >= 1_000) return `${Math.round(nps / 1_000)}k`;
  return String(nps);
}

function squareName(row, col) {
  return `${9 - col}${String.fromCharCode(97 + row)}`;
}

function hasAnyLegalMove(position) {
  const squares = position.board.squares;
  const currentColor = position.color;

  for (let row = 0; row < 9; row++) {
    for (let col = 0; col < 9; col++) {
      const piece = squares[row * 9 + col];
      if (!piece || piece.color !== currentColor) continue;

      const from = squareName(row, col);
      for (let toRow = 0; toRow < 9; toRow++) {
        for (let toCol = 0; toCol < 9; toCol++) {
          if (toRow === row && toCol === col) continue;
          const target = squares[toRow * 9 + toCol];
          if (target && target.color === currentColor) continue;
          const to = squareName(toRow, toCol);
          const normalMove = position.createMoveByUSI(from + to);
          if (normalMove && position.isValidMove(normalMove)) return true;
          const promoMove = position.createMoveByUSI(from + to + '+');
          if (promoMove && position.isValidMove(promoMove)) return true;
        }
      }
    }
  }

  const hand = position.hand(currentColor);
  for (const type of HAND_TYPES) {
    if (hand.count(type) <= 0) continue;
    const letter = DROP_LETTERS[type];
    for (let row = 0; row < 9; row++) {
      for (let col = 0; col < 9; col++) {
        if (squares[row * 9 + col]) continue;
        const dropMove = position.createMoveByUSI(`${letter}*${squareName(row, col)}`);
        if (dropMove && position.isValidMove(dropMove)) return true;
      }
    }
  }

  return false;
}

function collectCandidatesFromMap(candidatesMap, source, fallbackUsiMove = null) {
  const list = Array.from(candidatesMap.values())
    .filter((item) => item && item.move)
    .sort((a, b) => a.multipv - b.multipv)
    .map((item) => ({ ...item, source }));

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
      nps: null,
      pv: [fallbackUsiMove],
      source,
    });
  }

  return list;
}

// === Engine Lifecycle for a Side ===
async function ensureEngineForSide(color, sessionToken) {
  const sideConfig = state[color];
  const targetEngineId = sideConfig.engineId;
  const targetThreads = getConcurrentThreadsPerEngine();

  // 省メモリモード: 別側の異なるエンジンがあれば破棄してメモリを解放
  if (state.lowMemoryMode) {
    const otherColor = color === 'black' ? 'white' : 'black';
    const otherSlot = enginePool[otherColor];
    if (otherSlot) {
      if (otherSlot.engineId === targetEngineId) {
        // 同じエンジンIDならワーカーを再利用する
        enginePool[color] = otherSlot;
        enginePool[otherColor] = null;
        state[otherColor].stageText = '待機中';
      } else {
        state[otherColor].stageText = '解放中...';
        renderStatusAndControls();
        await disposeSlot(otherColor, { immediate: false });
        state[otherColor].stageText = '待機中';
      }
    }
  }

  if (sessionToken !== activeSessionToken) {
    throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
  }

  const existing = enginePool[color];
  if (
    existing &&
    !existing.transport.disposed &&
    existing.engineId === targetEngineId
  ) {
    return existing;
  }

  if (existing) {
    await disposeSlot(color, { immediate: false });
  }

  const abortController = new AbortController();
  activeBootAbortController = abortController;

  state[color].stageText = '起動中...';
  state.statusTone = 'thinking';
  state.statusLabel = `${color === 'black' ? '先手' : '後手'}AI 起動中`;
  state.statusMessage = `${getEngineLabel(targetEngineId)} の WASM を初期化しています...`;
  renderStatusAndControls();

  let transport;
  try {
    transport = await createEngineTransport({
      engineId: targetEngineId,
      threadsOverride: targetThreads,
      fallbackToBuiltin: true,
      timeoutMs: 30000,
      signal: abortController.signal,
      onStage: (stage) => {
        if (sessionToken !== activeSessionToken) return;
        if (stage === 'loading-script') {
          state[color].stageText = 'JS読込中';
        } else if (stage === 'loading-wasm') {
          state[color].stageText = 'WASM初期化';
        } else if (stage === 'loading-evaldata') {
          state[color].stageText = '評価関数読込';
        }
        renderStatusAndControls();
      },
      onFatalError: (err) => {
        if (sessionToken !== activeSessionToken) return;
        handleMatchFatalError(err, color);
      },
    });
  } catch (err) {
    if (activeBootAbortController === abortController) {
      activeBootAbortController = null;
    }

    // 同時起動でメモリ不足になった場合は省メモリモードへ自動フォールバック
    if (
      !state.lowMemoryMode &&
      !abortController.signal.aborted &&
      isOutOfMemoryError(err)
    ) {
      state.lowMemoryMode = true;
      saveSettings();
      const otherColor = color === 'black' ? 'white' : 'black';
      await disposeSlot(otherColor, { immediate: false });
      state[otherColor].stageText = '待機中';
      state.statusMessage =
        'メモリ節約のため「省メモリモード（1台ずつ起動）」へ自動切替して再起動します...';
      renderStatusAndControls();
      return ensureEngineForSide(color, sessionToken);
    }

    throw err;
  }

  if (activeBootAbortController === abortController) {
    activeBootAbortController = null;
  }

  if (sessionToken !== activeSessionToken) {
    await transport.disposeAsync?.();
    throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
  }

  const resolvedConfig = transport.engineConfig || ENGINE_CONFIGS.micro;
  if (resolvedConfig.id !== targetEngineId) {
    state[color].engineId = resolvedConfig.id;
  }

  // USI handshake: usi -> usiok -> setoption -> isready -> readyok
  await new Promise((resolve, reject) => {
    let phase = 'usi';
    const timeoutId = window.setTimeout(() => {
      transport.removeMessageListener(onLine);
      reject(new Error('USI初期化がタイムアウトしました。'));
    }, 30000);

    const onAbort = () => {
      window.clearTimeout(timeoutId);
      transport.removeMessageListener(onLine);
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };

    if (abortController.signal.aborted) {
      onAbort();
      return;
    }

    const onLine = (rawLine) => {
      const line = String(rawLine).trim();
      if (phase === 'usi' && line.includes('usiok')) {
        phase = 'ready';
        const fvScale = Number.isFinite(Number(resolvedConfig.fvScale))
          ? Math.round(Number(resolvedConfig.fvScale))
          : 24;
        transport.postMessage('setoption name USI_Hash value 16');
        transport.postMessage('setoption name MultiPV value 1');
        transport.postMessage(
          `setoption name Threads value ${resolvedConfig.threads || targetThreads}`
        );
        transport.postMessage('setoption name EvalDir value evaldata');
        transport.postMessage(`setoption name FV_SCALE value ${fvScale}`);
        transport.postMessage('setoption name MinimumThinkingTime value 1');
        transport.postMessage('setoption name RoundUpToFullSecond value false');
        transport.postMessage('isready');
      } else if (phase === 'ready' && line.includes('readyok')) {
        window.clearTimeout(timeoutId);
        transport.removeMessageListener(onLine);
        resolve();
      }
    };

    transport.addMessageListener(onLine);
    transport.postMessage('usi');
  });

  if (sessionToken !== activeSessionToken) {
    await transport.disposeAsync?.();
    throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
  }

  const slot = {
    transport,
    engineId: resolvedConfig.id,
    fvScale: resolvedConfig.fvScale,
    threads: resolvedConfig.threads || targetThreads,
    appliedMultiPv: 1,
    listener: null,
  };

  enginePool[color] = slot;
  state[color].stageText = '準備完了';
  renderStatusAndControls();
  return slot;
}

// === Match Execution ===
function endGame({ winner, reasonTitle, detail, specialMoveType = null }) {
  state.autoPlay = false;
  state.matchStatus = 'ended';
  state.black.stageText = '終了';
  state.white.stageText = '終了';
  state.statusTone = 'ended';
  state.statusLabel = '対局終了';
  state.statusMessage = `${reasonTitle} — ${detail}`;
  state.resultSummary = {
    winner,
    title: reasonTitle,
    detail,
  };

  record.goto(state.livePly);
  if (specialMoveType) {
    try {
      record.append(specialMoveType);
    } catch {
      // ignore if already ended
    }
  }
  syncRecordMetadata();
  state.viewPly = state.livePly;
  renderAll();
}

function handleMatchFatalError(error, sideColor = null) {
  if (error?.name === 'AbortError') return;
  const msg = error?.message || String(error);
  state.autoPlay = false;
  state.matchStatus = 'paused';
  activeSearch = null;
  if (sideColor) {
    state[sideColor].stageText = 'エラー';
  }
  state.statusTone = 'ended';
  state.statusLabel = 'エンジンエラー';
  state.statusMessage = isOutOfMemoryError(error)
    ? 'メモリ不足のため停止しました。「省メモリモード（1台ずつ起動）」を有効にして再開してください。'
    : `エンジンでエラーが発生しました：${msg}`;
  void disposeAllEngines({ immediate: false }).then(() => {
    renderAll();
  });
}

async function runNextTurn() {
  if (!['running', 'stepping'].includes(state.matchStatus)) {
    return;
  }

  const sessionToken = activeSessionToken;

  // 必ず最新局面に合わせる
  record.goto(state.livePly);
  const turnColor = record.position.color;
  const sideLabel = turnColor === 'black' ? '先手' : '後手';

  // 最大手数チェック
  if (state.maxMoves > 0 && state.livePly >= state.maxMoves) {
    endGame({
      winner: 'draw',
      reasonTitle: '最大手数到達（引き分け）',
      detail: `${state.maxMoves}手に達したため引き分けとしました。`,
      specialMoveType: SpecialMoveType.MAX_MOVES,
    });
    return;
  }

  // 合法手がない場合は手番側の負け
  if (!hasAnyLegalMove(record.position)) {
    const winner = turnColor === 'black' ? 'white' : 'black';
    const winnerLabel = winner === 'black' ? '先手' : '後手';
    endGame({
      winner,
      reasonTitle: `${winnerLabel}の勝ち`,
      detail: `${state.livePly}手までで${sideLabel}に合法手がなくなりました。`,
    });
    return;
  }

  let slot;
  try {
    state.matchStatus = 'booting';
    renderStatusAndControls();
    slot = await ensureEngineForSide(turnColor, sessionToken);
  } catch (error) {
    if (error?.name === 'AbortError' || sessionToken !== activeSessionToken) {
      return;
    }
    handleMatchFatalError(error, turnColor);
    return;
  }

  if (sessionToken !== activeSessionToken) return;
  if (state.matchStatus === 'pausing') {
    finishPause();
    return;
  }

  state.matchStatus = state.autoPlay ? 'running' : 'stepping';
  const sideCfg = state[turnColor];
  const thinkSeconds = Number.parseInt(sideCfg.thinkTime, 10) || 0;
  const searchPlan = planStrategySearch({
    position: record.position,
    moveHistory: state.moveHistory,
    strategyId: sideCfg.strategyId,
    aiColor: turnColor,
    thinkSeconds,
    config: MIGISHIKEN_CONFIG,
  });

  const positionCommand =
    state.moveHistory.length > 0
      ? `position startpos moves ${state.moveHistory.join(' ')}`
      : 'position startpos';

  const searchCtx = {
    sessionToken,
    color: turnColor,
    slot,
    plan: searchPlan,
    positionCommand,
    thinkSeconds,
    phase: 'primary',
    candidatesByPv: new Map(),
    guideCandidatesByPv: new Map(),
    latestDepth: null,
    latestNps: null,
    latestScoreText: sideCfg.scoreText,
    ignoreBestmove: false,
  };
  activeSearch = searchCtx;

  state[turnColor].stageText = '思考中...';
  state.statusTone = 'thinking';
  state.statusLabel = `${sideLabel}AI 思考中（${state.livePly + 1}手目）`;
  state.statusMessage = `${getEngineLabel(sideCfg.engineId)} が指し手を探索しています...`;
  renderStatusAndControls();

  const onLine = (rawLine) => {
    if (sessionToken !== activeSessionToken || activeSearch !== searchCtx) {
      return;
    }

    const line = String(rawLine).trim();

    if (line.startsWith('info ')) {
      const parsed = parseUsiInfoLine(line);
      if (!parsed) return;

      if (searchCtx.phase === 'guide-check') {
        const prev = searchCtx.guideCandidatesByPv.get(parsed.multipv);
        if (!prev || parsed.depth >= prev.depth) {
          searchCtx.guideCandidatesByPv.set(parsed.multipv, parsed);
        }
      } else {
        const prev = searchCtx.candidatesByPv.get(parsed.multipv);
        if (!prev || parsed.depth >= prev.depth) {
          searchCtx.candidatesByPv.set(parsed.multipv, parsed);
        }
        if (parsed.multipv === 1) {
          const scoreStr = formatScoreSentePerspective(parsed, turnColor);
          searchCtx.latestDepth = parsed.depth;
          searchCtx.latestNps = parsed.nps;
          searchCtx.latestScoreText = scoreStr;
          state[turnColor].scoreText = scoreStr;
          state[turnColor].depthText = `${parsed.depth}`;
          if (parsed.nps) {
            state[turnColor].npsText = formatNps(parsed.nps);
          }
          renderStatusAndControls();
        }
      }
      return;
    }

    if (line.startsWith('bestmove')) {
      if (searchCtx.ignoreBestmove || state.matchStatus === 'pausing') {
        slot.transport.removeMessageListener(onLine);
        slot.listener = null;
        activeSearch = null;
        finishPause();
        return;
      }

      const match = line.match(/^bestmove\s+(\S+)/);
      const usiMove = match?.[1];

      // 序盤ガイド確認が必要なら追加探索
      if (
        searchCtx.phase === 'primary' &&
        searchCtx.plan.useStrategy &&
        searchCtx.plan.guideMoves.length > 0 &&
        usiMove &&
        !['resign', 'win', '(none)'].includes(usiMove)
      ) {
        const primaryCandidates = collectCandidatesFromMap(
          searchCtx.candidatesByPv,
          'multipv',
          usiMove
        );
        if (
          !hasAnyGuideMoveInCandidates(primaryCandidates, searchCtx.plan.guideMoves)
        ) {
          try {
            searchCtx.phase = 'guide-check';
            const guidePv = Math.min(3, searchCtx.plan.guideMoves.length);
            if (slot.appliedMultiPv !== guidePv) {
              slot.transport.postMessage(`setoption name MultiPV value ${guidePv}`);
              slot.appliedMultiPv = guidePv;
            }
            slot.transport.postMessage(searchCtx.positionCommand);
            slot.transport.postMessage(
              `go movetime ${MIGISHIKEN_CONFIG.openingGuide.guideCheckMs} ` +
                `searchmoves ${searchCtx.plan.guideMoves.join(' ')}`
            );
            return;
          } catch {
            // ガイド探索に失敗した場合は一次候補を使用
          }
        }
      }

      slot.transport.removeMessageListener(onLine);
      slot.listener = null;
      activeSearch = null;
      state[turnColor].stageText = '待機中';

      handleBestmoveResult(searchCtx, usiMove);
    }
  };

  if (slot.listener) {
    slot.transport.removeMessageListener(slot.listener);
  }
  slot.listener = onLine;
  slot.transport.addMessageListener(onLine);

  try {
    const targetMultiPv = Math.max(1, Number(searchPlan.multiPv) || 1);
    if (slot.appliedMultiPv !== targetMultiPv) {
      slot.transport.postMessage(`setoption name MultiPV value ${targetMultiPv}`);
      slot.appliedMultiPv = targetMultiPv;
    }
    slot.transport.postMessage(positionCommand);

    if (thinkSeconds > 0) {
      const reserveGuide =
        searchPlan.useStrategy && searchPlan.guideMoves.length > 0;
      const primaryMs = reserveGuide
        ? Math.max(
            MIGISHIKEN_CONFIG.openingGuide.minPrimaryMsOnOneSec,
            thinkSeconds * 1000 - MIGISHIKEN_CONFIG.openingGuide.guideCheckMs
          )
        : thinkSeconds * 1000;
      slot.transport.postMessage(`go movetime ${primaryMs}`);
    } else {
      slot.transport.postMessage('go depth 1');
    }
  } catch (error) {
    slot.transport.removeMessageListener(onLine);
    slot.listener = null;
    activeSearch = null;
    handleMatchFatalError(error, turnColor);
  }
}

function handleBestmoveResult(searchCtx, rawUsiMove) {
  const { color: turnColor, sessionToken } = searchCtx;
  if (sessionToken !== activeSessionToken) return;

  const sideLabel = turnColor === 'black' ? '先手' : '後手';
  const opponent = turnColor === 'black' ? 'white' : 'black';
  const opponentLabel = opponent === 'black' ? '先手' : '後手';

  if (rawUsiMove === 'win') {
    endGame({
      winner: turnColor,
      reasonTitle: `${sideLabel}の入玉宣言勝ち`,
      detail: `${state.livePly}手までで${sideLabel}が勝利を宣言しました。`,
      specialMoveType: SpecialMoveType.ENTERING_OF_KING,
    });
    return;
  }

  if (!rawUsiMove || rawUsiMove === 'resign' || rawUsiMove === '(none)') {
    endGame({
      winner: opponent,
      reasonTitle: `${opponentLabel}の勝ち`,
      detail: `${state.livePly + 1}手目で${sideLabel}（${getEngineLabel(state[turnColor].engineId)}）が投了しました。`,
      specialMoveType: SpecialMoveType.RESIGN,
    });
    return;
  }

  // 戦略フィルタを通して最終手を選択
  let finalUsiMove = rawUsiMove;
  let chosenCandidate = null;
  const primaryCandidates = collectCandidatesFromMap(
    searchCtx.candidatesByPv,
    'multipv',
    searchCtx.phase === 'primary' ? rawUsiMove : null
  );
  const guideCandidates =
    searchCtx.phase === 'guide-check'
      ? collectCandidatesFromMap(
          searchCtx.guideCandidatesByPv,
          'guide',
          rawUsiMove
        )
      : [];
  const mergedCandidates = [...primaryCandidates, ...guideCandidates];

  if (mergedCandidates.length > 0) {
    const selection = selectStrategicMove({
      position: record.position,
      candidates: mergedCandidates,
      strategyId: state[turnColor].strategyId,
      aiColor: turnColor,
      moveHistory: state.moveHistory,
      thinkSeconds: searchCtx.thinkSeconds,
      phase: searchCtx.plan.useStrategy ? searchCtx.plan.phase : null,
      config: MIGISHIKEN_CONFIG,
    });
    if (selection.selectedMove) {
      finalUsiMove = selection.selectedMove;
    }
    chosenCandidate = selection.selectedCandidate || mergedCandidates[0];
  }

  record.goto(state.livePly);
  const move = record.position.createMoveByUSI(finalUsiMove);
  if (!move || !record.position.isValidMove(move) || !record.append(move)) {
    // 万一戦略候補に不正手があれば rawUsiMove で再試行
    const fallbackMove = record.position.createMoveByUSI(rawUsiMove);
    if (
      !fallbackMove ||
      !record.position.isValidMove(fallbackMove) ||
      !record.append(fallbackMove)
    ) {
      handleMatchFatalError(
        new Error(`AIの指し手（${finalUsiMove}）を盤面に反映できませんでした。`),
        turnColor
      );
      return;
    }
    finalUsiMove = rawUsiMove;
  }

  state.moveHistory.push(finalUsiMove);
  state.livePly = state.moveHistory.length;
  state.viewPly = state.livePly;

  const scoreText = chosenCandidate
    ? formatScoreSentePerspective(chosenCandidate, turnColor)
    : searchCtx.latestScoreText || '—';
  const depth = chosenCandidate?.depth ?? searchCtx.latestDepth;
  const nps = chosenCandidate?.nps ?? searchCtx.latestNps;

  if (chosenCandidate) {
    state[turnColor].scoreText = scoreText;
    if (depth != null) state[turnColor].depthText = `${depth}`;
    if (nps) state[turnColor].npsText = formatNps(nps);
  }

  state.moveEntries.push({
    ply: state.livePly,
    color: turnColor,
    usi: finalUsiMove,
    displayText: record.current.displayText || finalUsiMove,
    scoreText,
    depth,
    nps,
  });

  // 相手玉が詰んでいる（合法手なし）かチェック
  if (!hasAnyLegalMove(record.position)) {
    endGame({
      winner: turnColor,
      reasonTitle: `${sideLabel}の勝ち`,
      detail: `${state.livePly}手までで${opponentLabel}玉が詰みました。`,
    });
    return;
  }

  // 千日手チェック（同一局面4回出現）
  const repKey = getRepetitionKey(record.position);
  const repCount = (state.repetitionCounts.get(repKey) || 0) + 1;
  state.repetitionCounts.set(repKey, repCount);
  if (repCount >= 4) {
    endGame({
      winner: 'draw',
      reasonTitle: '千日手（引き分け）',
      detail: `${state.livePly}手目で同一局面が4回現れました。`,
      specialMoveType: SpecialMoveType.REPETITION_DRAW,
    });
    return;
  }

  // 次の手番または一時停止
  if (state.autoPlay && state.matchStatus === 'running') {
    state.statusTone = 'thinking';
    state.statusLabel = `進行中（${state.livePly}手）`;
    state.statusMessage = `${record.current.displayText} — 次の手番へ進みます。`;
    renderAll();

    nextMoveTimer = window.setTimeout(() => {
      nextMoveTimer = null;
      void runNextTurn();
    }, 60);
  } else {
    state.autoPlay = false;
    state.matchStatus = 'paused';
    state.statusTone = 'player';
    state.statusLabel = `一時停止中（${state.livePly}手）`;
    state.statusMessage = `${record.current.displayText} まで進みました。「対局再開」または「1手進める」で続行できます。`;
    renderAll();
  }
}

function finishPause() {
  if (pauseWatchdogTimer !== null) {
    window.clearTimeout(pauseWatchdogTimer);
    pauseWatchdogTimer = null;
  }
  state.autoPlay = false;
  state.black.stageText = '待機中';
  state.white.stageText = '待機中';
  state.matchStatus = state.livePly > 0 ? 'paused' : 'idle';
  state.statusTone = state.livePly > 0 ? 'player' : 'idle';
  state.statusLabel =
    state.livePly > 0 ? `一時停止中（${state.livePly}手）` : '観戦待機中';
  state.statusMessage =
    state.livePly > 0
      ? '対局を一時停止しました。「対局再開」または「1手進める」で続行できます。'
      : '対局を停止しました。設定を変更して「対局開始」を押せます。';
  renderAll();
}

function requestPause() {
  if (!isEngineBusy()) return;

  state.autoPlay = false;
  if (nextMoveTimer !== null) {
    window.clearTimeout(nextMoveTimer);
    nextMoveTimer = null;
    finishPause();
    return;
  }

  if (state.matchStatus === 'booting') {
    state.matchStatus = 'pausing';
    if (activeBootAbortController) {
      try {
        activeBootAbortController.abort();
      } catch {
        // ignore
      }
      activeBootAbortController = null;
    }
    finishPause();
    return;
  }

  if (activeSearch) {
    state.matchStatus = 'pausing';
    activeSearch.ignoreBestmove = true;
    state.statusTone = 'thinking';
    state.statusLabel = '停止待機中';
    state.statusMessage = '思考中のエンジンを停止しています...';
    renderStatusAndControls();

    try {
      activeSearch.slot.transport.postMessage('stop');
    } catch {
      // ignore
    }

    if (pauseWatchdogTimer !== null) {
      window.clearTimeout(pauseWatchdogTimer);
    }
    pauseWatchdogTimer = window.setTimeout(() => {
      pauseWatchdogTimer = null;
      if (state.matchStatus === 'pausing') {
        void disposeAllEngines({ immediate: true }).then(() => {
          finishPause();
        });
      }
    }, 5000);
  } else {
    finishPause();
  }
}

async function resetMatch({ keepMessage = null } = {}) {
  await disposeAllEngines({ immediate: false });

  record.clear();
  syncRecordMetadata();
  state.moveHistory = [];
  state.moveEntries = [];
  state.livePly = 0;
  state.viewPly = 0;
  state.resultSummary = null;
  state.autoPlay = false;
  state.kifNotice = '';
  state.matchStatus = 'idle';
  state.statusTone = 'idle';
  state.statusLabel = '観戦待機中';
  state.statusMessage =
    keepMessage ||
    '盤面を初期状態にリセットしました。「対局開始」または「1手進める」で開始できます。';

  for (const side of ['black', 'white']) {
    state[side].scoreText = '—';
    state[side].depthText = '—';
    state[side].npsText = '—';
    state[side].stageText = '待機中';
  }

  resetRepetitionMap();
  renderAll();
}

// === Event Bindings ===
dom.flipBoardBtn.addEventListener('click', () => {
  state.boardFlipped = !state.boardFlipped;
  renderBoardAndHands();
});

dom.navFirst.addEventListener('click', () => {
  if (isEngineBusy()) return;
  state.viewPly = 0;
  renderBoardAndHands();
  renderMoveList();
});

dom.navPrev.addEventListener('click', () => {
  if (isEngineBusy() || state.viewPly <= 0) return;
  state.viewPly -= 1;
  renderBoardAndHands();
  renderMoveList();
});

dom.navNext.addEventListener('click', () => {
  if (isEngineBusy() || state.viewPly >= state.livePly) return;
  state.viewPly += 1;
  renderBoardAndHands();
  renderMoveList();
});

dom.navLast.addEventListener('click', () => {
  if (isEngineBusy()) return;
  state.viewPly = state.livePly;
  renderBoardAndHands();
  renderMoveList();
});

dom.startPauseBtn.addEventListener('click', () => {
  if (state.matchStatus === 'ended') return;

  if (state.matchStatus === 'running' || state.matchStatus === 'booting') {
    requestPause();
    return;
  }

  if (isEngineBusy()) return;

  state.viewPly = state.livePly;
  state.autoPlay = true;
  state.matchStatus = 'running';
  state.kifNotice = '';
  renderAll();
  void runNextTurn();
});

dom.stepBtn.addEventListener('click', () => {
  if (isEngineBusy() || state.matchStatus === 'ended') return;

  state.viewPly = state.livePly;
  state.autoPlay = false;
  state.matchStatus = 'stepping';
  state.kifNotice = '';
  renderAll();
  void runNextTurn();
});

dom.resetBtn.addEventListener('click', () => {
  void resetMatch();
});

dom.overResetBtn.addEventListener('click', () => {
  void resetMatch();
});

dom.swapSidesBtn.addEventListener('click', () => {
  if (isEngineBusy() || state.livePly > 0) return;

  const prevBlack = { ...state.black };
  const prevWhite = { ...state.white };

  state.black.engineId = prevWhite.engineId;
  state.black.strategyId = prevWhite.strategyId;
  state.black.thinkTime = prevWhite.thinkTime;

  state.white.engineId = prevBlack.engineId;
  state.white.strategyId = prevBlack.strategyId;
  state.white.thinkTime = prevBlack.thinkTime;

  saveSettings();
  syncRecordMetadata();
  void disposeAllEngines({ immediate: false }).then(() => {
    state.statusMessage = `先手（${getEngineLabel(state.black.engineId)}）と後手（${getEngineLabel(state.white.engineId)}）を入れ替えました。`;
    renderAll();
  });
});

function handleSideEngineChange(color, nextId) {
  if (isEngineBusy()) return;
  state[color].engineId = nextId;
  saveSettings();
  syncRecordMetadata();
  void disposeSlot(color, { immediate: false }).then(() => {
    state[color].stageText = '待機中';
    renderAll();
  });
}

dom.blackEngine.addEventListener('change', () => {
  handleSideEngineChange('black', dom.blackEngine.value);
});

dom.whiteEngine.addEventListener('change', () => {
  handleSideEngineChange('white', dom.whiteEngine.value);
});

dom.blackStrategy.addEventListener('change', () => {
  if (isEngineBusy()) return;
  state.black.strategyId = normalizeStrategyId(dom.blackStrategy.value);
  saveSettings();
});

dom.whiteStrategy.addEventListener('change', () => {
  if (isEngineBusy()) return;
  state.white.strategyId = normalizeStrategyId(dom.whiteStrategy.value);
  saveSettings();
});

dom.blackTime.addEventListener('change', () => {
  if (isEngineBusy()) return;
  if (VALID_THINK_TIMES.includes(dom.blackTime.value)) {
    state.black.thinkTime = dom.blackTime.value;
    saveSettings();
  }
});

dom.whiteTime.addEventListener('change', () => {
  if (isEngineBusy()) return;
  if (VALID_THINK_TIMES.includes(dom.whiteTime.value)) {
    state.white.thinkTime = dom.whiteTime.value;
    saveSettings();
  }
});

dom.lowMemoryToggle.addEventListener('change', () => {
  if (isEngineBusy()) return;
  state.lowMemoryMode = dom.lowMemoryToggle.checked;
  saveSettings();
  void disposeAllEngines({ immediate: false }).then(() => {
    state.black.stageText = '待機中';
    state.white.stageText = '待機中';
    renderStatusAndControls();
  });
});

dom.maxMovesSelect.addEventListener('change', () => {
  if (isEngineBusy()) return;
  const val = Number(dom.maxMovesSelect.value);
  if (VALID_MAX_MOVES.includes(val)) {
    state.maxMoves = val;
    saveSettings();
  }
});

// === KIF Output & Analysis Handoff ===
function buildMatchKifText() {
  syncRecordMetadata();
  const prevPly = record.current.ply;
  record.goto(record.length);
  const kifText = exportKIF(record);
  record.goto(prevPly);
  return kifText;
}

dom.copyKifBtn.addEventListener('click', async () => {
  const kifText = buildMatchKifText();
  try {
    await navigator.clipboard.writeText(kifText);
    state.kifNotice = 'KIF形式の棋譜をクリップボードにコピーしました。';
  } catch {
    const temp = document.createElement('textarea');
    temp.value = kifText;
    temp.style.position = 'fixed';
    temp.style.opacity = '0';
    document.body.appendChild(temp);
    temp.select();
    try {
      document.execCommand('copy');
      state.kifNotice = 'KIF形式の棋譜をクリップボードにコピーしました。';
    } catch {
      state.kifNotice = 'クリップボードへのコピーに失敗しました。下の「.kif を保存」をお試しください。';
    }
    temp.remove();
  }
  renderStatusAndControls();
});

dom.downloadKifBtn.addEventListener('click', () => {
  const kifText = buildMatchKifText();
  const blob = new Blob([kifText], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    '-',
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join('');
  const a = document.createElement('a');
  a.href = url;
  a.download = `ai-match-${stamp}.kif`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  state.kifNotice = `ai-match-${stamp}.kif を保存しました。`;
  renderStatusAndControls();
});

dom.sendAnalysisBtn.addEventListener('click', async () => {
  if (state.livePly === 0 || isEngineBusy()) return;
  const kifText = buildMatchKifText();
  try {
    sessionStorage.setItem(PENDING_ANALYSIS_KIF_KEY, kifText);
  } catch {
    state.kifNotice = '棋譜の受け渡しに失敗しました。「KIFをコピー」をご利用ください。';
    renderStatusAndControls();
    return;
  }
  await disposeAllEngines({ immediate: true });
  window.location.href = './analysis.html';
});

// === Evaluation Manager Integration ===
async function refreshEngines({ applyDefaultCustomOnFirstVisit = false } = {}) {
  const options = await loadAllEngineOptions();
  state.availableEngines = options;

  // 初回訪問でカスタム評価関数が登録済みなら、先手にカスタム・後手にmicroを自動配置
  if (applyDefaultCustomOnFirstVisit && !state.hasExplicitSaved) {
    const firstCustom = options.find((opt) => isCustomEngineId(opt.id));
    if (firstCustom) {
      state.black.engineId = firstCustom.id;
      state.white.engineId = BUILTIN_MICRO_ID;
    }
  }

  let blackReset = false;
  let whiteReset = false;
  if (!options.some((o) => o.id === state.black.engineId)) {
    state.black.engineId = BUILTIN_MICRO_ID;
    blackReset = true;
  }
  if (!options.some((o) => o.id === state.white.engineId)) {
    state.white.engineId = BUILTIN_MICRO_ID;
    whiteReset = true;
  }

  if (blackReset) await disposeSlot('black', { immediate: false });
  if (whiteReset) await disposeSlot('white', { immediate: false });

  syncRecordMetadata();
  renderAll();
}

const evalModal = createEvalManagerModal({
  onChanged: ({ action, engineId, item } = {}) => {
    void (async () => {
      if (action === 'update' && item?.engineId) {
        if (state.black.engineId === item.engineId) {
          await disposeSlot('black', { immediate: false });
        }
        if (state.white.engineId === item.engineId) {
          await disposeSlot('white', { immediate: false });
        }
      } else if (action === 'delete' && engineId) {
        if (state.black.engineId === engineId) {
          await disposeSlot('black', { immediate: false });
        }
        if (state.white.engineId === engineId) {
          await disposeSlot('white', { immediate: false });
        }
      } else if (action === 'save' && item?.engineId) {
        // 新規登録した nn.bin があり、現在両方が標準microの待機状態なら先手に自動セットすると便利
        if (
          state.matchStatus === 'idle' &&
          state.livePly === 0 &&
          state.black.engineId === BUILTIN_MICRO_ID &&
          state.white.engineId === BUILTIN_MICRO_ID
        ) {
          state.black.engineId = item.engineId;
          saveSettings();
        }
      }
      await refreshEngines();
    })();
  },
  onSelectEngine: (engineId) => {
    if (!isEngineBusy()) {
      handleSideEngineChange('black', engineId);
    }
  },
});

dom.manageEvalBtn.addEventListener('click', () => {
  if (isEngineBusy()) return;
  evalModal.open();
});

subscribeEvalStoreChanges(() => {
  void refreshEngines();
});

window.addEventListener('pagehide', () => {
  void disposeAllEngines({ immediate: true });
});

void refreshEngines({ applyDefaultCustomOnFirstVisit: true });
