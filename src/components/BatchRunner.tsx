import { useState } from 'react';
import { useChatStore } from '../stores/chat-store';
import type { CheckReport } from '../types/api';

type BatchStatus = 'idle' | 'running' | 'done';

// 模块级变量：批量结果在关闭设置面板后依然保留
let savedBatchResults: ClientCheckResult[] = [];
let savedBatchStatus: BatchStatus = 'idle';
let savedViewedClients = new Set<string>();

interface ClientCheckResult {
  clientName: string;
  clientId: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  score: number;
  high: number;
  medium: number;
  low: number;
  info: number;
  error?: string;
  viewed?: boolean;
}

export function BatchRunner({ onClose }: { onClose: () => void }) {
  const clients = useChatStore((state) => state.clients);
  const workspaceData = useChatStore((state) => state.workspaceData);
  const workspaceRoot = useChatStore((state) => state.workspaceRoot);
  const setActiveClient = useChatStore((state) => state.setActiveClient);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batchStatus, setBatchStatus] = useState<BatchStatus>(savedBatchStatus);
  const [results, setResults] = useState<ClientCheckResult[]>(savedBatchResults);
  const [viewedClients, setViewedClients] = useState<Set<string>>(savedViewedClients);
  const [currentIndex, setCurrentIndex] = useState(-1);

  // 状态变更时同步到模块变量，防止组件卸载后丢失
  function persistResults(nextResults: ClientCheckResult[], nextStatus: BatchStatus) {
    savedBatchResults = nextResults;
    savedBatchStatus = nextStatus;
    setResults(nextResults);
    setBatchStatus(nextStatus);
  }

  const [search, setSearch] = useState('');
  const [clientPage, setClientPage] = useState(0);
  const [resultPage, setResultPage] = useState(0);
  const PAGE_SIZE = 5;

  // 只显示已选择月份的客户
  const readyClients = clients.filter((c) => {
    const data = workspaceData[c.id];
    const files = data?.files ?? [];
    const hasVoucher = files.some((f) => f.type === 'voucher');
    return hasVoucher && c.period !== '未选择月份';
  });

  const filteredClients = search.trim()
    ? readyClients.filter((c) => c.name.includes(search) || c.shortName.includes(search) || c.industry.includes(search))
    : readyClients;

  const pagedClients = filteredClients.slice(clientPage * PAGE_SIZE, (clientPage + 1) * PAGE_SIZE);
  const totalClientPages = Math.ceil(filteredClients.length / PAGE_SIZE);

  const pagedResults = results.slice(resultPage * PAGE_SIZE, (resultPage + 1) * PAGE_SIZE);
  const totalResultPages = Math.ceil(results.length / PAGE_SIZE);

  // 搜索或分页变化时，第 0 页的高亮应该以当前可见客户为准
  function isAllVisibleSelected() {
    if (pagedClients.length === 0) return false;
    return pagedClients.every((c) => selected.has(c.id));
  }

  function selectAllFiltered() {
    setSelected(new Set(filteredClients.map((c) => c.id)));
  }

  function clearAll() {
    setSelected(new Set());
  }

  function toggleVisible() {
    if (isAllVisibleSelected()) {
      setSelected((prev) => {
        const next = new Set(prev);
        pagedClients.forEach((c) => next.delete(c.id));
        return next;
      });
    } else {
      setSelected((prev) => {
        const next = new Set(prev);
        pagedClients.forEach((c) => next.add(c.id));
        return next;
      });
    }
  }

  function toggleClient(clientId: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(clientId)) {
        next.delete(clientId);
      } else {
        next.add(clientId);
      }
      return next;
    });
  }

  async function runBatch() {
    if (selected.size === 0) return;
    setBatchStatus('running');
    const clientList = filteredClients.filter((c) => selected.has(c.id));
    const batchResults: ClientCheckResult[] = clientList.map((c) => ({
      clientName: c.name,
      clientId: c.id,
      status: 'pending' as const,
      score: 0,
      high: 0,
      medium: 0,
      low: 0,
      info: 0,
    }));
    persistResults(batchResults, 'running');

    for (let i = 0; i < clientList.length; i++) {
      const client = clientList[i];
      setCurrentIndex(i);
      batchResults[i].status = 'running';
      persistResults([...batchResults], 'running');

      try {
        const data = workspaceData[client.id];
        const files = data?.files ?? [];
        const report: CheckReport = await window.voucherAI.runCheck({
          taskId: `batch-${client.id}-${Date.now()}`,
          files,
          industry: client.industry,
          taxpayerType: client.taxpayerType,
          accountingStandard: client.accountingStandard,
          entityType: client.entityType,
          clientRuleOverrides: client.ruleOverrides ?? [],
          options: { enableLlmSummary: false, layers: ['L1', 'L2', 'L3'] },
        });
        batchResults[i] = {
          ...batchResults[i],
          status: 'done',
          score: report.score,
          high: report.issues_by_severity.HIGH ?? 0,
          medium: report.issues_by_severity.MEDIUM ?? 0,
          low: report.issues_by_severity.LOW ?? 0,
          info: report.issues_by_severity.INFO ?? 0,
        };
        // 同步更新客户卡片状态 + 写入 workspace 数据（让右侧产出栏有 findings）
        const hasIssues = (report.issues_by_severity.HIGH ?? 0) > 0 || (report.issues_by_severity.MEDIUM ?? 0) > 0;
        useChatStore.setState((state) => {
          const data = state.workspaceData[client.id] ?? { files: [], messages: [], activeReport: null, folder: null };
          return {
            clients: state.clients.map((c) =>
              c.id === client.id
                ? { ...c, status: hasIssues ? 'review' : 'clean', score: report.score, updatedAt: new Date().toISOString() }
                : c
            ),
            workspaceData: {
              ...state.workspaceData,
              [client.id]: { ...data, activeReport: report },
            },
          };
        });
      } catch (err) {
        batchResults[i] = {
          ...batchResults[i],
          status: 'failed',
          error: err instanceof Error ? err.message : String(err),
        };
      }
      persistResults([...batchResults], batchStatus);
    }

    setCurrentIndex(-1);
    persistResults([...batchResults], 'done');
  }

  const totalScore = results.reduce((sum, r) => sum + r.score, 0);
  const avgScore = results.length > 0 ? Math.round(totalScore / results.length) : 0;
  const totalHigh = results.reduce((sum, r) => sum + r.high, 0);
  const totalMedium = results.reduce((sum, r) => sum + r.medium, 0);
  const doneCount = results.filter((r) => r.status === 'done').length;

  return (
    <div className="batch-runner">
      <header className="batch-header">
        <h2>批量跑账套</h2>
        <p className="batch-subtitle">勾选已配置好月份文件的客户，一键顺序检查</p>
      </header>

      {readyClients.length === 0 ? (
        <div className="batch-empty">
          <p>没有可批量检查的客户。请先在客户卡片上「选择月份」并上传凭证文件。</p>
        </div>
      ) : (
        <>
          <div className="batch-toolbar">
            <input
              className="batch-search"
              placeholder="搜索客户名称…"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setClientPage(0); }}
            />
            <button className="secondary-button" onClick={selectAllFiltered}>全选</button>
            <button className="secondary-button" onClick={clearAll}>清空</button>
            <button className="secondary-button" onClick={toggleVisible}>
              {isAllVisibleSelected() ? '取消本页' : '勾选本页'}
            </button>
            <span className="batch-count">已选 {selected.size} / {filteredClients.length} 个</span>
            <button
              className="primary-button"
              disabled={selected.size === 0 || batchStatus === 'running'}
              onClick={runBatch}
            >
              {batchStatus === 'running'
                ? `正在检查 ${currentIndex + 1}/${results.length}…`
                : `开始批量检查（${selected.size} 套）`}
            </button>
          </div>

          <div className="batch-client-list">
            {pagedClients.map((client) => {
              const checked = selected.has(client.id);
              const result = results.find((r) => r.clientId === client.id);
              return (
                <label
                  key={client.id}
                  className={`batch-client-row ${checked ? 'checked' : ''} ${result?.status === 'running' ? 'running' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={batchStatus === 'running'}
                    onChange={() => toggleClient(client.id)}
                  />
                  <span className="batch-client-name">{client.name}</span>
                  <span className="batch-client-meta">
                    {client.industry === 'manufacturing' ? '制造' : client.industry === 'service' ? '服务' : client.industry}
                    {' · '}
                    {client.taxpayerType === 'general_vat' ? '一般' : client.taxpayerType === 'small_scale_vat' ? '小规模' : '非VAT'}
                    {' · '}
                    {client.period}
                  </span>
                  {result ? (
                    <span className={`batch-result-badge ${result.status}`}>
                      {result.status === 'running'
                        ? '检查中…'
                        : result.status === 'failed'
                          ? '失败'
                          : `${result.score}分`}
                    </span>
                  ) : null}
                </label>
              );
            })}
          </div>

          {totalClientPages > 1 ? (
            <div className="batch-pagination">
              <button disabled={clientPage === 0} onClick={() => setClientPage((p) => p - 1)}>上一页</button>
              <span>{clientPage + 1} / {totalClientPages}</span>
              <button disabled={clientPage >= totalClientPages - 1} onClick={() => setClientPage((p) => p + 1)}>下一页</button>
            </div>
          ) : null}

          {batchStatus === 'done' ? (
            <section className="batch-summary">
              <h3>检查完成 · 共 {results.length} 套，平均 {avgScore} 分</h3>
              <div className="batch-summary-stats">
                {totalHigh > 0 ? <span className="text-red">🔴 高风险 {totalHigh} 条</span> : null}
                {totalMedium > 0 ? <span className="text-amber">🟡 中风险 {totalMedium} 条</span> : null}
                <span className="batch-summary-hint">点击客户行可跳转到该客户的检查结果</span>
              </div>
              <table className="batch-result-table">
                <thead>
                  <tr>
                    <th>客户</th>
                    <th>评分</th>
                    <th>🔴高</th>
                    <th>🟡中</th>
                    <th>🟢低</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedResults.map((r) => (
                    <tr
                      key={r.clientId}
                      className={[
                        r.status === 'done' ? 'clickable' : '',
                        viewedClients.has(r.clientId) ? 'viewed' : '',
                      ].filter(Boolean).join(' ')}
                      onClick={() => {
                        if (r.status === 'done') {
                          // 标记为已查看
                          const next = new Set(viewedClients);
                          next.add(r.clientId);
                          setViewedClients(next);
                          savedViewedClients = next;
                          setActiveClient(r.clientId);
                          const data = useChatStore.getState().workspaceData[r.clientId];
                          if (data?.activeReport) {
                            useChatStore.setState({ activeReport: data.activeReport });
                          }
                          onClose();
                        }
                      }}
                      title={r.status === 'done' ? (viewedClients.has(r.clientId) ? '已查看' : `点击查看 ${r.clientName} 的检查结果`) : ''}
                    >
                      <td>{r.clientName}</td>
                      <td className={r.score >= 80 ? 'text-green' : r.score >= 60 ? 'text-amber' : 'text-red'}>{r.score}</td>
                      <td className={r.high > 0 ? 'text-red' : ''}>{r.high}</td>
                      <td className={r.medium > 0 ? 'text-amber' : ''}>{r.medium}</td>
                      <td>{r.low}</td>
                      <td>{r.status === 'failed' ? r.error?.slice(0, 20) : r.status === 'done' ? (viewedClients.has(r.clientId) ? '✓ 已查看' : '→ 点击查看') : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {totalResultPages > 1 ? (
                <div className="batch-pagination">
                  <button disabled={resultPage === 0} onClick={() => setResultPage((p) => p - 1)}>上一页</button>
                  <span>{resultPage + 1} / {totalResultPages}</span>
                  <button disabled={resultPage >= totalResultPages - 1} onClick={() => setResultPage((p) => p + 1)}>下一页</button>
                </div>
              ) : null}
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
