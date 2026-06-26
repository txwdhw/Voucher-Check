import { useEffect, useMemo, useRef, useState } from 'react';
import { useChatStore } from '../stores/chat-store';
import { useArtifactStore } from '../stores/artifact-store';
import { builtInModels, MODEL_DISPLAY, resolveModelForTask } from '../model-options';
import type { ArtifactType, FileInfo, ImportPreviewResult, ModelConfig } from '../types/api';

interface FilePromptContext {
  parts: string[];
  consumedMessageIds: string[];
}

export function InputBar({ onOpenSettings }: { onOpenSettings: () => void }) {
  const [draft, setDraft] = useState('');
  const [images, setImages] = useState<string[]>([]); // base64 images
  const [isCancelling, setIsCancelling] = useState(false);
  const [webSearchEnabled, setWebSearchEnabled] = useState(false);
  const [deepReasoningEnabled, setDeepReasoningEnabled] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const consumedFileMsgIds = useRef<Set<string>>(new Set());
  const streamCleanupRef = useRef<(() => void) | null>(null);
  const cancelRequestedRef = useRef(false);
  const pendingModelResolveRef = useRef<(() => void) | null>(null);
  const inputHistoryRef = useRef<string[]>([]);
  const activeFileContextRef = useRef<FilePromptContext | null>(null);
  const retryFileContextRef = useRef<FilePromptContext | null>(null);
  const modelBeforeDeepReasoningRef = useRef<string | null>(null);
  const {
    clients,
    activeClientId,
    activeGeneralConversationId,
    workspaceRoot,
    workspaceData,
    industry,
    isRunning,
    activeModelId,
    setActiveModelId,
    setFiles,
    addMessage,
    updateMessage,
    messages,
    setReport,
    setRunning,
    setProgress,
    activeReport,
    setActiveWorkspaceFolder,
    createGeneralConversation
  } = useChatStore();
  const activeClient = clients.find((client) => client.id === activeClientId) ?? null;
  const activeFolder = activeClientId ? workspaceData[activeClientId]?.folder : null;
  const files = activeClientId ? workspaceData[activeClientId]?.files ?? [] : [];
  const reportModel = resolveModelForTask(activeModelId, 'report-summary');
  const addArtifact = useArtifactStore((state) => state.addArtifact);
  const clearArtifacts = useArtifactStore((state) => state.clearArtifacts);
  const isInitialGeneralComposer = !activeClientId && messages.length === 0;

  function ensureClientSelected() {
    return Boolean(activeClientId);
  }

  function toggleDeepReasoning() {
    if (deepReasoningEnabled) {
      const previousModelId = modelBeforeDeepReasoningRef.current;
      modelBeforeDeepReasoningRef.current = null;
      setDeepReasoningEnabled(false);
      if (previousModelId && activeModelId === 'deepseek-v4-pro') {
        setActiveModelId(previousModelId);
      }
      return;
    }

    modelBeforeDeepReasoningRef.current = activeModelId;
    setDeepReasoningEnabled(true);
    if (activeModelId !== 'deepseek-v4-pro') {
      setActiveModelId('deepseek-v4-pro');
    }
  }

  function handleModelSelect(modelId: string) {
    if (deepReasoningEnabled) return;
    setActiveModelId(modelId);
  }

  function notifyReasoningModelLocked() {
    window.alert('当前已开启深度推理，模型已锁定为 DeepSeek V4 Pro。请先关闭深度推理，再切换其他模型。');
  }


  function focusTextareaSoon() {
    window.setTimeout(() => textareaRef.current?.focus(), 0);
  }

  function focusComposer(event: React.MouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (target.closest('button, select, textarea, input')) {
      return;
    }
    event.preventDefault();
    focusTextareaSoon();
  }

  async function selectAnalysisSource() {
    if (!activeClient) {
      addMessage({
        id: crypto.randomUUID(),
        role: 'assistant',
        content: '请先在左侧选择客户公司，再选择该客户空间下要分析的月份文件夹或凭证/报表文件。'
      });
      return;
    }

    const clientFolder =
      activeFolder ??
      (await window.voucherAI.ensureWorkspaceFolder({
        rootPath: workspaceRoot,
        clientName: activeClient.name,
        period: activeClient.period
      }));

    const source = await window.voucherAI.selectAnalysisSource({
      defaultPath: clientFolder.clientPath
    });
    if (!source) {
      return;
    }

    const analysisFolder = {
      ...clientFolder,
      periodPath: source.basePath,
      inputPath: source.basePath,
      outputPath: source.outputPath
    };
    setActiveWorkspaceFolder(analysisFolder);
    setFiles(source.files);
    addMessage({
      id: crypto.randomUUID(),
      role: 'user',
      content: source.files.length
        ? `已选择分析目录：${source.basePath}。识别到 ${source.files.length} 个凭证/报表文件，报告将输出到：${source.outputPath}`
        : `已选择分析目录：${source.basePath}，但没有识别到 .xls/.xlsx/.csv 文件。请重新选择月份文件夹或直接选择文件。`,
      files: source.files
    });
    if (source.files.length) {
      await previewSelectedFiles(source.files);
    }
  }

  async function selectDocuments() {
    const fileInfos = await window.voucherAI.selectDocuments();
    if (!fileInfos?.length) return;

    addMessage({
      id: crypto.randomUUID(),
      role: 'user',
      content: '',
      files: fileInfos,
    });
  }

  // ── 图片处理 ──

  function handlePaste(event: React.ClipboardEvent) {
    event.stopPropagation();
    const items = event.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        event.preventDefault();
        const file = item.getAsFile();
        if (file) readImageAsBase64(file);
      }
    }
  }

  function handleImageUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const files = event.target.files;
    if (!files) return;
    for (const file of files) {
      if (file.type.startsWith('image/')) readImageAsBase64(file);
    }
    event.target.value = ''; // 允许重复选择同一文件
  }

  function readImageAsBase64(file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      setImages(prev => [...prev, dataUrl]);
    };
    reader.readAsDataURL(file);
  }

  function removeImage(index: number) {
    setImages(prev => prev.filter((_, i) => i !== index));
  }

  function rememberInput(text: string) {
    if (!text) return;
    const history = inputHistoryRef.current;
    if (history[history.length - 1] !== text) {
      inputHistoryRef.current = [...history, text].slice(-20);
    }
  }

  function recallLastInput(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'ArrowUp' || draft.trim()) {
      return;
    }
    const lastInput = inputHistoryRef.current.at(-1);
    if (!lastInput) {
      return;
    }
    event.preventDefault();
    setDraft(lastInput);
    window.setTimeout(() => {
      const textarea = textareaRef.current;
      textarea?.focus();
      textarea?.setSelectionRange(lastInput.length, lastInput.length);
    }, 0);
  }

  function consumeFileContext(context: FilePromptContext | null) {
    for (const messageId of context?.consumedMessageIds ?? []) {
      consumedFileMsgIds.current.add(messageId);
    }
  }

  function retainActiveFileContextForRetry() {
    if (activeFileContextRef.current?.parts.length) {
      retryFileContextRef.current = activeFileContextRef.current;
    }
  }

  function clearActiveFileContext() {
    activeFileContextRef.current = null;
    retryFileContextRef.current = null;
  }

  async function sendMessage() {
    const text = draft.trim();
    const hasImages = images.length > 0;
    if (!text && !hasImages || isRunning) {
      return;
    }

    const scopeId = activeClientId ?? activeGeneralConversationId ?? createGeneralConversation();

    const displayText = text || (hasImages ? `[发送了 ${images.length} 张图片]` : '');
    const userMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: displayText,
      images: hasImages ? [...images] : undefined,
    } as const;
    const conversationHistory = buildModelHistory([...messages, userMessage]);

    addMessage(userMessage);
    rememberInput(text);
    setDraft('');
    // 将图片写入临时文件，避免 IPC 传输大 base64 数据丢失
    const imagePaths: string[] = [];
    for (const img of images) {
      try { imagePaths.push(await window.voucherAI.writeTempImage(img)); } catch { /* skip */ }
    }
    setImages([]);

    if (isClearConversationIntent(text)) {
      clearCurrentConversation();
      return;
    }

    if (isClearArtifactsIntent(text)) {
      clearCurrentArtifacts();
      return;
    }

    if (isGenerateReportIntent(text)) {
      await generateReportFromActive();
      return;
    }

    if (isVoucherAnalysisIntent(text)) {
      await runVoucherAnalysisFromMessage();
      return;
    }

    // 收集所有未被消费的文件消息中的文件（从末尾向前，遇到对话消息停止）
    let finalText = text;
    const fileContextParts = [...(retryFileContextRef.current?.parts ?? [])];
    const consumedMessageIds = [...(retryFileContextRef.current?.consumedMessageIds ?? [])];
    const pendingFiles: FileInfo[] = [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.files?.length && m.role === 'user' && !consumedFileMsgIds.current.has(m.id)) {
        pendingFiles.unshift(...m.files);
        consumedMessageIds.push(m.id);
      } else if (m.role === 'user' || m.role === 'assistant') {
        break;
      }
    }
    if (pendingFiles.length > 0) {
      const paths = pendingFiles.map(f => f.path);
      const contents = await window.voucherAI.readFileContent(paths);
      for (let i = 0; i < pendingFiles.length; i++) {
        if (contents[i]) {
          fileContextParts.push(`[文件: ${pendingFiles[i].name}]\n${contents[i]}\n[/文件]`);
        }
      }
    }
    activeFileContextRef.current = fileContextParts.length
      ? { parts: fileContextParts, consumedMessageIds }
      : null;
    if (fileContextParts.length > 0) {
      finalText = fileContextParts.join('\n') + '\n' + text;
    }

    await askModel(finalText, conversationHistory, scopeId, imagePaths.length ? imagePaths : undefined);
  }

  async function stopModelResponse() {
    if (!isRunning || isCancelling) {
      return;
    }
    cancelRequestedRef.current = true;
    retainActiveFileContextForRetry();
    setIsCancelling(true);
    try {
      streamCleanupRef.current?.();
      streamCleanupRef.current = null;
      pendingModelResolveRef.current?.();
      pendingModelResolveRef.current = null;
      await window.voucherAI.cancelModelStream();
    } finally {
      setRunning(false);
      setProgress(null);
      setIsCancelling(false);
      focusTextareaSoon();
    }
  }

  async function askModel(text: string, history: Array<{ role: 'user' | 'assistant'; content: string }>, scopeId: string | null, modelImages?: string[]) {
    const taskType = inferModelTaskType(text, Boolean(activeReport));
    const requestModelId = deepReasoningEnabled ? 'deepseek-v4-pro' : activeModelId;
    cancelRequestedRef.current = false;
    setRunning(true);

    // 提前生成 msgId（处理 preload 竞态：invoke 返回值可能比 chunk IPC 事件先到达），
    // 但不提前 addMessage——等待期间由 typing 动画提供反馈，首 token 到达时才创建气泡。
    const msgId = crypto.randomUUID();
    let messageCreated = false;

    try {
      await new Promise<void>((resolve, reject) => {
        pendingModelResolveRef.current = resolve;
        let fullContent = '';
        const cleanup = window.voucherAI.askModelStream(
          {
            modelId: requestModelId,
            taskType,
            prompt: text,
            images: modelImages?.length ? modelImages : undefined,
            options: {
              webSearch: webSearchEnabled,
              deepReasoning: deepReasoningEnabled,
            },
            history,
            context: {
              ...(activeClient
                ? {
                    clientName: activeClient.name,
                    period: activeClient.period,
                    industry,
                    taxpayerType: activeClient.taxpayerType,
                    accountingStandard: activeClient.accountingStandard,
                    entityType: activeClient.entityType,
                    report: activeReport,
                    dataSnapshotPath: activeFolder ? `${activeFolder.periodPath}/imported_data.json` : '',
                  }
                : {}),
            }
          },
          (chunk) => {
            if (cancelRequestedRef.current) return;
            fullContent += chunk;
            if (!messageCreated) {
              messageCreated = true;
              addMessage({ id: msgId, role: 'assistant', content: fullContent });
            } else {
              updateMessage(msgId, fullContent);
            }
          },
          (result) => {
            if (cancelRequestedRef.current) {
              setRunning(false);
              pendingModelResolveRef.current = null;
              resolve();
              return;
            }
            const finalAnswer = fullContent || result.answer || '模型未返回内容，请重试。';
            if (!messageCreated) {
              addMessage({ id: msgId, role: 'assistant', content: finalAnswer });
            } else {
              updateMessage(msgId, finalAnswer);
            }
            // 无论是否流式 chunk，都检查产出
            const artifact = buildArtifactCandidate(text, finalAnswer, scopeId ?? 'unscoped');
            if (artifact) {
              addArtifact(artifact);
              if (messageCreated) updateMessage(msgId, finalAnswer);
            }
            consumeFileContext(activeFileContextRef.current);
            clearActiveFileContext();
            setRunning(false);
            streamCleanupRef.current = null;
            pendingModelResolveRef.current = null;
            resolve();
          },
          (error) => {
            if (cancelRequestedRef.current) {
              setRunning(false);
              pendingModelResolveRef.current = null;
              resolve();
              return;
            }
            retainActiveFileContextForRetry();
            streamCleanupRef.current = null;
            if (!messageCreated) {
              addMessage({ id: msgId, role: 'assistant', content: `模型调用失败：${error}` });
            } else {
              updateMessage(msgId, `模型调用失败：${error}`);
            }
            setRunning(false);
            pendingModelResolveRef.current = null;
            resolve(); // 不 reject，让用户看到错误
          }
        );
        streamCleanupRef.current = cleanup;
      });
    } catch (error) {
      if (cancelRequestedRef.current) {
        setRunning(false);
        pendingModelResolveRef.current = null;
        return;
      }
      retainActiveFileContextForRetry();
      addMessage({ id: msgId, role: 'assistant', content: `模型调用失败：${error instanceof Error ? error.message : String(error)}` });
      setRunning(false);
      pendingModelResolveRef.current = null;
    }
  }

  async function runVoucherAnalysisFromMessage() {
    if (isRunning) {
      return;
    }

    if (!activeClient) {
      addMessage({
        id: crypto.randomUUID(),
        role: 'assistant',
        content: '请先在左侧选择客户公司，再选择该客户空间下要分析的月份文件夹或文件。'
      });
      return;
    }

    if (!files.length) {
      addMessage({
        id: crypto.randomUUID(),
        role: 'assistant',
        content: '请先点击回形针按钮，选择该客户空间下要分析的月份文件夹，或直接选择凭证/报表文件，然后再发送"凭证分析"。'
      });
      return;
    }

    const importPreview = await previewSelectedFiles(files, { silentSuccess: true });
    if (importPreview && !importPreview.ok) {
      const shouldContinue = window.confirm('导入预检发现错误，继续检查可能得到不可靠报告。是否仍然继续？');
      if (!shouldContinue) {
        addMessage({
          id: crypto.randomUUID(),
          role: 'assistant',
          content: '已取消检查。请先修正导入预检中的文件、字段或金额日期问题。'
        });
        return;
      }
    }

    setRunning(true);
    setProgress({
      task_id: 'task-ui',
      stage: '准备',
      message: `正在启动检查引擎，报告解释模型预选：${reportModel.model}`,
      percent: 5
    });

    try {
      const report = await window.voucherAI.runCheck({
        taskId: crypto.randomUUID(),
        files,
        industry,
        clientName: activeClient.shortName,
        taxpayerType: activeClient.taxpayerType,
        accountingStandard: activeClient.accountingStandard,
        entityType: activeClient.entityType,
        clientRuleOverrides: activeClient.ruleOverrides ?? [],
        dataSnapshotPath: activeFolder ? `${activeFolder.periodPath}/imported_data.json` : '',
        options: {
          enableLlmSummary: false,
          layers: ['L1', 'L2', 'L3']
        }
      });
      setReport(report);

      // 确保工作空间目录存在（但不写报告文件）
      const folder =
        activeFolder ??
        (await window.voucherAI.ensureWorkspaceFolder({
          rootPath: workspaceRoot,
          clientName: activeClient.name,
          period: activeClient.period
        }));
      setActiveWorkspaceFolder(folder);

      const highCount = report.issues_by_severity.HIGH ?? 0;
      const mediumCount = report.issues_by_severity.MEDIUM ?? 0;
      const lowCount = report.issues_by_severity.LOW ?? 0;
      const summaryMsgId = crypto.randomUUID();
      addMessage({
        id: summaryMsgId,
        role: 'assistant',
        content: `检查完成。发现 ${highCount} 个高风险、${mediumCount} 个中风险、${lowCount} 个低风险问题。正在生成智能摘要…`
      });

      // 自动调用 LLM 生成智能摘要
      if (highCount + mediumCount > 0) {
        try {
          const summaryPrompt = `请对以下凭证检查结果做一个简洁的总体摘要（100-200字）：\n评分：${report.score}/100\n高风险：${highCount}个\n中风险：${mediumCount}个\n低风险：${lowCount}个\n\n重点问题：\n${report.findings.filter(f => f.severity === 'HIGH' || f.severity === 'MEDIUM').slice(0, 5).map((f, i) => `${i+1}. [${f.severity}] ${f.rule_name}：${f.recommendation?.slice(0, 50) ?? ''}`).join('\n')}\n\n请说明：1) 整体评价 2) 最需关注的前3个问题 3) 建议的处理顺序。不要逐条复述，要提炼归纳。`;

          const result = await window.voucherAI.askModel({
            modelId: activeModelId,
            taskType: 'audit-review',
            prompt: summaryPrompt,
            history: [],
            context: {
              clientName: activeClient?.name,
              period: activeClient?.period,
              industry,
              taxpayerType: activeClient?.taxpayerType,
              accountingStandard: activeClient?.accountingStandard,
              entityType: activeClient?.entityType,
              report,
            }
          });

          updateMessage(summaryMsgId, `检查完成。${result.answer}\n\n---\n如需查看详细报告，请输入「生成检查报告」。如需逐条复核，请在右侧报告面板中操作。`);
        } catch {
          updateMessage(summaryMsgId, `检查完成。发现 ${highCount} 个高风险、${mediumCount} 个中风险、${lowCount} 个低风险问题。如需查看详细报告，请输入「生成检查报告」。`);
        }
      } else {
        updateMessage(summaryMsgId, `检查完成。发现 ${highCount} 个高风险、${mediumCount} 个中风险、${lowCount} 个低风险问题。当前规则范围内未发现高风险异常。如需查看详细报告，请输入「生成检查报告」。`);
      }
    } catch (error) {
      addMessage({
        id: crypto.randomUUID(),
        role: 'assistant',
        content: `检查失败：${error instanceof Error ? error.message : String(error)}`
      });
    } finally {
      setRunning(false);
      setProgress(null);
    }
  }

  function clearCurrentArtifacts() {
    const scopeId = activeClientId ?? activeGeneralConversationId;
    if (!scopeId) return;
    clearArtifacts(scopeId);
    addMessage({
      id: crypto.randomUUID(),
      role: 'assistant',
      content: activeClientId ? '已清空当前客户的所有产出文档。' : '已清空当前通用对话的所有产出文档。',
    });
  }

  function clearCurrentConversation() {
    const store = useChatStore.getState();
    if (!activeClientId) {
      const conversationId = activeGeneralConversationId ?? store.activeGeneralConversationId;
      if (!conversationId) return;
      const updated = store.generalConversations.map((conversation) =>
        conversation.id === conversationId
          ? { ...conversation, messages: [], title: '新对话', updatedAt: new Date().toISOString() }
          : conversation
      );
      useChatStore.setState({
        generalConversations: updated,
        messages: [],
      });
      return;
    }
    const data = store.workspaceData[activeClientId];
    const welcomeMessage = {
      id: `welcome-${Date.now()}`,
      role: 'assistant' as const,
      content: '已清空对话及上传文件。请重新选择月份文件夹以载入数据。',
    };
    useChatStore.setState({
      messages: [welcomeMessage],
      activeReport: null,
      files: [],
      workspaceData: {
        ...store.workspaceData,
        [activeClientId]: {
          ...(data ?? { files: [], activeReport: null, folder: null, messages: [] }),
          messages: [welcomeMessage],
          activeReport: null,
          files: [],
          folder: null,  // 同时清除文件夹引用，确保下次对话不会引用旧数据快照
        },
      },
    });
  }

  /** 用户显式要求生成大白话报告时调用 */
  async function generateReportFromActive() {
    if (!activeReport) {
      addMessage({
        id: crypto.randomUUID(),
        role: 'assistant',
        content: '还没有检查报告，请先对客户执行「凭证检查」。',
      });
      return;
    }
    if (!activeClient) {
      addMessage({
        id: crypto.randomUUID(),
        role: 'assistant',
        content: '请先选择客户。',
      });
      return;
    }

    // 调用引擎生成大白话报告
    const report = activeReport;
    const folder =
      activeFolder ??
      (await window.voucherAI.ensureWorkspaceFolder({
        rootPath: workspaceRoot,
        clientName: activeClient.name,
        period: activeClient.period,
      }));
    setActiveWorkspaceFolder(folder);
    const { markdown_report } = await window.voucherAI.generateReportMarkdown({
      report,
    });
    if (markdown_report?.trim()) {
      const reportWithMarkdown = { ...report, markdown_report };
      const reportPath = await window.voucherAI.saveWorkspaceReport({
        periodPath: folder.periodPath,
        report: reportWithMarkdown,
      });
      addArtifact({
        scopeId: activeClient.id,
        type: 'markdown',
        title: `${activeClient.name} ${activeClient.period} 检查报告`,
        content: markdown_report,
        sourcePrompt: '生成检查报告',
        path: reportPath,
      });
      addMessage({
        id: crypto.randomUUID(),
        role: 'assistant',
        content: `报告已生成：${reportPath}`,
      });
    }
  }

  async function previewSelectedFiles(
    selectedFiles: FileInfo[],
    options: { silentSuccess?: boolean } = {}
  ): Promise<ImportPreviewResult | null> {
    try {
      const folder = useChatStore.getState().workspaceData[activeClientId ?? '']?.folder;
      const dataSnapshotPath = folder ? `${folder.periodPath}/imported_data.json` : '';
      const preview = await window.voucherAI.previewImport({ files: selectedFiles, dataSnapshotPath });
      if (!options.silentSuccess || !preview.ok || preview.warnings.length) {
        addMessage({
          id: crypto.randomUUID(),
          role: 'assistant',
          content: formatImportPreview(preview)
        });
      }
      return preview;
    } catch (error) {
      addMessage({
        id: crypto.randomUUID(),
        role: 'assistant',
        content: `导入预检失败：${error instanceof Error ? error.message : String(error)}`
      });
      return null;
    }
  }

  return (
    <footer className="input-bar">
      <div className="input-compose" onMouseDown={focusComposer} onPaste={handlePaste}>
        {images.length > 0 ? (
          <div className="image-previews">
            {images.map((img, i) => (
              <div key={i} className="image-preview-item">
                <img src={img} alt={`附件 ${i + 1}`} />
                <button type="button" className="image-remove-btn" onClick={() => removeImage(i)}>✕</button>
              </div>
            ))}
          </div>
        ) : null}
        <div className="compose-row">
          <input ref={fileInputRef} type="file" accept="image/*" multiple hidden onChange={handleImageUpload} />
          <textarea
            ref={textareaRef}
            value={draft}
            rows={2}
            placeholder={activeClient ? '输入问题，或发送「凭证分析」开始检查…也可粘贴发票/回单图片' : ''}
            onFocus={() => {}}
            onPaste={handlePaste}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              recallLastInput(event);
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void sendMessage();
              }
            }}
          />
        </div>
        <div className="compose-toolbar">
          <div className="compose-left-tools">
            {!isInitialGeneralComposer ? (
              <ModelPicker
                activeModelId={activeModelId}
                locked={deepReasoningEnabled}
                lockedReason="当前已开启深度推理，模型锁定为 DeepSeek V4 Pro。请先关闭深度推理，再切换其他模型。"
                onLockedClick={notifyReasoningModelLocked}
                onSelect={handleModelSelect}
                onOpenSettings={onOpenSettings}
              />
            ) : null}
            <button
              type="button"
              className={`compose-mode-toggle ${webSearchEnabled ? 'active' : ''}`}
              aria-pressed={webSearchEnabled}
              title="联网搜索：开启后会调用搜索工具查询最新政策、新闻或外部网页信息；关闭时只使用模型已有知识、当前对话和已上传资料。"
              onClick={() => setWebSearchEnabled((value) => !value)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <path d="M16.2 16.2 21 21" />
                <path d="M8.2 11h5.6" />
                <path d="M11 8.2v5.6" />
              </svg>
              <span>联网搜索</span>
            </button>
            <button
              type="button"
              className={`compose-mode-toggle ${deepReasoningEnabled ? 'active' : ''}`}
              aria-pressed={deepReasoningEnabled}
              title="深度推理：开启后使用 DeepSeek V4 Pro，并在开启期间锁定模型；适合复杂分析、推理、方案和长链路问题。关闭后恢复开启前的模型。"
              onClick={toggleDeepReasoning}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 3a6 6 0 0 0-3.6 10.8c.4.3.6.8.6 1.3V16h6v-.9c0-.5.2-1 .6-1.3A6 6 0 0 0 12 3Z" />
                <path d="M9 19h6" />
                <path d="M10 22h4" />
              </svg>
              <span>深度推理</span>
            </button>
          </div>
          <div className="compose-tools">
            <button className="mini-button" title="添加文档" onClick={() => void selectDocuments()}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M8.5 12.5L14.8 6.2a3.2 3.2 0 014.5 4.5l-8.1 8.1a5 5 0 01-7.1-7.1l8.4-8.4" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2"/>
                <path d="M10.2 14.2l6.4-6.4" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2"/>
              </svg>
            </button>
            <button className="mini-button" title="添加截图或图片" onClick={() => fileInputRef.current?.click()}>
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>
              </svg>
            </button>
            <button
              className={`send-icon-button ${isRunning ? 'stop-button' : ''}`}
              title={isRunning ? '停止 AI 思考' : '发送'}
              aria-label={isRunning ? '停止 AI 思考' : '发送'}
              disabled={isRunning ? isCancelling : (!draft.trim() && !images.length)}
              onClick={() => void (isRunning ? stopModelResponse() : sendMessage())}
            >
              {isRunning ? (
                <span className="stop-square" aria-hidden="true" />
              ) : (
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="22" y1="2" x2="11" y2="13" />
                  <polygon points="22 2 15 22 11 13 2 9 22 2" />
                </svg>
              )}
            </button>
          </div>
        </div>
      </div>
    </footer>
  );
}

function isHiddenPickerModel(model: ModelConfig) {
  const key = `${model.id} ${model.provider} ${model.model}`.toLowerCase();
  return key.includes('ollama');
}

function getPickerModelName(modelId: string, model?: ModelConfig) {
  if (modelId === 'auto') return 'Auto';
  const display = MODEL_DISPLAY[modelId];
  if (display) return display.shortName;
  if (model?.provider && model?.model) return `${model.provider} · ${model.model}`;
  return model?.model || model?.provider || modelId;
}

function isVoucherAnalysisIntent(text: string) {
  const normalized = text.replace(/\s+/g, '');
  return (
    normalized === '凭证分析' ||
    normalized === '凭证检查' ||
    normalized.includes('帮我做凭证分析') ||
    normalized.includes('做凭证分析') ||
    normalized.includes('开始凭证分析') ||
    normalized.includes('检查凭证')
  );
}

function isClearConversationIntent(text: string) {
  const normalized = text.replace(/\s+/g, '');
  return (
    normalized === '清除对话' ||
    normalized === '清空对话' ||
    normalized === '清除聊天' ||
    normalized === '清空聊天' ||
    normalized === '重置对话'
  );
}

function isClearArtifactsIntent(text: string) {
  const normalized = text.replace(/\s+/g, '');
  return (
    normalized === '清空文档' ||
    normalized === '清空产出' ||
    normalized === '清除文档' ||
    normalized === '清空报告'
  );
}

function isGenerateReportIntent(text: string) {
  const normalized = text.replace(/\s+/g, '');
  return (
    normalized === '生成报告' ||
    normalized === '生成检查报告' ||
    normalized.includes('生成凭证检查报告') ||
    normalized.includes('出报告') ||
    normalized.includes('给我报告')
  );
}

function formatImportPreview(preview: ImportPreviewResult) {
  const lines = [
    `导入预检${preview.ok ? '通过' : '发现问题'}。`,
    '',
    `- 凭证文件：${preview.voucher_file?.name ?? '未识别'}`,
    `- 凭证分录：${preview.voucher_line_count} 行`,
    `- 余额表：${preview.balance_file?.name ?? '未选择'}`,
    `- 余额表科目：${preview.balance_account_count} 个`
  ];

  const mappedEntries = Object.entries(preview.mapped_columns);
  if (mappedEntries.length) {
    lines.push('', '字段映射：');
    for (const [standardField, sourceField] of mappedEntries.slice(0, 12)) {
      lines.push(`- ${standardField} ← ${sourceField}`);
    }
  }

  if (preview.warnings.length) {
    lines.push('', '提示：');
    for (const warning of preview.warnings) {
      lines.push(`- ${warning}`);
    }
  }

  if (preview.import_errors.length) {
    lines.push('', '导入错误：');
    for (const error of preview.import_errors.slice(0, 12)) {
      const row = error.row ? `第 ${error.row} 行：` : '';
      const field = error.field ? `字段 ${error.field}：` : '';
      lines.push(`- ${row}${field}${error.message}`);
    }
    if (preview.import_errors.length > 12) {
      lines.push(`- 还有 ${preview.import_errors.length - 12} 条错误未展开。`);
    }
  }

  lines.push('', preview.ok ? '已完成导入确认，可发送"凭证分析"开始检查。' : '建议先修正以上问题，再开始检查。');
  return lines.join('\n');
}

function inferModelTaskType(text: string, hasReport: boolean) {
  const normalized = text.toLowerCase();
  if (
    hasReport ||
    normalized.includes('报告') ||
    normalized.includes('复核') ||
    normalized.includes('风险') ||
    normalized.includes('建议') ||
    normalized.includes('原因') ||
    normalized.includes('分析')
  ) {
    return 'audit-review' as const;
  }
  return 'short-chat' as const;
}

function buildModelHistory(history: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>) {
  const recent = history
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .slice(-8)
    .map((message) => ({
      role: message.role as 'user' | 'assistant',
      content: message.content.trim()
    }))
    .filter((message) => message.content);

  let totalLength = 0;
  const maxLength = 24000;
  const selected: Array<{ role: 'user' | 'assistant'; content: string }> = [];

  for (const message of [...recent].reverse()) {
    const nextLength = totalLength + message.content.length;
    if (nextLength > maxLength && selected.length) {
      break;
    }
    selected.push({
      ...message,
      content: nextLength > maxLength ? message.content.slice(-maxLength + totalLength) : message.content
    });
    totalLength = Math.min(nextLength, maxLength);
  }

  return selected.reverse();
}

function buildArtifactCandidate(prompt: string, answer: string, scopeId: string) {
  if (!shouldCreateArtifact(prompt, answer)) {
    return null;
  }

  const type = inferArtifactType(prompt, answer);
  return {
    scopeId,
    type,
    title: inferArtifactTitle(prompt, type),
    content: type === 'html' ? extractHtml(answer) : answer.trim(),
    sourcePrompt: prompt
  };
}

function shouldCreateArtifact(prompt: string, answer: string) {
  // 从 prompt 中提取用户指令部分（排除文件内容前缀）
  const userInstruction = prompt.replace(/\[文件:.*?\]\n[\s\S]*?\n\[\/文件\]\n?/g, '').trim();
  const normalized = (userInstruction || prompt).toLowerCase().replace(/\s+/g, '');
  const hasExplicitCreateAction =
    /生成|创建|新建|输出|导出|保存|写一份|写一个|写成|整理成|做一份|做一个|制作|起草|拟一份|形成/.test(normalized);
  const hasArtifactTarget =
    /文档|文件|markdown|md|html|网页|页面|落地页|报告|方案|计划|策划案|提纲|大纲|模板|脚本|文章|合同|制度|sop|prd|需求文档|说明书|简历|海报文案|右侧产出|产出栏/.test(
      normalized
    );
  const explicitHtml = /html|网页|页面|落地页/.test(normalized) && hasExplicitCreateAction;
  const explicitOutputArea = /右侧产出|产出栏|生成到右侧|放到右侧|保存到右侧/.test(normalized);
  const explicit = explicitOutputArea || explicitHtml || (hasExplicitCreateAction && hasArtifactTarget);
  return explicit && answer.trim().length >= 20;
}

function inferArtifactType(prompt: string, answer: string): ArtifactType {
  if (/html|网页|页面|落地页/i.test(prompt) || /<!doctype html|<html[\s>]/i.test(answer)) {
    return 'html';
  }
  if (/^#|\n#{1,3}\s|\n[-*]\s|\n\d+\.\s|\|.+\|/m.test(answer)) {
    return 'markdown';
  }
  return 'text';
}

function filenameFromPath(filePath: string) {
  return filePath.split(/[\\/]/).pop()?.trim() ?? '';
}

function inferArtifactTitle(prompt: string, type: ArtifactType) {
  const cleaned = prompt
    .replace(/^(请|帮我|给我|生成|写一份|写一个|做一份|做一个)+/g, '')
    .replace(/[。！？?]+$/g, '')
    .trim();
  const fallback = type === 'html' ? 'HTML 产出' : '文档产出';
  return (cleaned || fallback).slice(0, 28);
}

function extractHtml(answer: string) {
  const fenced = answer.match(/```html\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  const html = answer.match(/<!doctype html[\s\S]*|<html[\s\S]*<\/html>/i);
  return (html?.[0] ?? answer).trim();
}

function buildArtifactChatReceipt(title: string, type: ArtifactType) {
  const typeLabel = type === 'html' ? 'HTML 文件' : type === 'markdown' ? 'Markdown 文档' : '文本文档';
  return `已生成「${title}」${typeLabel}，内容已放到右侧产出区域。`;
}

function stripThinkingContent(value: string) {
  return value
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```thinking[\s\S]*?```/gi, '')
    .replace(/(?:^|\n)\s*(?:思考过程|推理过程|分析过程)[:：][\s\S]*?(?=\n\s*(?:最终结论|结论|正文|方案)[:：]|\n#|\n##|$)/g, '\n')
    .replace(/^\s*(?:最终结论|结论|正文|方案)[:：]\s*/m, '')
    .trim();
}


/** 自定义模型下拉选择器 —— 显示 Logo 圆 + 名称 */
function ModelPicker({
  activeModelId,
  locked = false,
  lockedReason,
  onLockedClick,
  onSelect,
  onOpenSettings,
}: {
  activeModelId: string;
  locked?: boolean;
  lockedReason?: string;
  onLockedClick?: () => void;
  onSelect: (id: string) => void;
  onOpenSettings: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [dropdownStyle, setDropdownStyle] = useState<React.CSSProperties>({});
  const [settingsModels, setSettingsModels] = useState<ModelConfig[]>([]);
  const btnRef = useRef<HTMLButtonElement>(null);
  const pickerModels = useMemo(() => {
    const builtInIds = new Set(builtInModels.map((model) => model.id));
    const customModels = settingsModels.filter((model) => !builtInIds.has(model.id) && !isHiddenPickerModel(model));
    return [...builtInModels, ...customModels];
  }, [settingsModels]);
  const activeModel = pickerModels.find((model) => model.id === activeModelId) ?? settingsModels.find((model) => model.id === activeModelId);
  const activeModelName = getPickerModelName(activeModelId, activeModel);
  const pickerTitle = locked && lockedReason
    ? lockedReason
    : '选择本次对话使用的模型。开启深度推理后会自动切换并锁定为 DeepSeek V4 Pro。';

  async function refreshModelSettings() {
    try {
      const nextSettings = await window.voucherAI.getSettings();
      setSettingsModels(nextSettings.models);
    } catch {
      setSettingsModels([]);
    }
  }

  useEffect(() => {
    void refreshModelSettings();
  }, []);

  useEffect(() => {
    if (locked) {
      setOpen(false);
    }
  }, [locked]);

  // 点击外部关闭
  useEffect(() => {
    if (!open) return;
    void refreshModelSettings();
    // 计算 fixed 定位
    if (btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      setDropdownStyle({
        position: 'fixed',
        top: rect.top - 8,
        left: rect.left,
        transform: 'translateY(-100%)',
      });
    }
    function handleClick(e: MouseEvent) {
      if (btnRef.current && !btnRef.current.contains(e.target as Node)) {
        const dd = document.querySelector('.model-dropdown');
        if (dd && !dd.contains(e.target as Node)) {
          setOpen(false);
        }
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [open]);

  return (
    <div className="model-row">
      <span className="model-row-label">模型</span>
      <button
        ref={btnRef}
        type="button"
        className={`model-picker-btn ${locked ? 'locked' : ''}`}
        aria-disabled={locked}
        title={pickerTitle}
        onClick={() => {
          if (locked) {
            onLockedClick?.();
            return;
          }
          setOpen((v) => !v);
        }}
      >
        <span className="model-picker-name">{activeModelName}</span>
        <span className="model-picker-arrow">{open ? '▴' : '▾'}</span>
      </button>

      {open ? (
        <div className="model-dropdown" style={dropdownStyle}>
          {pickerModels.map((model) => {
            const m = MODEL_DISPLAY[model.id];
            const capability = model.id === 'auto' ? '自动选择' : m?.capability;
            return (
              <button
                key={model.id}
                type="button"
                className={`model-dropdown-item ${model.id === activeModelId ? 'active' : ''}`}
                onClick={() => { onSelect(model.id); setOpen(false); }}
              >
                <span>{getPickerModelName(model.id, model)}</span>
                {capability ? <small>{capability}</small> : null}
              </button>
            );
          })}
          <div className="model-dropdown-divider" />
          <button
            type="button"
            className="model-dropdown-custom"
            onClick={() => { onOpenSettings(); setOpen(false); }}
          >
            + 自定义模型…
          </button>
        </div>
      ) : null}
    </div>
  );
}
