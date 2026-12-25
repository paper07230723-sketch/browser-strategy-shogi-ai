import {
  DEFAULT_STRATEGY_ID,
  MIGISHIKEN_CONFIG,
  normalizeStrategyId,
} from './config.js';
import {
  detectStrategyPhase,
  evaluateFormationStatus,
  evaluateMigishikenCandidate,
  getOpeningGuideMoves,
} from './migishiken.js';

function round2(value) {
  return Math.round(value * 100) / 100;
}

/**
 * エンジン視点スコアを数値化（cp基準、詰みは ±mateScoreCp）。
 */
export function normalizeEngineScore(candidate, config = MIGISHIKEN_CONFIG) {
  const mateBase = config.guardrails.mateScoreCp ?? 30000;
  if (candidate.scoreType === 'mate') {
    const raw = String(candidate.rawScoreText ?? candidate.scoreValue ?? '0');
    const mateVal = Number(candidate.scoreValue);
    const isPositive = !raw.startsWith('-') && mateVal >= 0;
    const distance = Math.abs(Number.isFinite(mateVal) ? mateVal : 0);
    return isPositive ? mateBase - distance : -mateBase + distance;
  }

  const cp = Number(candidate.scoreValue);
  return Number.isFinite(cp) ? cp : 0;
}

/**
 * 思考開始前に「フェーズ」「MultiPV数」「序盤ガイド候補手」を決定する。
 */
export function planStrategySearch({
  position,
  moveHistory = [],
  strategyId = DEFAULT_STRATEGY_ID,
  aiColor,
  thinkSeconds = 0,
  config = MIGISHIKEN_CONFIG,
}) {
  const normalizedStrategy = normalizeStrategyId(strategyId);
  const seconds = Number(thinkSeconds) || 0;

  if (normalizedStrategy === 'none') {
    return {
      strategyId: 'none',
      useStrategy: false,
      phase: 'normal',
      multiPv: 1,
      guideMoves: [],
      reason: 'strategy-none',
    };
  }

  if (seconds <= 0) {
    return {
      strategyId: normalizedStrategy,
      useStrategy: false,
      phase: 'normal',
      multiPv: 1,
      guideMoves: [],
      reason: 'zero-think-time',
    };
  }

  const phase = detectStrategyPhase(position, moveHistory, aiColor, config);
  const multiPv = config.multiPv[phase] ?? 3;
  const formation = evaluateFormationStatus(position, aiColor);
  const ply = Array.isArray(moveHistory) ? moveHistory.length : 0;

  // 序盤で主要条件が未完成のときだけ、序盤ガイド対象手を準備する
  const guideMoves =
    phase === 'opening' &&
    formation.score < 3 &&
    ply <= (config.openingGuide?.maxPly ?? 16)
      ? getOpeningGuideMoves(position, aiColor)
      : [];

  return {
    strategyId: normalizedStrategy,
    useStrategy: true,
    phase,
    multiPv,
    guideMoves,
    reason: 'active',
  };
}

export function hasAnyGuideMoveInCandidates(candidates, guideMoves) {
  if (!Array.isArray(guideMoves) || guideMoves.length === 0) return true;
  const guideSet = new Set(guideMoves);
  return candidates.some((c) => guideSet.has(c.move));
}

/**
 * MultiPV候補群と序盤ガイド検証候補を受け取り、
 * engineScore / strategyScore / finalScore を計算して最善手を選定する。
 */
export function selectStrategicMove({
  position,
  candidates = [],
  strategyId = DEFAULT_STRATEGY_ID,
  aiColor,
  moveHistory = [],
  thinkSeconds = 0,
  phase: forcedPhase = null,
  config = MIGISHIKEN_CONFIG,
}) {
  const normalizedStrategy = normalizeStrategyId(strategyId);

  if (candidates.length === 0) {
    return {
      selectedMove: null,
      selectedCandidate: null,
      phase: forcedPhase ?? 'normal',
      multiPvUsed: 1,
      usedStrategy: false,
      evaluations: [],
      reason: 'no-candidates',
    };
  }

  // 戦型指定なし、または思考時間0秒時はそのままエンジン1位を採用
  if (normalizedStrategy === 'none' || Number(thinkSeconds) <= 0) {
    const top = candidates[0];
    const engineScore = normalizeEngineScore(top, config);
    return {
      selectedMove: top.move,
      selectedCandidate: top,
      phase: 'normal',
      multiPvUsed: candidates.length,
      usedStrategy: false,
      evaluations: [
        {
          move: top.move,
          multipv: top.multipv ?? 1,
          depth: top.depth ?? null,
          engineScore,
          strategyScore: 0,
          finalScore: engineScore,
          breakdown: null,
          rejectedByGuardrail: false,
          source: top.source ?? 'multipv',
        },
      ],
      reason: Number(thinkSeconds) <= 0 ? 'zero-think-time' : 'strategy-none',
    };
  }

  const phase =
    forcedPhase ?? detectStrategyPhase(position, moveHistory, aiColor, config);
  const phaseWeights =
    config.phaseWeights[phase] ?? config.phaseWeights.pre_attack;
  const multiplier = phaseWeights.strategyMultiplier ?? 50;
  const maxDropCp = config.guardrails.maxEngineScoreDropCp[phase] ?? 110;

  // 重複候補（同じmoveがMultiPVとガイド両方にある場合）を排除
  const deduped = [];
  const seenMoves = new Set();
  for (const c of candidates) {
    if (!c?.move || seenMoves.has(c.move)) continue;
    seenMoves.add(c.move);
    deduped.push(c);
  }

  const scoredWithEngine = deduped.map((c) => ({
    candidate: c,
    engineScore: normalizeEngineScore(c, config),
  }));

  // 勝ちの詰み手がある場合は戦略評価で覆さない（最短詰み絶対優先）
  const positiveMates = scoredWithEngine.filter(
    (item) =>
      item.candidate.scoreType === 'mate' &&
      !String(item.candidate.rawScoreText ?? item.candidate.scoreValue ?? '').startsWith('-')
  );

  if (positiveMates.length > 0) {
    positiveMates.sort((a, b) => b.engineScore - a.engineScore);
    const mateWinner = positiveMates[0];
    return {
      selectedMove: mateWinner.candidate.move,
      selectedCandidate: mateWinner.candidate,
      phase,
      multiPvUsed: deduped.length,
      usedStrategy: false,
      evaluations: scoredWithEngine.map((item) => ({
        move: item.candidate.move,
        multipv: item.candidate.multipv ?? 1,
        depth: item.candidate.depth ?? null,
        engineScore: item.engineScore,
        strategyScore: 0,
        finalScore: item.engineScore,
        breakdown: null,
        rejectedByGuardrail: item !== mateWinner,
        source: item.candidate.source ?? 'multipv',
      })),
      reason: 'mate-priority',
    };
  }

  const bestEngineScore = Math.max(...scoredWithEngine.map((i) => i.engineScore));

  const evaluations = scoredWithEngine.map(({ candidate, engineScore }) => {
    const isLosingMate =
      candidate.scoreType === 'mate' &&
      String(candidate.rawScoreText ?? candidate.scoreValue ?? '').startsWith('-');
    const cpDrop = bestEngineScore - engineScore;
    const rejectedByGuardrail =
      isLosingMate && bestEngineScore > -config.guardrails.mateScoreCp + 500
        ? true
        : cpDrop > maxDropCp;

    const breakdown = evaluateMigishikenCandidate({
      position,
      candidate: { ...candidate, engineScore },
      bestEngineCp: bestEngineScore,
      aiColor,
      phase,
      config,
    });

    const strategyScore = breakdown.strategyScore;
    const finalScore = round2(engineScore + multiplier * strategyScore);

    return {
      move: candidate.move,
      multipv: candidate.multipv ?? 1,
      depth: candidate.depth ?? null,
      engineScore,
      strategyScore,
      finalScore,
      breakdown,
      rejectedByGuardrail,
      source: candidate.source ?? 'multipv',
      candidate,
    };
  });

  const eligible = evaluations.filter((e) => !e.rejectedByGuardrail);
  const pool = eligible.length > 0 ? eligible : evaluations;

  pool.sort((a, b) => {
    if (b.finalScore !== a.finalScore) return b.finalScore - a.finalScore;
    return b.engineScore - a.engineScore;
  });

  const winner = pool[0];

  return {
    selectedMove: winner.move,
    selectedCandidate: winner.candidate,
    phase,
    multiPvUsed: deduped.length,
    usedStrategy: true,
    evaluations: evaluations.map(({ candidate: _c, ...rest }) => rest),
    reason: 'strategy-selected',
  };
}
