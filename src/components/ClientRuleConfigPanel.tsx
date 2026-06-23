import { useEffect, useMemo, useState } from 'react';
import { useChatStore } from '../stores/chat-store';
import type { ClientRuleOverride, RuleMeta } from '../types/api';

interface ClientRuleConfigPanelProps {
  onClose: () => void;
}

const LAYER_LABELS: Record<string, string> = {
  L1: '数据质量',
  L2: '行业与税务',
  L3: '跨表推理',
};

const LAYER_COLORS: Record<string, string> = {
  L1: '#3b82f6',
  L2: '#8b5cf6',
  L3: '#ec4899',
};

const SEVERITY_LABELS: Record<string, string> = {
  HIGH: '高',
  MEDIUM: '中',
  LOW: '低',
  INFO: '提示',
};

const SEVERITY_ORDER = ['HIGH', 'MEDIUM', 'LOW', 'INFO'];

export function ClientRuleConfigPanel({ onClose }: ClientRuleConfigPanelProps) {
  const activeClientId = useChatStore((state) => state.activeClientId);
  const activeClient = useChatStore((state) =>
    state.clients.find((client) => client.id === state.activeClientId) ?? null
  );
  const saveClientRuleOverrides = useChatStore((state) => state.saveClientRuleOverrides);

  const [rules, setRules] = useState<RuleMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [overrides, setOverrides] = useState<Record<string, ClientRuleOverride>>({});
  const [expandedLayer, setExpandedLayer] = useState<Record<string, boolean>>({ L1: true, L2: true, L3: true });

  // 加载全局规则列表
  useEffect(() => {
    void loadRules();
  }, []);

  // 初始化覆盖值为客户端已有配置
  useEffect(() => {
    if (activeClient?.ruleOverrides) {
      const map: Record<string, ClientRuleOverride> = {};
      for (const o of activeClient.ruleOverrides) {
        map[o.rule_id] = o;
      }
      setOverrides(map);
    }
  }, [activeClient?.ruleOverrides]);

  async function loadRules() {
    setLoading(true);
    setError('');
    try {
      const result = await window.voucherAI.ruleList();
      setRules((result.rules as RuleMeta[]) ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  function toggleRule(ruleId: string, currentOverride?: ClientRuleOverride) {
    setOverrides((prev) => {
      const next = { ...prev };
      const existing = next[ruleId];
      if (existing && existing.enabled === false) {
        // 当前被禁用 → 恢复启用
        delete next[ruleId];
      } else if (!existing || existing.enabled !== false) {
        // 当前启用或无覆盖 → 禁用
        next[ruleId] = { rule_id: ruleId, enabled: false };
      }
      return next;
    });
  }

  function setSeverity(ruleId: string, severity: string) {
    setOverrides((prev) => {
      const next = { ...prev };
      next[ruleId] = { ...(next[ruleId] || { rule_id: ruleId }), severity: severity as ClientRuleOverride['severity'] };
      return next;
    });
  }

  function setThreshold(ruleId: string, threshold: number | undefined) {
    setOverrides((prev) => {
      const next = { ...prev };
      const existing = next[ruleId];
      if (threshold !== undefined && !isNaN(threshold)) {
        next[ruleId] = { ...(existing || { rule_id: ruleId }), threshold };
      } else if (existing) {
        // 清除阈值覆盖，保留其他覆盖
        const { threshold: _t, ...rest } = existing;
        if (Object.keys(rest).length > 1) {
          next[ruleId] = rest as ClientRuleOverride;
        } else {
          delete next[ruleId];
        }
      }
      return next;
    });
  }

  function resetRule(ruleId: string) {
    setOverrides((prev) => {
      const next = { ...prev };
      delete next[ruleId];
      return next;
    });
  }

  function resetAll() {
    setOverrides({});
  }

  function save() {
    if (!activeClientId) return;
    const list = Object.values(overrides).filter(
      (o) => o.enabled === false || o.severity || o.threshold !== undefined
    );
    saveClientRuleOverrides(activeClientId, list);
    onClose();
  }

  // 按客户配置过滤 + 按层级分组
  const rulesByLayer = useMemo(() => {
    if (!activeClient) return { L1: [], L2: [], L3: [] };
    const industry = activeClient.industry;
    const taxpayerType = activeClient.taxpayerType;

    const groups: Record<string, RuleMeta[]> = { L1: [], L2: [], L3: [] };
    for (const rule of rules) {
      // 行业过滤：规则的 industries 为空 = 全行业适用，否则检查是否包含当前行业
      if (rule.industries && rule.industries.length > 0 && !rule.industries.includes(industry)) {
        continue;
      }
      // 纳税人类型过滤
      if (rule.taxpayer_types && rule.taxpayer_types.length > 0 && !rule.taxpayer_types.includes(taxpayerType)) {
        continue;
      }
      const layer = rule.layer ?? 'L1';
      (groups[layer] ??= []).push(rule);
    }
    return groups;
  }, [rules, activeClient]);

  const changedCount = Object.keys(overrides).length;

  if (!activeClient) return null;

  return (
    <div className="client-edit-backdrop" onMouseDown={onClose}>
      <div
        className="rule-config-panel"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <div>
            <span>客户规则配置</span>
            <h2>{activeClient.shortName}</h2>
          </div>
          <button type="button" className="icon-button" title="关闭" onClick={onClose}>
            ×
          </button>
        </header>

        <div className="rule-config-scroll">
          <p className="rule-config-hint">
            以下为当前客户适用的规则（已按行业、纳税人类型、实体类型过滤）。覆盖后的配置仅对当前客户生效，不影响全局默认。如需修改全局默认值，请到「设置 → 规则管理」操作。
          </p>

          {loading ? (
            <div className="rule-config-status">正在加载规则列表…</div>
          ) : error ? (
            <div className="rule-config-status error">
              <span>{error}</span>
              <button type="button" className="secondary-button" onClick={() => void loadRules()}>重试</button>
            </div>
          ) : (
            <>
              {(['L1', 'L2', 'L3'] as const).map((layer) => {
                const layerRules = rulesByLayer[layer];
                if (!layerRules.length) return null;
                const open = expandedLayer[layer];

                return (
                  <section className="rule-layer-group" key={layer}>
                    <button
                      type="button"
                      className="rule-layer-header"
                      onClick={() => setExpandedLayer((prev) => ({ ...prev, [layer]: !prev[layer] }))}
                    >
                      <span className="layer-badge" style={{ background: LAYER_COLORS[layer] }}>
                        {layer}
                      </span>
                      <span className="layer-label">{LAYER_LABELS[layer]}</span>
                      <em className="layer-count">{layerRules.length} 条</em>
                      <span className="layer-toggle">{open ? '⌃' : '⌄'}</span>
                    </button>

                    {open ? (
                      <div className="rule-list">
                        {layerRules.map((rule) => {
                        const override = overrides[rule.rule_id];
                        const isDisabled = override?.enabled === false;
                        const effectiveSeverity = override?.severity ?? rule.default_severity;

                        return (
                          <label
                            className={`rule-row ${isDisabled ? 'disabled' : ''} ${override?.severity ? 'severity-override' : ''}`}
                            key={rule.rule_id}
                          >
                            <div className="rule-row-main">
                              <input
                                type="checkbox"
                                checked={!isDisabled}
                                onChange={() => toggleRule(rule.rule_id, override)}
                              />
                              <div className="rule-info">
                                <strong>{rule.rule_id}</strong>
                                <span>{rule.name}</span>
                                {rule.description ? <small>{rule.description}</small> : null}
                              </div>
                            </div>
                            <div className="rule-row-actions">
                              <select
                                className="severity-select"
                                value={effectiveSeverity}
                                disabled={isDisabled}
                                onChange={(e) => setSeverity(rule.rule_id, e.target.value)}
                              >
                                {SEVERITY_ORDER.map((s) => (
                                  <option value={s} key={s}>
                                    {SEVERITY_LABELS[s]} ({s})
                                  </option>
                                ))}
                              </select>
                              {rule.threshold !== undefined && rule.threshold !== null ? (
                                <input
                                  type="number"
                                  className="threshold-input"
                                  title={`全局默认阈值：${rule.threshold}`}
                                  placeholder={`默认 ${rule.threshold}`}
                                  value={override?.threshold ?? ''}
                                  disabled={isDisabled}
                                  step="any"
                                  onChange={(e) => {
                                    const val = e.target.value ? parseFloat(e.target.value) : undefined;
                                    setThreshold(rule.rule_id, val);
                                  }}
                                />
                              ) : null}
                              {override ? (
                                <button
                                  type="button"
                                  className="mini-button reset-rule"
                                  title="恢复默认"
                                  onClick={() => resetRule(rule.rule_id)}
                                >
                                  恢复
                                </button>
                              ) : null}
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  ) : null}
                </section>
              );
            })}
          </>
        )}
        </div>

        <footer>
          <span className="override-summary">
            {changedCount > 0 ? `已修改 ${changedCount} 条规则` : '未修改任何规则'}
          </span>
          <span className="footer-actions">
            <button type="button" className="secondary-button" onClick={resetAll}>
              全部恢复
            </button>
            <button type="button" className="primary-button" onClick={save}>
              保存配置
            </button>
          </span>
        </footer>
      </div>
    </div>
  );
}
