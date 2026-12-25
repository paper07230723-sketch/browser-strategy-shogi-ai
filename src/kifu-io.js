import {
  Move,
  Position,
  Record,
  RecordFormatType,
  detectRecordFormat,
  exportKIF,
  getBlackPlayerName,
  getWhitePlayerName,
  importCSA,
  importJKFString,
  importKI2,
  importKIF,
} from 'tsshogi';

export const STANDARD_STARTPOS_SFEN =
  'lnsgkgsnl/1r5b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL b - 1';

export const SAVED_KIFU_STORAGE_KEY =
  'browser-strategy-shogi-ai-saved-kifus-v1';

export const ANALYSIS_RELOAD_STATE_KEY =
  'browser-strategy-shogi-ai-reload-state-v1';

export const MAX_KIFU_CHARACTERS = 250_000;
export const MAX_KIFU_MOVES = 3_000;
const MAX_SAVED_KIFUS = 30;

export const SAMPLE_GAME_KIF = [
  '手合割：平手',
  '先手：先手',
  '後手：後手',
  '手数----指手---------消費時間--',
  '   1 ７六歩(77)',
  '   2 ３四歩(33)',
  '   3 ２六歩(27)',
  '   4 ４四歩(43)',
  '   5 ４八銀(39)',
  '   6 ４二飛(82)',
  '   7 ２五歩(26)',
  '   8 ３三角(22)',
  '   9 ６八玉(59)',
  '  10 ６二玉(51)',
].join('\n');

const FORMAT_LABELS = Object.freeze({
  [RecordFormatType.KIF]: 'KIF',
  [RecordFormatType.KI2]: 'KI2',
  [RecordFormatType.CSA]: 'CSA',
  [RecordFormatType.JKF]: 'JKF',
  [RecordFormatType.USI]: 'USI',
  [RecordFormatType.SFEN]: 'SFEN',
});

export function createInitialGameRecord() {
  return new Record(new Position());
}

export function createRecordFromSfen(sfen) {
  if (typeof sfen !== 'string' || !sfen.trim()) {
    return createInitialGameRecord();
  }
  const pos = Position.newBySFEN(sfen.trim());
  if (!pos) {
    throw new Error('初期局面のSFEN形式が正しくありません。');
  }
  return new Record(pos);
}

export function buildPositionCommand(record, moves = []) {
  const sfen = record?.initialPosition?.sfen || STANDARD_STARTPOS_SFEN;
  const prefix =
    sfen === STANDARD_STARTPOS_SFEN
      ? 'position startpos'
      : `position sfen ${sfen}`;

  if (Array.isArray(moves) && moves.length > 0) {
    return `${prefix} moves ${moves.join(' ')}`;
  }

  return prefix;
}

export function extractMovesUpToCurrentPly(record) {
  const targetPly = record.current.ply;
  const moves = [];

  for (const node of record.movesBefore) {
    if (node.ply === 0 || node.ply > targetPly) continue;
    if (node.move instanceof Move) {
      moves.push(node.move.usi);
    }
  }

  return moves;
}

export function decodeKifuFileBuffer(buffer) {
  const bytes = new Uint8Array(buffer);

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('shift_jis').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

function hasRecognizableHeaderOrPosition(text, format) {
  if (format === RecordFormatType.SFEN) {
    return true;
  }
  if (format === RecordFormatType.CSA) {
    return /(?:^|\n)\s*(?:PI|P[1-9]|V2|\+|-\d|\+\d)/m.test(text);
  }
  if (format === RecordFormatType.KI2) {
    return /(?:手合割|先手|後手|開始局面|[▲△☗☖])/.test(text);
  }
  return /(?:手合割|先手|後手|開始局面|手数[-ー]+指手|ボード|先手の持駒|後手の持駒|^[1-9]\s+[▲△☗☖１-９1-9])/m.test(
    text
  );
}

function importByFormat(text, format) {
  switch (format) {
    case RecordFormatType.JKF:
      return importJKFString(text);
    case RecordFormatType.CSA:
      return importCSA(text);
    case RecordFormatType.KI2:
      return importKI2(text);
    case RecordFormatType.USI:
      return Record.newByUSI(text);
    case RecordFormatType.SFEN: {
      const pos = Position.newBySFEN(text.trim());
      if (!pos) {
        return new Error('SFEN形式の局面を読み込めませんでした。');
      }
      return new Record(pos);
    }
    case RecordFormatType.KIF:
    default:
      return importKIF(text);
  }
}

export function parseKifuInput(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new Error('棋譜テキストを入力または選択してください。');
  }

  if (rawText.length > MAX_KIFU_CHARACTERS) {
    throw new Error(
      `棋譜が長すぎます。${MAX_KIFU_CHARACTERS.toLocaleString()}文字以内にしてください。`
    );
  }

  const normalized = rawText.replace(/\r\n?/g, '\n').trim();
  const detectedFormat = detectRecordFormat(normalized);
  let imported = importByFormat(normalized, detectedFormat);
  let usedFormat = detectedFormat;

  if (imported instanceof Error && detectedFormat !== RecordFormatType.KIF) {
    const fallback = importKIF(normalized);
    if (!(fallback instanceof Error) && fallback.length > 0) {
      imported = fallback;
      usedFormat = RecordFormatType.KIF;
    }
  }

  if (imported instanceof Error) {
    throw imported;
  }

  imported.resetAllBranchSelection();
  imported.goto(0);

  let lastValidMovePly = 0;
  let stoppedAtSpecialMove = null;
  const validMoves = [];

  while (imported.goForward()) {
    if (validMoves.length >= MAX_KIFU_MOVES) {
      throw new Error(
        `この画面では${MAX_KIFU_MOVES.toLocaleString()}手までの棋譜に対応しています。`
      );
    }

    const currentNode = imported.current;
    if (currentNode.move instanceof Move) {
      lastValidMovePly = currentNode.ply;
      validMoves.push(currentNode.move.usi);
    } else {
      stoppedAtSpecialMove = currentNode.displayText || '終局手';
      break;
    }
  }

  if (
    lastValidMovePly === 0 &&
    !hasRecognizableHeaderOrPosition(normalized, usedFormat)
  ) {
    throw new Error(
      '有効な棋譜または局面データとして認識できませんでした。KIF・KI2・CSA・JKF・USI・SFEN形式を確認してください。'
    );
  }

  imported.goto(lastValidMovePly);
  if (imported.current.ply < imported.length) {
    imported.removeNextMove();
  }

  const blackName = getBlackPlayerName(imported.metadata) || '先手';
  const whiteName = getWhitePlayerName(imported.metadata) || '後手';

  return {
    record: imported,
    moveHistory: validMoves,
    totalMoves: lastValidMovePly,
    blackName,
    whiteName,
    formatLabel: FORMAT_LABELS[usedFormat] || 'KIF',
    stoppedAtSpecialMove,
  };
}

export function exportRecordToKif(record) {
  return exportKIF(record);
}

export function formatSavedKifuTimestamp(isoString) {
  try {
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('ja-JP', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return '';
  }
}

export function loadSavedKifus() {
  try {
    const raw = window.localStorage.getItem(SAVED_KIFU_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    return parsed
      .filter(
        (item) =>
          item &&
          typeof item.id === 'string' &&
          typeof item.title === 'string' &&
          typeof item.kifText === 'string' &&
          Number.isInteger(item.plyCount)
      )
      .slice(0, MAX_SAVED_KIFUS);
  } catch {
    return [];
  }
}

function writeSavedKifus(entries) {
  try {
    window.localStorage.setItem(
      SAVED_KIFU_STORAGE_KEY,
      JSON.stringify(entries.slice(0, MAX_SAVED_KIFUS))
    );
    return true;
  } catch (error) {
    console.error('棋譜リストの保存に失敗しました:', error);
    return false;
  }
}

export function saveKifuEntry({ title, record, playerColor }) {
  const kifText = exportRecordToKif(record);
  const plyCount = record.length;
  const blackName =
    getBlackPlayerName(record.metadata) ||
    (playerColor === 'black' ? 'あなた' : 'AI');
  const whiteName =
    getWhitePlayerName(record.metadata) ||
    (playerColor === 'white' ? 'あなた' : 'AI');

  const now = new Date();
  const defaultTitle = `${now.toLocaleDateString('ja-JP', {
    month: 'numeric',
    day: 'numeric',
  })} ${now.toLocaleTimeString('ja-JP', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })}（${plyCount}手）`;

  const trimmedTitle = typeof title === 'string' ? title.trim() : '';

  const entry = {
    id: `kifu-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: trimmedTitle || defaultTitle,
    kifText,
    plyCount,
    blackName,
    whiteName,
    savedAt: now.toISOString(),
  };

  const currentList = loadSavedKifus();
  const nextList = [entry, ...currentList].slice(0, MAX_SAVED_KIFUS);
  if (!writeSavedKifus(nextList)) {
    throw new Error('ブラウザの保存領域に棋譜を書き込めませんでした。');
  }

  return { entry, entries: nextList };
}

export function deleteSavedKifuEntry(id) {
  const currentList = loadSavedKifus();
  const nextList = currentList.filter((item) => item.id !== id);
  if (!writeSavedKifus(nextList)) {
    throw new Error('保存された棋譜を削除できませんでした。');
  }
  return nextList;
}
