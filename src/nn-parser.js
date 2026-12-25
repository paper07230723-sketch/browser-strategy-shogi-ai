export const DEFAULT_FV_SCALE = 24;
export const MIN_FV_SCALE = 1;
export const MAX_FV_SCALE = 128;

export const WASM_RUNTIMES = Object.freeze({
  'sfnn-2048': {
    id: 'sfnn-2048',
    label: 'SFNN-2048 (K-A2 2048x2 / LayerStack=8)',
    shortLabel: 'SFNN-2048',
    scriptPath: 'engine/tsuyouraou-micro/yaneuraou.js',
    factoryName: 'YaneuraOu_micro',
    progressDataPath: 'engine/tsuyouraou-micro/evaldata/progress.bin',
    threads: 4,
    requiresMainScriptUrlOrBlob: false,
    expectedVersion: 0x7af32f16,
    expectedHash: 0x3c203b32,
    expectedArchitecture:
      'ModelType=SFNNWithoutPsqt;Features=K-A2(Friend)[1791->2048x2],Network=SFNN-2048{LayerStack=8}',
    // 層スタック1個あたりのバイト数（同梱 nn.bin から実測）と個数
    layerStackBytes: 18792,
    layerStackCount: 8,
  },
  'sfnn-4096': {
    id: 'sfnn-4096',
    label: 'SFNN-4096 (K-A2 4096x2 / LayerStack=8)',
    shortLabel: 'SFNN-4096',
    scriptPath: 'engine/tsuyouraou-mini/yaneuraou.js',
    factoryName: 'YaneuraOu_mini',
    progressDataPath: 'engine/tsuyouraou-micro/evaldata/progress.bin',
    threads: 4,
    requiresMainScriptUrlOrBlob: false,
    expectedVersion: 0x7af32f16,
    expectedHash: 0x3c203b32,
    expectedArchitecture:
      'ModelType=SFNNWithoutPsqt;Features=K-A2(Friend)[1791->4096x2],Network=SFNN-4096{LayerStack=8}',
    // 実測値が無いため、層スタックのサイズはファイル内のハッシュ繰り返しから推定する
    layerStackBytes: null,
    layerStackCount: 8,
  },
});

export function normalizeFvScale(value, fallback = DEFAULT_FV_SCALE) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.round(num);
  if (rounded < MIN_FV_SCALE) return MIN_FV_SCALE;
  if (rounded > MAX_FV_SCALE) return MAX_FV_SCALE;
  return rounded;
}

export function formatHex32(value) {
  return `0x${(value >>> 0).toString(16).padStart(8, '0')}`;
}

export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value >= 1024 * 1024) {
    return `${(value / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (value >= 1024) {
    return `${(value / 1024).toFixed(1)} KB`;
  }
  return `${value} B`;
}

function suggestNameFromFileName(fileName) {
  if (typeof fileName !== 'string' || !fileName.trim()) {
    return 'カスタム評価関数';
  }
  const stripped = fileName.trim().replace(/\.(bin|txt|dat|nn)$/i, '');
  if (!stripped || /^nn$/i.test(stripped)) {
    return 'カスタム評価関数';
  }
  return stripped.slice(0, 48);
}

function isPrintableAscii(str) {
  if (!str) return false;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) {
      return false;
    }
  }
  return true;
}

function detectRuntimeFromHeader(version, hash, architecture) {
  for (const runtime of Object.values(WASM_RUNTIMES)) {
    if (
      version === runtime.expectedVersion &&
      hash === runtime.expectedHash &&
      architecture === runtime.expectedArchitecture
    ) {
      return { runtime, exactMatch: true };
    }
  }

  // Fallback pattern check for compatible K-A2 SFNN architectures with matching version
  if (version === 0x7af32f16) {
    if (
      architecture.includes('K-A2(Friend)[1791->2048x2]') &&
      architecture.includes('SFNN-2048{LayerStack=8}')
    ) {
      return { runtime: WASM_RUNTIMES['sfnn-2048'], exactMatch: false };
    }
    if (
      architecture.includes('K-A2(Friend)[1791->4096x2]') &&
      architecture.includes('SFNN-4096{LayerStack=8}')
    ) {
      return { runtime: WASM_RUNTIMES['sfnn-4096'], exactMatch: false };
    }
  }

  return { runtime: null, exactMatch: false };
}


const LEB128_MAGIC = 'COMPRESSED_LEB128';

function hasLebMagic(bytes, pos) {
  if (pos + LEB128_MAGIC.length > bytes.byteLength) return false;
  for (let i = 0; i < LEB128_MAGIC.length; i++) {
    if (bytes[pos + i] !== LEB128_MAGIC.charCodeAt(i)) return false;
  }
  return true;
}

function fmtInt(n) {
  return Number(n).toLocaleString('en-US');
}

/**
 * 構造情報より後ろ（特徴変換部 + 層スタック）を最後まで辿り、
 * ファイルが途中で切れていないか／余分なデータが無いかを検証する。
 * 戻り値: { checked, error, warning }
 */
function validateNnBinBody(bytes, bodyStart, runtime) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const total = bytes.byteLength;
  let pos = bodyStart;

  // 特徴変換部ハッシュ (4 bytes)
  if (pos + 4 > total) {
    return {
      checked: true,
      error: `ファイルが特徴変換部の手前で途切れています（全体 ${fmtInt(total)} バイト）。`,
    };
  }
  pos += 4;

  // 特徴変換部: bias / weights の2ブロック (COMPRESSED_LEB128 + uint32 サイズ + 本体)
  const blockNames = ['特徴変換部 bias', '特徴変換部 weights'];
  for (let i = 0; i < blockNames.length; i++) {
    if (!hasLebMagic(bytes, pos)) {
      // 未知のレイアウト。誤検出で弾かないよう検証を打ち切る
      return {
        checked: false,
        warning:
          'nn.bin の内部構造（圧縮ブロック）を確認できなかったため、末尾欠損の検証をスキップしました。',
      };
    }
    if (pos + LEB128_MAGIC.length + 4 > total) {
      return {
        checked: true,
        error: `ファイルが${blockNames[i]}のヘッダ部分で途切れています（全体 ${fmtInt(total)} バイト）。`,
      };
    }
    const size = view.getUint32(pos + LEB128_MAGIC.length, true);
    const end = pos + LEB128_MAGIC.length + 4 + size;
    if (end > total) {
      return {
        checked: true,
        error:
          `ファイルが${blockNames[i]}の途中で途切れています。` +
          `このブロックの終端まであと ${fmtInt(end - total)} バイト不足しています` +
          `（全体 ${fmtInt(total)} バイト）。`,
      };
    }
    pos = end;
  }

  // 層スタック
  const count = runtime.layerStackCount || 8;
  const remaining = total - pos;
  if (remaining < 4) {
    return {
      checked: true,
      error:
        `ファイルが層スタックの手前で途切れています（全体 ${fmtInt(total)} バイト）。`,
    };
  }

  let stackBytes = runtime.layerStackBytes;
  if (!stackBytes) {
    // 先頭スタックのハッシュ (4 bytes) が次に現れる位置から1個分のサイズを推定する
    const h0 = bytes[pos];
    const h1 = bytes[pos + 1];
    const h2 = bytes[pos + 2];
    const h3 = bytes[pos + 3];
    for (let i = pos + 4; i + 4 <= total; i++) {
      if (
        bytes[i] === h0 &&
        bytes[i + 1] === h1 &&
        bytes[i + 2] === h2 &&
        bytes[i + 3] === h3
      ) {
        stackBytes = i - pos;
        break;
      }
    }
    if (!stackBytes) {
      return {
        checked: false,
        warning:
          '層スタックのサイズを推定できなかったため、末尾欠損の検証をスキップしました。',
      };
    }
  }

  const expectedRemaining = stackBytes * count;
  if (remaining < expectedRemaining) {
    const missing = expectedRemaining - remaining;
    const fullStacks = Math.floor(remaining / stackBytes);
    const partial = remaining % stackBytes;
    const where =
      partial > 0
        ? `層スタック ${fullStacks + 1}/${count} 個目の途中（${fmtInt(partial)} / ${fmtInt(stackBytes)} バイトまで）`
        : `層スタック ${fullStacks}/${count} 個目の直後`;
    return {
      checked: true,
      error:
        `nn.bin が末尾で途切れています。${where}で終わっており、` +
        `${fmtInt(missing)} バイト不足しています` +
        `（期待 ${fmtInt(total + missing)} バイト / 実際 ${fmtInt(total)} バイト）。` +
        '元ファイルのサイズ（バイト数）を確認し、完全なファイルを取り込み直してください。',
    };
  }

  if (remaining > expectedRemaining) {
    return {
      checked: true,
      warning:
        `層スタックの後ろに想定外の ${fmtInt(remaining - expectedRemaining)} バイトのデータがあります。` +
        '別形式のファイルの可能性があります。',
    };
  }

  return { checked: true };
}

/**
 * やねうら王用 nn.bin バイナリヘッダを解析し、対応する WASM ランタイムを判定する。
 * 拡張子 (.bin / .txt 等) には依存せず、先頭バイナリヘッダのみで判定する。
 */
export function parseNnBinHeader(bufferOrBytes, fileName = '') {
  const bytes =
    bufferOrBytes instanceof Uint8Array
      ? bufferOrBytes
      : bufferOrBytes instanceof ArrayBuffer
        ? new Uint8Array(bufferOrBytes)
        : null;

  if (!bytes || bytes.byteLength < 16) {
    return {
      supported: false,
      runtimeId: null,
      runtimeLabel: null,
      versionHex: '—',
      hashHex: '—',
      architecture: '',
      fileSize: bytes?.byteLength || 0,
      suggestedName: suggestNameFromFileName(fileName),
      warnings: [],
      error:
        'ファイルサイズが小さすぎるため、やねうら王の nn.bin バイナリとして認識できません。',
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(0, true);
  const hash = view.getUint32(4, true);
  const descSize = view.getUint32(8, true);

  const versionHex = formatHex32(version);
  const hashHex = formatHex32(hash);

  if (descSize === 0 || descSize > 1024 || 12 + descSize > bytes.byteLength) {
    return {
      supported: false,
      runtimeId: null,
      runtimeLabel: null,
      versionHex,
      hashHex,
      architecture: '',
      fileSize: bytes.byteLength,
      suggestedName: suggestNameFromFileName(fileName),
      warnings: [],
      error:
        'nn.bin ヘッダの形式が不正です（構造情報サイズを読み取れません。テキストファイルのまま、または破損している可能性があります）。',
    };
  }

  const descBytes = bytes.subarray(12, 12 + descSize);
  const architecture = new TextDecoder('utf-8', { fatal: false })
    .decode(descBytes)
    .replace(/\0+$/, '')
    .trim();

  if (!isPrintableAscii(architecture)) {
    return {
      supported: false,
      runtimeId: null,
      runtimeLabel: null,
      versionHex,
      hashHex,
      architecture: '',
      fileSize: bytes.byteLength,
      suggestedName: suggestNameFromFileName(fileName),
      warnings: [],
      error:
        'nn.bin ヘッダのアーキテクチャ文字列を読み取れませんでした。有効なやねうら王用バイナリか確認してください。',
    };
  }

  const { runtime, exactMatch } = detectRuntimeFromHeader(
    version,
    hash,
    architecture
  );

  if (!runtime) {
    return {
      supported: false,
      runtimeId: null,
      runtimeLabel: null,
      versionHex,
      hashHex,
      architecture,
      fileSize: bytes.byteLength,
      suggestedName: suggestNameFromFileName(fileName),
      warnings: [],
      error:
        `このアーキテクチャ (${architecture}) に対応する WASM ランタイムが同梱されていません。` +
        '現在対応しているのは SFNN-2048 (K-A2 2048x2) および SFNN-4096 (K-A2 4096x2) 形式です。',
    };
  }

  const body = validateNnBinBody(bytes, 12 + descSize, runtime);
  if (body.error) {
    return {
      supported: false,
      runtimeId: runtime.id,
      runtimeLabel: runtime.label,
      versionHex,
      hashHex,
      architecture,
      fileSize: bytes.byteLength,
      suggestedName: suggestNameFromFileName(fileName),
      warnings: [],
      error: body.error,
    };
  }

  const warnings = [];
  if (body.warning) {
    warnings.push(body.warning);
  }
  if (!exactMatch && hash !== runtime.expectedHash) {
    warnings.push(
      `NNUEハッシュ (${hashHex}) が標準値 (${formatHex32(runtime.expectedHash)}) と異なります。`
    );
  }
  if (bytes.byteLength < 1024 * 1024) {
    warnings.push(
      'ファイルサイズが 1 MB 未満のため、学習済みモデルとしては不完全な可能性があります。'
    );
  }

  return {
    supported: true,
    runtimeId: runtime.id,
    runtimeLabel: runtime.label,
    versionHex,
    hashHex,
    architecture,
    fileSize: bytes.byteLength,
    suggestedName: suggestNameFromFileName(fileName),
    warnings,
    error: null,
  };
}
