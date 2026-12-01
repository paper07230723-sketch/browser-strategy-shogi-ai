export const STRATEGY_OPTIONS = Object.freeze({
  none: {
    id: 'none',
    label: '指定なし',
  },
  migishiken: {
    id: 'migishiken',
    label: '右四間飛車',
  },
});

export const DEFAULT_STRATEGY_ID = 'none';

export function normalizeStrategyId(value) {
  if (typeof value !== 'string') return DEFAULT_STRATEGY_ID;
  const trimmed = value.trim();
  if (Object.hasOwn(STRATEGY_OPTIONS, trimmed)) {
    return trimmed;
  }
  for (const option of Object.values(STRATEGY_OPTIONS)) {
    if (option.label === trimmed) {
      return option.id;
    }
  }
  return DEFAULT_STRATEGY_ID;
}

export const MIGISHIKEN_CONFIG = Object.freeze({
  multiPv: {
    opening: 3,
    pre_attack: 3,
    combat: 1,
    stalled: 3,
  },
  openingGuide: {
    maxPly: 16,
    guideCheckMs: 250,
    minPrimaryMsOnOneSec: 750,
  },
  pvSimulationPlies: 5,
  guardrails: {
    maxEngineScoreDropCp: {
      opening: 140,
      pre_attack: 120,
      combat: 80,
      stalled: 110,
    },
    mateScoreCp: 30000,
  },
  phaseWeights: {
    opening: {
      strategyMultiplier: 55,
      formation: 1.4,
      targetContribution: 1.0,
      feasibility: 0.7,
      initiative: 0.6,
      openingGuide: 1.2,
    },
    pre_attack: {
      strategyMultiplier: 65,
      formation: 0.7,
      targetContribution: 1.1,
      feasibility: 1.5,
      initiative: 1.3,
      openingGuide: 0.4,
    },
    combat: {
      strategyMultiplier: 25,
      formation: 0.1,
      targetContribution: 0.6,
      feasibility: 1.4,
      initiative: 1.2,
      openingGuide: 0.0,
    },
    stalled: {
      strategyMultiplier: 50,
      formation: 0.2,
      targetContribution: 0.8,
      feasibility: 1.5,
      initiative: 1.3,
      openingGuide: 0.0,
    },
  },
  stalledDetection: {
    minPly: 22,
    quietPliesThreshold: 6,
  },
});
