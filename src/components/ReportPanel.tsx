import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useMemo, useState } from 'react';
import { useArtifactStore } from '../stores/artifact-store';
import { useChatStore } from '../stores/chat-store';
import type { GeneratedArtifact, Severity } from '../types/api';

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
  const scopeId = activeClientId ?? activeGeneralConversationId ?? 'general';
  const artifacts = useArtifactStore((state) => state.artifacts.filter((artifact) => artifact.scopeId === scopeId));
  const activeArtifactId = useArtifactStore((state) => state.activeArtifactId);
  const setActiveArtifact = useArtifactStore((state) => state.setActiveArtifact);
  const activeArtifact = useMemo(
    () => artifacts.find((artifact) => artifact.id === activeArtifactId) ?? artifacts[0] ?? null,
    [activeArtifactId, artifacts]
  );

  if (!report && !artifacts.length) {
    return (
      <aside className="report-panel output-overview-panel" aria-label="产出栏">
        <OutputOverview artifacts={artifacts} />
      </aside>
    );
  }

  return (
    <aside className="report-panel">
      <OutputOverview artifacts={artifacts} />
      {report ? <VoucherReportSection /> : null}
      <ArtifactSection artifacts={artifacts} activeArtifact={activeArtifact} onSelect={setActiveArtifact} />
    </aside>
  );
}

function OutputOverview({ artifacts }: { artifacts: GeneratedArtifact[] }) {
  const [isProductOpen, setIsProductOpen] = useState(true);

  return (
    <section className="output-overview">
      <div className="output-overview-title">概览</div>
      <div className="output-product-block">
        <button
          type="button"
          className="output-product-title"
          aria-expanded={isProductOpen}
          onClick={() => setIsProductOpen((open) => !open)}
        >
          <span>产物</span>
          <span className="output-product-chevron" aria-hidden="true">
            ▾
          </span>
        </button>
        <div hidden={!isProductOpen}>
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
  if (!report) {
    return null;
  }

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
        <div className="panel-title">证据链问题</div>
        {report.findings.length ? (
          report.findings.map((finding) => (
            <article className="finding-card" key={finding.finding_id}>
              <div className="finding-head">
                <span className={`severity-pill ${finding.severity.toLowerCase()}`}>{finding.severity}</span>
                <strong>{finding.rule_name}</strong>
              </div>
              <p>{finding.calculation}</p>
              <small>{finding.recommendation}</small>
            </article>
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
