import { useEffect, useState } from 'react';
import type {
  ExemptionAddParams,
  ExemptionRecord,
  ExemptionStatus,
  RuleChangeLogEntry,
} from '../types/api';

type Tab = 'active' | 'trial' | 'expired' | 'log';

export function ExemptionCenter() {
  const [tab, setTab] = useState<Tab>('active');
  const [records, setRecords] = useState<ExemptionRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);

  // 日志 tab
  const [logEntries, setLogEntries] = useState<RuleChangeLogEntry[]>([]);

  const refresh = async (status?: ExemptionStatus) => {
    setLoading(true);
    setError(null);
    try {
      const result = await window.voucherAI.exemptionList(status ? { status } : {});
      setRecords(result.records);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (tab === 'log') {
      void window.voucherAI.ruleChangeLog({ limit: 50 }).then((r) => setLogEntries(r.entries));
    } else {
      void refresh(tab === 'active' ? 'active' : tab === 'trial' ? 'trial' : 'expired');
    }
  }, [tab]);

  const handlePromote = async (id: number) => {
    await window.voucherAI.exemptionPromote({ id });
    await refresh(tab === 'active' ? 'active' : tab === 'trial' ? 'trial' : 'expired');
  };

  const handleRevoke = async (id: number) => {
    if (!confirm('确定撤销该豁免？撤销后此规则会重新生效。')) return;
    await window.voucherAI.exemptionRevoke({ id });
    await refresh(tab === 'active' ? 'active' : tab === 'trial' ? 'trial' : 'expired');
  };

  return (
    <div className="exemption-center">
      <header className="exemption-header">
        <h2>豁免中心</h2>
        <div className="exemption-header-actions">
          <button
            className="primary-button"
            onClick={() => setShowAddForm(!showAddForm)}
            data-testid="toggle-add-form"
          >
            {showAddForm ? '收起表单' : '+ 新增豁免'}
          </button>
        </div>
      </header>

      {showAddForm && (
        <AddExemptionForm
          onCreated={() => {
            setShowAddForm(false);
            void refresh(tab === 'active' ? 'active' : tab === 'trial' ? 'trial' : 'expired');
          }}
        />
      )}

      <nav className="exemption-tabs">
        <TabButton current={tab} value="active" onClick={setTab} label="已转正" />
        <TabButton current={tab} value="trial" onClick={setTab} label="试运行中" />
        <TabButton current={tab} value="expired" onClick={setTab} label="已撤销" />
        <TabButton current={tab} value="log" onClick={setTab} label="审计日志" />
      </nav>

      {error && <div className="error-banner">{error}</div>}

      {loading && <div className="loading-indicator">加载中…</div>}

      {tab === 'log' ? (
        <LogView entries={logEntries} />
      ) : (
        <RecordsTable records={records} onPromote={handlePromote} onRevoke={handleRevoke} />
      )}
    </div>
  );
}

function TabButton(props: { current: Tab; value: Tab; onClick: (v: Tab) => void; label: string }) {
  return (
    <button
      className={`tab-button ${props.current === props.value ? 'active' : ''}`}
      onClick={() => props.onClick(props.value)}
    >
      {props.label}
    </button>
  );
}

function RecordsTable(props: {
  records: ExemptionRecord[];
  onPromote: (id: number) => void;
  onRevoke: (id: number) => void;
}) {
  const { records, onPromote, onRevoke } = props;
  if (records.length === 0) {
    return <div className="empty-state">暂无记录</div>;
  }
  return (
    <table className="exemption-table">
      <thead>
        <tr>
          <th>规则</th>
          <th>等级</th>
          <th>原因</th>
          <th>范围</th>
          <th>操作人</th>
          <th>生效次数</th>
          <th>状态</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody>
        {records.map((r) => (
          <tr key={r.id}>
            <td><code>{r.rule_id}</code></td>
            <td>{levelLabel(r.level)}</td>
            <td title={r.reason} className="cell-truncate">{r.reason}</td>
            <td>
              <code className="cell-scope">
                {Object.entries(r.scope).map(([k, v]) => `${k}=${String(v)}`).join(', ') || '全局'}
              </code>
            </td>
            <td>{r.operator || '—'}</td>
            <td>{r.effective_count}</td>
            <td>
              <span className={`status-pill status-${r.status}`}>{statusLabel(r.status)}</span>
              {r.status === 'trial' && r.trial_ends_at && (
                <div className="trial-date">截止 {r.trial_ends_at.slice(0, 10)}</div>
              )}
            </td>
            <td>
              {r.status === 'trial' && (
                <button className="link-button" onClick={() => onPromote(r.id)}>转正</button>
              )}
              {r.status !== 'expired' && (
                <button className="link-button danger" onClick={() => onRevoke(r.id)}>撤销</button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function LogView(props: { entries: RuleChangeLogEntry[] }) {
  if (props.entries.length === 0) {
    return <div className="empty-state">暂无审计日志</div>;
  }
  return (
    <table className="exemption-table">
      <thead>
        <tr>
          <th>时间</th>
          <th>规则</th>
          <th>变更类型</th>
          <th>旧值</th>
          <th>新值</th>
          <th>操作人</th>
          <th>原因</th>
        </tr>
      </thead>
      <tbody>
        {props.entries.map((e) => (
          <tr key={String(e.id)}>
            <td className="cell-mono">{String(e.created_at).slice(0, 19)}</td>
            <td><code>{String(e.rule_id)}</code></td>
            <td>{String(e.change_type)}</td>
            <td><code>{String(e.old_value) || '—'}</code></td>
            <td><code>{String(e.new_value) || '—'}</code></td>
            <td>{String(e.operator)}</td>
            <td title={String(e.reason)} className="cell-truncate">{String(e.reason)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function AddExemptionForm(props: { onCreated: () => void }) {
  const [ruleId, setRuleId] = useState('');
  const [level, setLevel] = useState<'rule' | 'condition' | 'finding'>('rule');
  const [reason, setReason] = useState('');
  const [operator, setOperator] = useState('');
  const [scopeIndustry, setScopeIndustry] = useState('');
  const [scopeTaxpayer, setScopeTaxpayer] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleId.trim() || !reason.trim()) {
      setError('规则 ID 和原因必填');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const params: ExemptionAddParams = {
        ruleId: ruleId.trim(),
        level,
        reason: reason.trim(),
        operator: operator.trim() || 'unknown',
        status: 'trial',
        scope: {
          ...(scopeIndustry && { industry: scopeIndustry }),
          ...(scopeTaxpayer && { taxpayer_type: scopeTaxpayer })
        }
      };
      await window.voucherAI.exemptionAdd(params);
      props.onCreated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="exemption-add-form" onSubmit={handleSubmit}>
      <h3>新增豁免（默认进入试运行 90 天）</h3>
      {error && <div className="error-banner">{error}</div>}
      <div className="form-row">
        <label>
          规则 ID
          <input value={ruleId} onChange={(e) => setRuleId(e.target.value)} placeholder="如 L1-005" required />
        </label>
        <label>
          等级
          <select value={level} onChange={(e) => setLevel(e.target.value as 'rule' | 'condition' | 'finding')}>
            <option value="rule">规则级（整条关闭）</option>
            <option value="condition">条件级（按范围）</option>
            <option value="finding">凭证级（单条）</option>
          </select>
        </label>
      </div>
      <div className="form-row">
        <label>
          行业范围（可选）
          <input value={scopeIndustry} onChange={(e) => setScopeIndustry(e.target.value)} placeholder="manufacturing / retail / service / construction / tech" />
        </label>
        <label>
          纳税人范围（可选）
          <input value={scopeTaxpayer} onChange={(e) => setScopeTaxpayer(e.target.value)} placeholder="general_vat / small_scale_vat" />
        </label>
      </div>
      <div className="form-row">
        <label>
          原因（必填，便于审计）
          <input value={reason} onChange={(e) => setReason(e.target.value)} required />
        </label>
        <label>
          操作人
          <input value={operator} onChange={(e) => setOperator(e.target.value)} placeholder="默认 unknown" />
        </label>
      </div>
      <div className="form-actions">
        <button type="submit" className="primary-button" disabled={submitting}>
          {submitting ? '提交中…' : '创建并进入试运行'}
        </button>
      </div>
    </form>
  );
}

function levelLabel(level: string) {
  return { rule: '规则级', condition: '条件级', finding: '凭证级' }[level] ?? level;
}

function statusLabel(status: string) {
  return { trial: '试运行', active: '已转正', expired: '已撤销' }[status] ?? status;
}
