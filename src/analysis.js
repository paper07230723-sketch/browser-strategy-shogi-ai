import "./analysis.css";
import {
  AnalysisEngine,
  clearSharedEngineCaches,
  getEngineId,
  isOutOfMemoryError,
} from "./analysis-engine.js";
import {
  loadAllEngineOptions,
  resolveEngineMetadata,
  setStoredEngineId,
} from "./engine-client.js";
import { createEvalManagerModal } from "./eval-manager-modal.js";
import {
  BUILTIN_MICRO_ID,
  subscribeEvalStoreChanges,
} from "./eval-store.js";
import {
  AnalysisScheduler,
  determineWorkerCount,
} from "./analysis-scheduler.js";
import {
  createEvaluationChart,
  getSenteWinRate,
} from "./evaluation-chart.js";
import {
  Color,
  Record,
  PieceType,
  Square,
  importKIF,
  pieceTypeToStringForBoard,
  getBlackPlayerName,
  getWhitePlayerName,
} from "tsshogi";

const app = document.querySelector("#app");

if (!app) {
  throw new Error("棋譜解析画面の表示先が見つかりません。");
}

const MAX_KIF_CHARACTERS = 250_000;
const MAX_MOVE_COUNT = 3_000;
const ANALYSIS_RELOAD_STATE_KEY =
  "browser-strategy-shogi-ai-reload-state-v1";
const PENDING_ANALYSIS_KIF_KEY =
  "browser-strategy-shogi-ai-pending-analysis-kif";

const VALID_ANALYSIS_TIMES = ["1", "3", "5"];

const HAND_PIECES = [
  PieceType.ROOK,
  PieceType.BISHOP,
  PieceType.GOLD,
  PieceType.SILVER,
  PieceType.KNIGHT,
  PieceType.LANCE,
  PieceType.PAWN,
];

const PROMOTED_PIECE_TYPES = new Set([
  PieceType.PROM_PAWN,
  PieceType.PROM_LANCE,
  PieceType.PROM_KNIGHT,
  PieceType.PROM_SILVER,
  PieceType.HORSE,
  PieceType.DRAGON,
]);

const HOSHI_SQUARE_KEYS = new Set(["2,2", "2,5", "5,2", "5,5"]);

const SAMPLE_KIF_TEXT = `手合割：平手
先手：先手
後手：後手
手数----指手---------消費時間--
   1 ７六歩(77)
   2 ３四歩(33)
   3 ２六歩(27)
   4 ４四歩(43)
   5 ４八銀(39)
   6 ４二飛(82)
   7 ２五歩(26)
   8 ３三角(22)
   9 ６八玉(59)
  10 ６二玉(51)`;

const state = {
  record: null,
  moveNodes: [],
  loadedKifuText: "",
  analysisRunning: false,
  analysisCancelled: false,
  analysisResults: [],
  showChartMarkers: false,
  boardFlipped: false,
  kifuInputCollapsed: false,
};

const enginePool = [];
let activeScheduler = null;
let activeAnalysisSession = null;
let evaluationChart = null;

const element = (tag, className, text) => {
  const node = document.createElement(tag);

  if (className) {
    node.className = className;
  }

  if (text !== undefined) {
    node.textContent = text;
  }

  return node;
};

app.innerHTML = `
  <div class="analysis-page-shell">
    <header class="site-topbar">
      <div class="site-topbar-inner">
        <a class="topbar-brand" href="./index.html">
          <span class="topbar-brand-mark" aria-hidden="true">将</span>
          <span class="topbar-brand-title">戦型指定型将棋AI</span>
        </a>

        <nav class="topbar-nav" aria-label="メインナビゲーション">
          <a class="topbar-nav-link" href="./index.html">ホーム</a>
          <a class="topbar-nav-link" href="./game.html">AI対局</a>
          <a class="topbar-nav-link" href="./ai-match.html">AI対AI対局</a>
          <a class="topbar-nav-link is-active" href="./analysis.html" aria-current="page">棋譜解析</a>
        </nav>

        <a class="topbar-action" href="./game.html">AI対局へ →</a>
      </div>
    </header>

    <main class="analysis-shell">
      <header class="analysis-header">
        <div class="analysis-header-text">
          <h1>棋譜解析</h1>
          <p class="analysis-description">
            KIF形式の棋譜を読み込み、五角形盤面での局面確認とAIエンジンによる形勢・悪手解析を行えます。
          </p>
        </div>
      </header>

      <section class="analysis-card analysis-input-card">
        <div class="analysis-input-header">
          <div class="analysis-input-heading">
            <h2>棋譜の読み込み</h2>
            <p class="analysis-input-help">
              KIF形式の棋譜テキストを貼り付けて読み込んでください（ブラウザ内で解析するため外部送信されません）。
            </p>
          </div>
          <button
            type="button"
            id="toggle-kifu-input"
            class="analysis-toggle-button"
            aria-expanded="true"
            aria-controls="analysis-input-body"
          >
            入力欄を折りたたむ
          </button>
        </div>

        <div id="analysis-input-body" class="analysis-input-body">
          <textarea
            id="kifu-input"
            class="analysis-kifu-input"
            placeholder="手合割：平手&#10;先手：先手&#10;後手：後手&#10;手数----指手---------消費時間--&#10;1 ７六歩(77)&#10;2 ３四歩(33)"
            spellcheck="false"
            aria-label="KIF棋譜テキスト"
          ></textarea>

          <div class="analysis-actions">
            <button
              type="button"
              id="load-kifu"
              class="analysis-button analysis-button--primary"
            >
              棋譜を読み込む
            </button>

            <button
              type="button"
              id="load-sample-kifu"
              class="analysis-button"
            >
              サンプル棋譜を入力
            </button>

            <button
              type="button"
              id="clear-kifu"
              class="analysis-button"
            >
              クリア
            </button>
          </div>
        </div>

        <div
          id="analysis-notice"
          class="analysis-notice"
          role="status"
          aria-live="polite"
        >
          棋譜テキストを貼り付けてください。
        </div>
      </section>

      <div class="analysis-layout">
        <section class="analysis-card analysis-board-card">
          <div class="analysis-board-header">
            <div class="analysis-board-title-group">
              <h2>盤面</h2>
              <div
                id="analysis-record-meta"
                class="analysis-record-meta tabular-nums"
              >
                棋譜はまだ読み込まれていません。
              </div>
            </div>
            <button
              type="button"
              id="flip-board"
              class="analysis-flip-button"
              aria-pressed="false"
            >
              盤面反転
            </button>
          </div>

          <div class="analysis-board-area">
            <div id="analysis-hand-top" class="hand-area hand-area--opponent">
              <div id="analysis-hand-white"></div>
            </div>

            <div class="board-frame">
              <div id="analysis-board-files" class="board-files" aria-hidden="true"></div>
              <div class="board-coord-corner" aria-hidden="true"></div>
              <div class="board-area">
                <div
                  id="analysis-board"
                  class="analysis-board"
                  role="grid"
                  aria-label="将棋盤"
                ></div>
                <div
                  id="analysis-board-empty-overlay"
                  class="analysis-board-empty-overlay"
                >
                  <p>KIF棋譜を読み込むと盤面と指し手が表示されます。</p>
                </div>
              </div>
              <div id="analysis-board-ranks" class="board-ranks" aria-hidden="true"></div>
            </div>

            <div id="analysis-hand-bottom" class="hand-area hand-area--player">
              <div id="analysis-hand-black"></div>
            </div>

            <div class="board-legend">
              <span class="legend-item"><span class="legend-swatch legend-swatch--to" aria-hidden="true"></span>1手前の移動先</span>
              <span class="legend-item"><span class="legend-swatch legend-swatch--from" aria-hidden="true"></span>移動前のマス</span>
            </div>
          </div>

          <div class="analysis-navigation" role="group" aria-label="局面移動">
            <button
              type="button"
              id="goto-first"
              class="analysis-button"
              disabled
            >
              最初
            </button>

            <button
              type="button"
              id="go-back"
              class="analysis-button"
              disabled
            >
              ◀ 戻る
            </button>

            <button
              type="button"
              id="go-forward"
              class="analysis-button"
              disabled
            >
              進む ▶
            </button>

            <button
              type="button"
              id="goto-last"
              class="analysis-button"
              disabled
            >
              最後
            </button>
          </div>

          <div
            id="analysis-position-status"
            class="analysis-position-status tabular-nums"
            aria-live="polite"
          >
            開始局面
          </div>
        </section>

        <aside class="analysis-sidebar">
          <section class="analysis-card analysis-engine-card">
            <h2>AI棋譜解析</h2>

            <p class="analysis-engine-description">
              読み込んだ棋譜の各局面を、選択中のAIエンジンで探索して評価します。
            </p>

            <div class="analysis-engine-settings-grid">
              <label class="analysis-engine-field" for="analysis-engine-select">
                <span>使用エンジン</span>
                <div class="analysis-engine-select-row">
                  <select id="analysis-engine-select">
                    <option value="micro">つようら王11micro（標準）</option>
                  </select>
                  <button
                    type="button"
                    id="analysis-open-eval-manager"
                    class="analysis-manage-button"
                  >
                    管理
                  </button>
                </div>
              </label>

              <label class="analysis-engine-field" for="analysis-think-time">
                <span>1局面の解析時間</span>
                <select id="analysis-think-time">
                  <option value="1" selected>1秒</option>
                  <option value="3">3秒</option>
                  <option value="5">5秒</option>
                </select>
              </label>
            </div>

            <div class="analysis-engine-actions">
              <button
                type="button"
                id="start-analysis"
                class="analysis-button analysis-button--primary"
                disabled
              >
                解析開始
              </button>

              <button
                type="button"
                id="stop-analysis"
                class="analysis-button"
                disabled
              >
                解析停止
              </button>
            </div>

            <div
              id="analysis-engine-status"
              class="analysis-notice"
              role="status"
              aria-live="polite"
            >
              棋譜を読み込むと解析を開始できます。
            </div>
          </section>

          <section class="analysis-card analysis-move-card">
            <div class="analysis-move-header">
              <h2>指し手一覧</h2>
              <span id="analysis-move-count" class="analysis-move-count tabular-nums">0手</span>
            </div>

            <div
              id="analysis-move-list"
              class="analysis-move-list"
            >
              <div class="analysis-placeholder">
                棋譜を読み込むと指し手が表示されます。
              </div>
            </div>
          </section>
        </aside>
      </div>

      <section class="analysis-card analysis-results-card" aria-labelledby="results-heading">
        <div class="analysis-results-card-header">
          <h2 id="results-heading">形勢グラフ・解析結果一覧</h2>
          <span class="analysis-results-hint">グラフの点や行をクリックするとその局面へ移動します</span>
        </div>

        <div
          id="analysis-progress"
          class="analysis-progress"
        >
          <div class="analysis-placeholder">
            解析を実行すると形勢グラフと各局面の評価値がここに表示されます。
          </div>
        </div>
      </section>
    </main>

    <footer class="analysis-footer">
      <div class="analysis-footer-inner">
        <span class="analysis-footer-brand">戦型指定型将棋AI</span>
        <nav class="analysis-footer-links" aria-label="フッターナビゲーション">
          <a href="./index.html">ホーム</a>
          <a href="./game.html">AI対局</a>
          <a href="./ai-match.html">AI対AI対局</a>
          <a href="./analysis.html">棋譜解析</a>
        </nav>
      </div>
    </footer>
  </div>
`;

const input = document.querySelector("#kifu-input");
const inputBody = document.querySelector("#analysis-input-body");
const toggleInputButton = document.querySelector("#toggle-kifu-input");
const loadButton = document.querySelector("#load-kifu");
const sampleButton = document.querySelector("#load-sample-kifu");
const clearButton = document.querySelector("#clear-kifu");

const notice = document.querySelector("#analysis-notice");
const meta = document.querySelector("#analysis-record-meta");
const board = document.querySelector("#analysis-board");
const boardFiles = document.querySelector("#analysis-board-files");
const boardRanks = document.querySelector("#analysis-board-ranks");
const boardEmptyOverlay = document.querySelector("#analysis-board-empty-overlay");
const flipBoardButton = document.querySelector("#flip-board");
const handTopContainer = document.querySelector("#analysis-hand-top");
const handBottomContainer = document.querySelector("#analysis-hand-bottom");
const moveList = document.querySelector("#analysis-move-list");
const moveCountLabel = document.querySelector("#analysis-move-count");
const positionStatus = document.querySelector("#analysis-position-status");

const firstButton = document.querySelector("#goto-first");
const backButton = document.querySelector("#go-back");
const forwardButton = document.querySelector("#go-forward");
const lastButton = document.querySelector("#goto-last");
const engineSelect = document.querySelector("#analysis-engine-select");
const manageEvalButton = document.querySelector("#analysis-open-eval-manager");
const thinkTimeSelect = document.querySelector("#analysis-think-time");
const startAnalysisButton = document.querySelector("#start-analysis");
const stopAnalysisButton = document.querySelector("#stop-analysis");
const engineStatus = document.querySelector("#analysis-engine-status");
const analysisProgress = document.querySelector("#analysis-progress");
let availableEngineOptions = [
  {
    id: BUILTIN_MICRO_ID,
    label: "つようら王11micro（標準）",
    shortLabel: "つようら王11micro",
  },
];

let pendingDisposePromise = Promise.resolve();

function setKifuInputCollapsed(collapsed) {
  state.kifuInputCollapsed = Boolean(collapsed);
  inputBody.hidden = state.kifuInputCollapsed;
  toggleInputButton.setAttribute(
    "aria-expanded",
    String(!state.kifuInputCollapsed)
  );
  toggleInputButton.textContent = state.kifuInputCollapsed
    ? "入力欄を開く"
    : "入力欄を折りたたむ";
}

function disposeEngineAt(workerIndex) {
  const existing = enginePool[workerIndex];
  enginePool[workerIndex] = null;

  if (!existing) return Promise.resolve();

  if (typeof existing.disposeAsync === "function") {
    return existing.disposeAsync().catch(() => {});
  }
  if (typeof existing.dispose === "function") {
    existing.dispose();
  }
  return Promise.resolve();
}

function disposeAllEngines() {
  const tasks = [];
  for (let index = 0; index < enginePool.length; index++) {
    tasks.push(disposeEngineAt(index));
  }
  enginePool.length = 0;
  pendingDisposePromise = Promise.allSettled(tasks).then(() => {});
  return pendingDisposePromise;
}

function getOrCreateEngine(workerIndex, engineId) {
  const existing = enginePool[workerIndex];

  if (
    existing &&
    !existing.disposed &&
    existing.phase !== "error" &&
    existing.phase !== "disposed" &&
    existing.engineId === engineId
  ) {
    return existing;
  }

  if (existing) {
    disposeEngineAt(workerIndex);
  }

  const engine = new AnalysisEngine({
    engineId,
    // 並列動作時に各エンジンの通知が上書きし合うのを防ぐため、
    // 解析中の表示はスケジューラ経由で1行に集約する
    onStatus: () => {},
  });

  enginePool[workerIndex] = engine;
  return engine;
}

function showNotice(message, type = "") {
  notice.className = "analysis-notice";

  if (type) {
    notice.classList.add(`analysis-notice--${type}`);
  }

  notice.textContent = message;
}

function updateNavigation() {
  const record = state.record;

  const available = !!record;
  const currentPly = available ? record.current.ply : 0;
  const totalPly = available ? record.length : 0;

  firstButton.disabled = !available || currentPly === 0;
  backButton.disabled = !available || currentPly === 0;

  forwardButton.disabled =
    !available || currentPly >= totalPly;

  lastButton.disabled =
    !available || currentPly >= totalPly;
}

function renderBoardCoordinates() {
  const files = state.boardFlipped
    ? ["1", "2", "3", "4", "5", "6", "7", "8", "9"]
    : ["9", "8", "7", "6", "5", "4", "3", "2", "1"];

  const ranks = state.boardFlipped
    ? ["九", "八", "七", "六", "五", "四", "三", "二", "一"]
    : ["一", "二", "三", "四", "五", "六", "七", "八", "九"];

  const fileNodes = files.map((file) =>
    element("span", "board-coord-file", file)
  );
  const rankNodes = ranks.map((rank) =>
    element("span", "board-coord-rank", rank)
  );

  boardFiles.replaceChildren(...fileNodes);
  boardRanks.replaceChildren(...rankNodes);
}

function renderHand(color, targetContainer, label, { isOpponent }) {
  const isTurn =
    Boolean(state.record) && state.record.position.color === color;

  targetContainer.className = `hand-area ${
    isOpponent ? "hand-area--opponent" : "hand-area--player"
  }${isTurn ? " is-active-turn" : ""}`;

  const wrapper = element("div");
  wrapper.id =
    color === Color.WHITE ? "analysis-hand-white" : "analysis-hand-black";

  const header = element("div", "hand-header");
  header.appendChild(element("h3", "hand-title", `${label}の持ち駒`));
  if (isTurn) {
    header.appendChild(
      element("span", "hand-turn-indicator", "手番")
    );
  }
  wrapper.appendChild(header);

  const piecesContainer = element("div", "hand-pieces");

  if (!state.record) {
    piecesContainer.appendChild(
      element("span", "analysis-hand-empty", "なし")
    );
    wrapper.appendChild(piecesContainer);
    targetContainer.replaceChildren(wrapper);
    return;
  }

  const hand = state.record.position.hand(color);
  let hasPieces = false;

  for (const type of HAND_PIECES) {
    const count = hand.count(type);

    if (count <= 0) continue;

    hasPieces = true;

    const item = element("span", "hand-piece-badge");
    const koma = element(
      "span",
      "hand-piece-koma",
      pieceTypeToStringForBoard(type)
    );
    item.appendChild(koma);

    if (count > 1) {
      item.appendChild(
        element("span", "hand-piece-count tabular-nums", `×${count}`)
      );
    }

    piecesContainer.appendChild(item);
  }

  if (!hasPieces) {
    piecesContainer.appendChild(
      element("span", "analysis-hand-empty", "なし")
    );
  }

  wrapper.appendChild(piecesContainer);
  targetContainer.replaceChildren(wrapper);
}

function getCurrentMoveHighlights() {
  if (!state.record || state.record.current.ply === 0) {
    return null;
  }

  const move = state.record.current.move;
  if (!move || !(move.to instanceof Square)) {
    return null;
  }

  const to = { file: move.to.file, rank: move.to.rank };
  const from =
    move.from instanceof Square
      ? { file: move.from.file, rank: move.from.rank }
      : null;

  return {
    to,
    from,
    isDrop: from === null,
  };
}

function renderEmptyBoardGrid() {
  renderBoardCoordinates();
  board.classList.toggle("flipped", state.boardFlipped);

  const fragment = document.createDocumentFragment();
  for (let row = 0; row < 9; row++) {
    for (let col = 0; col < 9; col++) {
      const square = element("div", "analysis-square");
      square.setAttribute("role", "gridcell");

      if (HOSHI_SQUARE_KEYS.has(`${row},${col}`)) {
        const hoshi = element("span", "board-hoshi");
        hoshi.setAttribute("aria-hidden", "true");
        square.appendChild(hoshi);
      }

      fragment.appendChild(square);
    }
  }

  board.replaceChildren(fragment);
  boardEmptyOverlay.hidden = false;

  const topColor = state.boardFlipped ? Color.BLACK : Color.WHITE;
  const bottomColor = state.boardFlipped ? Color.WHITE : Color.BLACK;
  renderHand(
    topColor,
    handTopContainer,
    topColor === Color.BLACK ? "先手" : "後手",
    { isOpponent: true }
  );
  renderHand(
    bottomColor,
    handBottomContainer,
    bottomColor === Color.BLACK ? "先手" : "後手",
    { isOpponent: false }
  );
}

function renderBoard() {
  if (!state.record) {
    renderEmptyBoardGrid();
    return;
  }

  renderBoardCoordinates();
  board.classList.toggle("flipped", state.boardFlipped);
  boardEmptyOverlay.hidden = true;

  const position = state.record.position;
  const highlights = getCurrentMoveHighlights();
  const fragment = document.createDocumentFragment();

  for (let row = 0; row < 9; row++) {
    for (let col = 0; col < 9; col++) {
      const file = 9 - col;
      const rank = row + 1;
      const piece = position.board.at(new Square(file, rank));
      const square = element("div", "analysis-square");

      const isLastTo =
        Boolean(highlights) &&
        highlights.to.file === file &&
        highlights.to.rank === rank;

      const isLastFrom =
        Boolean(highlights?.from) &&
        highlights.from.file === file &&
        highlights.from.rank === rank;

      if (isLastTo) {
        square.classList.add("last-move-to");
        if (highlights.isDrop) {
          square.classList.add("last-move-drop");
        }
      }
      if (isLastFrom) {
        square.classList.add("last-move-from");
      }

      square.setAttribute("role", "gridcell");

      const labelParts = [`${file}筋${rank}段`];
      if (piece) {
        labelParts.push(
          `${piece.color === Color.BLACK ? "先手" : "後手"}の${pieceTypeToStringForBoard(piece.type)}`
        );
      } else {
        labelParts.push("空き");
      }
      if (isLastTo) {
        labelParts.push("直前の移動先");
      } else if (isLastFrom) {
        labelParts.push("直前の移動元");
      }
      square.setAttribute("aria-label", labelParts.join(" "));

      if (HOSHI_SQUARE_KEYS.has(`${row},${col}`)) {
        const hoshi = element("span", "board-hoshi");
        hoshi.setAttribute("aria-hidden", "true");
        square.appendChild(hoshi);
      }

      if (isLastFrom && !piece) {
        const fromMarker = element("span", "last-from-marker");
        fromMarker.setAttribute("aria-hidden", "true");
        square.appendChild(fromMarker);
      }

      if (piece) {
        const pieceWrap = element(
          "span",
          `piece-wrap${piece.color === Color.WHITE ? " gote" : ""}`
        );
        const pieceElement = element(
          "span",
          `piece${PROMOTED_PIECE_TYPES.has(piece.type) ? " is-promoted" : ""}`,
          pieceTypeToStringForBoard(piece.type)
        );
        pieceWrap.appendChild(pieceElement);
        square.appendChild(pieceWrap);
      }

      fragment.appendChild(square);
    }
  }

  board.replaceChildren(fragment);

  const topColor = state.boardFlipped ? Color.BLACK : Color.WHITE;
  const bottomColor = state.boardFlipped ? Color.WHITE : Color.BLACK;
  renderHand(
    topColor,
    handTopContainer,
    topColor === Color.BLACK ? "先手" : "後手",
    { isOpponent: true }
  );
  renderHand(
    bottomColor,
    handBottomContainer,
    bottomColor === Color.BLACK ? "先手" : "後手",
    { isOpponent: false }
  );
}

function updateMoveSelection() {
  if (!state.record) return;

  const currentPly = state.record.current.ply;

  // 指し手一覧の選択状態を更新
  for (const button of moveList.querySelectorAll(
    ".analysis-move-button"
  )) {
    const selected = Number(button.dataset.ply) === currentPly;

    button.classList.toggle("is-current", selected);

    if (selected) {
      button.setAttribute("aria-current", "step");
    } else {
      button.removeAttribute("aria-current");
    }
  }

  // 解析結果表の選択状態を更新
  for (const row of analysisProgress.querySelectorAll(
    ".analysis-results-row"
  )) {
    const selected = Number(row.dataset.ply) === currentPly;

    row.classList.toggle("is-current", selected);

    if (selected) {
      row.setAttribute("aria-current", "step");
    } else {
      row.removeAttribute("aria-current");
    }
  }
}

function renderPosition() {
  if (!state.record) return;

  const record = state.record;
  const current = record.current;

  renderBoard();

  const turn =
    record.position.color === Color.BLACK ? "先手" : "後手";

  positionStatus.textContent =
    current.ply === 0
      ? `開始局面 · 手番：${turn}`
      : `${current.ply}手目 · ${current.displayText} · 次の手番：${turn}`;

  updateNavigation();
  updateMoveSelection();
  evaluationChart?.setCurrentPly(current.ply);
}

function renderMoveList() {
  const fragment = document.createDocumentFragment();
  moveCountLabel.textContent = `${state.moveNodes.length}手`;

  for (const node of state.moveNodes) {
    const button = element(
      "button",
      "analysis-move-button"
    );

    button.type = "button";
    button.dataset.ply = String(node.ply);

    const number = element(
      "span",
      "analysis-move-number tabular-nums",
      `${node.ply}.`
    );

    const move = element(
      "span",
      "analysis-move-text",
      node.displayText
    );

    button.append(number, move);

    button.addEventListener("click", () => {
      state.record.goto(node.ply);
      renderPosition();

      button.scrollIntoView({
        block: "nearest",
        behavior: "auto",
      });
    });

    fragment.appendChild(button);
  }

  if (state.moveNodes.length === 0) {
    fragment.appendChild(
      element(
        "div",
        "analysis-placeholder",
        "指し手がありません。"
      )
    );
  }

  moveList.replaceChildren(fragment);
  updateMoveSelection();
}

function renderLoadedRecord() {
  const record = state.record;

  const blackName =
    getBlackPlayerName(record.metadata) || "先手";

  const whiteName =
    getWhitePlayerName(record.metadata) || "後手";

  meta.textContent =
    `▲${blackName} 対 △${whiteName} · 全${record.length}手`;

  renderBoard();
  renderMoveList();
  renderPosition();
}

function loadKifu() {
  const text = input.value;

  if (!text.trim()) {
    showNotice(
      "棋譜テキストを貼り付けてください。",
      "error"
    );
    return;
  }

  if (text.length > MAX_KIF_CHARACTERS) {
    showNotice(
      `棋譜が長すぎます。${MAX_KIF_CHARACTERS.toLocaleString()}文字以内にしてください。`,
      "error"
    );
    return;
  }

  loadButton.disabled = true;
  showNotice("棋譜を読み込んでいます...");

  // Safariの画面更新を先に反映してから解析する。
  requestAnimationFrame(() => {
    try {
      const imported = importKIF(text);

      if (imported instanceof Error) {
        throw imported;
      }

      imported.goto(0);
      imported.resetAllBranchSelection();

      const nodes = imported.moves.filter(
        (node) => node.ply > 0
      );

      if (nodes.length > MAX_MOVE_COUNT) {
        throw new Error(
          `この画面では${MAX_MOVE_COUNT.toLocaleString()}手までの棋譜に対応しています。`
        );
      }

      state.record = imported;
      state.moveNodes = nodes;
      state.loadedKifuText = text;
      startAnalysisButton.disabled = false;
      state.analysisResults = [];
      renderAnalysisResults();

      renderLoadedRecord();
      setKifuInputCollapsed(true);

      showNotice(
        `棋譜を読み込みました（全${imported.length}手）。右側の「解析開始」または矢印ボタンで局面を確認できます。`,
        "success"
      );
    } catch (error) {
      console.error("KIF読み込みエラー:", error);

      showNotice(
        `棋譜を読み込めませんでした。${error?.message || "KIF形式を確認してください。"}`,
        "error"
      );
    } finally {
      loadButton.disabled = false;
    }
  });
}

// 入力欄折りたたみ・サンプル読込・盤面反転
toggleInputButton.addEventListener("click", () => {
  setKifuInputCollapsed(!state.kifuInputCollapsed);
});

sampleButton.addEventListener("click", () => {
  if (state.analysisRunning) return;
  input.value = SAMPLE_KIF_TEXT;
  loadKifu();
});

flipBoardButton.addEventListener("click", () => {
  state.boardFlipped = !state.boardFlipped;
  flipBoardButton.setAttribute("aria-pressed", String(state.boardFlipped));
  flipBoardButton.classList.toggle("is-active", state.boardFlipped);
  renderBoard();
});

// 前後の移動
firstButton.addEventListener("click", () => {
  if (!state.record) return;

  state.record.goto(0);
  renderPosition();
});

backButton.addEventListener("click", () => {
  if (!state.record) return;

  state.record.goBack();
  renderPosition();
});

forwardButton.addEventListener("click", () => {
  if (!state.record) return;

  state.record.goForward();
  renderPosition();
});

lastButton.addEventListener("click", () => {
  if (!state.record) return;

  state.record.goto(state.record.length);
  renderPosition();
});

// キーボードによる局面移動
document.addEventListener("keydown", (event) => {
  if (!state.record) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;

  const target = event.target;
  if (
    target instanceof HTMLElement &&
    (target.tagName === "TEXTAREA" ||
      target.tagName === "INPUT" ||
      target.tagName === "SELECT" ||
      target.isContentEditable)
  ) {
    return;
  }

  if (event.key === "ArrowLeft") {
    event.preventDefault();
    state.record.goBack();
    renderPosition();
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    state.record.goForward();
    renderPosition();
  } else if (event.key === "Home") {
    event.preventDefault();
    state.record.goto(0);
    renderPosition();
  } else if (event.key === "End") {
    event.preventDefault();
    state.record.goto(state.record.length);
    renderPosition();
  }
});

// 棋譜読み込み
loadButton.addEventListener("click", loadKifu);

function getOptionLabel(engineId) {
  return (
    availableEngineOptions.find((o) => o.id === engineId)?.shortLabel ||
    "つようら王11micro"
  );
}

async function refreshAnalysisEngineOptions() {
  const options = await loadAllEngineOptions();
  availableEngineOptions = options;
  const currentSaved = getEngineId();

  const fragment = document.createDocumentFragment();
  for (const opt of options) {
    const optionEl = document.createElement("option");
    optionEl.value = opt.id;
    optionEl.textContent = opt.label;
    fragment.appendChild(optionEl);
  }
  engineSelect.replaceChildren(fragment);

  const validId = options.some((o) => o.id === currentSaved)
    ? currentSaved
    : BUILTIN_MICRO_ID;

  if (validId !== currentSaved) {
    try {
      setStoredEngineId(validId);
    } catch {
      // ignore
    }
    if (!state.analysisRunning) {
      disposeAllEngines();
      clearSharedEngineCaches();
    }
  }

  engineSelect.value = validId;
}

function selectAnalysisEngine(nextEngineId) {
  if (state.analysisRunning) {
    engineSelect.value = getEngineId();
    return;
  }

  const previousEngineId = getEngineId();
  const targetOption = availableEngineOptions.find((o) => o.id === nextEngineId);
  if (!targetOption) {
    engineSelect.value = previousEngineId;
    return;
  }

  if (nextEngineId === previousEngineId) {
    engineSelect.value = nextEngineId;
    return;
  }

  try {
    setStoredEngineId(nextEngineId);
  } catch (error) {
    engineSelect.value = previousEngineId;
    engineStatus.textContent =
      `エンジン設定を保存できませんでした：${error?.message || String(error)}`;
    return;
  }

  engineSelect.value = nextEngineId;
  disposeAllEngines();
  clearSharedEngineCaches();

  engineStatus.textContent =
    `使用するエンジンを「${targetOption.shortLabel || targetOption.label}」に切り替えました。`;
}

const evalManagerModal = createEvalManagerModal({
  onChanged: ({ action, item, engineId } = {}) => {
    void (async () => {
      await refreshAnalysisEngineOptions();
      const current = getEngineId();
      if (
        (action === "update" && item?.engineId === current) ||
        (action === "delete" && engineId === current)
      ) {
        disposeAllEngines();
        clearSharedEngineCaches();
      }
    })();
  },
  onSelectEngine: (engineId) => {
    void (async () => {
      await refreshAnalysisEngineOptions();
      selectAnalysisEngine(engineId);
    })();
  },
});

manageEvalButton.addEventListener("click", () => {
  if (state.analysisRunning) return;
  evalManagerModal.open();
});

subscribeEvalStoreChanges(() => {
  void refreshAnalysisEngineOptions();
});

engineSelect.addEventListener("change", () => {
  selectAnalysisEngine(engineSelect.value);
});

// 入力のクリア
clearButton.addEventListener("click", () => {
  input.value = "";

  state.record = null;
  state.moveNodes = [];
  state.loadedKifuText = "";
  state.analysisResults = [];
  state.analysisCancelled = false;

  meta.textContent = "棋譜はまだ読み込まれていません。";
  moveCountLabel.textContent = "0手";

  renderEmptyBoardGrid();

  moveList.replaceChildren(
    element(
      "div",
      "analysis-placeholder",
      "棋譜を読み込むと指し手が表示されます。"
    )
  );

  positionStatus.textContent = "開始局面";

  analysisProgress.replaceChildren(
    element(
      "div",
      "analysis-placeholder",
      "解析を実行すると形勢グラフと各局面の評価値がここに表示されます。"
    )
  );

  startAnalysisButton.disabled = true;
  stopAnalysisButton.disabled = true;
  setKifuInputCollapsed(false);

  updateNavigation();

  if (!state.analysisRunning) {
    disposeAllEngines();
    clearSharedEngineCaches();
  }

  showNotice("入力と読み込んだ棋譜をクリアしました。");
});

renderEmptyBoardGrid();
updateNavigation();

function normalizeInfoToSentePerspective(info, sentePerspectiveSign) {
  if (!info?.score || !Number.isFinite(info.score.value)) {
    return info;
  }

  return {
    ...info,
    score: {
      ...info.score,
      value: info.score.value * sentePerspectiveSign,
    },
  };
}

function formatEvaluation(info) {
  if (!info?.score || !Number.isFinite(info.score.value)) {
    return "評価値：取得できませんでした";
  }

  const { type, value } = info.score;

  if (type === "mate") {
    if (value === 0) {
      return "詰み判定（手数0）";
    }

    const winner = value > 0 ? "先手" : "後手";
    const mateMoves = Math.abs(value);

    return `${winner}勝ち（${mateMoves}手詰み）`;
  }

  const displayValue = value > 0 ? `+${value}` : String(value);

  let advantage;

  if (value >= 1500) {
    advantage = "先手勝勢";
  } else if (value >= 800) {
    advantage = "先手優勢";
  } else if (value >= 300) {
    advantage = "先手有利";
  } else if (value <= -1500) {
    advantage = "後手勝勢";
  } else if (value <= -800) {
    advantage = "後手優勢";
  } else if (value <= -300) {
    advantage = "後手有利";
  } else {
    advantage = "互角";
  }

  return `評価値：${displayValue}cp（${advantage}）`;
}

function getMoveJudgment(result, resultsByPly) {
  if (result.ply === 0) return "—";

  const previousResult = resultsByPly.get(result.ply - 1);

  if (!previousResult) return "—";

  const beforeSenteWinRate = getSenteWinRate(previousResult.info);
  const afterSenteWinRate = getSenteWinRate(result.info);

  if (
    beforeSenteWinRate === null ||
    afterSenteWinRate === null
  ) {
    return "—";
  }

  const moverSign = previousResult.sentePerspectiveSign;

  const beforeMoverWinRate =
    moverSign === 1
      ? beforeSenteWinRate
      : 100 - beforeSenteWinRate;

  const afterMoverWinRate =
    moverSign === 1
      ? afterSenteWinRate
      : 100 - afterSenteWinRate;

  const winRateDrop = beforeMoverWinRate - afterMoverWinRate;

  if (winRateDrop >= 10) return "悪手";
  if (winRateDrop >= 5) return "疑問手";

  return "—";
}

const SPECIAL_BEST_MOVE_LABELS = Object.freeze({
  resign: "投了",
  win: "入玉宣言",
  draw: "引き分け",
  rep_draw: "千日手",
  timeout: "時間切れ",
  break: "中断",
  "0000": "候補手なし",
});

function formatBestMove(sfen, bestmove) {
  if (!bestmove) {
    return "取得できませんでした";
  }

  if (Object.hasOwn(SPECIAL_BEST_MOVE_LABELS, bestmove)) {
    return SPECIAL_BEST_MOVE_LABELS[bestmove];
  }

  const record = Record.newByUSI(
    `sfen ${sfen} moves ${bestmove}`
  );

  if (record instanceof Error || record.current.ply === 0) {
    return bestmove;
  }

  return record.current.displayText || bestmove;
}

function formatPlayedMove(move) {
  if (!move || move === "開始局面") {
    return "—";
  }

  return move;
}

function collectAnalysisPositions() {
  const record = state.record;
  const originalPly = record.current.ply;
  const positions = [];

  try {
    for (let ply = 0; ply <= record.length; ply++) {
      record.goto(ply);

      positions.push({
        ply,
        sfen: record.position.sfen,
        move: ply === 0
          ? "開始局面"
          : record.current.displayText,
        sentePerspectiveSign:
          record.position.color === Color.BLACK ? 1 : -1,
      });
    }
  } finally {
    record.goto(originalPly);
    renderPosition();
  }

  return positions;
}

function renderAnalysisResults() {
  evaluationChart = null;

  const fragment = document.createDocumentFragment();

  const list = element("div", "analysis-results-list");
  const header = element("div", "analysis-results-header");

  for (const label of [
    "手数",
    "指し手",
    "判定",
    "推奨手",
    "評価値",
    "深さ",
  ]) {
    header.appendChild(element("span", "", label));
  }

  list.appendChild(header);

  const resultsByPly = new Map(
    state.analysisResults.map((result) => [result.ply, result])
  );

  for (const result of state.analysisResults) {
    const row = element("button", "analysis-results-row");

    row.type = "button";
    row.dataset.ply = String(result.ply);

    const previousResult = resultsByPly.get(result.ply - 1);

    const ply = element(
      "span",
      "analysis-result-ply tabular-nums",
      result.ply === 0 ? "開始" : `${result.ply}手目`
    );

    const move = element(
      "span",
      "analysis-result-move",
      formatPlayedMove(result.move)
    );

    const judgmentText = getMoveJudgment(result, resultsByPly);
    const judgment = element(
      "span",
      `analysis-result-judgment${
        judgmentText === "悪手"
          ? " is-blunder"
          : judgmentText === "疑問手"
            ? " is-question"
            : ""
      }`,
      judgmentText
    );

    const bestMove = element(
      "span",
      "analysis-result-bestmove",
      previousResult
        ? formatBestMove(
            previousResult.sfen,
            previousResult.bestmove
          )
        : "—"
    );

    const evaluation = element(
      "span",
      "analysis-result-evaluation tabular-nums",
      formatEvaluation(result.info).replace(/^評価値：/, "")
    );

    const depth = element(
      "span",
      "analysis-result-depth tabular-nums",
      result.info?.depth ?? "—"
    );

    row.append(ply, move, judgment, bestMove, evaluation, depth);

    row.setAttribute(
      "aria-label",
      `${result.ply === 0 ? "開始局面" : `${result.ply}手目`}、指し手 ${move.textContent}、判定 ${judgment.textContent}、推奨手 ${bestMove.textContent}、評価値 ${evaluation.textContent}、探索深さ ${depth.textContent}`
    );

    row.addEventListener("click", () => {
      if (!state.record) return;

      state.record.goto(result.ply);
      renderPosition();

      row.scrollIntoView({
        block: "nearest",
        behavior: "auto",
      });
    });

    list.appendChild(row);
  }

  if (state.analysisResults.length === 0) {
    fragment.appendChild(
      element(
        "div",
        "analysis-placeholder",
        "解析を実行すると形勢グラフと各局面の評価値がここに表示されます。"
      )
    );
  } else {
    const chart = createEvaluationChart({
      results: state.analysisResults,
      resultsByPly,
      getMoveJudgment,
      showMarkers: state.showChartMarkers,
      onToggleMarkers: (visible) => {
        state.showChartMarkers = Boolean(visible);
      },
      onSelectPly: (ply) => {
        if (!state.record) return;

        state.record.goto(ply);
        renderPosition();
      },
    });

    evaluationChart = chart;
    chart.setCurrentPly(state.record?.current.ply ?? 0);

    fragment.append(chart, list);
  }

  analysisProgress.replaceChildren(fragment);
  updateMoveSelection();
}

/**
 * 1局面分の解析本体（探索 → 評価値なしなら再解析 → 先手視点へ正規化）。
 * 1台実行・2台並列実行の両方で共通使用します。
 */
async function analyzeSinglePosition(
  engine,
  position,
  thinkSeconds,
  { isCancelled }
) {
  const positionCommand = `position sfen ${position.sfen}`;

  let result = await engine.analyze(
    positionCommand,
    thinkSeconds
  );

  if (result.cancelled || isCancelled()) {
    return { cancelled: true };
  }

  // 評価値がなく、通常の推奨手が取得できている場合だけ再解析する
  const hasNormalBestMove =
    typeof result.bestmove === "string" &&
    !["0000", "draw", "rep_draw", "timeout", "break"].includes(
      result.bestmove
    );

  if (!result.info?.score && hasNormalBestMove) {
    const retryResult = await engine.analyze(
      positionCommand,
      thinkSeconds
    );

    if (retryResult.cancelled || isCancelled()) {
      return { cancelled: true };
    }

    // 再解析で取得できた情報を優先する。
    // 取得できなかった情報は最初の結果を維持する。
    result = {
      ...result,
      bestmove: retryResult.bestmove ?? result.bestmove,
      info: retryResult.info?.score
        ? retryResult.info
        : result.info,
    };
  }

  return {
    cancelled: false,
    result: {
      ply: position.ply,
      move: position.move,
      sentePerspectiveSign: position.sentePerspectiveSign,
      sfen: position.sfen,
      bestmove: result.bestmove,
      info: normalizeInfoToSentePerspective(
        result.info,
        position.sentePerspectiveSign
      ),
    },
  };
}

function formatActiveStatus(
  decision,
  { completedCount, totalCount, readyCount, failedCount }
) {
  const progressSuffix = `（完了 ${completedCount} / ${totalCount}局面）`;

  if (decision.workerCount === 2) {
    if (failedCount > 0) {
      return `2台目が停止したため1台で解析を継続中${progressSuffix}`;
    }

    if (readyCount === 0) {
      return `2台で並列解析を準備中（論理コア数：${decision.hardwareConcurrency} / 必要数：${decision.requiredCores}）`;
    }

    if (readyCount === 1) {
      return `2台で並列解析中（1台稼働・2台目準備中）${progressSuffix}`;
    }

    return `2台で並列解析中${progressSuffix}`;
  }

  if (decision.reason === "low-cores") {
    return `論理コア数が少ないため1台で解析中（論理コア数：${decision.hardwareConcurrency} / 並列必要数：${decision.requiredCores}）${progressSuffix}`;
  }

  if (decision.reason === "unavailable") {
    return `論理コア数を取得できないため1台で解析中${progressSuffix}`;
  }

  if (decision.reason === "single-position") {
    return `対象局面が1局面のため1台で解析中${progressSuffix}`;
  }

  return `1台で解析中${progressSuffix}`;
}

function formatCompletedStatus(decision, summary) {
  if (summary.cancelled) {
    return `解析を停止しました（完了 ${summary.completedCount} / ${summary.totalCount}局面）。`;
  }

  if (decision.workerCount === 2) {
    if (summary.failedWorkers > 0) {
      return `解析完了（1台で継続完走）：${summary.completedCount}局面`;
    }

    return `解析完了（2台並列）：${summary.completedCount}局面`;
  }

  if (decision.reason === "low-cores") {
    return `解析完了（論理コア数が少ないため1台で解析）：${summary.completedCount}局面`;
  }

  if (decision.reason === "unavailable") {
    return `解析完了（論理コア数取得不可のため1台で解析）：${summary.completedCount}局面`;
  }

  return `解析完了：${summary.completedCount}局面`;
}

async function startAnalysis() {
  if (!state.record || state.analysisRunning) return;

  state.analysisRunning = true;
  state.analysisCancelled = false;
  state.analysisResults = [];

  startAnalysisButton.disabled = true;
  stopAnalysisButton.disabled = false;
  loadButton.disabled = true;
  sampleButton.disabled = true;
  clearButton.disabled = true;
  thinkTimeSelect.disabled = true;
  engineSelect.disabled = true;

  let rafId = null;
  let latestProgressText = "";
  let dirtyRender = false;

  const flushRender = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }

    if (!dirtyRender) return;
    dirtyRender = false;

    renderAnalysisResults();

    if (latestProgressText) {
      analysisProgress.insertBefore(
        element("div", "analysis-progress-banner tabular-nums", latestProgressText),
        analysisProgress.firstChild
      );
    }
  };

  const scheduleRender = () => {
    dirtyRender = true;

    if (rafId !== null) return;

    rafId = requestAnimationFrame(() => {
      rafId = null;
      flushRender();
    });
  };

  const positions = collectAnalysisPositions();
  const thinkSeconds = Number(thinkTimeSelect.value);
  const engineId = engineSelect.value || getEngineId();
  const engineConfig = await resolveEngineMetadata(engineId, {
    fallbackToBuiltin: true,
  });
  const effectiveEngineId = engineConfig.id;

  const decision = determineWorkerCount({
    threads: engineConfig.threads,
    positionCount: positions.length,
  });

  const session = {
    positions,
    thinkSeconds,
    engineId: effectiveEngineId,
    decision,
    resultsByPly: new Map(),
    pausedForBackground: false,
    interruptedByBackground: false,
    userCancelled: false,
    visibilityWaiters: new Set(),
    wakeVisibilityWaiters() {
      for (const resolve of this.visibilityWaiters) {
        resolve();
      }
      this.visibilityWaiters.clear();
    },
    waitUntilVisibleOrCancelled() {
      if (this.userCancelled || document.visibilityState !== "hidden") {
        return Promise.resolve();
      }

      return new Promise((resolve) => {
        this.visibilityWaiters.add(resolve);
      });
    },
  };

  activeAnalysisSession = session;

  const mergeResults = (results) => {
    if (!Array.isArray(results)) return;
    for (const item of results) {
      if (item && Number.isInteger(item.ply)) {
        session.resultsByPly.set(item.ply, item);
      }
    }
  };

  const getSortedSessionResults = () =>
    Array.from(session.resultsByPly.values()).sort((a, b) => a.ply - b.ply);

  try {
    let totalFailedWorkers = 0;
    let finalSummary = null;

    analysisProgress.replaceChildren(
      element(
        "div",
        "analysis-progress-banner tabular-nums",
        `進捗：0 / ${positions.length} 局面`
      )
    );
    await pendingDisposePromise;

    while (!session.userCancelled) {
      const remainingPositions = positions.filter(
        (pos) => !session.resultsByPly.has(pos.ply)
      );

      if (remainingPositions.length === 0) {
        finalSummary = {
          completedCount: session.resultsByPly.size,
          totalCount: positions.length,
          failedWorkers: totalFailedWorkers,
          cancelled: false,
        };
        break;
      }

      if (document.visibilityState === "hidden") {
        session.pausedForBackground = true;
        engineStatus.textContent =
          `バックグラウンド移行のため解析を一時停止しています（完了 ${session.resultsByPly.size} / ${positions.length}局面 · 画面に戻ると再開します）。`;
        await session.waitUntilVisibleOrCancelled();
        session.pausedForBackground = false;
        if (session.userCancelled) break;
      }

      const runDecision = determineWorkerCount({
        threads: engineConfig.threads,
        positionCount: remainingPositions.length,
      });

      let completedCount = session.resultsByPly.size;
      const readyWorkers = new Set();
      const failedWorkers = new Set();

      const refreshStatusLine = () => {
        if (session.userCancelled || session.pausedForBackground) return;

        engineStatus.textContent = formatActiveStatus(runDecision, {
          completedCount,
          totalCount: positions.length,
          readyCount: readyWorkers.size,
          failedCount: failedWorkers.size,
        });
      };

      session.interruptedByBackground = false;
      refreshStatusLine();

      const scheduler = new AnalysisScheduler({
        positions: remainingPositions,
        workerCount: runDecision.workerCount,
        createWorker: (workerIndex) =>
          getOrCreateEngine(workerIndex, effectiveEngineId),
        analyzePosition: (engine, position, context) =>
          analyzeSinglePosition(engine, position, thinkSeconds, context),
        disposeWorker: (engine, workerIndex) => {
          if (enginePool[workerIndex] === engine) {
            disposeEngineAt(workerIndex);
          } else if (engine && typeof engine.dispose === "function") {
            engine.dispose();
          }
        },
        onWorkerEvent: (event) => {
          if (event.type === "worker-ready") {
            readyWorkers.add(event.workerIndex);
          } else if (event.type === "worker-failed") {
            readyWorkers.delete(event.workerIndex);
            failedWorkers.add(event.workerIndex);
          }

          refreshStatusLine();
        },
        onProgress: ({ results }) => {
          mergeResults(results);
          completedCount = session.resultsByPly.size;
          state.analysisResults = getSortedSessionResults();
          latestProgressText =
            `進捗：${completedCount} / ${positions.length} 局面`;

          refreshStatusLine();
          scheduleRender();
        },
      });

      activeScheduler = scheduler;

      let summary = null;
      try {
        summary = await scheduler.run();
      } catch (runError) {
        activeScheduler = null;

        const interruptedByBg =
          !session.userCancelled &&
          !isOutOfMemoryError(runError) &&
          (session.interruptedByBackground ||
            session.pausedForBackground ||
            document.visibilityState === "hidden");

        if (!interruptedByBg) {
          throw runError;
        }

        session.interruptedByBackground = false;
        await disposeAllEngines();
        clearSharedEngineCaches();

        if (document.visibilityState === "hidden") {
          session.pausedForBackground = true;
          engineStatus.textContent =
            `バックグラウンド移行のため解析を一時停止しています（完了 ${session.resultsByPly.size} / ${positions.length}局面 · 画面に戻ると再開します）。`;
          await session.waitUntilVisibleOrCancelled();
          session.pausedForBackground = false;
        } else {
          engineStatus.textContent =
            `画面に復帰したため解析を再開しています（完了 ${session.resultsByPly.size} / ${positions.length}局面）...`;
          await new Promise((resolve) => window.setTimeout(resolve, 350));
        }
        continue;
      }

      activeScheduler = null;
      mergeResults(summary.results);
      state.analysisResults = getSortedSessionResults();
      totalFailedWorkers += summary.failedWorkers || 0;

      if (session.userCancelled) {
        finalSummary = {
          completedCount: session.resultsByPly.size,
          totalCount: positions.length,
          failedWorkers: totalFailedWorkers,
          cancelled: true,
        };
        break;
      }

      if (session.interruptedByBackground || session.pausedForBackground) {
        session.interruptedByBackground = false;
        await disposeAllEngines();
        clearSharedEngineCaches();

        if (document.visibilityState === "hidden") {
          session.pausedForBackground = true;
          engineStatus.textContent =
            `バックグラウンド移行のため解析を一時停止しています（完了 ${session.resultsByPly.size} / ${positions.length}局面 · 画面に戻ると再開します）。`;
          await session.waitUntilVisibleOrCancelled();
          session.pausedForBackground = false;
        } else {
          engineStatus.textContent =
            `画面に復帰したため解析を再開しています（完了 ${session.resultsByPly.size} / ${positions.length}局面）...`;
          await new Promise((resolve) => window.setTimeout(resolve, 350));
        }
        continue;
      }

      finalSummary = {
        completedCount: session.resultsByPly.size,
        totalCount: positions.length,
        failedWorkers: totalFailedWorkers,
        cancelled: summary.cancelled,
      };
      break;
    }

    if (!finalSummary) {
      finalSummary = {
        completedCount: session.resultsByPly.size,
        totalCount: positions.length,
        failedWorkers: totalFailedWorkers,
        cancelled: session.userCancelled,
      };
    }

    state.analysisResults = getSortedSessionResults();
    latestProgressText =
      `進捗：${finalSummary.completedCount} / ${finalSummary.totalCount} 局面`;

    if (state.analysisResults.length > 0) {
      dirtyRender = true;
    }

    flushRender();
    engineStatus.textContent = formatCompletedStatus(decision, finalSummary);
  } catch (error) {
    flushRender();
    console.error("棋譜解析エラー:", error);

    if (isOutOfMemoryError(error)) {
      disposeAllEngines();
      clearSharedEngineCaches();
      engineStatus.textContent =
        "解析エラー：メモリ不足（out of memory）が発生しました。他のタブを閉じるか、解析画面を開き直してお試しください。";
    } else {
      engineStatus.textContent =
        `解析エラー：${error?.message || String(error)}`;
    }
  } finally {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }

    if (activeAnalysisSession === session) {
      activeAnalysisSession = null;
    }
    activeScheduler = null;
    state.analysisRunning = false;
    startAnalysisButton.disabled = !state.record;
    stopAnalysisButton.disabled = true;
    loadButton.disabled = false;
    sampleButton.disabled = false;
    clearButton.disabled = false;
    thinkTimeSelect.disabled = false;
    engineSelect.disabled = false;
    manageEvalButton.disabled = false;
  }
}

startAnalysisButton.addEventListener("click", startAnalysis);

stopAnalysisButton.addEventListener("click", async () => {
  if (!state.analysisRunning) return;

  state.analysisCancelled = true;
  if (activeAnalysisSession) {
    activeAnalysisSession.userCancelled = true;
    activeAnalysisSession.pausedForBackground = false;
    activeAnalysisSession.wakeVisibilityWaiters();
  }
  stopAnalysisButton.disabled = true;
  engineStatus.textContent = "解析を停止しています。";

  try {
    if (activeScheduler) {
      await activeScheduler.stop();
    }
  } catch (error) {
    console.error("解析停止エラー:", error);
  } finally {
    for (let index = 0; index < enginePool.length; index++) {
      const pooled = enginePool[index];
      if (pooled && (pooled.phase === "error" || pooled.disposed)) {
        disposeEngineAt(index);
      }
    }
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    const session = activeAnalysisSession;
    if (state.analysisRunning && session && !session.userCancelled) {
      session.interruptedByBackground = true;
      session.pausedForBackground = true;
      engineStatus.textContent =
        `バックグラウンド移行のため解析を一時停止しています（完了 ${session.resultsByPly.size} / ${session.positions.length}局面 · 画面に戻ると再開します）。`;

      if (activeScheduler) {
        try {
          void activeScheduler.stop();
        } catch {
          // バックグラウンド移行時の停止エラーは無視する
        }
      }

      disposeAllEngines();
      clearSharedEngineCaches();
      return;
    }

    if (!state.analysisRunning && enginePool.length > 0) {
      disposeAllEngines();
      clearSharedEngineCaches();
    }
    return;
  }

  if (document.visibilityState === "visible") {
    const session = activeAnalysisSession;
    if (session) {
      session.pausedForBackground = false;
      if (!session.userCancelled && session.interruptedByBackground) {
        engineStatus.textContent =
          `画面に復帰したため解析を再開しています（完了 ${session.resultsByPly.size} / ${session.positions.length}局面）...`;
      }
      session.wakeVisibilityWaiters();
    }
  }
});

window.addEventListener("pagehide", () => {
  if (activeAnalysisSession) {
    activeAnalysisSession.userCancelled = true;
    activeAnalysisSession.pausedForBackground = false;
    activeAnalysisSession.wakeVisibilityWaiters();
  }
  if (activeScheduler) {
    try {
      void activeScheduler.stop();
    } catch {
      // ページ離脱時の停止エラーは無視する
    }
  }
  disposeAllEngines();
  clearSharedEngineCaches();
});

function restoreAnalysisPageState() {
  let saved = null;

  try {
    const raw = sessionStorage.getItem(
      ANALYSIS_RELOAD_STATE_KEY
    );

    if (!raw) return;

    sessionStorage.removeItem(ANALYSIS_RELOAD_STATE_KEY);
    saved = JSON.parse(raw);
  } catch (error) {
    console.error("解析画面の状態復元に失敗しました:", error);
    return;
  }

  if (saved?.version !== 1) return;

  const inputText =
    typeof saved.inputText === "string"
      ? saved.inputText
      : "";

  input.value = inputText;

  if (VALID_ANALYSIS_TIMES.includes(String(saved.thinkTime))) {
    thinkTimeSelect.value = String(saved.thinkTime);
  }

  if (
    saved.wasLoaded === true &&
    typeof saved.loadedKifuText === "string" &&
    saved.loadedKifuText.trim()
  ) {
    input.value = saved.loadedKifuText;
    loadKifu();
    input.value = inputText;
  }
}

function consumePendingAnalysisKif() {
  try {
    const pendingKif = sessionStorage.getItem(PENDING_ANALYSIS_KIF_KEY);
    if (!pendingKif) return false;
    sessionStorage.removeItem(PENDING_ANALYSIS_KIF_KEY);
    input.value = pendingKif;
    loadKifu();
    return true;
  } catch {
    return false;
  }
}

void refreshAnalysisEngineOptions();
if (!consumePendingAnalysisKif()) {
  restoreAnalysisPageState();
}
