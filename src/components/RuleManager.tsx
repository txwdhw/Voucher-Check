import { useEffect, useState } from 'react';
import type { RuleMeta, RuleUpdateParams } from '../types/api';

type Severity = 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';
type Status = 'enabled' | 'disabled' | 'trial';
const SEVERITIES: Severity[] = ['HIGH', 'MEDIUM', 'LOW', 'INFO'];
const STATUSES: Status[] = ['enabled', 'disabled', 'trial'];

export function RuleManager() {
  const [rules, setRules] = useState<RuleMeta[]>([]);
  const [version, setVersion] = useState<string>('');
  const [lastLoadedAt, setLastLoadedAt] = useState<string>('');
  const [filterLayer, setFilterLayer] = useState<'ALL' | 'L1' | 'L2' | 'L3'>('ALL');
  const [searchText, setSearchText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pendingUpdates, setPendingUpdates] = useState<Record<string, { severity: Severity; status: Status; threshold: string }>>({});
  const [operator, setOperator] = useState('admin');
  const [reloading, setReloading] = useState(false);

  const refresh = async () => {
    try {
      const result = await window.voucherAI.ruleList();
      setRules((result.rules as RuleMeta[]) ?? []);
      setVersion(String(result.version ?? ''));
      setLastLoadedAt(String(result.last_loaded_at ?? ''));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const handleReload = async () => {
    setReloading(true);
    try {
      const result = await window.voucherAI.ruleReload({ operator, reason: 'manual reload from UI' });
      setVersion(String(result.version));
      setLastLoadedAt(String(result.last_loaded_at));
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setReloading(false);
    }
  };

  const updatePending = (ruleId: string, field: 'severity' | 'status' | 'threshold', value: string) => {
    setPendingUpdates((prev) => {
      const current = prev[ruleId] ?? {
        severity: rules.find((r) => r.rule_id === ruleId)?.current_severity as Severity,
        status: rules.find((r) => r.rule_id === ruleId)?.status as Status,
        threshold: String(rules.find((r) => r.rule_id === ruleId)?.threshold ?? '')
      };
      return { ...prev, [ruleId]: { ...current, [field]: value } };
    });
  };

  const handleApply = async (ruleId: string) => {
    const pending = pendingUpdates[ruleId];
    if (!pending) return;
    const original = rules.find((r) => r.rule_id === ruleId);
    if (!original) return;

    const params: RuleUpdateParams = {
      ruleId,
      operator,
      reason: 'UI 调整',
      ...(pending.severity !== original.current_severity && { severity: pending.severity }),
      ...(pending.status !== original.status && { status: pending.status }),
      ...(pending.threshold && pending.threshold !== String(original.threshold ?? '') && {
        threshold: Number(pending.threshold)
      })
    };
    if (Object.keys(params).length === 3) {
      alert('没有改动，无需保存');
      return;
    }
    try {
      await window.voucherAI.ruleUpdate(params);
      setPendingUpdates((prev) => {
        const next = { ...prev };
        delete next[ruleId];
        return next;
      });
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const filteredRules = rules
    .filter((r) => filterLayer === 'ALL' || r.layer === filterLayer)
    .filter((r) => !searchText || r.rule_id.includes(searchText) || r.name.includes(searchText));

  return (
    <div className="rule-manager">
      <header className="rule-header">
        <h2>规则管理</h2>
        <div className="rule-meta">
          <span className="rule-version">版本 {version.slice(0, 8)}</span>
          <span className="rule-loaded-at">加载于 {lastLoadedAt.slice(0, 19)}</span>
        </div>
        <div className="rule-header-actions">
          <label>
            操作人 <input value={operator} onChange={(e) => setOperator(e.target.value)} className="operator-input" />
          </label>
          <button className="primary-button" onClick={handleReload} disabled={reloading}>
            {reloading ? '热更新中…' : '重载配置（清缓存 + 重新读 YAML）'}
          </button>
        </div>
      </header>

      {error && <div className="error-banner">{error}</div>}

      <div className="rule-filter-bar">
        <input
          type="text"
          placeholder="搜索规则 ID 或名称…"
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          className="rule-search"
        />
        <div className="layer-tabs">
          {(['ALL', 'L1', 'L2', 'L3'] as const).map((layer) => (
            <button
              key={layer}
              className={`tab-button ${filterLayer === layer ? 'active' : ''}`}
              onClick={() => setFilterLayer(layer)}
            >
              {layer}
            </button>
          ))}
        </div>
      </div>

      <table className="rule-table">
        <thead>
          <tr>
            <th>规则 ID</th>
            <th>层级</th>
            <th>名称</th>
            <th>实现</th>
            <th>严重等级</th>
            <th>状态</th>
            <th>阈值</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {filteredRules.map((rule) => {
            const pending = pendingUpdates[rule.rule_id];
            const currentSeverity = pending?.severity ?? rule.current_severity;
            const currentStatus = pending?.status ?? rule.status;
            const currentThreshold = pending?.threshold ?? String(rule.threshold ?? '');
            const hasPending = Boolean(pending);
            return (
              <tr key={rule.rule_id}>
                <td><code>{rule.rule_id}</code></td>
                <td><span className={`layer-pill layer-${rule.layer}`}>{rule.layer}</span></td>
                <td title={rule.description}>{rule.name}</td>
                <td>
                  <span className={`status-pill ${rule.implemented === false ? 'status-failed' : 'status-active'}`}>
                    {rule.implemented === false ? '未接入' : '可执行'}
                  </span>
                </td>
                <td>
                  <select
                    value={currentSeverity}
                    onChange={(e) => updatePending(rule.rule_id, 'severity', e.target.value)}
                  >
                    {SEVERITIES.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <select
                    value={currentStatus}
                    onChange={(e) => updatePending(rule.rule_id, 'status', e.target.value)}
                  >
                    {STATUSES.map((s) => (
                      <option key={s} value={s}>{statusLabel(s)}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <input
                    className="threshold-input"
                    type="number"
                    placeholder="—"
                    value={currentThreshold}
                    onChange={(e) => updatePending(rule.rule_id, 'threshold', e.target.value)}
                  />
                </td>
                <td>
                  <button
                    className="link-button"
                    disabled={!hasPending}
                    onClick={() => handleApply(rule.rule_id)}
                  >
                    保存
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function statusLabel(s: string) {
  return { enabled: '启用', disabled: '停用', trial: '试运行' }[s] ?? s;
}
