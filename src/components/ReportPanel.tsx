import type { FormEvent, ReactNode } from 'react';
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
  const activeClient = useChatStore((state) =>
    state.clients.find((c) => c.id === state.activeClientId) ?? null
  );
  const workspaceData = useChatStore((state) => state.workspaceData);
  const [isArtifactSectionOpen, setIsArtifactSectionOpen] = useState(true);
  const [isVoucherReportOpen, setIsVoucherReportOpen] = useState(true);
  const scopeId = activeClientId ?? activeGeneralConversationId ?? 'unscoped';
  const artifacts = useArtifactStore((state) => state.artifacts.filter((artifact) => artifact.scopeId === scopeId));
  const displayArtifacts = artifacts;

  if (!report && !displayArtifacts.length) {
    return (
      <aside className="report-panel output-overview-panel" aria-label="产出栏">
        <CollapsiblePanelBlock
          title="产出文档"
          meta="暂无"
          isOpen={isArtifactSectionOpen}
          onToggle={() => setIsArtifactSectionOpen((open) => !open)}
        >
          <ArtifactSection artifacts={displayArtifacts} />
        </CollapsiblePanelBlock>
      </aside>
    );
  }

  return (
    <aside className="report-panel">
      {report ? (
        <CollapsiblePanelBlock
          title="凭证检查"
          meta={`${report.score}/100`}
          isOpen={isVoucherReportOpen}
          onToggle={() => setIsVoucherReportOpen((open) => !open)}
        >
          <VoucherReportSection />
        </CollapsiblePanelBlock>
      ) : null}
      <CollapsiblePanelBlock
        title="产出文档"
        meta={displayArtifacts.length ? `${displayArtifacts.length} 个` : '暂无'}
        isOpen={isArtifactSectionOpen}
        onToggle={() => setIsArtifactSectionOpen((open) => !open)}
      >
        <ArtifactSection artifacts={displayArtifacts} />
      </CollapsiblePanelBlock>
    </aside>
  );
}

function CollapsiblePanelBlock({
  title,
  meta,
  isOpen,
  onToggle,
  children
}: {
  title: string;
  meta?: string;
  isOpen: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section className="panel-block collapsible-panel-block">
      <button type="button" className="panel-collapse-title" aria-expanded={isOpen} onClick={onToggle}>
        <span>{title}</span>
        <span className="panel-collapse-meta">
          {meta ? <small>{meta}</small> : null}
          <span className="output-product-chevron" aria-hidden="true">
            ▾
          </span>
        </span>
      </button>
      {isOpen ? <div className="panel-collapse-body">{children}</div> : null}
    </section>
  );
}

function VoucherReportSection() {
  const report = useChatStore((state) => state.activeReport);
  const updateFindingStatus = useChatStore((state) => state.updateFindingStatus);
  const activeModelId = useChatStore((state) => state.activeModelId);
  const [showMarkdownPreview, setShowMarkdownPreview] = useState(false);
  const [aiSummary, setAiSummary] = useState('');
  const [aiSummaryLoading, setAiSummaryLoading] = useState(false);

  async function generateAiSummary() {
    if (!report?.findings.length) return;
    setAiSummaryLoading(true);
    setAiSummary('');
    try {
      const findingsText = report.findings
        .map((f, i) =>
          `${i + 1}. [${f.severity}] ${f.title || f.rule_name}：${f.evidence.join('；')}（建议：${f.recommendation || '无'}）`
        )
        .join('\n');
      const prompt = `以下是一份凭证检查报告的所有问题清单，请帮我做归纳分析：

${findingsText}

请严格基于以上数据回答（不要编造任何未提及的内容）：
1. 这些问题之间是否存在关联，或者说共同指向了哪个业务环节的问题？
2. 哪些问题是最需要优先处理的（请排序并说明理由）？
3. 有没有哪些问题是重复的、可以统一处理的？
4. 整体来看，这份账目最大的风险点在哪里？
5. 用不超过100字给老板一个一句话总结。

请在回答末尾注明「⚠ 以上分析由 AI 生成，请以人工复核为准。」`;

      const result = await window.voucherAI.askModel({
        modelId: activeModelId,
        taskType: 'audit-review',
        prompt,
        history: [],
        context: {},
      });
      const raw = result.answer || 'AI 未返回有效结果。';
      // 去除思考标记
      const clean = raw
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/```thinking[\s\S]*?```/gi, '')
        .trim();
      setAiSummary(clean || raw);
    } catch (err) {
      setAiSummary(`生成失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setAiSummaryLoading(false);
    }
  }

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

      {report.findings.length > 0 ? (
        <div className="ai-summary-section">
          <button
            type="button"
            className="finding-action-button"
            disabled={aiSummaryLoading}
            onClick={() => void generateAiSummary()}
          >
            {aiSummaryLoading ? '🤖 AI 分析中…' : '🤖 AI 总结分析'}
          </button>
          {aiSummary ? (
            <div className="ai-summary-result">
              <div className="ai-summary-content">
                {aiSummary.split('\n').map((line, i) => (
                  <p key={i}>{line}</p>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {report.markdown_report ? (
        <div className="report-preview-toggle">
          <button
            type="button"
            className="finding-action-button subtle"
            aria-expanded={showMarkdownPreview}
            onClick={() => setShowMarkdownPreview((open) => !open)}
          >
            {showMarkdownPreview ? '收起报告预览' : '📄 查看通俗报告'}
          </button>
        </div>
      ) : null}

      {showMarkdownPreview && report.markdown_report ? (
        <div className="markdown-report-preview">
          <MarkdownContent content={report.markdown_report} />
        </div>
      ) : null}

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

      {report.findings.length > 0 ? (
        <RuleEffectivenessSummary findings={report.findings} />
      ) : null}
    </section>
  );
}

/** 规则效果汇总 —— 每规则触发次数、确认率 */
function RuleEffectivenessSummary({ findings }: { findings: Finding[] }) {
  const [expanded, setExpanded] = useState(false);
  const ruleStats = useMemo(() => {
    const map: Record<string, { total: number; confirmed: number; ignored: number; open: number }> = {};
    for (const f of findings) {
      const ruleId = f.rule_id || 'unknown';
      if (!map[ruleId]) map[ruleId] = { total: 0, confirmed: 0, ignored: 0, open: 0 };
      map[ruleId].total++;
      if (f.status === 'confirmed') map[ruleId].confirmed++;
      else if (f.status === 'ignored') map[ruleId].ignored++;
      else map[ruleId].open++;
    }
    return Object.entries(map).sort((a, b) => b[1].total - a[1].total);
  }, [findings]);

  return (
    <div className="rule-effectiveness">
      <button className="panel-title rule-effect-title" onClick={() => setExpanded((v) => !v)}>
        <span>规则效果</span>
        <small>{expanded ? '收起' : '展开'}</small>
      </button>
      {expanded ? (
        <div className="rule-effect-table">
          {ruleStats.map(([ruleId, stats]) => {
            const confirmRate = stats.total > 0 ? Math.round((stats.confirmed / stats.total) * 100) : 0;
            const barColor = confirmRate >= 80 ? 'var(--green)' : confirmRate >= 40 ? 'var(--amber)' : 'var(--muted)';
            return (
              <div className="rule-effect-row" key={ruleId}>
                <code className="rule-effect-id">{ruleId}</code>
                <div className="rule-effect-bar-wrapper">
                  <div className="rule-effect-bar" style={{ width: `${confirmRate}%`, background: barColor }} />
                </div>
                <span className="rule-effect-percent">{confirmRate}%</span>
                <span className="rule-effect-detail">
                  {stats.confirmed}确认 / {stats.ignored}忽略 / {stats.open}待处理
                </span>
              </div>
            );
          })}
          <p className="rule-effect-hint">确认率 = 确认为真实问题的比例。高确认率说明规则命中准确，低确认率可能需要调整阈值或豁免。</p>
        </div>
      ) : null}
    </div>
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
  const [isAiExplanationOpen, setIsAiExplanationOpen] = useState(false);
  const [isDeepAnalysisOpen, setIsDeepAnalysisOpen] = useState(false);
  const [deepAnalysisLoading, setDeepAnalysisLoading] = useState(false);
  const [deepAnalysisContent, setDeepAnalysisContent] = useState('');
  const [isWaiverOpen, setIsWaiverOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [operator, setOperator] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const currentModelId = useChatStore((s) => s.activeModelId);
  const clientForAnalysis = useChatStore((s) =>
    s.clients.find((c) => c.id === s.activeClientId) ?? null
  );

  async function runDeepAnalysis() {
    if (deepAnalysisLoading) return;
    setDeepAnalysisLoading(true);
    setDeepAnalysisContent('');
    setIsDeepAnalysisOpen(true);
    try {
      const findingData = [
        `规则：${finding.rule_id} ${finding.rule_name}`,
        `严重程度：${finding.severity}`,
        `凭证号：${finding.voucher_no ?? '-'}`,
        `凭证日期：${finding.voucher_date ?? '-'}`,
        `科目：${finding.account_name ?? '-'}`,
        `金额：${finding.amount ?? '-'}`,
        `证据：${(finding.evidence ?? []).join('；')}`,
        `计算过程：${finding.calculation ?? '-'}`,
        `规则建议：${finding.recommendation ?? '-'}`,
      ].join('\n');

      const prompt = `以下是一条凭证检查发现的问题，请做深度分析：\n\n${findingData}\n\n请从以下角度分析（严格基于以上数据，不得编造任何事实）：\n1. 问题本质：为什么规则引擎会标记这个问题？背后的会计逻辑是什么？\n2. 业务场景：什么情况下会出现这类问题？请给出1-2个真实业务例子。\n3. 改进分录：如果需要修正，应如何做账（借什么/贷什么），金额如何确定。\n4. 风险提示：如果不处理这个问题，可能导致什么后果（税务/审计/内控角度）。\n\n请用中文回答，条理清晰，每条不超过150字。`;

      const result = await window.voucherAI.askModel({
        modelId: currentModelId,
        taskType: 'audit-review',
        prompt,
        history: [],
        context: {
          clientName: clientForAnalysis?.name,
          industry: clientForAnalysis?.industry,
          taxpayerType: clientForAnalysis?.taxpayerType,
          accountingStandard: clientForAnalysis?.accountingStandard,
        }
      });
      setDeepAnalysisContent(result.answer);
    } catch (err) {
      setDeepAnalysisContent(`分析失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDeepAnalysisLoading(false);
    }
  }

  const handled = ['confirmed', 'ignored', 'waived'].includes(finding.status);

  async function handleExportBalanceBreakdown() {
    const wd = useChatStore.getState().workspaceData;
    const clientId = useChatStore.getState().activeClientId;
    const client = useChatStore.getState().clients.find((c) => c.id === clientId);
    if (!clientId || !client) return;
    const balanceFile = wd[clientId]?.files?.find((f) => f.type === 'balance');
    if (!balanceFile) {
      alert('未找到科目余额表文件。');
      return;
    }
    try {
      const result = await window.voucherAI.exportBalanceBreakdown({
        balanceFilePath: balanceFile.path,
        industry: client.industry
      });
      if (!result.ok) {
        alert(result.message ?? '导出失败');
      }
    } catch (err) {
      alert(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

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
        {finding.rule_id === 'L3-ANOM-R001' ? (
          <button
            type="button"
            className="finding-action-button subtle"
            onClick={() => void handleExportBalanceBreakdown()}
          >
            📊 导出恒等式明细
          </button>
        ) : null}
        {finding.ai_explanation ? (
          <button
            type="button"
            className="finding-action-button subtle"
            aria-expanded={isAiExplanationOpen}
            onClick={() => setIsAiExplanationOpen((open) => !open)}
          >
            {isAiExplanationOpen ? '收起解释' : 'AI 解读'}
          </button>
        ) : null}
        <button
          type="button"
          className={`finding-action-button ${deepAnalysisLoading ? 'loading' : ''}`}
          disabled={deepAnalysisLoading}
          onClick={() => (isDeepAnalysisOpen ? setIsDeepAnalysisOpen(false) : runDeepAnalysis())}
        >
          {deepAnalysisLoading ? '分析中…' : isDeepAnalysisOpen ? '收起深度分析' : '🤖 AI 深度分析'}
        </button>
        {isDeepAnalysisOpen && deepAnalysisContent ? (
          <button
            type="button"
            className="finding-action-button subtle"
            onClick={() => { setDeepAnalysisContent(''); setDeepAnalysisLoading(false); }}
          >
            清除
          </button>
        ) : null}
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
      {isAiExplanationOpen && finding.ai_explanation ? (
        <div className="finding-ai-explanation">
          <div className="ai-explanation-headline">
            <span className="ai-badge">🤖 AI 解读</span>
            <strong>{finding.ai_explanation.headline}</strong>
          </div>
          <div className="ai-explanation-body">
            <p>{finding.ai_explanation.explanation}</p>
          </div>
          <div className="ai-explanation-suggestion">
            <strong>建议：</strong>
            <span>{finding.ai_explanation.suggestion}</span>
          </div>
          {finding.ai_explanation.ai_generated ? (
            <small className="ai-disclaimer">⚠ 此解释由 AI 生成，请以人工复核为准</small>
          ) : (
            <small className="ai-disclaimer template-based">此解释由规则模板生成，未涉及 AI 自由创作</small>
          )}
        </div>
      ) : null}
      {isDeepAnalysisOpen ? (
        <div className="finding-ai-explanation deep-analysis">
          <div className="ai-explanation-headline">
            <span className="ai-badge">🧠 AI 深度分析</span>
            <strong>由大模型实时生成</strong>
          </div>
          <div className="ai-explanation-body">
            {deepAnalysisLoading ? (
              <p className="deep-analysis-loading">⏳ 正在调用 AI 进行分析…</p>
            ) : deepAnalysisContent ? (
              <div style={{ whiteSpace: 'pre-wrap' }}>{deepAnalysisContent}</div>
            ) : null}
          </div>
          {deepAnalysisContent ? (
            <small className="ai-disclaimer">⚠ 以上分析由 AI 实时生成，请以人工复核为准。AI 可能基于凭证数据进行推理，但最终判断应由专业会计人员做出。</small>
          ) : null}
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

function ArtifactSection({ artifacts }: { artifacts: GeneratedArtifact[] }) {
  const [openError, setOpenError] = useState('');
  const [contextMenu, setContextMenu] = useState<{ artifactId: string; x: number; y: number } | null>(null);
  const removeArtifact = useArtifactStore((state) => state.removeArtifact);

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

  function handleContextMenu(artifactId: string, event: React.MouseEvent) {
    event.preventDefault();
    setContextMenu({ artifactId, x: event.clientX, y: event.clientY });
  }

  const menuArtifact = contextMenu ? artifacts.find((a) => a.id === contextMenu.artifactId) : null;

  return (
    <div className="artifact-panel-block" onClick={() => setContextMenu(null)}>
      {artifacts.length ? (
        <>
          <div className="artifact-list">
            {artifacts.map((artifact) => (
              <div
                className="artifact-item"
                key={artifact.id}
                onDoubleClick={() => void openWithLocalApp(artifact)}
                onContextMenu={(e) => handleContextMenu(artifact.id, e)}
                title="右击查看更多操作"
              >
                <span className="artifact-item-copy">
                  <strong>{artifact.title}</strong>
                  <span>{artifactTypeLabel(artifact.type)} · {new Date(artifact.createdAt).toLocaleTimeString()}</span>
                </span>
              </div>
            ))}
          </div>
          {openError ? <div className="artifact-open-error">{openError}</div> : null}
        </>
      ) : (
        <div className="empty-artifact-note">当前上下文还没有文档产出。</div>
      )}

      {contextMenu && menuArtifact ? (
        <div
          className="artifact-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button onClick={async () => {
            setContextMenu(null);
            let targetPath = menuArtifact.path;
            if (!targetPath) {
              // 先保存，获取文件路径
              const result = await window.voucherAI.saveArtifact({
                title: menuArtifact.title,
                type: menuArtifact.type,
                content: menuArtifact.content,
                skipOpen: true,
              });
              targetPath = result.path;
            }
            if (targetPath) {
              // 打开文件所在文件夹
              const dir = targetPath.replace(/[\\/][^\\/]+$/, '');
              void window.voucherAI.openPath(dir);
            }
          }}>
            <IconFolder />
            <span>查看路径</span>
          </button>
          <button className="danger" onClick={() => {
            setContextMenu(null);
            removeArtifact(menuArtifact.id);
          }}>
            <IconTrash />
            <span>删除文档</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

function IconFolder() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M3 6h7l2 2h9v10H3z" />
    </svg>
  );
}

function IconTrash() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M5 6h14l-1 15H6L5 6zM9 3h6v3H9z" strokeLinejoin="round" />
    </svg>
  );
}

function artifactTypeLabel(type: GeneratedArtifact['type']) {
  return type === 'html' ? 'HTML' : type === 'markdown' ? 'Markdown' : '文本';
}

/** 轻量级 Markdown 渲染器 —— 仅覆盖引擎报告用到的语法 */
function MarkdownContent({ content }: { content: string }) {
  const html = useMemo(() => renderMarkdownToHtml(content), [content]);
  return <div className="markdown-body" dangerouslySetInnerHTML={{ __html: html }} />;
}

function renderMarkdownToHtml(md: string): string {
  let html = md
    // 转义 HTML
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  // 代码块 ```...```
  html = html.replace(/```(\w*)\n([\s\S]*?)```/g, (_m, lang, code) => {
    const escaped = code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<pre><code class="language-${lang || 'text'}">${escaped}</code></pre>`;
  });

  // 行内代码 `...`
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');

  // 粗体 **...**
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

  // Headers (must be after escaping)
  html = html.replace(/^#### (.+)$/gm, '<h4>$1</h4>');
  html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/^## (.+)$/gm, '<h2>$1</h2>');
  html = html.replace(/^# (.+)$/gm, '<h1>$1</h1>');

  // 无序列表
  html = html.replace(/^- (.+)$/gm, '<li>$1</li>');
  html = html.replace(/((?:<li>.*<\/li>\n?)+)/g, '<ul>$1</ul>');

  // 有序列表
  html = html.replace(/^\d+\. (.+)$/gm, '<li>$1</li>');
  // merge consecutive <li> blocks not already wrapped
  html = html.replace(/((?:<li>.*<\/li>\n?)+)/g, (match) => {
    if (match.includes('<ul>')) return match;
    return `<ol>${match}</ol>`;
  });

  // 段落：连续非空非标签行
  const lines = html.split('\n');
  const result: string[] = [];
  let inList = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (inList) { inList = false; }
      result.push('');
      continue;
    }
    // skip already-wrapped block elements
    if (/^<(h[1-4]|ul|ol|pre|table|li|\/)/.test(trimmed)) {
      result.push(trimmed);
      continue;
    }
    result.push(`<p>${trimmed}</p>`);
  }
  html = result.join('\n');

  return html;
}
