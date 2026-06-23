import { useEffect, useMemo, useState } from 'react';
import { normalizeWorkspaceRoot, useChatStore } from '../stores/chat-store';

interface AccountThresholdPanelProps {
  onClose: () => void;
}

interface AccountRow {
  code: string;
  name: string;
  category: string;
  volatility: string;
  seasonality: string;
  huanbi_threshold: number | null;
  tongbi_threshold: number | null;
  absolute_threshold: number | null;
  z_warning: number;
  z_alert: number;
  z_critical: number;
}

interface DirtyState {
  huanbi_threshold?: number | null;
  tongbi_threshold?: number | null;
  absolute_threshold?: number | null;
  z_warning?: number;
  z_alert?: number;
  z_critical?: number;
}

const CATEGORY_LABELS: Record<string, string> = {
  asset: '资产',
  liability: '负债',
  equity: '权益',
  revenue: '收入',
  cost: '成本',
  expense: '费用',
  other: '其他',
};

const CATEGORY_ORDER = ['asset', 'liability', 'equity', 'revenue', 'cost', 'expense', 'other'];

const VOLATILITY_LABELS: Record<string, string> = {
  stable: '稳定',
  medium: '一般',
  high: '高波动',
  skip: '跳过',
};

const EDITABLE_KEYS = ['huanbi_threshold', 'tongbi_threshold', 'absolute_threshold', 'z_warning', 'z_alert', 'z_critical'] as const;

export function AccountThresholdPanel({ onClose }: AccountThresholdPanelProps) {
  const activeClient = useChatStore((state) =>
    state.clients.find((c) => c.id === state.activeClientId) ?? null
  );
  const workspaceRoot = useChatStore((state) => state.workspaceRoot);
  const workspaceData = useChatStore((state) => state.workspaceData);

  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState<Record<string, DirtyState>>({});
  const [expandedCategory, setExpandedCategory] = useState<Record<string, boolean>>(
    Object.fromEntries(CATEGORY_ORDER.map((c) => [c, true]))
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [saving, setSaving] = useState(false);

  const clientOverridesPath = useMemo(() => {
    if (!activeClient) return '';
    const root = normalizeWorkspaceRoot(workspaceRoot);
    const wd = workspaceData[activeClient.id];
    const clientFolder = wd?.folder?.clientPath ?? `${root}/${activeClient.shortName}`;
    return `${clientFolder}/account_threshold_overrides.json`;
  }, [activeClient, workspaceRoot, workspaceData]);

  // Load data on mount
  useEffect(() => {
    if (!activeClient) return;
    void loadThresholds();
  }, [activeClient?.id]);

  async function loadThresholds() {
    if (!activeClient) return;
    setLoading(true);
    setError('');
    try {
      const result = await window.voucherAI.listThresholds({
        industry: activeClient.industry,
        clientOverridesPath
      });
      setAccounts((result.accounts ?? []) as unknown as AccountRow[]);
      setDirty({});
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  function handleChange(accountName: string, key: keyof DirtyState, value: string) {
    const original = accounts.find((a) => a.name === accountName);
    if (!original) return;

    const parsed = value === '' ? null : parseFloat(value);
    const originalVal = original[key as keyof AccountRow] as number | null;

    setDirty((prev) => {
      const next = { ...prev };
      const current = next[accountName] ?? {};

      // If value matches original, remove from dirty
      if (parsed === originalVal || (isNaN(parsed as number) && originalVal === null)) {
        const { [key]: _, ...rest } = current;
        if (Object.keys(rest).length === 0) {
          delete next[accountName];
        } else {
          next[accountName] = rest;
        }
      } else {
        next[accountName] = { ...current, [key]: isNaN(parsed as number) ? null : parsed };
      }
      return next;
    });
  }

  function getDisplayValue(accountName: string, key: keyof DirtyState): string {
    // Show dirty value if changed
    if (dirty[accountName]?.[key] !== undefined) {
      const v = dirty[accountName][key];
      return v === null ? '' : String(v);
    }
    // Otherwise show original
    const original = accounts.find((a) => a.name === accountName);
    if (!original) return '';
    const val = original[key as keyof AccountRow];
    return val === null || val === undefined ? '' : String(val);
  }

  function isDirty(accountName: string, key: keyof DirtyState): boolean {
    return dirty[accountName]?.[key] !== undefined;
  }

  async function handleExport() {
    if (!activeClient) return;
    try {
      const result = await window.voucherAI.exportThresholdTemplate({
        industry: activeClient.industry,
        clientName: activeClient.shortName
      });
      if (!result.ok) {
        alert(result.message ?? '导出失败');
      }
    } catch (err) {
      alert(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function handleImport() {
    if (!activeClient) return;
    try {
      const result = await window.voucherAI.importThresholdOverrides({
        industry: activeClient.industry,
        clientOverridesPath
      });
      if (result.ok) {
        await loadThresholds();
        alert(result.message ?? `成功导入 ${result.count ?? 0} 个科目的阈值覆盖。`);
      } else {
        alert(result.message ?? '导入失败');
      }
    } catch (err) {
      alert(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function handleSave() {
    if (!activeClient) return;
    setSaving(true);
    try {
      // Build overrides from dirty state
      const overrides: Record<string, Record<string, number | null>> = {};
      for (const [accountName, fields] of Object.entries(dirty)) {
        const cleaned: Record<string, number | null> = {};
        for (const [key, val] of Object.entries(fields)) {
          if (val !== undefined) {
            cleaned[key] = val;
          }
        }
        if (Object.keys(cleaned).length > 0) {
          overrides[accountName] = cleaned;
        }
      }

      const result = await window.voucherAI.saveThresholdOverrides({
        overrides,
        outputPath: clientOverridesPath,
        industry: activeClient.industry
      });

      if (result.ok) {
        setDirty({});
        await loadThresholds();
        alert(`已保存 ${result.count} 个科目的阈值覆盖。`);
      }
    } catch (err) {
      alert(`保存失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  }

  function handleResetAll() {
    setDirty({});
  }

  // Filter and group accounts
  const { grouped, filteredCount } = useMemo(() => {
    let filtered = accounts;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      filtered = accounts.filter(
        (a) => a.name.toLowerCase().includes(q) || a.code.includes(q)
      );
    }
    if (categoryFilter) {
      filtered = filtered.filter((a) => a.category === categoryFilter);
    }
    const grouped: Record<string, AccountRow[]> = {};
    for (const cat of CATEGORY_ORDER) {
      const rows = filtered.filter((a) => a.category === cat);
      if (rows.length > 0) {
        grouped[cat] = rows;
      }
    }
    return { grouped, filteredCount: filtered.length };
  }, [accounts, searchQuery, categoryFilter]);

  const dirtyCount = Object.keys(dirty).length;
  const overrideCount = accounts.filter((a) => {
    // Check if any field differs from what would be the default (as shown in the table)
    // For simplicity, we count dirty + previously saved overrides
    return dirty[a.name] !== undefined;
  }).length;

  if (!activeClient) return null;

  return (
    <div className="client-edit-backdrop" onMouseDown={onClose}>
      <div
        className="threshold-config-panel"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header>
          <div>
            <span>科目阈值配置</span>
            <h2>{activeClient.shortName}</h2>
          </div>
          <div className="header-actions">
            <button type="button" className="secondary-button" onClick={handleExport}>
              <span>导出</span>
            </button>
            <button type="button" className="secondary-button" onClick={handleImport}>
              <span>导入</span>
            </button>
            <button type="button" className="icon-button" title="关闭" onClick={onClose}>
              ×
            </button>
          </div>
        </header>

        <div className="threshold-panel-toolbar">
          <span className="threshold-meta">
            行业：{activeClient.industry}
            {overrideCount > 0 ? ` · 已覆盖：${overrideCount}/${accounts.length} 科目` : ` · ${accounts.length} 科目`}
          </span>
          <span className="threshold-hint">灰色=只读 · 白色=可编辑 · 高亮=已修改</span>
        </div>

        <div className="threshold-panel-filters">
          <input
            type="text"
            className="threshold-search"
            placeholder="搜索科目名称或编码…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          <select
            className="threshold-category-filter"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
          >
            <option value="">全部类别</option>
            {CATEGORY_ORDER.map((cat) => (
              <option value={cat} key={cat}>{CATEGORY_LABELS[cat]}</option>
            ))}
          </select>
        </div>

        <div className="threshold-config-scroll">
          {loading ? (
            <div className="rule-config-status">正在加载科目阈值…</div>
          ) : error ? (
            <div className="rule-config-status error">
              <span>{error}</span>
              <button type="button" className="secondary-button" onClick={() => void loadThresholds()}>重试</button>
            </div>
          ) : filteredCount === 0 ? (
            <div className="rule-config-status">无匹配科目。</div>
          ) : (
            CATEGORY_ORDER.map((cat) => {
              const rows = grouped[cat];
              if (!rows || rows.length === 0) return null;
              const open = expandedCategory[cat];

              return (
                <section className="threshold-category-group" key={cat}>
                  <button
                    type="button"
                    className="threshold-category-header"
                    onClick={() => setExpandedCategory((prev) => ({ ...prev, [cat]: !prev[cat] }))}
                  >
                    <span className="threshold-category-badge">{CATEGORY_LABELS[cat]}</span>
                    <em className="threshold-category-count">{rows.length} 科目</em>
                    <span className="layer-toggle">{open ? '⌃' : '⌄'}</span>
                  </button>

                  {open ? (
                    <div className="threshold-table-wrapper">
                      <table className="threshold-table">
                        <thead>
                          <tr>
                            <th className="col-code">编码</th>
                            <th className="col-name">科目名称</th>
                            <th className="col-vol">波动性</th>
                            <th className="col-val">环比%</th>
                            <th className="col-val">同比%</th>
                            <th className="col-val">绝对额(元)</th>
                            <th className="col-val">z提示</th>
                            <th className="col-val">z预警</th>
                            <th className="col-val">z告警</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((row) => (
                            <tr key={row.code}>
                              <td className="col-code readonly">{row.code}</td>
                              <td className="col-name readonly">{row.name}</td>
                              <td className="col-vol readonly">
                                {VOLATILITY_LABELS[row.volatility] ?? row.volatility}
                              </td>
                              {(['huanbi_threshold', 'tongbi_threshold', 'absolute_threshold', 'z_warning', 'z_alert', 'z_critical'] as const).map((key) => (
                                <td className={`col-val editable${isDirty(row.name, key) ? ' dirty' : ''}`} key={key}>
                                  <input
                                    type="number"
                                    step="any"
                                    className={`threshold-cell-input${isDirty(row.name, key) ? ' dirty' : ''}`}
                                    value={getDisplayValue(row.name, key)}
                                    placeholder={row[key] !== null && row[key] !== undefined ? String(row[key]) : ''}
                                    onChange={(e) => handleChange(row.name, key, e.target.value)}
                                  />
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                </section>
              );
            })
          )}
        </div>

        <footer>
          <span className="override-summary">
            {dirtyCount > 0
              ? `已修改 ${dirtyCount} 个科目`
              : '未修改任何阈值'}
          </span>
          <span className="footer-actions">
            <button type="button" className="secondary-button" onClick={handleResetAll} disabled={dirtyCount === 0}>
              全部恢复
            </button>
            <button type="button" className="primary-button" onClick={handleSave} disabled={dirtyCount === 0 || saving}>
              {saving ? '保存中…' : '保存配置'}
            </button>
          </span>
        </footer>
      </div>
    </div>
  );
}
