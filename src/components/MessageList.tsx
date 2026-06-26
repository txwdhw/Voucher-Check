import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useChatStore } from '../stores/chat-store';

// file-icon-vectors vivid set (raw inline to preserve <style> blocks)
import icoXlsx from 'file-icon-vectors/dist/icons/vivid/xlsx.svg?raw';
import icoXls from 'file-icon-vectors/dist/icons/vivid/xls.svg?raw';
import icoCsv from 'file-icon-vectors/dist/icons/vivid/csv.svg?raw';
import icoDocx from 'file-icon-vectors/dist/icons/vivid/docx.svg?raw';
import icoDoc from 'file-icon-vectors/dist/icons/vivid/doc.svg?raw';
import icoPdf from 'file-icon-vectors/dist/icons/vivid/pdf.svg?raw';
import icoPng from 'file-icon-vectors/dist/icons/vivid/png.svg?raw';
import icoJpg from 'file-icon-vectors/dist/icons/vivid/jpg.svg?raw';
import icoJpeg from 'file-icon-vectors/dist/icons/vivid/jpeg.svg?raw';
import icoGif from 'file-icon-vectors/dist/icons/vivid/gif.svg?raw';
import icoWebp from 'file-icon-vectors/dist/icons/vivid/webp.svg?raw';
import icoSvg from 'file-icon-vectors/dist/icons/vivid/svg.svg?raw';
import icoTxt from 'file-icon-vectors/dist/icons/vivid/txt.svg?raw';
import icoMd from 'file-icon-vectors/dist/icons/vivid/md.svg?raw';
import icoPpt from 'file-icon-vectors/dist/icons/vivid/ppt.svg?raw';
import icoZip from 'file-icon-vectors/dist/icons/vivid/zip.svg?raw';
import icoRar from 'file-icon-vectors/dist/icons/vivid/rar.svg?raw';
import icoBlank from 'file-icon-vectors/dist/icons/vivid/blank.svg?raw';


// 净化 SVG：提取 <style> 中的色值转为行内 fill，消除跨图标 CSS 类名冲突
function sanitizeSvg(raw: string): string {
  const styleMatch = raw.match(/<style>([^<]*)<\/style>/);
  if (!styleMatch) return raw;
  const css = styleMatch[1];
  const classFills: Record<string, string> = {};
  const re = /\.(st\d+)\s*\{[^}]*fill\s*:\s*([^;}]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    classFills[m[1]] = m[2].trim();
  }
  let result = raw.replace(/<style>[^<]*<\/style>/g, '');
  result = result.replace(/\bid="Layer_1"\s*/g, '');
  for (const [cls, fill] of Object.entries(classFills)) {
    result = result.replace(new RegExp('class="' + cls + '"', 'g'), 'fill="' + fill + '"');
  }
  return result;
}

const fileIconMap: Record<string, string> = {
  xlsx: icoXlsx, xls: icoXls, csv: icoCsv,
  docx: icoDocx, doc: icoDoc,
  pdf: icoPdf,
  png: icoPng, jpg: icoJpg, jpeg: icoJpeg, gif: icoGif, webp: icoWebp, svg: icoSvg, bmp: icoPng,
  txt: icoTxt, md: icoMd,
  ppt: icoPpt, pptx: icoPpt,
  zip: icoZip, rar: icoRar, '7z': icoZip, gz: icoZip,
};

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}m${s.toString().padStart(2, '0')}s` : `${s}s`;
}

function fileIconMarkup(ext: string): string {
  const key = ext.replace(/^\./, '').toLowerCase();
  return sanitizeSvg(fileIconMap[key] ?? icoBlank);
}

export function MessageList() {
  const { messages, progress, isRunning } = useChatStore();
  const latestRef = useRef<HTMLDivElement>(null);
  const isAiResponding = isRunning && !progress;
  const hasActiveAssistantMessage =
    messages[messages.length - 1]?.role === 'assistant' && Boolean(messages[messages.length - 1]?.content);
  const showTyping = isAiResponding && !hasActiveAssistantMessage;
  const [runStartTime, setRunStartTime] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [completedDurations, setCompletedDurations] = useState<Record<string, number>>({});

  // 追踪 AI 思考/流式输出的完整耗时，包括首 token 前的等待时间。
  useEffect(() => {
    if (isAiResponding && !runStartTime) {
      setRunStartTime(Date.now());
      setElapsed(0);
    }
    if (!isAiResponding && runStartTime) {
      const duration = Math.max(1, Math.ceil((Date.now() - runStartTime) / 1000));
      const lastAssistant = [...messages].reverse().find((message) => message.role === 'assistant' && message.content);
      if (lastAssistant) {
        setCompletedDurations((current) => ({ ...current, [lastAssistant.id]: duration }));
      }
      setRunStartTime(null);
    }
  }, [isAiResponding, messages, runStartTime]);

  // 高频一点更新，避免 0s 到 1s 的切换显得卡顿。
  useEffect(() => {
    if (!isAiResponding || !runStartTime) return;
    const timer = setInterval(() => {
      setElapsed(Math.floor((Date.now() - runStartTime) / 1000));
    }, 200);
    return () => clearInterval(timer);
  }, [isAiResponding, runStartTime]);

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
        const completedDuration = completedDurations[message.id];
        return (
        <article
          className={`message ${message.role}${isAiResponding && isLastAssistant ? ' streaming' : ''}`}
          key={message.id}
        >
          <div className="message-role">
            {formatRole(message.role)}
          </div>
          <div className="message-body">
            <MessageContent role={message.role} content={message.content} isStreaming={isLastAssistant && isAiResponding} />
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
                {message.files.map((file) => (
                  <div
                    className="file-thumb"
                    key={file.path}
                    title={`双击打开：${file.name}`}
                    onDoubleClick={() => window.voucherAI.openPath(file.path)}
                  >
                    <span className="file-thumb-icon" dangerouslySetInnerHTML={{ __html: fileIconMarkup(file.extension) }} />
                    <span className="file-thumb-info">
                      <strong>{file.name}</strong>
                      <small>{formatSize(file.size)}</small>
                    </span>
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
          {isAiResponding && isLastAssistant ? (
            <div className="message-duration">思考时长 {formatElapsed(elapsed)}</div>
          ) : completedDuration ? (
            <div className="message-duration">思考时长 {formatElapsed(completedDuration)}</div>
          ) : null}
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
          <div className="message-duration">思考时长 {formatElapsed(elapsed)}</div>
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
