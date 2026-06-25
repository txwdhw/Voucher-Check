import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useChatStore } from '../stores/chat-store';

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}m${s.toString().padStart(2, '0')}s` : `${s}s`;
}

function fileIcon(ext: string): { label: string; color: string } {
  const e = ext.toLowerCase();
  if (e === 'xlsx' || e === 'xls' || e === 'csv') return { label: 'XLS', color: '#1e8c5e' };
  if (e === 'docx' || e === 'doc') return { label: 'DOC', color: '#2b7cd3' };
  if (e === 'pdf') return { label: 'PDF', color: '#d93838' };
  if (e === 'txt' || e === 'md') return { label: 'TXT', color: '#6b7280' };
  if (e === 'png' || e === 'jpg' || e === 'jpeg' || e === 'gif' || e === 'webp') return { label: 'IMG', color: '#c2721e' };
  return { label: ext.slice(0, 3).toUpperCase() || 'FILE', color: '#6b7280' };
}

export function MessageList() {
  const { messages, progress, isRunning } = useChatStore();
  const latestRef = useRef<HTMLDivElement>(null);
  const showTyping = isRunning && !progress;
  const [streamStartTime, setStreamStartTime] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);

  // 追踪流式开始时间
  useEffect(() => {
    if (isRunning && !streamStartTime) {
      setStreamStartTime(Date.now());
      setElapsed(0);
    }
    if (!isRunning && streamStartTime) {
      setStreamStartTime(null);
    }
  }, [isRunning, streamStartTime]);

  // 每秒更新计时器
  useEffect(() => {
    if (!isRunning || !streamStartTime) return;
    const timer = setInterval(() => {
      setElapsed(Math.floor((Date.now() - streamStartTime) / 1000));
    }, 200);
    return () => clearInterval(timer);
  }, [isRunning, streamStartTime]);

  useEffect(() => {
    latestRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, progress?.percent, showTyping]);

  return (
    <div className="message-list">
      {!messages.length && !showTyping && !progress ? (
        <article className="message assistant prompt-message">
          <div className="message-role">AI</div>
          <div className="message-body">
            <div className="markdown-body">
              <p>请问有什么可以帮你的？</p>
            </div>
          </div>
        </article>
      ) : null}

      {messages.map((message, index) => {
        const isLastAssistant = index === messages.length - 1 && message.role === 'assistant' && Boolean(message.content);
        return (
        <article
          className={`message ${message.role}${isRunning && isLastAssistant ? ' streaming' : ''}`}
          key={message.id}
        >
          <div className="message-role">
            {formatRole(message.role)}
            {isRunning && isLastAssistant && elapsed > 0 ? (
              <span className="stream-timer">{formatElapsed(elapsed)}</span>
            ) : null}
          </div>
          <div className="message-body">
            <MessageContent role={message.role} content={message.content} isStreaming={isLastAssistant && isRunning} />
            {message.images?.length ? (
              <div className="message-images">
                {message.images.map((img, i) => (
                  <div
                    key={i}
                    className="message-image-item"
                    title="点击查看原图"
                    onClick={() => {
                      const win = window.open('', '_blank', 'width=800,height=600');
                      if (win) {
                        win.document.write(
                          `<img src="${img}" style="max-width:100%;max-height:100vh;display:block;margin:auto;" alt="原图" />`
                        );
                      }
                    }}
                  >
                    <img src={img} alt={`图片 ${i + 1}`} loading="lazy" />
                  </div>
                ))}
              </div>
            ) : null}
            {message.files?.length ? (
              <div className="file-stack">
                {message.files.map((file) => {
                  const icon = fileIcon(file.extension);
                  return (
                    <div
                      className="file-thumb"
                      key={file.path}
                      title={`双击打开：${file.name}`}
                      onDoubleClick={() => window.voucherAI.openPath(file.path)}
                    >
                      <span className="file-thumb-icon" style={{ background: icon.color }}>
                        {icon.label}
                      </span>
                      <span className="file-thumb-info">
                        <strong>{file.name}</strong>
                        <small>{formatSize(file.size)}</small>
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : null}
            {message.report ? (
              <div className="report-summary">
                <strong>检查摘要</strong>
                <span>高风险 {message.report.issues_by_severity.HIGH}</span>
                <span>中风险 {message.report.issues_by_severity.MEDIUM}</span>
                <span>低风险 {message.report.issues_by_severity.LOW}</span>
              </div>
            ) : null}
          </div>
        </article>
        );
      })}

      {showTyping ? (
        <article className="message assistant typing-message">
          <div className="message-role">AI</div>
          <div className="message-body">
            <div className="typing-dots" aria-label="AI 正在思考">
              <span />
              <span />
              <span />
            </div>
          </div>
        </article>
      ) : null}

      {progress ? (
        <article className="message system">
          <div className="message-role">进度</div>
          <div className="message-body">
            <div className="progress-row">
              <span>{progress.stage}</span>
              <strong>{progress.percent}%</strong>
            </div>
            <div className="progress-track">
              <div style={{ width: `${progress.percent}%` }} />
            </div>
            <p>{progress.message}</p>
          </div>
        </article>
      ) : null}
      <div ref={latestRef} />
    </div>
  );
}

function MessageContent({ role, content, isStreaming }: { role: 'assistant' | 'user' | 'system'; content: string; isStreaming?: boolean }) {
  const parsed = role === 'assistant' ? splitThinkingContent(content) : { answer: content, thinking: [], thinkingInProgress: false };

  return (
    <>
      {parsed.thinking.length ? (
        <details className="thinking-details" open={parsed.thinkingInProgress}>
          <summary>思考过程{parsed.thinkingInProgress ? '...' : ''}</summary>
          <div className="markdown-body thinking-body">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{parsed.thinking.join('\n\n---\n\n')}</ReactMarkdown>
          </div>
        </details>
      ) : null}
      {parsed.answer ? (
        <div className="markdown-body">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{parsed.answer}</ReactMarkdown>
        </div>
      ) : null}
    </>
  );
}

function splitThinkingContent(content: string) {
  const thinking: string[] = [];
  let thinkingInProgress = false;

  // 1. 检测未闭合的 <think>（思考进行中）
  const lastOpen = content.lastIndexOf('<think>');
  const lastClose = content.lastIndexOf('</think>');
  let remaining = content;

  if (lastOpen > lastClose) {
    // 有未闭合的 think 块 → 思考还在进行
    const partial = remaining.slice(lastOpen + 7);
    thinking.push(partial.trim());
    thinkingInProgress = true;
    remaining = remaining.slice(0, lastOpen);
  }

  // 2. 提取已闭合的 <think>...</think> 块
  let answer = remaining
    .replace(/<think>([\s\S]*?)<\/think>/gi, (_match: string, captured: string) => {
      thinking.unshift(captured.trim());
      return ' ';
    })
    .replace(/```thinking\s*([\s\S]*?)```/gi, (_match: string, captured: string) => {
      thinking.unshift(captured.trim());
      return ' ';
    });

  // 3. 提取标签化的思考/结论
  const labelled = answer.match(
    /(?:^|\n)\s*(?:思考过程|推理过程|分析过程)[:：]\s*([\s\S]*?)(?=\n\s*(?:最终结论|结论|正文|方案)[:：]|\n#|\n##|$)/i
  );
  if (labelled?.[1]) {
    thinking.push(labelled[1].trim());
    answer = answer.replace(labelled[0], '\n');
  }

  answer = answer.replace(/^\s*(?:最终结论|结论|正文|方案)[:：]\s*/im, '').trim();
  return {
    answer,
    thinking: thinking.filter(Boolean),
    thinkingInProgress
  };
}

function formatRole(role: 'assistant' | 'user' | 'system') {
  if (role === 'assistant') {
    return 'AI';
  }
  if (role === 'system') {
    return '系统';
  }
  return '我';
}

function formatSize(size: number) {
  if (size < 1024 * 1024) {
    return `${Math.max(1, Math.round(size / 1024))} KB`;
  }
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}
