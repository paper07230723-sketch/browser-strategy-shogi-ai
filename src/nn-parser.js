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

  const warnings = [];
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
