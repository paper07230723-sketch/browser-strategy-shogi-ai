const SVG_NS = "http://www.w3.org/2000/svg";

const CHART_WIDTH = 640;
const CHART_HEIGHT = 420;

const PLOT = {
  left: 48,
  right: 16,
  top: 18,
  bottom: 34,
};

export const WIN_RATE_CP_SCALE = 600;

export function getSenteWinRate(info) {
  if (!info?.score || !Number.isFinite(info.score.value)) {
    return null;
  }

  const { type, value } = info.score;

  if (type === "mate") {
    if (value === 0) return null;
    return value > 0 ? 100 : 0;
  }

  if (type !== "cp") return null;

  const exponent = Math.max(
    -50,
    Math.min(50, -value / WIN_RATE_CP_SCALE)
  );

  return 100 / (1 + Math.exp(exponent));
}

function createSvgElement(tag, attributes = {}) {
  const node = document.createElementNS(SVG_NS, tag);

  for (const [name, value] of Object.entries(attributes)) {
    node.setAttribute(name, String(value));
  }

  return node;
}

function formatScore(score) {
  if (!score) return "評価値なし";

  if (score.type === "mate") {
    if (score.value === 0) return "詰み判定";

    return score.value > 0
      ? `先手から${Math.abs(score.value)}手詰み`
      : `後手から${Math.abs(score.value)}手詰み`;
  }

  const value = score.value;
  return `${value > 0 ? "+" : ""}${value}cp`;
}

function formatWinRate(winRate) {
  if (!Number.isFinite(winRate)) return "—";
  return `${Math.round(winRate)}%`;
}

function createLegendItem(label, className) {
  const item = document.createElement("span");
  item.className = "analysis-chart-legend-item";

  const marker = document.createElement("span");
  marker.className = `analysis-chart-legend-marker ${className}`;
  marker.setAttribute("aria-hidden", "true");

  const text = document.createElement("span");
  text.textContent = label;

  item.append(marker, text);

  return item;
}

function getChartPoint(result, plotHeight, plotTop) {
  const score = result.info?.score;
  const winRate = getSenteWinRate(result.info);

  if (winRate === null || !score) {
    return null;
  }

  const y = plotTop + ((100 - winRate) / 100) * plotHeight;

  return {
    x: result.ply,
    y,
    winRate,
    score,
  };
}

function buildPlyTicks(maxPly, xPosition) {
  if (maxPly <= 4) {
    const ticks = [];
    for (let ply = 0; ply <= maxPly; ply++) {
      ticks.push({ ply, label: String(ply) });
    }
    return ticks;
  }

  const candidates = [2, 5, 10, 20, 25, 50, 100, 150, 200, 250, 500];
  const step =
    candidates.find((candidate) => maxPly / candidate <= 6) ||
    Math.ceil(maxPly / 6 / 100) * 100;

  const ticks = [];
  for (let ply = 0; ply <= maxPly; ply += step) {
    ticks.push({ ply, label: String(ply) });
  }

  const lastTick = ticks[ticks.length - 1];
  if (lastTick && lastTick.ply < maxPly) {
    const distance = xPosition(maxPly) - xPosition(lastTick.ply);
    if (distance >= 42) {
      ticks.push({ ply: maxPly, label: String(maxPly) });
    }
  }

  return ticks;
}

function getLineStrokeWidth(maxPly) {
  if (maxPly >= 200) return 1.5;
  if (maxPly >= 100) return 1.9;
  return 2.4;
}

function getMarkerRadii(maxPly) {
  if (maxPly >= 150) {
    return { blunder: 4, normal: 3.2 };
  }
  if (maxPly >= 80) {
    return { blunder: 4.8, normal: 3.8 };
  }
  return { blunder: 5.8, normal: 4.5 };
}

export function createEvaluationChart({
  results,
  resultsByPly,
  getMoveJudgment,
  showMarkers = false,
  onToggleMarkers,
  onSelectPly,
}) {
  let markersVisible = Boolean(showMarkers);

  const card = document.createElement("section");
  card.className = "analysis-evaluation-chart";

  const header = document.createElement("div");
  header.className = "analysis-chart-header";

  const heading = document.createElement("h3");
  heading.className = "analysis-chart-title";
  heading.textContent = "形勢グラフ";

  const toggleLabel = document.createElement("label");
  toggleLabel.className = "analysis-chart-toggle";

  const toggleInput = document.createElement("input");
  toggleInput.type = "checkbox";
  toggleInput.className = "analysis-chart-toggle-input";
  toggleInput.checked = markersVisible;

  const toggleText = document.createElement("span");
  toggleText.textContent = "悪手・疑問手・詰みマーカーを表示";

  toggleLabel.append(toggleInput, toggleText);
  header.append(heading, toggleLabel);

  const currentReadout = document.createElement("div");
  currentReadout.className = "analysis-chart-current-readout";
  currentReadout.setAttribute("aria-live", "polite");

  const legend = document.createElement("div");
  legend.className = "analysis-chart-legend";
  legend.hidden = !markersVisible;

  legend.append(
    createLegendItem("疑問手", "is-question"),
    createLegendItem("悪手", "is-blunder"),
    createLegendItem("詰み", "is-mate"),
  );

  const svg = createSvgElement("svg", {
    viewBox: `0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`,
    role: "img",
    "aria-label": "棋譜の各局面における先手勝率の推移",
    class: "analysis-chart-svg",
  });

  const description = createSvgElement("desc");
  description.textContent =
    "縦軸は先手視点の勝率（0〜100%）、横軸は手数です。画面幅に収まるように自動調整されます。";
  svg.appendChild(description);

  const plotWidth = CHART_WIDTH - PLOT.left - PLOT.right;
  const plotHeight = CHART_HEIGHT - PLOT.top - PLOT.bottom;

  const maxPly = Math.max(
    1,
    ...results.map((result) => result.ply)
  );

  const xPosition = (ply) =>
    PLOT.left + (ply / maxPly) * plotWidth;

  // 縦軸（0〜100%勝率）と横グリッド
  for (const winRate of [100, 75, 50, 25, 0]) {
    const y = PLOT.top + ((100 - winRate) / 100) * plotHeight;

    const line = createSvgElement("line", {
      x1: PLOT.left,
      y1: y,
      x2: CHART_WIDTH - PLOT.right,
      y2: y,
      class: winRate === 50
        ? "analysis-chart-zero-line"
        : "analysis-chart-grid-line",
    });

    const label = createSvgElement("text", {
      x: PLOT.left - 8,
      y: y + 4,
      "text-anchor": "end",
      class: "analysis-chart-axis-label",
    });

    label.textContent = `${winRate}%`;

    svg.append(line, label);
  }

  // 横軸
  const axisY = PLOT.top + plotHeight;
  const xAxis = createSvgElement("line", {
    x1: PLOT.left,
    y1: axisY,
    x2: CHART_WIDTH - PLOT.right,
    y2: axisY,
    class: "analysis-chart-axis",
  });

  svg.appendChild(xAxis);

  const xTicks = buildPlyTicks(maxPly, xPosition);

  for (const item of xTicks) {
    const x = xPosition(item.ply);

    const tick = createSvgElement("line", {
      x1: x,
      y1: axisY,
      x2: x,
      y2: axisY + 4,
      class: "analysis-chart-tick",
    });

    const anchor =
      item.ply === 0
        ? "start"
        : item.ply === maxPly && x > CHART_WIDTH - PLOT.right - 14
          ? "end"
          : "middle";

    const label = createSvgElement("text", {
      x,
      y: CHART_HEIGHT - 10,
      "text-anchor": anchor,
      class: "analysis-chart-axis-label",
    });

    label.textContent = item.label;
    svg.append(tick, label);
  }

  // 評価値の折れ線（単色ブルー）。評価値を取得できない箇所は分割する。
  const strokeWidth = getLineStrokeWidth(maxPly);
  let currentSegment = [];
  let previousPly = null;

  const drawSegment = () => {
    if (currentSegment.length >= 2) {
      const pathData = currentSegment
        .map((point, index) =>
          `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`
        )
        .join(" ");

      svg.appendChild(
        createSvgElement("path", {
          d: pathData,
          "stroke-width": strokeWidth,
          class: "analysis-chart-line",
        })
      );
    }

    currentSegment = [];
  };

  const points = [];
  const pointsByPly = new Map();

  for (const result of results) {
    const point = getChartPoint(result, plotHeight, PLOT.top);

    if (!point) {
      drawSegment();
      previousPly = null;
      continue;
    }

    if (previousPly !== null && result.ply !== previousPly + 1) {
      drawSegment();
    }

    point.x = xPosition(result.ply);
    const entry = { result, point };
    points.push(entry);
    pointsByPly.set(result.ply, entry);
    currentSegment.push(point);
    previousPly = result.ply;
  }

  drawSegment();

  // 現在表示している局面を示す垂直線と現在点
  const currentPositionLine = createSvgElement("line", {
    x1: xPosition(0),
    y1: PLOT.top,
    x2: xPosition(0),
    y2: PLOT.top + plotHeight,
    class: "analysis-chart-current-position-line",
    "pointer-events": "none",
  });

  const currentPositionDot = createSvgElement("circle", {
    cx: xPosition(0),
    cy: PLOT.top + plotHeight / 2,
    r: maxPly >= 150 ? 3.5 : 4.2,
    class: "analysis-chart-current-point",
    "pointer-events": "none",
    visibility: "hidden",
  });

  svg.append(currentPositionLine, currentPositionDot);

  // 悪手・疑問手・詰みマーカー（案B：トグルで表示切替）
  const markersGroup = createSvgElement("g", {
    class: "analysis-chart-markers-group",
    visibility: markersVisible ? "visible" : "hidden",
  });

  const radii = getMarkerRadii(maxPly);

  for (const { result, point } of points) {
    const judgment = getMoveJudgment(result, resultsByPly);

    if (
      judgment !== "悪手" &&
      judgment !== "疑問手" &&
      point.score.type !== "mate"
    ) {
      continue;
    }

    const markerClass =
      judgment === "悪手"
        ? "is-blunder"
        : judgment === "疑問手"
          ? "is-question"
          : point.score.type === "mate"
            ? "is-mate"
            : "is-normal";

    const marker = createSvgElement("circle", {
      cx: point.x,
      cy: point.y,
      r: judgment === "悪手" ? radii.blunder : radii.normal,
      class: `analysis-chart-point ${markerClass}`,
      tabindex: 0,
      role: "button",
      "aria-label":
        `${result.ply === 0 ? "開始局面" : `${result.ply}手目`}、` +
        `${formatScore(point.score)}（先手勝率 ${formatWinRate(point.winRate)}）、判定 ${judgment}`,
    });

    const title = createSvgElement("title");
    title.textContent =
      `${result.ply === 0 ? "開始局面" : `${result.ply}手目`}：` +
      `${formatScore(point.score)}（先手勝率 ${formatWinRate(point.winRate)}） ／ ${judgment}`;

    marker.appendChild(title);

    const selectPosition = () => {
      onSelectPly?.(result.ply);
    };

    marker.addEventListener("click", selectPosition);

    marker.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectPosition();
      }
    });

    markersGroup.appendChild(marker);
  }

  svg.appendChild(markersGroup);

  toggleInput.addEventListener("change", () => {
    markersVisible = toggleInput.checked;
    markersGroup.setAttribute(
      "visibility",
      markersVisible ? "visible" : "hidden"
    );
    legend.hidden = !markersVisible;
    onToggleMarkers?.(markersVisible);
  });

  // グラフ内のタップ位置に対応する手数へ移動する。
  svg.addEventListener("click", (event) => {
    if (
      markersVisible &&
      event.target instanceof Element &&
      event.target.closest(".analysis-chart-point")
    ) {
      return;
    }

    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const x = ((event.clientX - rect.left) / rect.width) * CHART_WIDTH;
    const y = ((event.clientY - rect.top) / rect.height) * CHART_HEIGHT;

    if (
      x < PLOT.left ||
      x > CHART_WIDTH - PLOT.right ||
      y < PLOT.top ||
      y > PLOT.top + plotHeight
    ) {
      return;
    }

    let nearest = null;
    let nearestDistance = Infinity;

    for (const item of points) {
      const distance = Math.abs(item.point.x - x);

      if (distance < nearestDistance) {
        nearest = item;
        nearestDistance = distance;
      }
    }

    if (nearest) {
      onSelectPly?.(nearest.result.ply);
    }
  });

  // 現在の手数に合わせて垂直線・現在点・現在局面サマリーを更新する。
  card.setCurrentPly = (ply) => {
    const currentPly = Number(ply);

    if (
      !Number.isFinite(currentPly) ||
      currentPly < 0 ||
      currentPly > maxPly
    ) {
      currentPositionLine.setAttribute("visibility", "hidden");
      currentPositionDot.setAttribute("visibility", "hidden");
      currentReadout.textContent = "";
      return;
    }

    const x = xPosition(currentPly);

    currentPositionLine.setAttribute("x1", x);
    currentPositionLine.setAttribute("x2", x);
    currentPositionLine.setAttribute("visibility", "visible");

    const entry = pointsByPly.get(currentPly);
    const plyLabel = currentPly === 0 ? "開始局面" : `${currentPly}手目`;

    if (entry) {
      currentPositionDot.setAttribute("cx", entry.point.x);
      currentPositionDot.setAttribute("cy", entry.point.y);
      currentPositionDot.setAttribute("visibility", "visible");
      currentReadout.textContent =
        `現在：${plyLabel}（${formatScore(entry.point.score)} ／ 先手勝率 ${formatWinRate(entry.point.winRate)}）`;
    } else {
      currentPositionDot.setAttribute("visibility", "hidden");
      currentReadout.textContent = `現在：${plyLabel}（評価値なし）`;
    }
  };

  card.setCurrentPly(0);

  card.append(header, currentReadout, legend, svg);

  return card;
}
