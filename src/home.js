import "./home.css";

const app = document.querySelector("#app");

if (!app) {
  throw new Error("ホーム画面の表示先 (#app) が見つかりません。");
}

const PREVIEW_FILES = ["9", "8", "7", "6", "5", "4", "3", "2", "1"];
const PREVIEW_RANKS = ["一", "二", "三", "四", "五", "六", "七", "八", "九"];
const PREVIEW_HOSHI_KEYS = new Set(["3-3", "3-6", "6-3", "6-6"]);

// 右四間飛車（先手）の基本陣形プレビュー（4六歩を突いた直後のイメージ）
const PREVIEW_PIECES = new Map([
  // 後手陣（1〜4段）
  ["9-1", { label: "香", gote: true }],
  ["8-1", { label: "桂", gote: true }],
  ["5-1", { label: "王", gote: true }],
  ["4-1", { label: "金", gote: true }],
  ["2-1", { label: "桂", gote: true }],
  ["1-1", { label: "香", gote: true }],
  ["8-2", { label: "飛", gote: true }],
  ["6-2", { label: "金", gote: true }],
  ["3-2", { label: "銀", gote: true }],
  ["2-2", { label: "角", gote: true }],
  ["9-3", { label: "歩", gote: true }],
  ["7-3", { label: "歩", gote: true }],
  ["6-3", { label: "銀", gote: true }],
  ["5-3", { label: "歩", gote: true }],
  ["4-3", { label: "歩", gote: true }],
  ["3-3", { label: "歩", gote: true }],
  ["1-3", { label: "歩", gote: true }],
  ["8-4", { label: "歩", gote: true }],
  ["2-4", { label: "歩", gote: true }],

  // 先手陣（6〜9段）
  ["7-6", { label: "歩", gote: false }],
  ["6-6", { label: "歩", gote: false }],
  ["4-6", { label: "歩", gote: false }],
  ["2-6", { label: "歩", gote: false }],
  ["9-7", { label: "歩", gote: false }],
  ["8-7", { label: "歩", gote: false }],
  ["6-7", { label: "銀", gote: false }],
  ["5-7", { label: "歩", gote: false }],
  ["3-7", { label: "歩", gote: false }],
  ["1-7", { label: "歩", gote: false }],
  ["8-8", { label: "角", gote: false }],
  ["7-8", { label: "玉", gote: false }],
  ["6-8", { label: "金", gote: false }],
  ["5-8", { label: "金", gote: false }],
  ["4-8", { label: "飛", gote: false }],
  ["9-9", { label: "香", gote: false }],
  ["8-9", { label: "桂", gote: false }],
  ["2-9", { label: "桂", gote: false }],
  ["1-9", { label: "香", gote: false }],
]);

function buildPreviewBoardHtml() {
  const fileLabels = PREVIEW_FILES.map(
    (file) => `<span class="preview-coord-file">${file}</span>`
  ).join("");

  const rankLabels = PREVIEW_RANKS.map(
    (rank) => `<span class="preview-coord-rank">${rank}</span>`
  ).join("");

  const cells = [];
  for (let row = 0; row < 9; row++) {
    const rank = row + 1;
    for (let col = 0; col < 9; col++) {
      const file = 9 - col;
      const key = `${file}-${rank}`;
      const piece = PREVIEW_PIECES.get(key);
      const isLastTo = key === "4-6";
      const isLastFrom = key === "4-7";

      const classes = ["preview-square"];
      if (isLastTo) classes.push("is-last-to");
      if (isLastFrom) classes.push("is-last-from");

      let inner = "";
      if (piece) {
        inner = `
          <span class="preview-piece-wrap${piece.gote ? " is-gote" : ""}">
            <span class="preview-piece">${piece.label}</span>
          </span>
        `;
      } else if (isLastFrom) {
        inner = `<span class="preview-from-marker" aria-hidden="true"></span>`;
      }

      const hoshi = PREVIEW_HOSHI_KEYS.has(key)
        ? `<span class="preview-hoshi" aria-hidden="true"></span>`
        : "";

      cells.push(`<div class="${classes.join(" ")}">${inner}${hoshi}</div>`);
    }
  }

  return `
    <div class="hero-board-card">
      <div class="hero-board-caption">
        <span class="hero-board-title">右四間飛車 局面の例</span>
        <span class="hero-board-meta tabular-nums">△3三角 · ▲4六歩まで</span>
      </div>
      <div class="preview-board-frame" aria-hidden="true">
        <div class="preview-board-files">${fileLabels}</div>
        <div class="preview-board-corner"></div>
        <div class="preview-board-grid">${cells.join("")}</div>
        <div class="preview-board-ranks">${rankLabels}</div>
      </div>
    </div>
  `;
}

const pageShell = document.createElement("div");
pageShell.className = "home-page-shell";

pageShell.innerHTML = `
  <header class="site-topbar">
    <div class="site-topbar-inner">
      <a class="topbar-brand" href="./index.html">
        <span class="topbar-brand-mark" aria-hidden="true">将</span>
        <span class="topbar-brand-title">戦型指定型将棋AI</span>
      </a>

      <nav class="topbar-nav" aria-label="メインナビゲーション">
        <a class="topbar-nav-link is-active" href="./index.html" aria-current="page">ホーム</a>
        <a class="topbar-nav-link" href="./game.html">AI対局</a>
        <a class="topbar-nav-link" href="./analysis.html">棋譜解析</a>
      </nav>

      <a class="topbar-action" href="./game.html">対局を始める →</a>
    </div>
  </header>

  <main class="home-main">
    <section class="hero-section">
      <div class="hero-copy">
        <p class="hero-eyebrow">ブラウザ完結型 WebAssembly 将棋環境</p>
        <h1 class="hero-title">戦型を指定して指せる、<br />対局と棋譜解析の将棋AI</h1>
        <p class="hero-description">
          右四間飛車などの戦型指定に対応したAI対局と、KIF棋譜の形勢グラフ・悪手判定を行う棋譜解析をブラウザ上だけで実行できます。すべての探索処理はお使いの端末内で完結します。
        </p>

        <div class="hero-actions">
          <a class="hero-cta-primary" href="./game.html">AI対局を始める</a>
          <a class="hero-cta-secondary" href="./analysis.html">棋譜を解析する</a>
        </div>

        <dl class="hero-highlights">
          <div class="hero-highlight-item">
            <dt>搭載エンジン</dt>
            <dd class="tabular-nums">3種類</dd>
          </div>
          <div class="hero-highlight-item">
            <dt>思考時間設定</dt>
            <dd class="tabular-nums">0〜5秒</dd>
          </div>
          <div class="hero-highlight-item">
            <dt>対応棋譜</dt>
            <dd>KIF形式</dd>
          </div>
        </dl>
      </div>

      <div class="hero-visual">
        ${buildPreviewBoardHtml()}
      </div>
    </section>

    <section class="modes-section" aria-label="利用する機能">
      <div class="section-heading-row">
        <h2 class="section-heading">機能を選ぶ</h2>
        <p class="section-lead">対局で腕を試し、対局後は棋譜を読み込んで振り返ることができます。</p>
      </div>

      <div class="feature-grid">
        <a class="feature-card" href="./game.html">
          <div class="feature-card-head">
            <span class="feature-card-index">01. AI対局</span>
            <span class="feature-card-tag">先手・後手 / 戦型指定対応</span>
          </div>
          <h3 class="feature-card-title">戦型指定型AIと対局する</h3>
          <p class="feature-card-description">
            「指定なし」または「右四間飛車」を選んでAIと対局できます。思考時間（デフォルト1秒）やエンジンの切り替え、待った・中断後の再開にも対応しています。
          </p>
          <ul class="feature-points">
            <li>1手前の移動元と移動先を盤面上に明示</li>
            <li>五角形の木目調駒と筋・段座標（後手視点の反転対応）</li>
            <li>中断状態の自動保存とエンジン切替時の安全再開</li>
          </ul>
          <span class="feature-card-action">
            AI対局画面を開く <span aria-hidden="true">→</span>
          </span>
        </a>

        <a class="feature-card" href="./analysis.html">
          <div class="feature-card-head">
            <span class="feature-card-index">02. 棋譜解析</span>
            <span class="feature-card-tag">KIF読込 / 評価値グラフ</span>
          </div>
          <h3 class="feature-card-title">棋譜を読み込んでAI解析する</h3>
          <p class="feature-card-description">
            KIF形式の棋譜テキストを貼り付けて盤面や指し手を辿り、全局面をAIエンジンで探索して形勢推移・疑問手・悪手・推奨手を確認できます。
          </p>
          <ul class="feature-points">
            <li>先手視点勝率の形勢グラフと局面ジャンプ</li>
            <li>疑問手・悪手・詰みの自動判定と最善手表示</li>
            <li>CPUコア数に応じた並列ワーカー解析に対応</li>
          </ul>
          <span class="feature-card-action">
            棋譜解析画面を開く <span aria-hidden="true">→</span>
          </span>
        </a>
      </div>
    </section>

    <section class="engines-section" aria-labelledby="engines-heading">
      <div class="section-heading-row">
        <h2 class="section-heading" id="engines-heading">搭載将棋エンジン</h2>
        <p class="section-lead">端末の性能や目的に合わせて対局・解析のどちらでも切り替えられます。</p>
      </div>

      <div class="engine-grid">
        <article class="engine-card">
          <h3 class="engine-card-title">水匠</h3>
          <p class="engine-card-meta">シングルコア動作 · 軽量・安定</p>
          <p class="engine-card-body">
            単一スレッドで軽快に動作する標準エンジンです。メモリ消費を抑えつつ安定した探索を行うため、長手数の棋譜解析や省メモリ環境にも適しています。
          </p>
        </article>

        <article class="engine-card">
          <h3 class="engine-card-title">つようら王11mini</h3>
          <p class="engine-card-meta">マルチスレッド対応（最大4スレッド）</p>
          <p class="engine-card-body">
            専用評価データと複数スレッドを活用した探索を行います。対局での深い読みや、局面ごとの詳細な推奨手チェックに向いています。
          </p>
        </article>

        <article class="engine-card">
          <h3 class="engine-card-title">つようら王11micro</h3>
          <p class="engine-card-meta">マルチスレッド対応 · コンパクトモデル</p>
          <p class="engine-card-body">
            つようら王系の評価関数を軽量化したマルチスレッドモデルです。読み込み負荷を抑えながらテンポよく指したい場合におすすめです。
          </p>
        </article>
      </div>
    </section>
  </main>

  <footer class="home-footer">
    <div class="home-footer-inner">
      <span class="home-footer-brand">戦型指定型将棋AI</span>
      <nav class="home-footer-links" aria-label="フッターナビゲーション">
        <a href="./index.html">ホーム</a>
        <a href="./game.html">AI対局</a>
        <a href="./analysis.html">棋譜解析</a>
      </nav>
    </div>
  </footer>
`;

app.replaceChildren(pageShell);
