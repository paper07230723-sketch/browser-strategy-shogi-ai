import { PieceType, Square } from 'tsshogi';

const PRIMARY_SELF_FILE = 4;
const ALT_SELF_FILES = [2, 3, 5];

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

export function opponentOf(color) {
  return color === 'black' ? 'white' : 'black';
}

/**
 * AI手番を基準に「自分から見た座標 (file: 1..9, rank: 1..9)」へ変換する。
 * AIが先手ならそのまま、後手なら180度反転（6筋が自視点4筋になる）。
 */
export function toSelfCoords(square, aiColor) {
  if (!square) return null;
  if (aiColor === 'black') {
    return { file: square.file, rank: square.rank };
  }
  return { file: 10 - square.file, rank: 10 - square.rank };
}

export function fromSelfCoords(file, rank, aiColor) {
  if (aiColor === 'black') {
    return new Square(file, rank);
  }
  return new Square(10 - file, 10 - rank);
}

export function toSelfUSI(fromFile, fromRank, toFile, toRank, aiColor, promote = false) {
  const from = fromSelfCoords(fromFile, fromRank, aiColor);
  const to = fromSelfCoords(toFile, toRank, aiColor);
  return `${from.usi}${to.usi}${promote ? '+' : ''}`;
}

export function getSelfPieceAt(position, selfFile, selfRank, aiColor) {
  const sq = fromSelfCoords(selfFile, selfRank, aiColor);
  return position.board.at(sq);
}

function isNonPawnHandOrPromoted(position) {
  for (const color of ['black', 'white']) {
    const hand = position.hand(color);
    for (const type of [
      PieceType.ROOK,
      PieceType.BISHOP,
      PieceType.GOLD,
      PieceType.SILVER,
      PieceType.KNIGHT,
      PieceType.LANCE,
    ]) {
      if (hand.count(type) > 0) return true;
    }
    if (hand.count(PieceType.PAWN) >= 2) return true;
  }

  for (const sq of Square.all) {
    const piece = position.board.at(sq);
    if (!piece) continue;
    if (
      piece.type === PieceType.PROM_PAWN ||
      piece.type === PieceType.PROM_LANCE ||
      piece.type === PieceType.PROM_KNIGHT ||
      piece.type === PieceType.PROM_SILVER ||
      piece.type === PieceType.HORSE ||
      piece.type === PieceType.DRAGON
    ) {
      return true;
    }
  }

  return false;
}

function hasDeepInvasion(position, aiColor) {
  const enemy = opponentOf(aiColor);
  for (let file = 1; file <= 9; file += 1) {
    for (let rank = 1; rank <= 3; rank += 1) {
      const piece = getSelfPieceAt(position, file, rank, aiColor);
      if (piece && piece.color === aiColor) return true;
    }
    for (let rank = 7; rank <= 9; rank += 1) {
      const piece = getSelfPieceAt(position, file, rank, aiColor);
      if (piece && piece.color === enemy) return true;
    }
  }
  return false;
}

function countHandTotal(position) {
  let total = 0;
  for (const color of ['black', 'white']) {
    const hand = position.hand(color);
    for (const item of hand.counts) {
      total += item.count;
    }
  }
  return total;
}

function hasQuietRecentMoves(position, moveHistory, aiColor, config) {
  const threshold = config.stalledDetection?.quietPliesThreshold ?? 6;
  const minPly = config.stalledDetection?.minPly ?? 22;
  if (!Array.isArray(moveHistory) || moveHistory.length < minPly) {
    return false;
  }

  // 最近の着手群が駒取り・打ち駒・4筋前進を含まないかを簡易チェック
  const recent = moveHistory.slice(-threshold);
  let targetFileMoves = 0;
  let drops = 0;
  for (const usi of recent) {
    if (usi.includes('*')) {
      drops += 1;
      continue;
    }
    const toSq = Square.newByUSI(usi.slice(2, 4));
    const selfTo = toSelfCoords(toSq, aiColor);
    if (selfTo && selfTo.file === PRIMARY_SELF_FILE && selfTo.rank <= 5) {
      targetFileMoves += 1;
    }
  }

  // 停滞判定：王手がかかっておらず、直近数手に4筋前進や駒打ちの動きが乏しい
  return !position.checked && drops === 0 && targetFileMoves === 0;
}

/**
 * 1. 右四間飛車の成立条件（0〜3）
 * 先手基準で 4六歩 / 4七銀 / 4八飛（後手は 6四歩 / 6三銀 / 6二飛）に相当する達成度を返す。
 */
export function evaluateFormationStatus(position, aiColor) {
  let pawnReady = false;
  for (let rank = 4; rank <= 6; rank += 1) {
    const p = getSelfPieceAt(position, PRIMARY_SELF_FILE, rank, aiColor);
    if (
      p &&
      p.color === aiColor &&
      (p.type === PieceType.PAWN || p.type === PieceType.PROM_PAWN)
    ) {
      pawnReady = true;
      break;
    }
  }
  // 4筋の歩がすでに交換されて持ち歩があり、飛銀が構えている場合も歩準備済みとみなす
  if (!pawnReady && position.hand(aiColor).count(PieceType.PAWN) > 0) {
    const pawnAt7 = getSelfPieceAt(position, PRIMARY_SELF_FILE, 7, aiColor);
    if (!pawnAt7 || pawnAt7.color !== aiColor || pawnAt7.type !== PieceType.PAWN) {
      pawnReady = true;
    }
  }

  let silverReady = false;
  for (const [f, r] of [
    [4, 7],
    [4, 6],
    [4, 5],
    [4, 4],
    [3, 6],
    [5, 6],
    [3, 5],
    [5, 5],
  ]) {
    const p = getSelfPieceAt(position, f, r, aiColor);
    if (
      p &&
      p.color === aiColor &&
      (p.type === PieceType.SILVER || p.type === PieceType.PROM_SILVER)
    ) {
      silverReady = true;
      break;
    }
  }

  let rookReady = false;
  for (let rank = 1; rank <= 9; rank += 1) {
    const p = getSelfPieceAt(position, PRIMARY_SELF_FILE, rank, aiColor);
    if (
      p &&
      p.color === aiColor &&
      (p.type === PieceType.ROOK || p.type === PieceType.DRAGON)
    ) {
      rookReady = true;
      break;
    }
  }

  const score = (pawnReady ? 1 : 0) + (silverReady ? 1 : 0) + (rookReady ? 1 : 0);
  return {
    score,
    pawnReady,
    silverReady,
    rookReady,
  };
}

/**
 * 局面フェーズ判定: opening / pre_attack / combat / stalled
 */
export function detectStrategyPhase(position, moveHistory, aiColor, config) {
  const ply = Array.isArray(moveHistory) ? moveHistory.length : 0;
  const formation = evaluateFormationStatus(position, aiColor);
  const inCombat =
    position.checked ||
    isNonPawnHandOrPromoted(position) ||
    hasDeepInvasion(position, aiColor) ||
    countHandTotal(position) >= 2;

  if (inCombat) {
    if (hasQuietRecentMoves(position, moveHistory, aiColor, config)) {
      return 'stalled';
    }
    return 'combat';
  }

  if (formation.score >= 2 && ply >= 6) {
    if (hasQuietRecentMoves(position, moveHistory, aiColor, config)) {
      return 'stalled';
    }
    return 'pre_attack';
  }

  if (ply < 18) {
    return 'opening';
  }

  return hasQuietRecentMoves(position, moveHistory, aiColor, config)
    ? 'stalled'
    : 'pre_attack';
}

/**
 * 序盤ガイド：現在局面から「右四間飛車らしさを進める自然な合法手」を列挙する。
 * 手順を固定せず、角道・玉の移動・4六歩・4八飛・3八銀→4七銀・3七桂などを優先候補にする。
 */
export function getOpeningGuideMoves(position, aiColor) {
  const formation = evaluateFormationStatus(position, aiColor);
  const candidateUsis = [];

  const addIfLegal = (usi) => {
    const move = position.createMoveByUSI(usi);
    if (move && position.isValidMove(move) && !candidateUsis.includes(usi)) {
      candidateUsis.push(usi);
    }
  };

  // 1. 4六歩
  if (!formation.pawnReady) {
    addIfLegal(toSelfUSI(4, 7, 4, 6, aiColor));
  }

  // 2. 4八飛（飛車がまだ4筋にいない場合）
  if (!formation.rookReady) {
    for (const fromFile of [2, 3, 5, 6, 7, 8]) {
      const p = getSelfPieceAt(position, fromFile, 8, aiColor);
      if (p && p.color === aiColor && p.type === PieceType.ROOK) {
        addIfLegal(toSelfUSI(fromFile, 8, 4, 8, aiColor));
      }
    }
  }

  // 3. 右銀の活用（3九 -> 3八 -> 4七、または4八にある銀を4七へ。飛車予定地4八を塞がないよう配慮）
  if (!formation.silverReady) {
    const s48 = getSelfPieceAt(position, 4, 8, aiColor);
    if (s48 && s48.color === aiColor && s48.type === PieceType.SILVER) {
      addIfLegal(toSelfUSI(4, 8, 4, 7, aiColor));
    }
    const s38 = getSelfPieceAt(position, 3, 8, aiColor);
    if (s38 && s38.color === aiColor && s38.type === PieceType.SILVER) {
      addIfLegal(toSelfUSI(3, 8, 4, 7, aiColor));
    }
    const s39 = getSelfPieceAt(position, 3, 9, aiColor);
    if (s39 && s39.color === aiColor && s39.type === PieceType.SILVER) {
      addIfLegal(toSelfUSI(3, 9, 3, 8, aiColor));
      if (formation.rookReady) {
        addIfLegal(toSelfUSI(3, 9, 4, 8, aiColor));
      }
    }
  }

  return candidateUsis;
}

function evaluateOpeningGuide(posBefore, move, posAfter, aiColor, phase) {
  if (phase !== 'opening' && phase !== 'pre_attack') {
    return 0;
  }

  const formBefore = evaluateFormationStatus(posBefore, aiColor);
  const formAfter = evaluateFormationStatus(posAfter, aiColor);
  let score = 0;

  // 成立条件が進んだ手に加点
  if (formAfter.score > formBefore.score) {
    score += 1.3;
  }

  if (move.from instanceof Square) {
    const from = toSelfCoords(move.from, aiColor);
    const to = toSelfCoords(move.to, aiColor);

    // 飛車を4筋以外に大きく振る（四間・中飛車・向かい飛車等）のは序盤の右四間指定時は抑制
    if (
      (move.pieceType === PieceType.ROOK || move.pieceType === PieceType.DRAGON) &&
      to.file >= 5 &&
      formBefore.score < 3 &&
      !move.capturedPieceType
    ) {
      score -= 1.6;
    }

    // 3九銀を3八へ（4七銀の中継）
    if (
      move.pieceType === PieceType.SILVER &&
      from.file === 3 &&
      from.rank === 9 &&
      to.file === 3 &&
      to.rank === 8 &&
      !formBefore.silverReady
    ) {
      score += 0.9;
    }

    // 飛車が4筋に来る前に銀で4八を塞ぐ手は少し抑制
    if (
      move.pieceType === PieceType.SILVER &&
      to.file === 4 &&
      to.rank === 8 &&
      !formBefore.rookReady
    ) {
      score -= 0.7;
    }

    // 右桂の活用 (2九 -> 3七)（歩銀が整っていれば）
    if (
      move.pieceType === PieceType.KNIGHT &&
      from.file === 2 &&
      from.rank === 9 &&
      to.file === 3 &&
      to.rank === 7 &&
      formBefore.pawnReady
    ) {
      score += 0.5;
    }

    // 自然な角道・玉移動（居玉回避）
    if (
      move.pieceType === PieceType.KING &&
      from.file === 5 &&
      from.rank === 9 &&
      (to.file === 6 || to.file === 7) &&
      to.rank === 8
    ) {
      score += 0.4;
    }
  }

  return clamp(round2(score), -2, 2);
}

/**
 * 2. 攻撃目標への貢献度（-2〜+2）
 * 主攻撃筋（自視点4筋）または転換候補筋への利き・参加駒・経路を評価
 */
function evaluateTargetContribution(posBefore, move, posAfter, aiColor) {
  let delta = 0;

  // 4筋前線 (2〜5段) への利き増加
  let powerBefore = 0;
  let powerAfter = 0;
  for (let rank = 2; rank <= 5; rank += 1) {
    const sq = fromSelfCoords(PRIMARY_SELF_FILE, rank, aiColor);
    if (posBefore.board.hasPower(sq, aiColor)) powerBefore += 1;
    if (posAfter.board.hasPower(sq, aiColor)) powerAfter += 1;
  }
  delta += (powerAfter - powerBefore) * 0.45;

  // 4筋にすでに自分の利きが厚い状態（飛＋銀＋角の連携）
  if (powerAfter >= 3) {
    delta += 0.3;
  }

  if (move.from instanceof Square) {
    const from = toSelfCoords(move.from, aiColor);
    const to = toSelfCoords(move.to, aiColor);

    // 攻撃駒が4筋または隣接(3/5筋)で前進する
    const attackingPiece =
      move.pieceType === PieceType.PAWN ||
      move.pieceType === PieceType.SILVER ||
      move.pieceType === PieceType.KNIGHT ||
      move.pieceType === PieceType.BISHOP ||
      move.pieceType === PieceType.ROOK ||
      move.pieceType === PieceType.HORSE ||
      move.pieceType === PieceType.DRAGON;

    if (attackingPiece) {
      if (to.file === PRIMARY_SELF_FILE && to.rank < from.rank && to.rank <= 6) {
        delta += 0.7;
      } else if (
        (to.file === 3 || to.file === 5) &&
        to.rank < from.rank &&
        to.rank <= 6
      ) {
        delta += 0.35;
      }

      // 角道・攻撃経路を開ける (7七->7六など、または角自身が4四/3三を睨む位置へ)
      if (
        (move.pieceType === PieceType.BISHOP || move.pieceType === PieceType.HORSE) &&
        posAfter.board.hasPower(fromSelfCoords(4, 4, aiColor), aiColor)
      ) {
        delta += 0.45;
      }
    }
  } else {
    // 打ち駒：4筋や敵陣近くへの攻めの駒打ち
    const to = toSelfCoords(move.to, aiColor);
    if (to.rank <= 5 && (to.file === PRIMARY_SELF_FILE || ALT_SELF_FILES.includes(to.file))) {
      delta += 0.6;
    }
  }

  return clamp(round2(delta), -2, 2);
}

/**
 * 3. 攻撃の実現性（-2〜+2）
 * YaneuraOu の短い読み筋 (pv[]) を軽量展開し、
 * A) 仕掛けの存在 B) 攻撃の連続性 C) 相手反撃耐性・エンジン評価維持 を評価する。
 * 4筋が厚く守られた場合は、別筋（2,3,5筋）で連続する攻めも同等に評価し自然な攻撃転換を促す。
 */
function evaluateAttackFeasibility(
  posAfter,
  firstMove,
  candidate,
  bestEngineCp,
  aiColor,
  config
) {
  const pv = Array.isArray(candidate.pv) ? candidate.pv : [];
  const maxPlies = config.pvSimulationPlies ?? 5;

  // 候補手自身の仕掛け性（4筋または転換筋への前進・交換・打ち）
  let ourAttackSteps = 0;
  let primaryFileSteps = 0;
  let altFileSteps = 0;
  let ourRetreats = 0;
  let enemyCounterAttacks = 0;

  const analyzeOurMove = (move) => {
    if (!move) return;
    const to = toSelfCoords(move.to, aiColor);
    const from = move.from instanceof Square ? toSelfCoords(move.from, aiColor) : null;
    const isDrop = !(move.from instanceof Square);
    const isCapture = Boolean(move.capturedPieceType);
    const isAdvance = from ? to.rank < from.rank : false;
    const isRetreat =
      from &&
      to.rank > from.rank &&
      move.pieceType !== PieceType.KING &&
      !isCapture;

    if (isRetreat) {
      ourRetreats += 1;
      return;
    }

    const activeAttackZone = to.rank <= 5;
    if (activeAttackZone && (isAdvance || isCapture || isDrop || move.promote)) {
      ourAttackSteps += 1;
      if (to.file === PRIMARY_SELF_FILE) {
        primaryFileSteps += 1;
      } else if (ALT_SELF_FILES.includes(to.file)) {
        altFileSteps += 1;
      }
    }
  };

  const analyzeEnemyMove = (move, simPosAfterEnemy) => {
    if (!move) return;
    const to = toSelfCoords(move.to, aiColor);
    const isDropInOurCamp = !(move.from instanceof Square) && to.rank >= 6;
    const isInvasion = to.rank >= 7;
    if (simPosAfterEnemy.checked || isDropInOurCamp || isInvasion || move.promote) {
      enemyCounterAttacks += 1;
    }
  };

  // 初手（candidateの1手目）を評価
  analyzeOurMove(firstMove);

  // PVの2手目以降を最大 maxPlies までたどる
  const sim = posAfter.clone();
  for (let i = 1; i < Math.min(pv.length, maxPlies); i += 1) {
    const usi = pv[i];
    const m = sim.createMoveByUSI(usi);
    if (!m || !sim.isValidMove(m) || !sim.doMove(m)) {
      break;
    }
    if (m.color === aiColor) {
      analyzeOurMove(m);
    } else {
      analyzeEnemyMove(m, sim);
    }
  }

  let score = 0;

  // A+B: 連続した攻め（例: 4五歩 -> 4五銀 -> 4五飛、あるいは別筋の連続突破）
  if (ourAttackSteps >= 3) {
    score += 1.6;
  } else if (ourAttackSteps === 2) {
    score += 1.0;
  } else if (ourAttackSteps === 1) {
    score += 0.25;
  }

  // 主攻撃筋での連続性にはわずかな優先（ただし別筋が連続するなら転換を阻害しない）
  if (primaryFileSteps >= 2) {
    score += 0.4;
  } else if (altFileSteps >= 2) {
    score += 0.3;
  }

  // 仕掛け後にすぐ引く/攻めが続かない場合
  if (ourRetreats > 0 && ourAttackSteps <= 1) {
    score -= 0.7;
  }

  // C: 相手の反撃による減点 & エンジン評価差による実現性低下
  score -= enemyCounterAttacks * 0.55;

  if (
    typeof candidate.engineScore === 'number' &&
    typeof bestEngineCp === 'number'
  ) {
    const cpLoss = Math.max(0, bestEngineCp - candidate.engineScore);
    if (cpLoss >= 100) score -= 1.0;
    else if (cpLoss >= 55) score -= 0.5;
  }

  return clamp(round2(score), -2, 2);
}

/**
 * 4. 主導権（-2〜+2）
 * 相手に対応を強制しているか・相手守備駒の拘束・自分の転換余地を評価
 */
function evaluateInitiative(posBefore, move, posAfter, pv, aiColor) {
  let score = 0;

  // 王手や駒取り、敵陣への利き増加で相手に対応を強いる
  if (posAfter.checked) {
    score += 0.9;
  }
  if (move.capturedPieceType) {
    score += 0.35;
  }

  // 敵陣（1〜4段、特に玉周辺〜4筋）への利き増加
  let enemyZonePowerBefore = 0;
  let enemyZonePowerAfter = 0;
  for (let file = 2; file <= 6; file += 1) {
    for (let rank = 2; rank <= 4; rank += 1) {
      const sq = fromSelfCoords(file, rank, aiColor);
      if (posBefore.board.hasPower(sq, aiColor)) enemyZonePowerBefore += 1;
      if (posAfter.board.hasPower(sq, aiColor)) enemyZonePowerAfter += 1;
    }
  }
  score += clamp((enemyZonePowerAfter - enemyZonePowerBefore) * 0.3, -0.8, 0.9);

  // PV上で相手が自陣2〜4段の受け・引きに回っているか、逆に自陣7〜9段へ攻め込まれているか
  const sim = posAfter.clone();
  for (let i = 1; i < Math.min(pv.length, 4); i += 1) {
    const m = sim.createMoveByUSI(pv[i]);
    if (!m || !sim.isValidMove(m) || !sim.doMove(m)) break;
    if (m.color !== aiColor) {
      const to = toSelfCoords(m.to, aiColor);
      if (to.rank <= 4 && !m.capturedPieceType) {
        // 相手が自陣側の守備に手を使わされている
        score += 0.35;
      } else if (to.rank >= 7) {
        // 相手から厳しい反撃を受けている
        score -= 0.55;
      }
    }
  }

  // 自陣奥への受動的な退却（玉・囲い以外）は主導権を失いやすい
  if (move.from instanceof Square) {
    const from = toSelfCoords(move.from, aiColor);
    const to = toSelfCoords(move.to, aiColor);
    if (
      to.rank > from.rank &&
      to.rank >= 7 &&
      move.pieceType !== PieceType.KING &&
      move.pieceType !== PieceType.GOLD &&
      !move.capturedPieceType
    ) {
      score -= 0.45;
    }
  }

  return clamp(round2(score), -2, 2);
}

/**
 * 1つの候補手を右四間飛車の4軸＋序盤ガイドで評価する。
 */
export function evaluateMigishikenCandidate({
  position,
  candidate,
  bestEngineCp,
  aiColor,
  phase,
  config,
}) {
  const move = position.createMoveByUSI(candidate.move);
  if (!move || !position.isValidMove(move)) {
    return {
      formation: 0,
      targetContribution: 0,
      feasibility: -2,
      initiative: -2,
      openingGuide: 0,
      strategyScore: -2,
    };
  }

  const posAfter = position.clone();
  if (!posAfter.doMove(move)) {
    return {
      formation: 0,
      targetContribution: 0,
      feasibility: -2,
      initiative: -2,
      openingGuide: 0,
      strategyScore: -2,
    };
  }

  const formationAfter = evaluateFormationStatus(posAfter, aiColor);
  const formationBefore = evaluateFormationStatus(position, aiColor);
  // 成立条件スコア（0〜3）＋この手での進展ボーナス
  const formation = clamp(
    round2(formationAfter.score + (formationAfter.score > formationBefore.score ? 0.5 : 0)),
    0,
    3
  );

  const targetContribution = evaluateTargetContribution(
    position,
    move,
    posAfter,
    aiColor
  );

  const feasibility = evaluateAttackFeasibility(
    posAfter,
    move,
    candidate,
    bestEngineCp,
    aiColor,
    config
  );

  const initiative = evaluateInitiative(
    position,
    move,
    posAfter,
    Array.isArray(candidate.pv) ? candidate.pv : [],
    aiColor
  );

  const openingGuide = evaluateOpeningGuide(
    position,
    move,
    posAfter,
    aiColor,
    phase
  );

  const weights = config.phaseWeights[phase] ?? config.phaseWeights.pre_attack;
  const strategyScore = round2(
    formation * weights.formation +
      targetContribution * weights.targetContribution +
      feasibility * weights.feasibility +
      initiative * weights.initiative +
      openingGuide * weights.openingGuide
  );

  return {
    formation,
    targetContribution,
    feasibility,
    initiative,
    openingGuide,
    strategyScore,
  };
}
