import test from 'node:test';
import assert from 'node:assert/strict';
import { InitialPositionType, Position } from 'tsshogi';
import { MIGISHIKEN_CONFIG, normalizeStrategyId } from './config.js';
import {
  detectStrategyPhase,
  evaluateFormationStatus,
  getOpeningGuideMoves,
  toSelfUSI,
} from './migishiken.js';
import {
  hasAnyGuideMoveInCandidates,
  planStrategySearch,
  selectStrategicMove,
} from './selector.js';

function positionAfterMoves(usiMoves = []) {
  const pos = new Position();
  pos.reset(InitialPositionType.STANDARD);
  for (const usi of usiMoves) {
    const move = pos.createMoveByUSI(usi);
    assert.ok(move, `move should parse: ${usi}`);
    assert.ok(pos.isValidMove(move), `move should be valid: ${usi}`);
    assert.ok(pos.doMove(move), `move should execute: ${usi}`);
  }
  return pos;
}

test('normalizeStrategyId supports IDs and Japanese labels', () => {
  assert.equal(normalizeStrategyId('migishiken'), 'migishiken');
  assert.equal(normalizeStrategyId('右四間飛車'), 'migishiken');
  assert.equal(normalizeStrategyId('指定なし'), 'none');
  assert.equal(normalizeStrategyId('unknown'), 'none');
});

test('perspective normalization mirrors black 4-file and white 6-file accurately', () => {
  assert.equal(toSelfUSI(4, 7, 4, 6, 'black'), '4g4f');
  assert.equal(toSelfUSI(2, 8, 4, 8, 'black'), '2h4h');

  assert.equal(toSelfUSI(4, 7, 4, 6, 'white'), '6c6d');
  assert.equal(toSelfUSI(2, 8, 4, 8, 'white'), '8b6b');
});

test('evaluateFormationStatus scores 0..3 for both black (4筋) and white (6筋)', () => {
  const start = positionAfterMoves([]);
  assert.equal(evaluateFormationStatus(start, 'black').score, 0);
  assert.equal(evaluateFormationStatus(start, 'white').score, 0);

  // 先手: 4六歩・4八飛・3八銀->4七銀
  const senteFormed = positionAfterMoves([
    '7g7f', '3c3d',
    '4g4f', '8c8d',
    '2h4h', '8d8e',
    '3i3h', '4a3b',
    '3h4g', '7a6b',
  ]);
  const senteStatus = evaluateFormationStatus(senteFormed, 'black');
  assert.equal(senteStatus.score, 3);
  assert.equal(senteStatus.pawnReady, true);
  assert.equal(senteStatus.silverReady, true);
  assert.equal(senteStatus.rookReady, true);

  // 後手: 6四歩・6二飛・7二銀->6三銀
  const goteFormed = positionAfterMoves([
    '7g7f', '6c6d',
    '2g2f', '8b6b',
    '2f2e', '7a7b',
    '6i7h', '7b6c',
  ]);
  const goteStatus = evaluateFormationStatus(goteFormed, 'white');
  assert.equal(goteStatus.score, 3);
  assert.equal(goteStatus.pawnReady, true);
  assert.equal(goteStatus.silverReady, true);
  assert.equal(goteStatus.rookReady, true);
});

test('planStrategySearch disables strategy on 0秒 and dynamically switches MultiPV', () => {
  const start = positionAfterMoves([]);

  // 思考時間0秒: 戦型指定なし扱い・MultiPV=1
  const zeroPlan = planStrategySearch({
    position: start,
    moveHistory: [],
    strategyId: 'migishiken',
    aiColor: 'black',
    thinkSeconds: 0,
  });
  assert.equal(zeroPlan.useStrategy, false);
  assert.equal(zeroPlan.multiPv, 1);
  assert.equal(zeroPlan.reason, 'zero-think-time');

  // 序盤: MultiPV=3 + 序盤ガイドあり
  const openingPlan = planStrategySearch({
    position: start,
    moveHistory: [],
    strategyId: 'migishiken',
    aiColor: 'black',
    thinkSeconds: 2,
  });
  assert.equal(openingPlan.useStrategy, true);
  assert.equal(openingPlan.phase, 'opening');
  assert.equal(openingPlan.multiPv, MIGISHIKEN_CONFIG.multiPv.opening);
  assert.ok(openingPlan.guideMoves.includes('4g4f'));
  assert.ok(openingPlan.guideMoves.includes('2h4h'));

  // 開戦後（角交換などで持ち駒発生）: MultiPV=1 に自動切替
  const combatMoves = [
    '7g7f', '3c3d',
    '8h2b+', '3a2b',
  ];
  const combatPos = positionAfterMoves(combatMoves);
  const combatPlan = planStrategySearch({
    position: combatPos,
    moveHistory: combatMoves,
    strategyId: 'migishiken',
    aiColor: 'black',
    thinkSeconds: 2,
  });
  assert.equal(combatPlan.phase, 'combat');
  assert.equal(combatPlan.multiPv, 1);
});

test('opening guide avoids blocking 4八 with silver before rook swings and guides to 右四間', () => {
  const pos = positionAfterMoves(['7g7f', '3c3d']);
  const guideMoves = getOpeningGuideMoves(pos, 'black');
  assert.ok(guideMoves.includes('2h4h'));
  assert.ok(guideMoves.includes('4g4f'));
  assert.ok(guideMoves.includes('3i3h'));
  assert.ok(!guideMoves.includes('3i4h'), '3i4h before 2h4h should not be guided');

  const candidatesWithoutGuide = [
    { move: '2g2f', scoreType: 'cp', scoreValue: 25, depth: 8, pv: ['2g2f', '8c8d'] },
    { move: '6i7h', scoreType: 'cp', scoreValue: 20, depth: 8, pv: ['6i7h', '8c8d'] },
    { move: '5i6h', scoreType: 'cp', scoreValue: 15, depth: 8, pv: ['5i6h', '8c8d'] },
  ];
  assert.equal(hasAnyGuideMoveInCandidates(candidatesWithoutGuide, guideMoves), false);

  // 序盤ガイドで検証した2h4hが小差(-10cp)で合流したとき、右四間の候補が選ばれる
  const merged = [
    ...candidatesWithoutGuide,
    { move: '2h4h', scoreType: 'cp', scoreValue: 5, depth: 6, pv: ['2h4h', '8c8d', '4g4f'], source: 'guide' },
  ];
  const result = selectStrategicMove({
    position: pos,
    candidates: merged,
    strategyId: 'migishiken',
    aiColor: 'black',
    moveHistory: ['7g7f', '3c3d'],
    thinkSeconds: 2,
  });
  assert.equal(result.selectedMove, '2h4h');
  assert.equal(result.usedStrategy, true);
  assert.ok(result.evaluations.every((e) =>
    typeof e.engineScore === 'number' &&
    typeof e.strategyScore === 'number' &&
    typeof e.finalScore === 'number'
  ));
});

test('attack continuity along PV rewards continuous 4-file attack over dead-end push', () => {
  const preAttackMoves = [
    '7g7f', '3c3d',
    '4g4f', '8c8d',
    '2h4h', '8d8e',
    '3i3h', '4a3b',
    '3h4g', '7a6b',
    '5i6h', '5a4b',
  ];
  const pos = positionAfterMoves(preAttackMoves);
  const phase = detectStrategyPhase(pos, preAttackMoves, 'black', MIGISHIKEN_CONFIG);
  assert.equal(phase, 'pre_attack');

  // 連続攻撃PV: 4五歩 -> 4四歩 -> 4五銀 -> 4五飛
  // 途切れるPV: 6六歩 -> 3二金 -> 6八銀 (受け・待ち)
  const result = selectStrategicMove({
    position: pos,
    candidates: [
      {
        move: '6g6f',
        scoreType: 'cp',
        scoreValue: 18,
        depth: 8,
        pv: ['6g6f', '6b5b', '6i5h'],
      },
      {
        move: '4f4e',
        scoreType: 'cp',
        scoreValue: 10,
        depth: 8,
        pv: ['4f4e', '4c4d', '4g4f', '4d4e', '4f4e'],
      },
    ],
    strategyId: 'migishiken',
    aiColor: 'black',
    moveHistory: preAttackMoves,
    thinkSeconds: 2,
  });

  assert.equal(result.selectedMove, '4f4e');
});

test('natural attack pivot happens when 4-file stalls and 2-file or 3-file is stronger', () => {
  // 相手が4筋を厚く守っていて、4筋の攻めがすぐ止まる一方、3筋/2筋攻めのエンジン点＋PV連続性が高いケース
  const moves = [
    '7g7f', '3c3d',
    '4g4f', '4c4d',
    '2h4h', '4a3b',
    '3i3h', '3a4b',
    '3h4g', '4b4c',
    '5i6h', '5a4b',
    '3g3f', '6a5b',
    '2i3g', '7a6b',
    '6h7h', '8c8d',
    '6g6f', '8d8e',
    '9g9f', '5c5d',
  ];
  const pos = positionAfterMoves(moves);

  const result = selectStrategicMove({
    position: pos,
    candidates: [
      {
        move: '4f4e',
        scoreType: 'cp',
        scoreValue: -95,
        depth: 8,
        pv: ['4f4e', '4d4e', '4h5h', '8e8f'], // 4筋は反撃されて引く
      },
      {
        move: '3g4e',
        scoreType: 'cp',
        scoreValue: -60,
        depth: 8,
        pv: ['3g4e', '4d4e', '4h4i', '8e8f'], // 中途半端で引く
      },
      {
        move: '3g2e',
        scoreType: 'cp',
        scoreValue: 40,
        depth: 8,
        pv: ['3g2e', '2b3c', '2g2f', '4b3b', '2f2e'], // 別筋へ自然に転換し連続攻撃
      },
    ],
    strategyId: 'migishiken',
    aiColor: 'black',
    moveHistory: moves,
    thinkSeconds: 2,
  });

  assert.equal(result.selectedMove, '3g2e');
});

test('guardrails prioritize winning mate and reject severe cp-drop blunders', () => {
  const pos = positionAfterMoves(['7g7f', '3c3d']);

  // 大損手(-300cp)は戦略点があってもガードレールで弾かれる
  const blunderCheck = selectStrategicMove({
    position: pos,
    candidates: [
      { move: '2g2f', scoreType: 'cp', scoreValue: 40, depth: 8, pv: ['2g2f', '8c8d'] },
      { move: '2h4h', scoreType: 'cp', scoreValue: -300, depth: 8, pv: ['2h4h', '2b8h+'] },
    ],
    strategyId: 'migishiken',
    aiColor: 'black',
    moveHistory: ['7g7f', '3c3d'],
    thinkSeconds: 2,
  });
  assert.equal(blunderCheck.selectedMove, '2g2f');
  const rejectedEval = blunderCheck.evaluations.find((e) => e.move === '2h4h');
  assert.equal(rejectedEval.rejectedByGuardrail, true);

  // 詰み手がある場合は絶対優先
  const mateCheck = selectStrategicMove({
    position: pos,
    candidates: [
      { move: '2h4h', scoreType: 'cp', scoreValue: 50, depth: 8, pv: ['2h4h'] },
      { move: '7f7e', scoreType: 'mate', scoreValue: 3, rawScoreText: '3', depth: 8, pv: ['7f7e'] },
    ],
    strategyId: 'migishiken',
    aiColor: 'black',
    moveHistory: ['7g7f', '3c3d'],
    thinkSeconds: 2,
  });
  assert.equal(mateCheck.selectedMove, '7f7e');
  assert.equal(mateCheck.reason, 'mate-priority');
});
