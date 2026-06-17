import { useEffect, useMemo, useState } from 'react';
import { useChatStore } from '../stores/chat-store';
import type { FieldMappingInfo, FileInfo } from '../types/api';

interface FieldMappingPanelProps {
  onClose: () => void;
}

const STANDARD_FIELD_LABELS: Record<string, string> = {
  voucher_no: '凭证号',
  voucher_date: '凭证日期',
  summary: '摘要',
  account_code: '科目编码',
  account_name: '科目名称',
  debit_amount: '借方金额',
  credit_amount: '贷方金额',
  auxiliary: '辅助核算',
  preparer: '制单人',
};

const REQUIRED_FIELDS = ['voucher_no', 'voucher_date', 'account_name', 'debit_amount', 'credit_amount'];

export function FieldMappingPanel({ onClose }: FieldMappingPanelProps) {
  const activeClientId = useChatStore((state) => state.activeClientId);
  const activeClient = useChatStore((state) =>
    state.clients.find((client) => client.id === state.activeClientId) ?? null
  );
  const saveClientFieldMapping = useChatStore((state) => state.saveClientFieldMapping);
  const files = useChatStore((state) => state.files);

  const [loading, setLoading] = useState(false);
  const [fieldMapping, setFieldMapping] = useState<FieldMappingInfo | null>(
    activeClient?.fieldMapping ?? null
  );
  const [previewError, setPreviewError] = useState('');
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const voucherFile = useMemo(
    () => files.find((f) => f.type === 'voucher') ?? null,
    [files]
  );

  const effectiveMapping = useMemo(() => {
    if (!fieldMapping) return {};
    return { ...fieldMapping.mapped_columns, ...overrides };
  }, [fieldMapping, overrides]);

  const missingRequired = useMemo(() => {
    if (!fieldMapping) return REQUIRED_FIELDS;
    return REQUIRED_FIELDS.filter((field) => !(field in effectiveMapping));
  }, [fieldMapping, effectiveMapping]);

  const canSave = missingRequired.length === 0;

  // 打开面板时自动触发导入预览
  useEffect(() => {
    if (voucherFile) {
      void loadPreview();
    } else {
      setPreviewError('请先在对话中上传凭证文件。');
    }
  }, [voucherFile]);

  async function loadPreview() {
    if (!voucherFile) return;
    setLoading(true);
    setPreviewError('');
    try {
      const result = await window.voucherAI.previewImport({ files: [voucherFile] });
      if (result.field_mapping) {
        setFieldMapping(result.field_mapping);
        setOverrides({});
      } else if (result.mapped_columns) {
        // 兼容旧版引擎（无 field_mapping）
        const legacy: FieldMappingInfo = {
          recognized_columns: Object.values(result.mapped_columns),
          mapped_columns: result.mapped_columns,
          unmapped_columns: [],
          missing_required: result.import_errors
            .filter((e) => e.field)
            .map((e) => e.field!),
          available_standard_fields: {},
        };
        setFieldMapping(legacy);
        setOverrides({});
      } else {
        setPreviewError('无法解析文件列名。请检查文件格式。');
      }
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  function applyOverride(standardField: string, excelColumn: string) {
    setOverrides((prev) => {
      const next = { ...prev };
      // 清除其他字段对该列名的占用
      for (const key of Object.keys(next)) {
        if (next[key] === excelColumn && key !== standardField) {
          delete next[key];
        }
      }
      if (!excelColumn) {
        delete next[standardField];
      } else {
        next[standardField] = excelColumn;
      }
      return next;
    });
  }

  function resetToDefault() {
    setOverrides({});
  }

  async function saveMapping() {
    if (!activeClientId || !fieldMapping) return;
    setSaving(true);
    try {
      const saved: FieldMappingInfo = {
        ...fieldMapping,
        mapped_columns: effectiveMapping,
        missing_required: missingRequired,
      };
      saveClientFieldMapping(activeClientId, saved);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  if (!activeClient) {
    return null;
  }

  const allStandardFields = fieldMapping?.available_standard_fields
    ? Object.keys(fieldMapping.available_standard_fields)
    : Object.keys(STANDARD_FIELD_LABELS);

  // 构建展示用的映射行
  const mappingRows = fieldMapping
    ? allStandardFields.map((field) => {
        const info = fieldMapping.available_standard_fields[field];
        const originalColumn = info?.matched_column ?? '';
        const currentColumn = effectiveMapping[field] ?? '';
        const isMatched = !!currentColumn;
        const isOverridden = currentColumn && currentColumn !== originalColumn;
        return {
          field,
          label: STANDARD_FIELD_LABELS[field] ?? info?.label ?? field,
          required: REQUIRED_FIELDS.includes(field),
          originalColumn,
          currentColumn,
          isMatched,
          isOverridden,
          aliases: info?.aliases ?? [],
        };
      })
    : [];

  // 可选的列名（Excel 中未匹配的列 + 已匹配的列，供下拉选择）
  const selectableColumns = fieldMapping
    ? [
        ...fieldMapping.unmapped_columns,
        ...fieldMapping.recognized_columns,
      ].filter((col, i, arr) => arr.indexOf(col) === i)
    : [];

  return (
    <div className="client-edit-backdrop" onMouseDown={onClose}>
      <div
        className="field-mapping-panel"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <div>
            <span>凭证 / 报表</span>
            <h2>字段映射</h2>
          </div>
          <button type="button" className="icon-button" title="关闭" onClick={onClose}>
            ×
          </button>
        </header>

        <div className="field-mapping-meta">
          <div className="field-mapping-client">
            <span className="client-avatar">{activeClient.shortName.slice(0, 2)}</span>
            <div>
              <strong>{activeClient.name}</strong>
              <span>
                {activeClient.taxpayerType === 'general_vat' ? '一般纳税人' : activeClient.taxpayerType === 'small_scale_vat' ? '小规模纳税人' : '非增值税纳税主体'}
                {' · '}
                {activeClient.accountingStandard === 'enterprise_standard' ? '企业会计准则' : activeClient.accountingStandard === 'small_business_standard' ? '小企业会计准则' : '事业单位会计制度'}
              </span>
            </div>
          </div>
          {voucherFile ? (
            <div className="field-mapping-file" title={voucherFile.path}>
              <FileIcon />
              <span>{voucherFile.name}</span>
            </div>
          ) : null}
        </div>

        {loading ? (
          <div className="field-mapping-loading">正在读取文件列名…</div>
        ) : previewError ? (
          <div className="field-mapping-error">
            <span>{previewError}</span>
            <button type="button" className="secondary-button" onClick={() => void loadPreview()}>
              重试
            </button>
          </div>
        ) : fieldMapping ? (
          <>
            {missingRequired.length > 0 ? (
              <div className="field-mapping-warning">
                <strong>⚠ 缺失必填字段</strong>
                <span>
                  {missingRequired.map((f) => STANDARD_FIELD_LABELS[f] ?? f).join('、')}
                  {' — 请在下方将 Excel 列名映射到这些字段。'}
                </span>
              </div>
            ) : (
              <div className="field-mapping-ok">
                <span>✓ 所有必填字段已匹配，可以进行检查。</span>
              </div>
            )}

            <div className="field-mapping-table">
              <div className="field-mapping-header">
                <span>Excel 列名</span>
                <span className="mapping-arrow" />
                <span>标准字段</span>
              </div>
              {mappingRows.map((row) => (
                <div
                  className={`mapping-row ${row.isMatched ? 'matched' : ''} ${row.isOverridden ? 'overridden' : ''} ${row.required && !row.isMatched ? 'required-missing' : ''}`}
                  key={row.field}
                >
                  <div className="mapping-column-source">
                    {row.isMatched ? (
                      <select
                        value={row.currentColumn}
                        onChange={(e) => applyOverride(row.field, e.target.value)}
                      >
                        <option value={row.currentColumn}>{row.currentColumn}</option>
                        {selectableColumns
                          .filter((col) => col !== row.currentColumn)
                          .map((col) => (
                            <option value={col} key={col}>
                              {col}
                            </option>
                          ))}
                        <option value="">— 取消映射 —</option>
                      </select>
                    ) : (
                      <select
                        value={row.currentColumn}
                        onChange={(e) => applyOverride(row.field, e.target.value)}
                        className="unmapped-select"
                      >
                        <option value="">— 选择 Excel 列 —</option>
                        {selectableColumns.map((col) => (
                          <option value={col} key={col}>
                            {col}
                          </option>
                        ))}
                      </select>
                    )}
                    {row.isOverridden ? (
                      <span className="override-badge" title={`原映射：${row.originalColumn}`}>
                        已修改
                      </span>
                    ) : null}
                  </div>
                  <span className="mapping-arrow">→</span>
                  <div className="mapping-column-target">
                    <span className="target-label">{row.label}</span>
                    {row.required ? <span className="required-tag">必填</span> : null}
                    {row.aliases.length > 0 ? (
                      <span className="alias-hint" title={`别名：${row.aliases.join('、')}`}>
                        {row.aliases.slice(0, 2).join(' / ')}
                      </span>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>

            <footer>
              <button type="button" className="secondary-button" onClick={resetToDefault}>
                恢复默认
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={!canSave || saving}
                onClick={() => void saveMapping()}
              >
                {saving ? '保存中' : '保存映射'}
              </button>
            </footer>
          </>
        ) : null}
      </div>
    </div>
  );
}

function FileIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" width="16" height="16">
      <path
        d="M6 3h9l6 6v12H6z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path d="M15 3v7h6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  );
}
