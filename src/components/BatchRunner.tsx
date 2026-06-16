import { useEffect, useRef, useState } from 'react';
import type { BatchAccountBook, BatchTaskSummary } from '../types/api';

type Stage = 'idle' | 'parsing' | 'ready' | 'running' | 'done' | 'error';

export function BatchRunner() {
  const [stage, setStage] = useState<Stage>('idle');
  const [accountBooks, setAccountBooks] = useState<BatchAccountBook[]>([]);
  const [task, setTask] = useState<BatchTaskSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [parseSource, setParseSource] = useState<string>('');
  const [layerConfig, setLayerConfig] = useState<('L1' | 'L2' | 'L3')[]>(['L1', 'L2', 'L3']);
  const [enableLlm, setEnableLlm] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const off = window.voucherAI.onBatchProgress((event) => {
      setTask(event.task as BatchTaskSummary);
    });
    return off;
  }, []);

  const handleExcelUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;
    setStage('parsing');
    setError(null);
    try {
      const file = files[0];
      setParseSource(file.name);
      const buffer = await file.arrayBuffer();
      const XLSX = await import('xlsx');
      const workbook = XLSX.read(buffer, { type: 'array' });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json<Record<string, string>>(sheet, { defval: '' });

      const books: BatchAccountBook[] = rows
        .map((row: Record<string, string>) => ({
          name: String(row['账套名称'] ?? row['name'] ?? '').trim(),
          industry: String(row['行业'] ?? row['industry'] ?? 'manufacturing').trim(),
          taxpayer_type: (String(row['纳税人类型'] ?? row['taxpayer_type'] ?? 'general_vat').trim() as BatchAccountBook['taxpayer_type']),
          voucher_path: String(row['凭证文件路径'] ?? row['voucher_path'] ?? '').trim(),
          balance_path: String(row['余额表路径'] ?? row['balance_path'] ?? '').trim(),
          period: String(row['期间'] ?? row['period'] ?? '').trim()
        }))
        .filter((b: BatchAccountBook) => b.name && b.voucher_path);

      if (books.length === 0) {
        setError('未从 Excel 中解析出账套，请检查列名（账套名称/行业/纳税人类型/凭证文件路径）');
        setStage('idle');
        return;
      }
      setAccountBooks(books);
      setStage('ready');
    } catch (err) {
      setError(`解析失败：${(err as Error).message}`);
      setStage('error');
    }
  };

  const toggleLayer = (layer: 'L1' | 'L2' | 'L3') => {
    setLayerConfig((prev) =>
      prev.includes(layer) ? prev.filter((l) => l !== layer) : [...prev, layer]
    );
  };

  const handleRun = async () => {
    if (accountBooks.length === 0) return;
    setStage('running');
    setError(null);
    try {
      const result = await window.voucherAI.batchSubmit({
        taskId: `batch-${Date.now()}`,
        accountBooks,
        options: { enableLlmSummary: enableLlm, layers: layerConfig }
      });
      setTask(result.task);
      setStage('done');
    } catch (err) {
      setError((err as Error).message);
      setStage('error');
    }
  };

  return (
    <div className="batch-runner">
      <header className="batch-header">
        <h2>批量跑账套</h2>
        <p className="batch-subtitle">上传 Excel 账套清单，后台串行检查，结果聚合成总览报告</p>
      </header>

      {error && <div className="error-banner">{error}</div>}

      <section className="batch-upload-area">
        <input
          ref={fileInputRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          onChange={handleExcelUpload}
          style={{ display: 'none' }}
          data-testid="batch-file-input"
        />
        <button className="primary-button" onClick={() => fileInputRef.current?.click()}>
          上传账套清单（Excel/CSV）
        </button>
        {parseSource && <span className="parse-source">已加载：{parseSource}</span>}
      </section>

      {stage === 'ready' || stage === 'running' || stage === 'done' ? (
        <>
          <section className="batch-options">
            <div className="layer-toggles">
              <span>启用层级：</span>
              {(['L1', 'L2', 'L3'] as const).map((l) => (
                <label key={l} className="layer-toggle">
                  <input
                    type="checkbox"
                    checked={layerConfig.includes(l)}
                    onChange={() => toggleLayer(l)}
                  />{l}
                </label>
              ))}
            </div>
            <label>
              <input type="checkbox" checked={enableLlm} onChange={(e) => setEnableLlm(e.target.checked)} />
              启用 AI 总结
            </label>
            <button
              className="primary-button"
              onClick={handleRun}
              disabled={stage === 'running' || layerConfig.length === 0}
            >
              {stage === 'running' ? '执行中…' : `开始批量（${accountBooks.length} 套）`}
            </button>
          </section>

          <AccountBookList books={accountBooks} />

          {task && <TaskSummaryView task={task} />}
        </>
      ) : null}

      {stage === 'idle' && (
        <div className="batch-empty">
          <h3>Excel 列名约定</h3>
          <p>表头需包含以下列（不区分大小写，支持中英文）：</p>
          <ul>
            <li><code>账套名称</code> / <code>name</code>（必填）</li>
            <li><code>行业</code> / <code>industry</code>（manufacturing / retail / service / construction / tech）</li>
            <li><code>纳税人类型</code> / <code>taxpayer_type</code>（general_vat / small_scale_vat）</li>
            <li><code>凭证文件路径</code> / <code>voucher_path</code>（必填，绝对路径）</li>
            <li><code>余额表路径</code> / <code>balance_path</code>（可选）</li>
            <li><code>期间</code> / <code>period</code>（可选，仅用于报告展示）</li>
          </ul>
        </div>
      )}
    </div>
  );
}

function AccountBookList(props: { books: BatchAccountBook[] }) {
  return (
    <table className="batch-books-table">
      <thead>
        <tr>
          <th>账套</th>
          <th>行业</th>
          <th>纳税人</th>
          <th>凭证</th>
          <th>余额表</th>
          <th>期间</th>
        </tr>
      </thead>
      <tbody>
        {props.books.map((b, i) => (
          <tr key={i}>
            <td>{b.name}</td>
            <td>{b.industry}</td>
            <td>{b.taxpayer_type}</td>
            <td className="cell-path" title={b.voucher_path}>{b.voucher_path}</td>
            <td className="cell-path" title={b.balance_path}>{b.balance_path || '—'}</td>
            <td>{b.period || '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function TaskSummaryView(props: { task: BatchTaskSummary }) {
  const { task } = props;
  return (
    <section className="batch-summary">
      <h3>总览</h3>
      <div className="summary-cards">
        <Card label="进度" value={`${task.done + task.failed} / ${task.total}`} subValue={`${task.progress_percent}%`} />
        <Card label="整体评分" value={String(task.overall_score)} subValue="满分 100" />
        <Card label="HIGH" value={String(task.issues_total.HIGH || 0)} subValue="高风险" tone="danger" />
        <Card label="MEDIUM" value={String(task.issues_total.MEDIUM || 0)} subValue="中风险" tone="warn" />
        <Card label="LOW" value={String(task.issues_total.LOW || 0)} subValue="低风险" />
        <Card label="失败" value={String(task.failed)} subValue={`${task.status}`} tone={task.failed > 0 ? 'danger' : 'ok'} />
      </div>

      <table className="batch-result-table">
        <thead>
          <tr>
            <th>账套</th>
            <th>状态</th>
            <th>评分</th>
            <th>HIGH</th>
            <th>MEDIUM</th>
            <th>LOW</th>
            <th>错误</th>
          </tr>
        </thead>
        <tbody>
          {task.per_book.map((b, i) => (
            <tr key={i}>
              <td>{b.name}</td>
              <td>
                <span className={`status-pill status-${b.status}`}>{b.status}</span>
              </td>
              <td>{b.score.toFixed(1)}</td>
              <td>{b.issues_total.HIGH || 0}</td>
              <td>{b.issues_total.MEDIUM || 0}</td>
              <td>{b.issues_total.LOW || 0}</td>
              <td className="cell-truncate" title={b.error_message || ''}>{b.error_message || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Card(props: { label: string; value: string; subValue?: string; tone?: 'danger' | 'warn' | 'ok' }) {
  return (
    <div className={`summary-card ${props.tone ? `tone-${props.tone}` : ''}`}>
      <div className="card-label">{props.label}</div>
      <div className="card-value">{props.value}</div>
      {props.subValue && <div className="card-sub">{props.subValue}</div>}
    </div>
  );
}
