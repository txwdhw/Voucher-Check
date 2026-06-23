import { useEffect, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useChatStore } from '../stores/chat-store';

export function MessageList() {
  const { messages, progress, isRunning } = useChatStore();
  const latestRef = useRef<HTMLDivElement>(null);
  const showTyping = isRunning && !progress;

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
        const isLastAssistant = index === messages.length - 1 && message.role === 'assistant' && message.content;
        return (
        <article
          className={`message ${message.role}${isRunning && isLastAssistant ? ' streaming' : ''}`}
          key={message.id}
        >
          <div className="message-role">{formatRole(message.role)}</div>
          <div className="message-body">
            <MessageContent role={message.role} content={message.content} />
            {message.files?.length ? (
              <div className="file-stack">
                {message.files.map((file) => (
                  <div className="file-chip" key={file.path}>
                    <span>{file.name}</span>
                    <small>{formatSize(file.size)}</small>
                  </div>
                ))}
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

function MessageContent({ role, content }: { role: 'assistant' | 'user' | 'system'; content: string }) {
  const parsed = role === 'assistant' ? splitThinkingContent(content) : { answer: content, thinking: [] };

  return (
    <>
      {parsed.answer ? (
        <div className="markdown-body">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{parsed.answer}</ReactMarkdown>
        </div>
      ) : null}
      {parsed.thinking.length ? (
        <details className="thinking-details">
          <summary>思考过程</summary>
          <div className="markdown-body thinking-body">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{parsed.thinking.join('\n\n---\n\n')}</ReactMarkdown>
          </div>
        </details>
      ) : null}
    </>
  );
}

function splitThinkingContent(content: string) {
  const thinking: string[] = [];
  let answer = content
    .replace(/<think>([\s\S]*?)<\/think>/gi, (_match, captured: string) => {
      thinking.push(captured.trim());
      return '\n';
    })
    .replace(/```thinking\s*([\s\S]*?)```/gi, (_match, captured: string) => {
      thinking.push(captured.trim());
      return '\n';
    });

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
    thinking: thinking.filter(Boolean)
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
