import './eval-manager.css';
import {
  BUILTIN_MICRO_ID,
  deleteCustomEvaluation,
  listCustomEvaluations,
  saveCustomEvaluation,
  updateCustomEvaluation,
} from './eval-store.js';
import {
  DEFAULT_FV_SCALE,
  MAX_FV_SCALE,
  MIN_FV_SCALE,
  formatBytes,
  normalizeFvScale,
  parseNnBinHeader,
} from './nn-parser.js';

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function createEvalManagerModal({
  onChanged = () => {},
  onSelectEngine = null,
} = {}) {
  let isOpen = false;
  let pendingUpload = null;
  let pendingDeleteId = null;
  let saving = false;
  let statusBanner = null;
  let items = [];

  const backdrop = createEl('div', 'eval-modal-backdrop');
  backdrop.hidden = true;
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', 'eval-modal-title');

  const modal = createEl('div', 'eval-modal');
  backdrop.appendChild(modal);

  const header = createEl('div', 'eval-modal-header');
  const titleWrap = createEl('div');
  const title = createEl('h2', 'eval-modal-title', '評価関数管理（nn.bin 取り込み）');
  title.id = 'eval-modal-title';
  const subtitle = createEl(
    'p',
    'eval-modal-subtitle',
    'やねうら王用 nn.bin（.bin / .txt 等のバイナリ）をブラウザの IndexedDB に保存します。progress.bin 等の補助ファイルは自動で補完されます。'
  );
  titleWrap.append(title, subtitle);

  const closeBtn = createEl('button', 'eval-modal-close', '×');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', '閉じる');
  closeBtn.addEventListener('click', close);
  header.append(titleWrap, closeBtn);

  const body = createEl('div', 'eval-modal-body');
  modal.append(header, body);

  // Upload section
  const uploadSection = createEl('section');
  uploadSection.appendChild(
    createEl('h3', 'eval-section-title', '新しい評価関数を登録')
  );

  const dropzone = createEl('label', 'eval-dropzone');
  const fileInput = createEl('input', 'eval-dropzone-input');
  fileInput.type = 'file';
  fileInput.setAttribute('aria-label', 'nn.bin ファイルを選択');
  const dropPrimary = createEl(
    'span',
    'eval-dropzone-primary',
    'nn.bin ファイルを選択、またはここにドロップ'
  );
  const dropHint = createEl(
    'span',
    'eval-dropzone-hint',
    '対応形式：SFNN-2048 / SFNN-4096（拡張子が .txt 等のバイナリもヘッダで自動判定します）'
  );
  dropzone.append(fileInput, dropPrimary, dropHint);

  const previewContainer = createEl('div');
  const statusContainer = createEl('div');

  uploadSection.append(dropzone, previewContainer, statusContainer);

  // Registered list section
  const listSection = createEl('section');
  const listHeader = createEl('h3', 'eval-section-title');
  const listTitle = createEl('span', '', '登録済みの評価関数');
  const listMeta = createEl('span', 'eval-section-meta tabular-nums', '');
  listHeader.append(listTitle, listMeta);
  const listContainer = createEl('div', 'eval-list');
  listSection.append(listHeader, listContainer);

  body.append(uploadSection, listSection);
  document.body.appendChild(backdrop);

  function setStatusBanner(text, type = '') {
    statusBanner = text ? { text, type } : null;
    renderStatusBanner();
  }

  function renderStatusBanner() {
    if (!statusBanner) {
      statusContainer.replaceChildren();
      return;
    }
    const banner = createEl(
      'div',
      `eval-status-banner${statusBanner.type ? ` is-${statusBanner.type}` : ''}`,
      statusBanner.text
    );
    banner.style.marginTop = '10px';
    statusContainer.replaceChildren(banner);
  }

  function renderPreview() {
    previewContainer.replaceChildren();
    if (!pendingUpload) return;

    const { fileName, parsed, nameValue, fvScaleValue } = pendingUpload;
    const box = createEl(
      'div',
      `eval-preview-box ${parsed.supported ? 'is-valid' : 'is-error'}`
    );

    const pHeader = createEl('div', 'eval-preview-header');
    pHeader.appendChild(
      createEl(
        'span',
        'eval-preview-filename',
        `${fileName} (${formatBytes(parsed.fileSize)})`
      )
    );
    pHeader.appendChild(
      createEl(
        'span',
        `eval-badge ${parsed.supported ? '' : 'eval-badge--error'}`,
        parsed.supported ? `対応ランタイム: ${parsed.runtimeLabel}` : '非対応形式'
      )
    );
    box.appendChild(pHeader);

    const specs = createEl('dl', 'eval-preview-specs');
    const specRows = [
      ['Version / Hash', `${parsed.versionHex} / ${parsed.hashHex}`],
      ['Architecture', parsed.architecture || '（読み取れませんでした）'],
    ];
    if (parsed.supported) {
      specRows.push([
        '補助ファイル',
        'progress.bin / eval_options.txt / tag.json を自動補完',
      ]);
    }
    for (const [dtText, ddText] of specRows) {
      specs.append(createEl('dt', '', dtText), createEl('dd', '', ddText));
    }
    box.appendChild(specs);

    if (parsed.warnings?.length) {
      for (const warn of parsed.warnings) {
        box.appendChild(createEl('p', 'eval-preview-warning', warn));
      }
    }

    if (!parsed.supported) {
      box.appendChild(
        createEl(
          'p',
          'eval-preview-message',
          parsed.error || 'このファイルは登録できません。'
        )
      );
      const cancelRow = createEl('div', 'eval-form-actions');
      const clearBtn = createEl('button', 'eval-btn eval-btn--small', 'クリア');
      clearBtn.type = 'button';
      clearBtn.addEventListener('click', () => {
        pendingUpload = null;
        fileInput.value = '';
        renderPreview();
      });
      cancelRow.appendChild(clearBtn);
      box.appendChild(cancelRow);
      previewContainer.appendChild(box);
      return;
    }

    const formGrid = createEl('div', 'eval-form-grid');

    const nameField = createEl('label', 'eval-field');
    nameField.appendChild(createEl('span', '', '表示名'));
    const nameInput = createEl('input', 'eval-input');
    nameInput.type = 'text';
    nameInput.maxLength = 60;
    nameInput.value = nameValue;
    nameInput.placeholder = '例: MySFNN_v1';
    nameInput.addEventListener('input', () => {
      pendingUpload.nameValue = nameInput.value;
    });
    nameField.appendChild(nameInput);

    const fvField = createEl('label', 'eval-field');
    fvField.appendChild(createEl('span', '', `FV_SCALE (${MIN_FV_SCALE}–${MAX_FV_SCALE})`));
    const fvInput = createEl('input', 'eval-input tabular-nums');
    fvInput.type = 'number';
    fvInput.min = String(MIN_FV_SCALE);
    fvInput.max = String(MAX_FV_SCALE);
    fvInput.step = '1';
    fvInput.value = String(fvScaleValue);
    fvInput.addEventListener('input', () => {
      pendingUpload.fvScaleValue = fvInput.value;
    });
    fvField.appendChild(fvInput);

    formGrid.append(nameField, fvField);
    box.appendChild(formGrid);

    const actions = createEl('div', 'eval-form-actions');
    const cancelBtn = createEl('button', 'eval-btn', 'キャンセル');
    cancelBtn.type = 'button';
    cancelBtn.disabled = saving;
    cancelBtn.addEventListener('click', () => {
      pendingUpload = null;
      fileInput.value = '';
      renderPreview();
    });

    const saveBtn = createEl(
      'button',
      'eval-btn eval-btn--primary',
      saving ? '保存中...' : 'IndexedDB に登録'
    );
    saveBtn.type = 'button';
    saveBtn.disabled = saving;
    saveBtn.addEventListener('click', async () => {
      if (!pendingUpload || saving) return;
      saving = true;
      renderPreview();
      setStatusBanner('');

      try {
        const saved = await saveCustomEvaluation({
          name: pendingUpload.nameValue.trim() || pendingUpload.parsed.suggestedName,
          fileName: pendingUpload.fileName,
          fileSize: pendingUpload.parsed.fileSize,
          runtimeId: pendingUpload.parsed.runtimeId,
          architecture: pendingUpload.parsed.architecture,
          versionHex: pendingUpload.parsed.versionHex,
          hashHex: pendingUpload.parsed.hashHex,
          fvScale: normalizeFvScale(pendingUpload.fvScaleValue, DEFAULT_FV_SCALE),
          nnBytes: pendingUpload.buffer,
        });

        pendingUpload = null;
        fileInput.value = '';
        await refreshList();
        setStatusBanner(
          `「${saved.name}」（${saved.runtimeLabel} / FV_SCALE=${saved.fvScale}）を登録しました。`,
          'success'
        );
        onChanged({ action: 'save', item: saved });
      } catch (error) {
        setStatusBanner(
          `登録に失敗しました：${error?.message || String(error)}`,
          'error'
        );
      } finally {
        saving = false;
        renderPreview();
      }
    });

    actions.append(cancelBtn, saveBtn);
    box.appendChild(actions);
    previewContainer.appendChild(box);
  }

  function renderList() {
    const totalBytes = items.reduce((sum, item) => sum + (item.fileSize || 0), 0);
    listMeta.textContent =
      items.length > 0
        ? `追加登録 ${items.length}件（合計 ${formatBytes(totalBytes)}）`
        : '追加登録なし';

    const fragment = document.createDocumentFragment();

    // Standard built-in item
    const builtinCard = createEl('div', 'eval-item eval-item--builtin');
    const builtinTop = createEl('div', 'eval-item-top');
    const builtinLeft = createEl('div');
    const builtinTitleRow = createEl('div', 'eval-item-title-row');
    builtinTitleRow.append(
      createEl('span', 'eval-item-name', 'つようら王11micro'),
      createEl('span', 'eval-badge eval-badge--neutral', '標準内蔵'),
      createEl('span', 'eval-badge', 'SFNN-2048')
    );
    builtinLeft.append(
      builtinTitleRow,
      createEl(
        'div',
        'eval-item-meta',
        '対戦相手・標準評価関数（FV_SCALE: 24 / 削除不可）'
      )
    );
    builtinTop.appendChild(builtinLeft);
    if (onSelectEngine) {
      const useBtn = createEl('button', 'eval-btn eval-btn--small', '選択');
      useBtn.type = 'button';
      useBtn.addEventListener('click', () => {
        onSelectEngine(BUILTIN_MICRO_ID);
        close();
      });
      builtinTop.appendChild(useBtn);
    }
    builtinCard.appendChild(builtinTop);
    fragment.appendChild(builtinCard);

    for (const item of items) {
      const card = createEl('div', 'eval-item');

      const top = createEl('div', 'eval-item-top');
      const info = createEl('div');
      const titleRow = createEl('div', 'eval-item-title-row');
      titleRow.append(
        createEl('span', 'eval-item-name', item.name),
        createEl('span', 'eval-badge', item.runtimeLabel)
      );
      info.append(
        titleRow,
        createEl(
          'div',
          'eval-item-meta',
          `元ファイル: ${item.fileName} (${formatBytes(item.fileSize)}) · ${item.architecture}`
        )
      );
      top.appendChild(info);
      card.appendChild(top);

      const controls = createEl('div', 'eval-item-controls');
      const editRow = createEl('div', 'eval-item-edit');

      const nameEdit = createEl('input', 'eval-input eval-input--name');
      nameEdit.type = 'text';
      nameEdit.maxLength = 60;
      nameEdit.value = item.name;
      nameEdit.setAttribute('aria-label', `${item.name} の表示名`);

      const fvLabel = createEl('span', 'eval-section-meta', 'FV_SCALE:');
      const fvEdit = createEl(
        'input',
        'eval-input eval-input--compact tabular-nums'
      );
      fvEdit.type = 'number';
      fvEdit.min = String(MIN_FV_SCALE);
      fvEdit.max = String(MAX_FV_SCALE);
      fvEdit.step = '1';
      fvEdit.value = String(item.fvScale);
      fvEdit.setAttribute('aria-label', `${item.name} の FV_SCALE`);

      const updateBtn = createEl('button', 'eval-btn eval-btn--small', '更新');
      updateBtn.type = 'button';
      updateBtn.addEventListener('click', async () => {
        updateBtn.disabled = true;
        try {
          const updated = await updateCustomEvaluation(item.id, {
            name: nameEdit.value,
            fvScale: normalizeFvScale(fvEdit.value, item.fvScale),
          });
          await refreshList();
          setStatusBanner(
            `「${updated.name}」（FV_SCALE=${updated.fvScale}）を更新しました。`,
            'success'
          );
          onChanged({ action: 'update', item: updated });
        } catch (error) {
          setStatusBanner(
            `更新に失敗しました：${error?.message || String(error)}`,
            'error'
          );
        } finally {
          updateBtn.disabled = false;
        }
      });

      editRow.append(nameEdit, fvLabel, fvEdit, updateBtn);

      const actionRow = createEl('div', 'eval-item-actions');
      if (onSelectEngine) {
        const useBtn = createEl(
          'button',
          'eval-btn eval-btn--primary eval-btn--small',
          '選択'
        );
        useBtn.type = 'button';
        useBtn.addEventListener('click', () => {
          onSelectEngine(item.engineId);
          close();
        });
        actionRow.appendChild(useBtn);
      }

      if (pendingDeleteId === item.id) {
        const confirmDelBtn = createEl(
          'button',
          'eval-btn eval-btn--danger eval-btn--small',
          '削除を確定'
        );
        confirmDelBtn.type = 'button';
        confirmDelBtn.addEventListener('click', async () => {
          await deleteCustomEvaluation(item.id);
          pendingDeleteId = null;
          await refreshList();
          setStatusBanner(`「${item.name}」を削除しました。`, 'success');
          onChanged({ action: 'delete', engineId: item.engineId });
        });

        const cancelDelBtn = createEl(
          'button',
          'eval-btn eval-btn--small',
          '戻す'
        );
        cancelDelBtn.type = 'button';
        cancelDelBtn.addEventListener('click', () => {
          pendingDeleteId = null;
          renderList();
        });

        actionRow.append(confirmDelBtn, cancelDelBtn);
      } else {
        const delBtn = createEl(
          'button',
          'eval-btn eval-btn--danger eval-btn--small',
          '削除'
        );
        delBtn.type = 'button';
        delBtn.addEventListener('click', () => {
          pendingDeleteId = item.id;
          renderList();
        });
        actionRow.appendChild(delBtn);
      }

      controls.append(editRow, actionRow);
      card.appendChild(controls);
      fragment.appendChild(card);
    }

    listContainer.replaceChildren(fragment);
  }

  async function refreshList() {
    try {
      items = await listCustomEvaluations();
    } catch (error) {
      items = [];
      setStatusBanner(
        `一覧の読み込みに失敗しました：${error?.message || String(error)}`,
        'error'
      );
    }
    renderList();
  }

  async function handleFileSelection(file) {
    if (!file) return;
    setStatusBanner('');

    try {
      const buffer = await file.arrayBuffer();
      const parsed = parseNnBinHeader(buffer, file.name);
      pendingUpload = {
        fileName: file.name,
        buffer,
        parsed,
        nameValue: parsed.suggestedName,
        fvScaleValue: String(DEFAULT_FV_SCALE),
      };
      renderPreview();
    } catch (error) {
      setStatusBanner(
        `ファイルを読み込めませんでした：${error?.message || String(error)}`,
        'error'
      );
    }
  }

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) {
      void handleFileSelection(file);
    }
  });

  dropzone.addEventListener('dragover', (event) => {
    event.preventDefault();
    dropzone.classList.add('is-dragover');
  });

  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('is-dragover');
  });

  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    dropzone.classList.remove('is-dragover');
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      void handleFileSelection(file);
    }
  });

  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) {
      close();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (isOpen && event.key === 'Escape') {
      close();
    }
  });

  function open() {
    isOpen = true;
    pendingDeleteId = null;
    setStatusBanner('');
    backdrop.hidden = false;
    void refreshList();
  }

  function close() {
    isOpen = false;
    backdrop.hidden = true;
  }

  return {
    open,
    close,
    refreshList,
  };
}
