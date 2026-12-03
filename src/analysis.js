:root {
  --bg-canvas: #f5f7f5;
  --bg-surface: #ffffff;
  --bg-subtle: #eef3ef;
  --border-subtle: #dce5dd;
  --border-control: #cbd6cd;
  --text-primary: #202820;
  --text-secondary: #5a665d;
  --text-muted: #768279;
  --accent-primary: #276342;
  --accent-primary-hover: #1e4f34;
  --accent-primary-soft: #eaf3ec;
  --accent-danger: #a83232;
  --accent-danger-soft: #fdf2f2;
  --accent-amber: #a86e18;
  --accent-amber-soft: #fef7e6;
  --board-wood: #eed192;
  --board-line: #7a5c2e;
  --board-border: #59411f;
  font-family:
    -apple-system,
    BlinkMacSystemFont,
    "Hiragino Sans",
    "Hiragino Kaku Gothic ProN",
    "Yu Gothic UI",
    "Helvetica Neue",
    Arial,
    sans-serif;
  color: var(--text-primary);
  background: var(--bg-canvas);
  font-synthesis: none;
  text-rendering: optimizeLegibility;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}

* {
  box-sizing: border-box;
}

html,
body {
  margin: 0;
  padding: 0;
  min-height: 100%;
  background:
    radial-gradient(circle at 50% 0%, #e7f0e9 0, transparent 48%),
    var(--bg-canvas);
  color: var(--text-primary);
}

body {
  min-width: 320px;
  min-height: 100vh;
}

button,
select,
textarea {
  font: inherit;
}

button {
  touch-action: manipulation;
}

.tabular-nums {
  font-variant-numeric: tabular-nums;
}

.analysis-page-shell {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}

/* === 統一トップナビゲーションバー === */
.site-topbar {
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-subtle);
}

.site-topbar-inner {
  width: min(100% - 32px, 1140px);
  margin: 0 auto;
  min-height: 60px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
}

.topbar-brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: var(--text-primary);
  text-decoration: none;
  font-weight: 800;
  font-size: 16px;
  letter-spacing: -0.02em;
  white-space: nowrap;
  flex-shrink: 0;
}

.topbar-brand-mark {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: var(--accent-primary);
  color: #ffffff;
  font-size: 17px;
  font-weight: 800;
}

.topbar-nav {
  display: flex;
  align-items: center;
  gap: 22px;
}

.topbar-nav-link {
  position: relative;
  padding: 6px 2px;
  color: var(--text-secondary);
  text-decoration: none;
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
  transition: color 150ms cubic-bezier(0.16, 1, 0.3, 1);
}

.topbar-nav-link:hover {
  color: var(--text-primary);
}

.topbar-nav-link.is-active {
  color: var(--accent-primary);
  font-weight: 700;
}

.topbar-nav-link.is-active::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: -2px;
  height: 2px;
  border-radius: 1px;
  background: var(--accent-primary);
}

.topbar-action {
  color: var(--accent-primary);
  text-decoration: none;
  font-size: 13px;
  font-weight: 700;
  white-space: nowrap;
  flex-shrink: 0;
  padding: 8px 12px;
  border-radius: 8px;
  transition: background-color 150ms cubic-bezier(0.16, 1, 0.3, 1);
}

.topbar-action:hover {
  background: var(--accent-primary-soft);
}

.topbar-brand:focus-visible,
.topbar-nav-link:focus-visible,
.topbar-action:focus-visible {
  outline: 3px solid #6ca27e;
  outline-offset: 3px;
  border-radius: 6px;
}

/* === メインコンテナ === */
.analysis-shell {
  width: min(100% - 32px, 1140px);
  margin: 0 auto;
  padding: 24px 0 48px;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.analysis-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
}

.analysis-header h1 {
  margin: 0;
  font-size: clamp(24px, 4vw, 30px);
  font-weight: 800;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}

.analysis-description {
  margin: 6px 0 0;
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.65;
}

.analysis-card {
  min-width: 0;
  padding: 18px 20px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: 14px;
  box-shadow: 0 3px 12px rgba(36, 62, 45, 0.04);
}

.analysis-card h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 800;
  color: var(--text-primary);
}

/* === 棋譜読み込みパネル === */
.analysis-input-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 16px;
}

.analysis-input-help {
  margin: 4px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.6;
}

.analysis-toggle-button {
  min-height: 36px;
  padding: 6px 12px;
  color: var(--text-secondary);
  background: var(--bg-subtle);
  border: 1px solid var(--border-control);
  border-radius: 8px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: background-color 140ms cubic-bezier(0.16, 1, 0.3, 1);
}

.analysis-toggle-button:hover {
  background: #e2ebe4;
  color: var(--text-primary);
}

.analysis-toggle-button:focus-visible {
  outline: 3px solid #6ca27e;
  outline-offset: 2px;
}

.analysis-input-body {
  margin-top: 14px;
}

.analysis-input-body[hidden] {
  display: none;
}

.analysis-kifu-input {
  display: block;
  width: 100%;
  min-height: 156px;
  padding: 12px 14px;
  resize: vertical;
  color: var(--text-primary);
  background: #fbfcfb;
  border: 1px solid var(--border-control);
  border-radius: 10px;
  font-size: 13px;
  line-height: 1.65;
  tab-size: 2;
}

.analysis-kifu-input:focus {
  outline: 2px solid #4d8b65;
  outline-offset: 2px;
}

.analysis-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 12px;
}

.analysis-button {
  min-height: 42px;
  padding: 9px 16px;
  color: var(--text-primary);
  background: var(--bg-subtle);
  border: 1px solid var(--border-control);
  border-radius: 9px;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background-color 140ms cubic-bezier(0.16, 1, 0.3, 1),
    border-color 140ms cubic-bezier(0.16, 1, 0.3, 1);
}

.analysis-button:hover:not(:disabled) {
  background: #e2ebe4;
}

.analysis-button--primary {
  color: #ffffff;
  background: var(--accent-primary);
  border-color: var(--accent-primary-hover);
}

.analysis-button--primary:hover:not(:disabled) {
  background: var(--accent-primary-hover);
}

.analysis-button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.analysis-button:focus-visible,
.analysis-move-button:focus-visible,
.analysis-flip-button:focus-visible {
  outline: 3px solid #6ca27e;
  outline-offset: 2px;
}

.analysis-notice {
  margin-top: 12px;
  padding: 10px 13px;
  color: var(--text-secondary);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.analysis-notice--error {
  color: var(--accent-danger);
  background: var(--accent-danger-soft);
  border-color: #ebc2c2;
}

.analysis-notice--success {
  color: var(--accent-primary);
  background: var(--accent-primary-soft);
  border-color: #b7d3be;
}

/* === 2カラム 解析ワークスペース === */
.analysis-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 360px;
  gap: 24px;
  align-items: start;
}

.analysis-board-card {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.analysis-board-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
}

.analysis-board-title-group {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.analysis-record-meta {
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.analysis-flip-button {
  min-height: 36px;
  padding: 6px 12px;
  color: var(--text-primary);
  background: var(--bg-subtle);
  border: 1px solid var(--border-control);
  border-radius: 8px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition:
    background-color 140ms cubic-bezier(0.16, 1, 0.3, 1),
    border-color 140ms cubic-bezier(0.16, 1, 0.3, 1);
}

.analysis-flip-button:hover {
  background: #e2ebe4;
}

.analysis-flip-button.is-active {
  color: var(--accent-primary);
  background: var(--accent-primary-soft);
  border-color: #8bb899;
}

.analysis-board-area {
  width: min(100%, 548px);
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

/* === 持ち駒台（対局画面と統一） === */
.hand-area {
  width: 100%;
  padding: 10px 14px;
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  transition:
    border-color 160ms cubic-bezier(0.16, 1, 0.3, 1),
    background-color 160ms cubic-bezier(0.16, 1, 0.3, 1);
}

.hand-area.is-active-turn {
  border-color: #6ca27e;
  background: #fbfdfb;
}

.hand-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 6px;
}

.hand-title {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  color: var(--text-secondary);
}

.hand-area.is-active-turn .hand-title {
  color: var(--accent-primary);
}

.hand-turn-indicator {
  font-size: 12px;
  font-weight: 700;
  color: var(--accent-primary);
  white-space: nowrap;
}

.hand-pieces {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px;
  min-height: 30px;
}

.analysis-hand-empty {
  color: var(--text-muted);
  font-size: 13px;
}

.hand-piece-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px 3px 6px;
  color: var(--text-primary);
  background: #f9f3e3;
  border: 1px solid #d5ba82;
  border-radius: 7px;
  font-size: 13px;
  font-weight: 700;
}

.hand-piece-koma {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 24px;
  padding-top: 2px;
  font-family:
    "Yu Mincho",
    "Hiragino Mincho ProN",
    "Noto Serif JP",
    Georgia,
    serif;
  font-size: 13px;
  font-weight: 800;
  color: #1c1712;
  background: linear-gradient(180deg, #faecc4 0%, #e7c677 100%);
  clip-path: polygon(50% 4%, 92% 24%, 96% 96%, 4% 96%, 8% 24%);
}

.hand-piece-count {
  font-size: 12px;
  font-weight: 700;
}

/* === 座標付き将棋盤・五角形駒（対局画面と統一） === */
.board-frame {
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 22px;
  grid-template-rows: 22px minmax(0, 1fr);
  padding: 8px 6px 12px 12px;
  background: linear-gradient(160deg, #d7ab59 0%, #c18f3d 100%);
  border: 2px solid var(--board-border);
  border-radius: 10px;
  box-shadow: 0 10px 26px rgba(32, 40, 32, 0.12);
}

.board-files {
  display: grid;
  grid-template-columns: repeat(9, minmax(0, 1fr));
  align-items: center;
  padding: 0 2px;
  text-align: center;
}

.board-ranks {
  display: grid;
  grid-template-rows: repeat(9, minmax(0, 1fr));
  align-items: center;
  justify-items: center;
  padding: 2px 0;
}

.board-coord-file,
.board-coord-rank {
  font-size: 11px;
  font-weight: 700;
  color: #3f2b10;
  user-select: none;
  line-height: 1;
}

.board-area {
  position: relative;
  width: 100%;
}

.analysis-board {
  width: 100%;
  aspect-ratio: 1;
  display: grid;
  grid-template-columns: repeat(9, minmax(0, 1fr));
  grid-template-rows: repeat(9, minmax(0, 1fr));
  border: 2px solid var(--board-border);
  background: var(--board-wood);
  overflow: hidden;
}

.analysis-board.flipped {
  transform: rotate(180deg);
}

.analysis-square {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 0;
  border-right: 1px solid var(--board-line);
  border-bottom: 1px solid var(--board-line);
  background: transparent;
  container-type: inline-size;
  user-select: none;
}

.analysis-square:nth-child(9n) {
  border-right: none;
}

.analysis-square:nth-last-child(-n + 9) {
  border-bottom: none;
}

.analysis-square.last-move-from {
  background: rgba(255, 244, 206, 0.52);
  box-shadow: inset 0 0 0 1.5px rgba(168, 110, 24, 0.45);
}

.last-from-marker {
  position: relative;
  z-index: 1;
  width: 24%;
  aspect-ratio: 1;
  border-radius: 999px;
  background: rgba(168, 110, 24, 0.48);
  box-shadow: 0 0 0 3px rgba(245, 184, 58, 0.24);
  pointer-events: none;
}

.analysis-square.last-move-to {
  background: rgba(245, 184, 58, 0.54);
  box-shadow: inset 0 0 0 2.5px #bf7413;
}

.analysis-square.last-move-to.last-move-drop::after {
  content: "";
  position: absolute;
  top: 4px;
  right: 4px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #bf7413;
  z-index: 4;
  pointer-events: none;
}

.board-hoshi {
  position: absolute;
  right: -3.5px;
  bottom: -3.5px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--board-border);
  z-index: 2;
  pointer-events: none;
}

.piece-wrap {
  position: relative;
  z-index: 3;
  width: 84%;
  height: 88%;
  display: flex;
  align-items: center;
  justify-content: center;
  filter:
    drop-shadow(0 0 0.7px rgba(64, 39, 10, 0.65))
    drop-shadow(0 1.5px 1.2px rgba(56, 35, 10, 0.3));
  pointer-events: none;
}

.piece-wrap.gote {
  transform: rotate(180deg);
}

.piece {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding-top: 9%;
  font-family:
    "Yu Mincho",
    "Hiragino Mincho ProN",
    "Noto Serif JP",
    Georgia,
    serif;
  font-size: clamp(16px, 4.2vw, 27px);
  font-size: clamp(14px, 50cqi, 28px);
  font-weight: 800;
  line-height: 1;
  color: #1c1712;
  background: linear-gradient(178deg, #fcf0cd 0%, #f1d48d 62%, #e3bb64 100%);
  clip-path: polygon(50% 3%, 91% 22%, 96% 96%, 4% 96%, 9% 22%);
}

.piece.is-promoted {
  color: #a32020;
}

.analysis-board-empty-overlay {
  position: absolute;
  inset: 0;
  z-index: 6;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  text-align: center;
  background: rgba(245, 247, 245, 0.84);
  backdrop-filter: blur(2px);
}

.analysis-board-empty-overlay[hidden] {
  display: none;
}

.analysis-board-empty-overlay p {
  margin: 0;
  padding: 12px 18px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 700;
  box-shadow: 0 6px 18px rgba(32, 40, 32, 0.08);
}

/* 凡例 */
.board-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px 18px;
  padding: 2px 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.legend-swatch {
  width: 14px;
  height: 14px;
  border-radius: 3px;
  display: inline-block;
}

.legend-swatch--to {
  background: rgba(245, 184, 58, 0.65);
  border: 2px solid #bf7413;
}

.legend-swatch--from {
  position: relative;
  background: rgba(255, 244, 206, 0.85);
  border: 1.5px solid rgba(168, 110, 24, 0.55);
}

.legend-swatch--from::after {
  content: "";
  position: absolute;
  top: 50%;
  left: 50%;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: rgba(168, 110, 24, 0.68);
  transform: translate(-50%, -50%);
}

/* === 局面ナビゲーション === */
.analysis-navigation {
  width: min(100%, 548px);
  margin: 0 auto;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.analysis-navigation .analysis-button {
  min-width: 0;
  min-height: 44px;
  padding: 9px 6px;
  font-size: 13px;
}

.analysis-position-status {
  width: min(100%, 548px);
  margin: 0 auto;
  padding: 10px 14px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  border-radius: 9px;
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 700;
  text-align: center;
}

/* === 右カラム：AI解析操作 & 指し手一覧 === */
.analysis-sidebar {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.analysis-engine-description {
  margin: 6px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.65;
}

.analysis-engine-settings-grid {
  display: grid;
  gap: 10px;
  margin-top: 14px;
}

.analysis-engine-field {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text-secondary);
}

.analysis-engine-field select {
  width: 185px;
  min-height: 40px;
  padding: 7px 10px;
  border: 1px solid var(--border-control);
  border-radius: 8px;
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 600;
}

.analysis-engine-field select:disabled {
  background: var(--bg-canvas);
  color: var(--text-muted);
  cursor: not-allowed;
}

.analysis-engine-field select:focus-visible {
  outline: 3px solid #6ca27e;
  outline-offset: 2px;
}

.analysis-engine-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-top: 14px;
}

.analysis-engine-actions .analysis-button {
  width: 100%;
  min-height: 44px;
}

/* 指し手一覧 */
.analysis-move-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}

.analysis-move-count {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-muted);
}

.analysis-move-list {
  display: grid;
  max-height: 360px;
  overflow-y: auto;
  overscroll-behavior: contain;
  gap: 5px;
}

.analysis-move-button {
  display: flex;
  min-height: 38px;
  align-items: center;
  gap: 10px;
  padding: 7px 11px;
  color: var(--text-primary);
  background: var(--bg-canvas);
  border: 1px solid transparent;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms cubic-bezier(0.16, 1, 0.3, 1);
}

.analysis-move-button:hover {
  background: var(--bg-subtle);
}

.analysis-move-button.is-current {
  color: var(--accent-primary);
  background: var(--accent-primary-soft);
  border-color: #77a786;
  font-weight: 800;
}

.analysis-move-number {
  min-width: 32px;
  color: var(--text-muted);
}

.analysis-move-button.is-current .analysis-move-number {
  color: var(--accent-primary);
}

.analysis-placeholder {
  padding: 20px 14px;
  color: var(--text-muted);
  background: var(--bg-canvas);
  border-radius: 9px;
  font-size: 13px;
  line-height: 1.7;
  text-align: center;
}

/* === 下段全幅：形勢グラフ・解析結果一覧 === */
.analysis-results-card-header {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px 16px;
  margin-bottom: 14px;
}

.analysis-results-hint {
  font-size: 12px;
  color: var(--text-muted);
}

.analysis-progress {
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}

.analysis-progress-banner {
  margin-bottom: 12px;
  padding: 10px 14px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 700;
}

/* 解析結果テーブル */
.analysis-results-list {
  width: 100%;
  margin-top: 14px;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
}

.analysis-results-header,
.analysis-results-row {
  display: grid;
  grid-template-columns: 74px 104px 72px minmax(120px, 1fr) minmax(180px, max-content) 54px;
  align-items: center;
  gap: 8px;
  min-width: 660px;
  padding: 10px 14px;
}

.analysis-results-header {
  color: var(--text-secondary);
  background: var(--bg-subtle);
  font-size: 12px;
  font-weight: 700;
}

.analysis-results-row {
  width: 100%;
  min-height: 42px;
  color: var(--text-primary);
  background: var(--bg-surface);
  border: 0;
  border-top: 1px solid #eef2ee;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.analysis-results-row:hover {
  background: #f4f8f4;
}

.analysis-results-row.is-current {
  color: var(--accent-primary);
  background: var(--accent-primary-soft);
  font-weight: 800;
  box-shadow: inset 0 0 0 1px #77a786;
}

.analysis-results-row:focus-visible {
  position: relative;
  outline: 3px solid #6ca27e;
  outline-offset: -3px;
}

.analysis-result-ply {
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
}

.analysis-result-move {
  font-weight: 700;
  white-space: nowrap;
}

.analysis-result-evaluation,
.analysis-result-depth {
  white-space: nowrap;
}

.analysis-result-judgment {
  font-weight: 700;
  white-space: nowrap;
}

.analysis-result-judgment.is-question {
  color: #b45309;
}

.analysis-result-judgment.is-blunder {
  color: var(--accent-danger);
}

.analysis-result-bestmove {
  font-weight: 600;
  white-space: nowrap;
}

.analysis-results-header > *,
.analysis-results-row > * {
  min-width: 0;
}

/* === 形勢グラフ === */
.analysis-evaluation-chart {
  width: 100%;
  margin: 0;
  padding: 16px 14px 12px;
  overflow: hidden;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
}

.analysis-chart-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  margin-bottom: 6px;
}

.analysis-chart-title {
  margin: 0;
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 800;
}

.analysis-chart-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  user-select: none;
}

.analysis-chart-toggle-input {
  width: 15px;
  height: 15px;
  margin: 0;
  accent-color: var(--accent-primary);
  cursor: pointer;
}

.analysis-chart-current-readout {
  margin-bottom: 8px;
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.analysis-chart-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  margin-bottom: 8px;
}

.analysis-chart-legend[hidden] {
  display: none;
}

.analysis-chart-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-secondary);
  font-size: 11px;
  white-space: nowrap;
}

.analysis-chart-legend-marker {
  width: 9px;
  height: 9px;
  border-radius: 50%;
}

.analysis-chart-legend-marker.is-normal,
.analysis-chart-point.is-normal {
  background: #2e6fb3;
}

.analysis-chart-legend-marker.is-question,
.analysis-chart-point.is-question {
  background: #e99525;
}

.analysis-chart-legend-marker.is-blunder,
.analysis-chart-point.is-blunder {
  background: #d94343;
}

.analysis-chart-legend-marker.is-mate,
.analysis-chart-point.is-mate {
  background: #8957b5;
}

.analysis-chart-svg {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
}

.analysis-chart-grid-line {
  stroke: #e8ede9;
  stroke-width: 1;
}

.analysis-chart-zero-line {
  stroke: #8c9a8e;
  stroke-width: 1.4;
  stroke-dasharray: 4 3;
}

.analysis-chart-axis,
.analysis-chart-tick {
  stroke: #9aa69c;
  stroke-width: 1;
}

.analysis-chart-axis-label {
  fill: var(--text-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.analysis-chart-line {
  fill: none;
  stroke: #2e6fb3;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.analysis-chart-point {
  stroke: #ffffff;
  stroke-width: 1.6;
  cursor: pointer;
}

.analysis-chart-point.is-normal {
  fill: #2e6fb3;
}

.analysis-chart-point.is-question {
  fill: #e99525;
}

.analysis-chart-point.is-blunder {
  fill: #d94343;
}

.analysis-chart-point.is-mate {
  fill: #8957b5;
}

.analysis-chart-point:hover {
  stroke: #202820;
  stroke-width: 2.3;
}

.analysis-chart-point:focus {
  outline: none;
  stroke: #202820;
  stroke-width: 2.8;
}

.analysis-chart-current-position-line {
  stroke: var(--accent-primary);
  stroke-width: 2;
  stroke-dasharray: 5 4;
  pointer-events: none;
}

.analysis-chart-current-point {
  fill: var(--accent-primary);
  stroke: #ffffff;
  stroke-width: 1.8;
  pointer-events: none;
}

/* === フッター === */
.analysis-footer {
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-surface);
}

.analysis-footer-inner {
  width: min(100% - 32px, 1140px);
  margin: 0 auto;
  padding: 18px 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 24px;
  font-size: 13px;
  color: var(--text-muted);
}

.analysis-footer-brand {
  font-weight: 700;
  color: var(--text-secondary);
}

.analysis-footer-links {
  display: flex;
  align-items: center;
  gap: 18px;
}

.analysis-footer-links a {
  color: var(--text-secondary);
  text-decoration: none;
  font-weight: 600;
}

.analysis-footer-links a:hover {
  color: var(--accent-primary);
}

.analysis-footer-links a:focus-visible {
  outline: 3px solid #6ca27e;
  outline-offset: 2px;
  border-radius: 4px;
}

/* === レスポンシブ調整 === */
@media (max-width: 920px) {
  .analysis-layout {
    grid-template-columns: 1fr;
    gap: 20px;
  }

  .analysis-sidebar {
    max-width: 588px;
    width: 100%;
    margin: 0 auto;
  }
}

@media (max-width: 640px) {
  .site-topbar-inner {
    width: min(100% - 24px, 1140px);
    gap: 12px;
  }

  .topbar-action {
    display: none;
  }

  .topbar-nav {
    gap: 14px;
  }

  .analysis-shell {
    width: min(100% - 20px, 1140px);
    padding: 18px 0 36px;
    gap: 16px;
  }

  .analysis-card {
    padding: 15px;
    border-radius: 12px;
  }

  .board-frame {
    grid-template-columns: minmax(0, 1fr) 18px;
    grid-template-rows: 18px minmax(0, 1fr);
    padding: 6px 4px 9px 8px;
  }

  .board-coord-file,
  .board-coord-rank {
    font-size: 10px;
  }

  .analysis-navigation {
    gap: 6px;
  }

  .analysis-navigation .analysis-button {
    font-size: 12px;
  }

  .analysis-engine-field select {
    width: 58%;
    min-width: 140px;
  }
}

@media (max-width: 440px) {
  .topbar-brand {
    font-size: 14px;
    gap: 7px;
  }

  .topbar-brand-mark {
    width: 26px;
    height: 26px;
    font-size: 15px;
  }

  .topbar-nav {
    gap: 10px;
  }

  .topbar-nav-link {
    font-size: 13px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .topbar-nav-link,
  .topbar-action,
  .analysis-toggle-button,
  .analysis-button,
  .analysis-flip-button,
  .hand-area,
  .analysis-move-button {
    transition: none;
  }
}
