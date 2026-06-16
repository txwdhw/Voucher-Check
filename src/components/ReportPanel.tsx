import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { FormEvent } from 'react';
import { useMemo, useState } from 'react';
import { useArtifactStore } from '../stores/artifact-store';
import { useChatStore } from '../stores/chat-store';
import type { ExemptionAddParams, Finding, FindingStatus, GeneratedArtifact, Severity } from '../types/api';

const severityLabels: Record<Severity, string> = {
  HIGH: '高',
  MEDIUM: '中',
  LOW: '低',
  INFO: '提示'
};

export function ReportPanel() {
  const report = useChatStore((state) => state.activeReport);
  const activeClientId = useChatStore((state) => state.activeClientId);
  const activeGeneralConversationId = useChatStore((state) => state.activeGeneralConversationId);
  const [isArtifactSectionOpen, setIsArtifactSectionOpen] = useState(true);
  const scopeId = activeClientId ?? activeGeneralConversationId ?? 'unscoped';
  const artifacts = useArtifactStore((state) => state.artifacts.filter((artifact) => artifact.scopeId === scopeId));
  const activeArtifactId = useArtifactStore((state) => state.activeArtifactId);
  const setActiveArtifact = useArtifactStore((state) => state.setActiveArtifact);
  const displayArtifacts = useMemo(() => {
    if (!report?.markdown_report?.trim()) {
      return artifacts;
    }
    const reportAlreadyRegistered = artifacts.some((artifact) => artifact.content === report.markdown_report);
    if (reportAlreadyRegistered) {
      return artifacts;
    }
    const reportArtifact: GeneratedArtifact = {
      id: `report-${report.report_id}`,
      scopeId,
      type: 'markdown',
      title: `检查报告-${formatArtifactTimestamp(report.created_at)}.md`,
      content: report.markdown_report,
      sourcePrompt: '凭证分析',
      createdAt: report.created_at
    };
    return [reportArtifact, ...artifacts];
  }, [artifacts, report, scopeId]);
  const activeArtifact = useMemo(
    () => displayArtifacts.find((artifact) => artifact.id === activeArtifactId) ?? displayArtifacts[0] ?? null,
    [activeArtifactId, displayArtifacts]
  );

  if (!report && !displayArtifacts.length) {
    return (
      <aside className="report-panel output-overview-panel" aria-label="产出栏">
        <OutputOverview
          artifacts={displayArtifacts}
          isOpen={isArtifactSectionOpen}
          onToggle={() => setIsArtifactSectionOpen((open) => !open)}
        />
      </aside>
    );
  }

  return (
    <aside className="report-panel">
      <OutputOverview
        artifacts={displayArtifacts}
        isOpen={isArtifactSectionOpen}
        onToggle={() => setIsArtifactSectionOpen((open) => !open)}
      />
      {report ? <VoucherReportSection /> : null}
      {isArtifactSectionOpen ? (
        <ArtifactSection artifacts={displayArtifacts} activeArtifact={activeArtifact} onSelect={setActiveArtifact} />
      ) : null}
    </aside>
  );
}

function OutputOverview({
  artifacts,
  isOpen,
  onToggle
}: {
  artifacts: GeneratedArtifact[];
  isOpen: boolean;
  onToggle: () => void;
}) {
  return (
    <section className="output-overview">
      <div className="output-overview-title">概览</div>
      <div className="output-product-block">
        <button
          type="button"
          className="output-product-title"
          aria-expanded={isOpen}
          onClick={onToggle}
        >
          <span>产物</span>
          <span className="output-product-chevron" aria-hidden="true">
            ▾
          </span>
        </button>
        <div hidden={!isOpen}>
          {artifacts.length ? (
            <div className="output-product-list">
              {artifacts.map((artifact) => (
                <div className="output-product-item" key={artifact.id} title={artifact.title}>
                  {artifact.title}
                </div>
              ))}
            </div>
          ) : (
            <div className="output-product-empty">暂无内容</div>
          )}
        </div>
      </div>
    </section>
  );
}

function VoucherReportSection() {
  const report = useChatStore((state) => state.activeReport);
  const updateFindingStatus = useChatStore((state) => state.updateFindingStatus);
  if (!report) {
    return null;
  }

  const handledCount = report.findings.filter((finding) =>
    ['confirmed', 'ignored', 'waived'].includes(finding.status)
  ).length;

  return (
    <section className="panel-block">
      <div className="score-card">
        <div>
          <span>完备性评分</span>
          <strong>{report.score}</strong>
        </div>
        <small>{new Date(report.created_at).toLocaleString()}</small>
      </div>

      <div className="severity-grid">
        {(Object.keys(report.issues_by_severity) as Severity[]).map((severity) => (
          <div className={`severity ${severity.toLowerCase()}`} key={severity}>
            <span>{severityLabels[severity]}</span>
            <strong>{report.issues_by_severity[severity]}</strong>
          </div>
        ))}
      </div>

      {report.import_errors.length ? (
        <div className="import-errors">
          <div className="panel-title">导入问题</div>
          {report.import_errors.map((error, index) => (
            <div className="import-error" key={`${error.message}-${index}`}>
              {error.row ? <strong>第 {error.row} 行</strong> : null}
              <span>{error.message}</span>
            </div>
          ))}
        </div>
      ) : null}

      <div className="finding-list">
        <div className="panel-title finding-list-title">
          <span>证据链问题</span>
          {report.findings.length ? (
            <small>
              已处理 {handledCount}/{report.findings.length}
            </small>
          ) : null}
        </div>
        {report.findings.length ? (
          report.findings.map((finding) => (
            <FindingCard
              finding={finding}
              key={finding.finding_id}
              reportIndustry={report.industry}
              reportTaxpayerType={report.taxpayer_type}
              reportAccountingStandard={report.accounting_standard}
              onUpdateStatus={updateFindingStatus}
            />
          ))
        ) : (
          <div className="clean-report">
            <strong>未发现当前规则覆盖范围内的异常</strong>
            <span>已完成借贷平衡、摘要完整性和余额表发生额反推检查。</span>
          </div>
        )}
      </div>
    </section>
  );
}

function FindingCard({
  finding,
  reportIndustry,
  reportTaxpayerType,
  reportAccountingStandard,
  onUpdateStatus
}: {
  finding: Finding;
  reportIndustry?: string;
  reportTaxpayerType?: string;
  reportAccountingStandard?: string;
  onUpdateStatus: (findingId: string, status: FindingStatus, note?: string) => void;
}) {
  const [isEvidenceOpen, setIsEvidenceOpen] = useState(false);
  const [isWaiverOpen, setIsWaiverOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [operator, setOperator] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handled = ['confirmed', 'ignored', 'waived'].includes(finding.status);

  function mark(status: FindingStatus, note: string) {
    onUpdateStatus(finding.finding_id, status, note);
  }

  async function createWaiver(event: FormEvent) {
    event.preventDefault();
    const cleanReason = reason.trim();
    if (!cleanReason) {
      setError('需要填写豁免原因。');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const params: ExemptionAddParams = {
        ruleId: finding.rule_id,
        level: 'finding',
        status: 'trial',
        reason: cleanReason,
        operator: operator.trim() || 'local',
        scope: {
          ...(reportIndustry ? { industry: reportIndustry } : {}),
          ...(reportTaxpayerType ? { taxpayer_type: reportTaxpayerType } : {}),
          ...(reportAccountingStandard ? { accounting_standard: reportAccountingStandard } : {})
        },
        findingPattern: {
          finding_id: finding.finding_id,
          ...(finding.voucher_no ? { voucher_no: finding.voucher_no } : {}),
          ...(finding.account_name ? { account_name: finding.account_name } : {})
        }
      };
      await window.voucherAI.exemptionAdd(params);
      onUpdateStatus(finding.finding_id, 'waived', cleanReason);
      setIsWaiverOpen(false);
    } catch (err) {
      setError((err as Error).message || '创建豁免失败。');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <article className={`finding-card finding-status-${finding.status}`} key={finding.finding_id}>
      <div className="finding-head">
        <span className={`severity-pill ${finding.severity.toLowerCase()}`}>{finding.severity}</span>
        <div className="finding-title-block">
          <strong>{finding.title || finding.rule_name}</strong>
          <span>
            <code>{finding.rule_id}</code>
            {finding.voucher_no ? ` · 凭证 ${finding.voucher_no}` : ''}
            {finding.amount ? ` · ${finding.amount.toLocaleString()}` : ''}
          </span>
        </div>
        <span className={`finding-status-badge status-${finding.status}`}>{findingStatusLabel(finding.status)}</span>
      </div>
      <p>{finding.calculation}</p>
      <small>{finding.recommendation}</small>
      {finding.handling_note ? (
        <div className="finding-handling-note">
          <strong>{findingStatusLabel(finding.status)}</strong>
          <span>{finding.handling_note}</span>
        </div>
      ) : null}
      <div className="finding-actions">
        <button
          type="button"
          className="finding-action-button"
          disabled={finding.status === 'confirmed'}
          onClick={() => mark('confirmed', '已人工确认需要处理')}
        >
          确认
        </button>
        <button
          type="button"
          className="finding-action-button"
          disabled={finding.status === 'ignored'}
          onClick={() => mark('ignored', '本次检查人工忽略')}
        >
          忽略
        </button>
        <button
          type="button"
          className="finding-action-button"
          aria-expanded={isWaiverOpen}
          onClick={() => setIsWaiverOpen((open) => !open)}
        >
          试运行豁免
        </button>
        <button
          type="button"
          className="finding-action-button subtle"
          aria-expanded={isEvidenceOpen}
          onClick={() => setIsEvidenceOpen((open) => !open)}
        >
          {isEvidenceOpen ? '收起证据' : '查看证据'}
        </button>
      </div>
      {handled && finding.handled_at ? (
        <div className="finding-handled-at">处理时间 {new Date(finding.handled_at).toLocaleString()}</div>
      ) : null}
      {isEvidenceOpen ? (
        <div className="finding-evidence">
          {finding.evidence.map((item, index) => (
            <div key={`${finding.finding_id}-evidence-${index}`}>{item}</div>
          ))}
        </div>
      ) : null}
      {isWaiverOpen ? (
        <form className="finding-waiver-form" onSubmit={(event) => void createWaiver(event)}>
          {error ? <div className="finding-action-error">{error}</div> : null}
          <label>
            豁免原因
            <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3} required />
          </label>
          <label>
            操作人
            <input value={operator} onChange={(event) => setOperator(event.target.value)} placeholder="默认 local" />
          </label>
          <div className="finding-waiver-actions">
            <button type="submit" className="primary-button" disabled={submitting}>
              {submitting ? '提交中…' : '创建试运行豁免'}
            </button>
            <button type="button" className="link-button" onClick={() => setIsWaiverOpen(false)}>
              取消
            </button>
          </div>
        </form>
      ) : null}
    </article>
  );
}

function findingStatusLabel(status: FindingStatus) {
  return {
    open: '待处理',
    review_required: '需复核',
    confirmed: '已确认',
    ignored: '已忽略',
    waived: '已豁免'
  }[status] ?? status;
}

function formatArtifactTimestamp(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '未命名';
  }
  const pad = (input: number) => input.toString().padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(
    date.getMinutes()
  )}${pad(date.getSeconds())}`;
}

function ArtifactSection({
  artifacts,
  activeArtifact,
  onSelect
}: {
  artifacts: GeneratedArtifact[];
  activeArtifact: GeneratedArtifact | null;
  onSelect: (artifactId: string) => void;
}) {
  const [openError, setOpenError] = useState('');

  async function openWithLocalApp(artifact: GeneratedArtifact) {
    setOpenError('');
    const result = await window.voucherAI.saveArtifact({
      title: artifact.title,
      type: artifact.type,
      content: artifact.content
    });
    if (!result.ok) {
      setOpenError(result.message || '打开产出失败。');
    }
  }

  return (
    <section className="panel-block artifact-panel-block">
      <div className="panel-title">文档 / HTML 产出</div>
      {artifacts.length ? (
        <>
          <div className="artifact-list">
            {artifacts.map((artifact) => (
              <button
                type="button"
                className={`artifact-item ${artifact.id === activeArtifact?.id ? 'selected' : ''}`}
                key={artifact.id}
                onClick={() => onSelect(artifact.id)}
                onDoubleClick={() => void openWithLocalApp(artifact)}
                title="双击保存为本机文件并打开"
              >
                <strong>{artifact.title}</strong>
                <span>{artifact.type.toUpperCase()} · {new Date(artifact.createdAt).toLocaleTimeString()}</span>
              </button>
            ))}
          </div>
          {openError ? <div className="artifact-open-error">{openError}</div> : null}
          {activeArtifact ? <ArtifactPreview artifact={activeArtifact} onOpen={() => void openWithLocalApp(activeArtifact)} /> : null}
        </>
      ) : (
        <div className="empty-artifact-note">当前上下文还没有文档产出。</div>
      )}
    </section>
  );
}

function ArtifactPreview({ artifact, onOpen }: { artifact: GeneratedArtifact; onOpen: () => void }) {
  if (artifact.type === 'html') {
    return (
      <div className="artifact-preview" onDoubleClick={onOpen} title="双击保存并用默认浏览器运行">
        <div className="artifact-preview-head">
          <strong>{artifact.title}</strong>
          <span>HTML 预览 · 双击运行</span>
        </div>
        <iframe title={artifact.title} sandbox="" srcDoc={artifact.content} />
      </div>
    );
  }

  return (
    <div className="artifact-preview" onDoubleClick={onOpen} title="双击保存并用默认软件打开">
      <div className="artifact-preview-head">
        <strong>{artifact.title}</strong>
        <span>{artifact.type === 'markdown' ? 'Markdown 文档' : '文本产出'} · 双击打开</span>
      </div>
      <div className="markdown-body artifact-markdown">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{artifact.content}</ReactMarkdown>
      </div>
    </div>
  );
}
