import './home.css';
import { createEvalManagerModal } from './eval-manager-modal.js';
import { listCustomEvaluations, subscribeEvalStoreChanges } from './eval-store.js';

const app = document.querySelector('#app');

if (!app) {
  throw new Error('ホーム画面の表示先 (#app) が見つかりません。');
}

const home = document.createElement('main');
home.className = 'home-shell';

home.innerHTML = `
  <header class="home-header">
    <div class="home-brand">
      <span class="home-brand-mark" aria-hidden="true">将</span>
      <span>SHOGI AI</span>
    </div>

    <h1>戦型指定型将棋AI</h1>

    <p class="home-description">
      標準評価関数「つようら王11micro」に加え、お持ちの nn.bin 評価関数をブラウザに取り込んで<br />
      AI対局・AI対AI観戦・棋譜解析を行えます。
    </p>

    <div class="home-eval-bar">
      <button type="button" id="home-open-eval-manager" class="home-eval-button">
        評価関数（nn.bin）を管理・登録
      </button>
      <span id="home-eval-count" class="home-eval-count">確認中...</span>
    </div>
  </header>

  <div class="feature-grid" aria-label="機能選択">
    <a
      class="feature-card feature-card--link"
      href="./game.html"
    >
      <span class="feature-card__topline">
        PLAY MODE
      </span>

      <span class="feature-card__icon" aria-hidden="true">
        将
      </span>

      <span class="feature-card__title">
        AI対局
      </span>

      <span class="feature-card__description">
        つようら王11micro や登録した nn.bin 評価関数と対局できます。
        右四間飛車などの戦型指定にも対応しています。
      </span>

      <span class="feature-card__action">
        対局を始める
        <span aria-hidden="true">→</span>
      </span>
    </a>

    <a
      class="feature-card feature-card--link"
      href="./ai-match.html"
    >
      <span class="feature-card__topline">
        AI VS AI
      </span>

      <span class="feature-card__icon" aria-hidden="true">
        ⚔
      </span>

      <span class="feature-card__title">
        AI対AI対局
      </span>

      <span class="feature-card__description">
        取り込んだ nn.bin と つようら王11micro などを対戦させて1局観戦できます。
        先手/後手の入れ替えや KIF 出力にも対応します。
      </span>

      <span class="feature-card__action">
        AI対決を観戦する
        <span aria-hidden="true">→</span>
      </span>
    </a>

    <a
      class="feature-card feature-card--link"
      href="./analysis.html"
      aria-labelledby="analysis-title"
      aria-describedby="analysis-description"
    >
      <span class="feature-card__topline">
        ANALYSIS MODE
      </span>

      <span class="feature-card__icon" aria-hidden="true">
        📈
      </span>

      <span class="feature-card__title" id="analysis-title">
        棋譜解析
      </span>

      <span
        class="feature-card__description"
        id="analysis-description"
      >
        KIF形式の棋譜を読み込み、つようら王11micro や登録した nn.bin で
        評価値・形勢グラフ・悪手判定を確認できます。
      </span>

      <span class="feature-card__action">
        棋譜解析を始める
        <span aria-hidden="true">→</span>
      </span>
    </a>
  </div>

  <footer class="home-footer">
    戦型指定型将棋AI
  </footer>
`;

app.replaceChildren(home);

const evalCountBadge = document.querySelector('#home-eval-count');
const openEvalManagerBtn = document.querySelector('#home-open-eval-manager');

async function updateEvalCountBadge() {
  if (!evalCountBadge) return;
  try {
    const list = await listCustomEvaluations();
    evalCountBadge.textContent =
      list.length > 0
        ? `標準: つようら王11micro / 追加登録: ${list.length}件`
        : '標準: つようら王11micro / 追加登録: 0件';
  } catch {
    evalCountBadge.textContent = '標準: つようら王11micro';
  }
}

const evalManager = createEvalManagerModal({
  onChanged: () => {
    void updateEvalCountBadge();
  },
});

openEvalManagerBtn?.addEventListener('click', () => {
  evalManager.open();
});

subscribeEvalStoreChanges(() => {
  void updateEvalCountBadge();
});

void updateEvalCountBadge();
