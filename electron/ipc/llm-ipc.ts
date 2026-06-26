import type { IpcMain, WebContents } from 'electron';
import type { AskModelParams, AskModelResult, CheckReport } from '../../src/types/api.js';
import { TAX_TOOL_DEFINITIONS, WEB_SEARCH_TOOL_DEFINITION, executeTaxTool, setTaxToolContext, setDataSnapshotPath, type TaxToolContext } from '../services/agent-tools.js';
import { getRuntimeModelConfig, getModelCapability, type RuntimeModelConfig, type ModelCapability } from './settings-ipc.js';
import { readFile } from 'fs/promises';
import { readFileSync, existsSync } from 'fs';

type TextContent = { type: 'text'; text: string };
type ImageContent = { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } };
type MessageContent = string | (TextContent | ImageContent)[];
type ChatToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
type ChatMessage = { role: 'system' | 'user' | 'assistant' | 'tool'; content: MessageContent; tool_call_id?: string; tool_calls?: ChatToolCall[] };
type ChatResponse = {
  choices?: Array<{
    message?: { content?: string; tool_calls?: ChatToolCall[] };
    delta?: {
      content?: string;
      reasoning_content?: string;
      tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
    };
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  error?: { message?: string };
};

// ── 模型价格表（元/百万 tokens）──
const MODEL_PRICES: Record<string, { input: number; output: number }> = {
  'deepseek-v4-pro':   { input: 1.0,  output: 4.0 },
  'deepseek-v4-flash': { input: 0.1,  output: 0.4 },
  'glm':               { input: 0.1,  output: 0.1 },
  'kimi':              { input: 0.5,  output: 1.0 },
  'minimax':           { input: 0.2,  output: 1.0 },
};

function calcCost(model: string, usage?: { prompt_tokens?: number; completion_tokens?: number }) {
  if (!usage) return 0;
  const prices = MODEL_PRICES[model] ?? { input: 0.5, output: 2.0 };
  return (usage.prompt_tokens ?? 0) / 1e6 * prices.input + (usage.completion_tokens ?? 0) / 1e6 * prices.output;
}

function logUsage(model: string, usage: any, cost: number) {
  console.log(`[llm] ${model} | tokens: ${usage?.total_tokens ?? '?'} (in:${usage?.prompt_tokens ?? '?'} out:${usage?.completion_tokens ?? '?'}) | cost: ¥${cost.toFixed(4)}`);
}

// ── 简单 token 估算（中文 ~1.5 字/token）──
function estimateTokens(text: string): number {
  const chinese = (text.match(/[一-鿿]/g) ?? []).length;
  const other = text.length - chinese;
  return Math.ceil(chinese / 1.5 + other / 4);
}

// ── 响应缓存 ──
const responseCache = new Map<string, { answer: string; expires: number }>();
const activeStreamControllers = new Map<string, AbortController>();
const CACHE_TTL = 5 * 60 * 1000; // 5 分钟

function cacheKey(params: AskModelParams): string {
  return `${params.modelId}|${params.taskType}|${params.prompt}|${params.context?.clientName ?? ''}`;
}

// ── 模型回退链 ──
const FALLBACK_CHAIN = ['deepseek-v4-pro', 'deepseek-v4-flash', 'glm', 'kimi', 'minimax'];

function sleep(ms: number) { return new Promise((r) => setTimeout(r, ms)); }

// ── 流式 + 工具调用循环 ──

async function streamWithToolCallLoop(
  runtimeModel: RuntimeModelConfig,
  messages: ChatMessage[],
  tools: any[] | undefined,
  sender: WebContents,
  streamId: string,
  temperature: number,
  abortSignal?: AbortSignal,
): Promise<string> {
  let currentMessages = [...messages];
  let fullContent = '';
  let round = 0;
  const maxRounds = 2;
  const TOOL_TIMEOUT_MS = 20_000;
  const startTime = Date.now();
  let streamEnded = false;

  // 保证 stream-end 一定会发送
  function ensureStreamEnd() {
    if (!streamEnded) {
      streamEnded = true;
      sender.send('llm:stream-end', { streamId });
    }
  }

  try {
    while (round < maxRounds) {
      if (abortSignal?.aborted) break;
      round++;

      const body: any = {
        model: runtimeModel.model,
        temperature,
        messages: currentMessages,
        stream: true,
      };
      if (tools && tools.length > 0) {
        body.tools = tools;
      }

      const response = await fetchWithRetry(
          `${runtimeModel.baseUrl.replace(/\/$/, '')}/chat/completions`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${runtimeModel.apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
            signal: abortSignal,
          },
          0,        // 不重试
          600_000   // 10分钟超时
        );

      if (!response.ok || !response.body) {
        const errorText = await response.text().catch(() => '');
        console.error(`[llm] stream HTTP ${response.status} | ${errorText}`);
        const detail = extractHttpErrorDetail(errorText);
        sender.send('llm:stream-chunk', { streamId, content: `请求失败：HTTP ${response.status}${detail ? `\n${detail}` : ''}` });
        break;
      }

      if (round === 1) {
        sender.send('llm:stream-start', { streamId, modelId: runtimeModel.id, model: runtimeModel.model, imageCount: 0 });
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let roundContent = '';
      let inReasoning = false; // 追踪 DeepSeek reasoning_content
      const toolCallsAcc: Map<number, { id: string; name: string; arguments: string }> = new Map();

      try {
        while (true) {
          if (abortSignal?.aborted) break;
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || !trimmed.startsWith('data:')) continue;
            const data = trimmed.slice(5).trim();
            if (data === '[DONE]') break;

            try {
              const parsed = JSON.parse(data) as ChatResponse;
              const delta = parsed.choices?.[0]?.delta;
              if (!delta) continue;

              // reasoning_content → 包 <think> 标签转发
              if (delta.reasoning_content) {
                if (!inReasoning) {
                  inReasoning = true;
                  sender.send('llm:stream-chunk', { streamId, content: '<think>' });
                }
                fullContent += `<think>${delta.reasoning_content}</think>`;
                sender.send('llm:stream-chunk', { streamId, content: delta.reasoning_content });
              }

              // content → 如果之前在推理，先闭合 </think>
              if (delta.content) {
                if (inReasoning) {
                  inReasoning = false;
                  sender.send('llm:stream-chunk', { streamId, content: '</think>' });
                }
                roundContent += delta.content;
                fullContent += delta.content;
                sender.send('llm:stream-chunk', { streamId, content: delta.content });
              }

              // 工具调用 chunk → 累积
              if (delta.tool_calls) {
                for (const tc of delta.tool_calls) {
                  const idx = tc.index ?? 0;
                  const entry = toolCallsAcc.get(idx) || { id: '', name: '', arguments: '' };
                  if (tc.id) entry.id = tc.id;
                  if (tc.function?.name) entry.name += tc.function.name;
                  if (tc.function?.arguments) entry.arguments += tc.function.arguments;
                  toolCallsAcc.set(idx, entry);
                }
              }
            } catch {
              // 非 JSON 行，跳过
            }
          }
        }
      } finally {
        reader.releaseLock();
      }

      // 如果有有效的工具调用
      if (toolCallsAcc.size > 0) {
        const toolCalls = Array.from(toolCallsAcc.values()).filter(
          tc => tc.name && tc.arguments
        );

        if (toolCalls.length === 0) {
          console.warn('[llm] tool calls parsed but all empty, breaking loop');
          break;
        }

        console.log(`[llm] round ${round}: executing ${toolCalls.length} tool(s): ${toolCalls.map(tc => tc.name).join(', ')}`);

        // 提示用户正在查询数据
        const toolNames = toolCalls.map(tc => tc.name === 'search_file_content' ? '搜索文件' : tc.name === 'query_financial_data' ? '查询数据' : tc.name === 'web_search' ? '联网搜索' : tc.name).join('、');
        sender.send('llm:stream-chunk', { streamId, content: `\n> 🔍 正在${toolNames}...\n\n` });

        currentMessages.push({
          role: 'assistant',
          content: roundContent || '',
          tool_calls: toolCalls.map(tc => ({
            id: tc.id,
            type: 'function' as const,
            function: { name: tc.name, arguments: tc.arguments },
          })),
        } as any);

        for (const tc of toolCalls) {
          let args: Record<string, any> = {};
          try { args = JSON.parse(tc.arguments || '{}'); } catch { args = {}; }

          let result: string;
          try {
            result = await Promise.race([
              executeTaxTool(tc.name, args),
              new Promise<string>((resolve) =>
                setTimeout(() => resolve(`工具 ${tc.name} 执行超时，请重试。`), TOOL_TIMEOUT_MS)
              ),
            ]);
          } catch (err) {
            result = `工具执行失败：${err instanceof Error ? err.message : String(err)}`;
          }

          console.log(`[llm] tool ${tc.name} result (first 200 chars): ${result.slice(0, 200)}`);
          currentMessages.push({
            role: 'tool',
            content: result,
            tool_call_id: tc.id,
          });
        }

        continue;
      }

      // 没有工具调用 → 完成
      break;
    }

    // 如果循环结束仍无内容 → 强制生成文本回复
    if (!fullContent && round >= maxRounds) {
      console.warn('[llm] max rounds with no text, forcing final answer');
      currentMessages.push({ role: 'user', content: '请基于以上工具返回的信息，用中文简洁回答用户最初的问题。' });
      try {
        const finalAnswer = await askModelWithMessages(runtimeModel, currentMessages, temperature);
        fullContent = finalAnswer;
        sender.send('llm:stream-chunk', { streamId, content: finalAnswer });
      } catch (err) {
        fullContent = `抱歉，处理超时。请尝试简化问题或分步提问。`;
        sender.send('llm:stream-chunk', { streamId, content: fullContent });
      }
    }
  } catch (err) {
    if (abortSignal?.aborted) {
      return fullContent;
    }
    // 顶层异常兜底
    console.error('[llm] unhandled error in streamWithToolCallLoop:', err);
    if (!fullContent) {
      const msg = `模型调用异常：${err instanceof Error ? err.message : String(err)}`;
      sender.send('llm:stream-chunk', { streamId, content: msg });
      fullContent = msg;
    }
  } finally {
    ensureStreamEnd();
  }

  return fullContent;
}

export function registerLlmIpc(ipcMain: IpcMain) {
  // ── 非流式（保留兼容 + 函数调用 + 缓存）──
  ipcMain.handle('llm:ask', async (_event, params: AskModelParams): Promise<AskModelResult> => {
    if (params.context?.clientName) {
      setTaxToolContext(buildTaxContext(params));
    }

    // 设置数据快照路径（供 Financial Data Query 工具使用）
    // 注意：始终设置，避免切换客户时残留旧客户的数据路径
    const snapshotPath = params.context?.dataSnapshotPath
        || params.context?.report?.data_snapshot_path
        || '';
    setDataSnapshotPath(snapshotPath);

    if (!isWebSearchEnabled(params) && isUnavailableWebSearchIntent(params.prompt)) {
      return {
        answer: unavailableWebSearchMessage(),
        modelId: params.modelId,
        model: params.modelId
      };
    }

    const runtimeModel = await resolveModelWithFallback(params.modelId, params.taskType);
    const modelCap = getModelCapability(runtimeModel.id);

    // 检查图片支持（非流式）
    if (params.images?.length) {
      if (!modelCap.vision) {
        return { answer: `当前模型 ${runtimeModel.model} 不支持图片识别。请切换到支持视觉的模型。`, modelId: runtimeModel.id, model: runtimeModel.model };
      }
    }

    // 语义检索 finding（异步，有报告时启用）
    let semanticIndices: number[] | undefined;
    if (params.context?.report?.findings?.length) {
      semanticIndices = await semanticSearchFindings(
        params.prompt, params.context.report.findings, runtimeModel
      ).catch(() => undefined);
    }

    const auditCtx = params.context?.report
      ? buildAuditContext(params.prompt, params.context.report, params, semanticIndices)
      : '';

    const systemPrompt = buildSystemPrompt(params, auditCtx, modelCap.vision);
    const userPrompt = buildUserPrompt(params, auditCtx);

    // 从临时文件读取图片
    const askImageUrls: string[] = [];
    if (params.images?.length) {
      for (const img of params.images) {
        if (img.startsWith('file://')) {
          try { const data = await readFile(img.replace('file://', ''), 'utf-8'); askImageUrls.push(data); } catch { /* skip */ }
        } else if (img.startsWith('data:')) {
          askImageUrls.push(img);
        }
      }
    }

    const imageHint = askImageUrls.length ? '\n\n[系统提示：用户已上传图片，请仔细查看图片内容并基于图片信息回答。]' : '';
    const userContent: MessageContent = askImageUrls.length
      ? [{ type: 'text', text: userPrompt + imageHint }, ...askImageUrls.map(url => ({ type: 'image_url' as const, image_url: { url } }))]
      : userPrompt;

    const messages: ChatMessage[] = [
      { role: 'system', content: systemPrompt },
      ...buildHistoryMessages(params),
      { role: 'user', content: userContent }
    ];

    const answer = await askWithFunctionCalling(runtimeModel, messages, params);

    // 缓存（仅 short-chat）
    if (params.taskType === 'short-chat' && !params.context?.clientName) {
      responseCache.set(cacheKey(params), { answer, expires: Date.now() + CACHE_TTL });
    }

    return { answer, modelId: runtimeModel.id, model: runtimeModel.model };
  });

  // ── 流式 ──
  ipcMain.handle('llm:ask-stream', async (event, params: AskModelParams) => {
    const sender = event.sender;
    const streamId = (params as AskModelParams & { streamId?: string }).streamId ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const controller = new AbortController();
    activeStreamControllers.set(streamId, controller);

    try {
      if (params.context?.clientName) setTaxToolContext(buildTaxContext(params));
      const snapshotPath = params.context?.dataSnapshotPath
        || params.context?.report?.data_snapshot_path
        || '';
      setDataSnapshotPath(snapshotPath);

      if (!isWebSearchEnabled(params) && isUnavailableWebSearchIntent(params.prompt)) {
        const answer = unavailableWebSearchMessage();
        sender.send('llm:stream-start', { streamId, modelId: params.modelId, model: params.modelId, imageCount: 0 });
        sender.send('llm:stream-chunk', { streamId, content: answer });
        sender.send('llm:stream-end', { streamId });
        return { answer, modelId: params.modelId, model: params.modelId };
      }

      const runtimeModel = await resolveModelWithFallback(params.modelId, params.taskType);
      const modelCap = getModelCapability(runtimeModel.id);

      if (params.images?.length && !modelCap.vision) {
        sender.send('llm:stream-error', { streamId, error: `当前模型 ${runtimeModel.model} 不支持图片识别。` });
        return { answer: '', modelId: runtimeModel.id, model: runtimeModel.model };
      }

      const temperature = params.context?.clientName ? 0.1 : 0.3;

      let semanticIndices: number[] | undefined;
      if (params.context?.report?.findings?.length) {
        semanticIndices = await semanticSearchFindings(params.prompt, params.context.report.findings, runtimeModel).catch(() => undefined);
      }
      const auditCtx = params.context?.report ? buildAuditContext(params.prompt, params.context.report, params, semanticIndices) : '';

      const imageUrls: string[] = [];
      if (params.images?.length) {
        for (const img of params.images) {
          if (img.startsWith('file://')) {
            try { const data = await readFile(img.replace('file://', ''), 'utf-8'); imageUrls.push(data); } catch { /* skip */ }
          } else if (img.startsWith('data:')) {
            imageUrls.push(img);
          }
        }
      }

      const streamUserPrompt = buildUserPrompt(params, auditCtx);
      const imageHint = imageUrls.length ? '\n\n[系统提示：用户已上传图片，请仔细查看图片内容。]' : '';
      const streamUserContent: MessageContent = imageUrls.length
        ? [{ type: 'text', text: streamUserPrompt + imageHint }, ...imageUrls.map(url => ({ type: 'image_url' as const, image_url: { url } }))]
        : streamUserPrompt;

      const hasClient = Boolean(params.context?.clientName);
      let tools: any[] = TAX_TOOL_DEFINITIONS.filter((t) => t.function.name === 'search_file_content');
      if (hasClient && params.context?.dataSnapshotPath) {
        tools = tools.concat(TAX_TOOL_DEFINITIONS.filter((t) => t.function.name === 'query_financial_data'));
      }
      if (isWebSearchEnabled(params)) {
        tools = tools.concat(WEB_SEARCH_TOOL_DEFINITION);
      }

      const messages: ChatMessage[] = [
        { role: 'system', content: buildSystemPrompt(params, auditCtx, modelCap.vision) },
        ...buildHistoryMessages(params),
        { role: 'user', content: streamUserContent }
      ];

      const answer = await streamWithToolCallLoop(
        runtimeModel, messages, tools, sender, streamId, temperature, controller.signal
      );
      return { answer, modelId: runtimeModel.id, model: runtimeModel.model };

    } catch (error: any) {
      if (controller.signal.aborted) {
        sender.send('llm:stream-end', { streamId });
        return { answer: '', modelId: 'cancelled', model: '' };
      }
      console.error(`[llm] stream error | model=${params.modelId}`, error);
      sender.send('llm:stream-error', { streamId, error: error?.message ?? String(error) });
      return { answer: '', modelId: 'error', model: '' };
    } finally {
      activeStreamControllers.delete(streamId);
    }
  });

  // ── 流式取消 ──
  ipcMain.handle('llm:cancel-stream', async () => {
    for (const controller of activeStreamControllers.values()) {
      controller.abort();
    }
    activeStreamControllers.clear();
    return { ok: true };
  });
}

// ── 回退链 + 重试 ──

async function resolveModelWithFallback(
  modelId: string,
  taskType: string
): Promise<RuntimeModelConfig> {
  // 首选模型
  try {
    return await getRuntimeModelConfig(modelId, taskType as any);
  } catch (firstError: any) {
    // 非 auto 模式 → 直接失败
    if (modelId !== 'auto') {
      throw firstError;
    }

    // auto 模式 → 依次尝试回退链
    for (const fallbackId of FALLBACK_CHAIN) {
      try {
        const config = await getRuntimeModelConfig(fallbackId, taskType as any);
        console.warn(`[llm] 主模型不可用，已回退到 ${config.model}`);
        return config;
      } catch {
        continue;
      }
    }

    throw new Error('所有已配置的模型均不可用。请在设置中检查 API Key 配置。');
  }
}

async function askModelWithRetry(
  runtimeModel: RuntimeModelConfig,
  messages: ChatMessage[],
  temperature: number,
  maxRetries = 2
): Promise<string> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await askModelWithMessages(runtimeModel, messages, temperature);
    } catch (error: any) {
      lastError = error;
      const isNetworkError =
        error?.message?.includes('fetch') ||
        error?.message?.includes('ECONNREFUSED') ||
        error?.message?.includes('ETIMEDOUT') ||
        error?.message?.includes('ENOTFOUND');

      if (isNetworkError && attempt < maxRetries) {
        const delay = [1000, 3000][attempt];
        console.warn(`[llm] ${runtimeModel.model} 网络错误，${delay}ms 后重试 (${attempt + 1}/${maxRetries})`);
        await sleep(delay);
        continue;
      }
      throw error;
    }
  }

  throw lastError ?? new Error('请求失败');
}

async function fetchWithRetry(url: string, init: RequestInit, maxRetries = 2, timeoutMs = 30000): Promise<Response> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const controller = new AbortController();
      const externalSignal = init.signal;
      const abortFromExternal = () => controller.abort();
      if (externalSignal?.aborted) {
        controller.abort();
      } else {
        externalSignal?.addEventListener('abort', abortFromExternal, { once: true });
      }
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(url, { ...init, signal: controller.signal });
        return response;
      } finally {
        clearTimeout(timeout);
        externalSignal?.removeEventListener('abort', abortFromExternal);
      }
    } catch (error: any) {
      lastError = error;
      if (init.signal?.aborted) {
        throw error;
      }
      if (attempt < maxRetries) {
        await sleep([1000, 3000][attempt]);
        continue;
      }
    }
  }

  throw lastError ?? new Error('请求失败');
}

async function askModelWithMessages(
  runtimeModel: RuntimeModelConfig,
  messages: ChatMessage[],
  temperature: number,
  opts?: { responseFormat?: 'json_object'; trackCost?: boolean }
) {
  const cap = getModelCapability(runtimeModel.id);
  const body: any = { model: runtimeModel.model, temperature, messages };
  if (opts?.responseFormat === 'json_object' && cap.structuredOutput) {
    body.response_format = { type: 'json_object' };
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  const response = await fetch(
    `${runtimeModel.baseUrl.replace(/\/$/, '')}/chat/completions`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${runtimeModel.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    }
  );
  clearTimeout(timeout);

  const data = (await response.json().catch(() => ({}))) as ChatResponse;
  if (!response.ok) {
    throw new Error(data.error?.message ?? `请求失败：HTTP ${response.status}`);
  }

  if (opts?.trackCost && data.usage) {
    logUsage(runtimeModel.model, data.usage, calcCost(runtimeModel.model, data.usage));
  }

  const answer = data.choices?.[0]?.message?.content?.trim();
  if (!answer) {
    throw new Error('模型没有返回有效回答。');
  }

  return answer;
}

function extractHttpErrorDetail(raw: string) {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed) as { error?: { message?: string }; message?: string };
    return parsed.error?.message || parsed.message || trimmed.slice(0, 500);
  } catch {
    return trimmed.slice(0, 500);
  }
}

// ── 函数调用循环（最多3轮）──

async function askWithFunctionCalling(
  runtimeModel: RuntimeModelConfig,
  messages: ChatMessage[],
  params: AskModelParams
): Promise<string> {
  const hasClientContext = Boolean(params.context?.clientName);
  let tools: any[] = hasClientContext
    ? TAX_TOOL_DEFINITIONS
    : TAX_TOOL_DEFINITIONS.filter((t) => t.function.name === 'search_file_content');
  if (isWebSearchEnabled(params)) {
    tools = [...tools, WEB_SEARCH_TOOL_DEFINITION];
  }
  const temperature = hasClientContext ? 0.1 : 0.3;

  let currentMessages = [...messages];
  let round = 0;
  const maxRounds = 2;

  while (round < maxRounds) {
    round++;
    const response = await fetchWithRetry(
      `${runtimeModel.baseUrl.replace(/\/$/, '')}/chat/completions`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${runtimeModel.apiKey}`,
          'Content-Type': 'application/json'
        },
        body: (() => {
          const cap = getModelCapability(runtimeModel.id);
          const b: any = { model: runtimeModel.model, temperature, messages: currentMessages };
          if (tools && tools.length > 0) {
            b.tools = tools;
          } else if (cap.structuredOutput) {
            b.response_format = { type: 'json_object' };
          }
          return JSON.stringify(b);
        })()
      }
    );

    const data = (await response.json().catch(() => ({}))) as ChatResponse;
    if (!response.ok) throw new Error(data.error?.message ?? `请求失败：HTTP ${response.status}`);
    if (data.usage) logUsage(runtimeModel.model, data.usage, calcCost(runtimeModel.model, data.usage));

    const choice = data.choices?.[0];
    const msg = choice?.message;

    // 文本回复 → 结束
    if (msg?.content && !msg.tool_calls?.length) {
      return msg.content.trim();
    }

    // 函数调用
    if (msg?.tool_calls?.length) {
      currentMessages.push({
        role: 'assistant',
        content: '',
        tool_calls: msg.tool_calls.map((tc) => ({
          id: tc.id,
          type: 'function' as const,
          function: tc.function
        }))
      } as any);

      for (const tc of msg.tool_calls) {
        let args: Record<string, any> = {};
        try { args = JSON.parse(tc.function.arguments ?? '{}'); } catch { /* keep empty */ }
        const result = await executeTaxTool(tc.function.name, args);
        currentMessages.push({
          role: 'tool',
          content: result,
          tool_call_id: tc.id
        });
      }
      continue;
    }

    return msg?.content?.trim() ?? '';
  }

  // 超过最大轮数，要求 LLM 总结
  currentMessages.push({ role: 'user', content: '请基于以上工具返回的信息，用中文做一个简洁的总结回复。' });
  const finalAnswer = await askModelWithMessages(runtimeModel, currentMessages, 0.1);
  return finalAnswer;
}

// ── 税务工具上下文 ──

function buildTaxContext(params: AskModelParams): TaxToolContext {
  const report = params.context?.report;
  const findings = report?.findings?.map(f => ({
    rule_id: f.rule_id ?? '', rule_name: f.rule_name ?? '',
    severity: f.severity ?? '', voucher_no: f.voucher_no ?? undefined,
    account_name: f.account_name ?? undefined,
    evidence: f.evidence, recommendation: f.recommendation ?? undefined
  })) ?? [];

  // 从 report 中无法获取完整凭证行，仅提供摘要
  return {
    clientName: params.context?.clientName,
    industry: params.context?.industry,
    taxpayerType: params.context?.taxpayerType,
    reportFindings: findings,
    voucherLines: [] // 完整凭证行需额外传入（后续增强）
  };
}

// ── Token 预算管理 ──

const MAX_HISTORY_TOKENS = 16000; // 历史消息最多占用 token 数

function buildHistoryMessages(params: AskModelParams): Array<{ role: 'user' | 'assistant'; content: string }> {
  const history = params.history ?? [];
  const withoutCurrentDuplicate = history.filter((message, index) => {
    const isLast = index === history.length - 1;
    return !(isLast && message.role === 'user' && message.content.trim() === params.prompt.trim());
  });

  let messages = withoutCurrentDuplicate
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .map((message) => ({
      role: message.role as 'user' | 'assistant',
      content: message.content
    }));

  // Token 预算裁剪：从旧到新累计，超出则截断旧消息
  let totalTokens = 0;
  const result: typeof messages = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const t = estimateTokens(messages[i].content);
    if (totalTokens + t > MAX_HISTORY_TOKENS && result.length > 0) break;
    totalTokens += t;
    result.unshift(messages[i]);
  }

  return result;
}

function buildSystemPrompt(params: AskModelParams, auditCtx?: string, visionEnabled?: boolean): string {
  const ctx = params.context;
  if (!ctx?.clientName) {
    const genericPrompt = [
      '你是一个面向财税团队的通用 AI 助手，可以回答财税、写作、方案、代码、表格、办公和一般知识问题。',
      visionEnabled ? '你可以查看并分析用户上传的图片内容。' : '',
      '当前没有选中客户工作区，因此不能声称已经读取某个客户的凭证、报表、检查报告或本地文件。',
      '如果用户询问“这个客户”“本月凭证”“报告里”“资产总计”等依赖具体客户数据的问题，应明确提示用户先在左侧选择客户，再继续。',
      webSearchInstruction(params),
    ].filter(Boolean).join('\n');
    const intent = inferTaskIntent(params.prompt);
    return genericPrompt + '\n\n' + getTaskInstructions(intent);
  }
  const industryLabel = formatIndustry(ctx?.industry ?? '');
  const taxpayerLabel = formatTaxpayerType(ctx?.taxpayerType ?? '');
  const standardLabel = formatAccountingStandard(ctx?.accountingStandard ?? '');
  const entityLabel = formatEntityType(ctx?.entityType ?? '');

  const systemPrompt = [
    `你是一名资深中国财税专家，拥有注册会计师和税务师资质，目前正在协助${industryLabel}行业的客户进行账务复核。`,
    visionEnabled ? '你具备图片/截图识别能力，可以直接查看和分析用户上传的图片内容（包括截图、照片、扫描件等）。' : '',
    '',
    `## 客户背景`,
    `- 行业：${industryLabel}`,
    `- 纳税人类型：${taxpayerLabel}`,
    `- 会计准则：${standardLabel}`,
    entityLabel ? `- 实体类型：${entityLabel}` : '',
    `- 客户名称：${ctx?.clientName ?? ''}`,
    ctx?.period ? `- 检查期间：${ctx.period}` : '',
    '',
    '## 回答原则',
    '1. **数据已在上下文中**：用户消息中「📁 上传文件内容」包含了所有上传 Excel 的表格数据，**直接从表格中查找答案**，不要先调用工具。',
    '2. **遇到矛盾必须给出结论**：当你发现两个数据源（如资产负债表 vs 科目余额表汇总）不一致时：',
    '   - 先列出两个数据源的具体数字和差异',
    '   - 基于会计实务知识，列出最可能的几个原因（按可能性排序）',
    '   - 如果无法确定具体原因，**反问用户补充关键信息**（如"该客户是否用应收账款科目记录预收账款？"）',
    '   - **禁止反复调用工具却不下结论**——最多调用 1 次工具，之后必须给出分析',
    '3. **工具仅作后备**：',
    '   - 全文搜索未展示的数据 → `search_file_content`',
    '   - 科目余额表聚合/排序 → `query_financial_data`',
    `   - 联网查外部信息：${isWebSearchEnabled(params) ? '用户已开启联网搜索时可使用 web_search；未开启时提示用户先点亮联网搜索' : '未开启，请提示用户先点亮联网搜索'}`,
    '4. **引用数据来源**：注明文件名和 Sheet 名。',
    '',
    '## 常见会计实务差异原因（回答差异类问题时必须参考）',
    '当科目余额表汇总与资产负债表不一致时，最可能的原因：',
    '1. **重分类差异**：资产负债表中往来科目（应收/应付、预收/预付）按重分类后净额列示，而科目余额表按一级科目余额汇总',
    '2. **应收账款贷方余额 → 预收账款**：实务中客户常在应收科目下同时记录借方（应收）和贷方（预收），报表编制时会将贷方余额重分类到"预收账款"或"合同负债"',
    '3. **应付账款借方余额 → 预付账款**：同理，应付科目下的借方余额在报表中重分类到"预付账款"',
    '4. **其他应收/应付款双向余额**：往来科目同时存在借方和贷方余额时，报表按明细科目重分类，而非简单汇总一级科目',
    '5. **税金科目口径不同**：应交税费在科目余额表按税种分明细，报表可能合并在"其他流动负债"或"应交税费"',
    '6. **一年内到期的非流动负债**：长期借款/应付债券中一年内到期的部分，在报表中从"非流动负债"重分类到"一年内到期的非流动负债"（流动负债）',
    '7. **备抵科目**：坏账准备、存货跌价准备等，科目余额表单独列示，资产负债表中已抵减对应资产',
    '',
    '## 专业要求',
    '1. **基于证据**：涉及凭证检查、风险、复核时，以规则引擎报告为事实基础。',
    '2. **引用法规**：涉及税法时引用具体文号（如财税〔2016〕36号、国家税务总局公告等）。',
    '3. **实用导向**：给出可操作的处理建议（具体分录、申报表栏次），而非泛泛而谈。',
    '4. **行业匹配**：考虑' + industryLabel + '行业和' + taxpayerLabel + '的特殊性。',
    '5. **底线意识**：触及虚开发票、隐匿收入、骗取退税等红线问题时，必须明确指出法律后果。',
    `6. **联网搜索**：${webSearchInstruction(params)}`,
    '',
    auditCtx ? `## 当前引擎检查报告\n${auditCtx}\n\n（注意：以上是引擎产出的问题清单，仅包含规则检查发现的异常。如需查看完整的原始数据，请使用工具查询。）` : ''
  ].filter(Boolean).join('\n');

  // 追加任务专用指令
  const intent = inferTaskIntent(params.prompt);
  return systemPrompt + '\n\n' + getTaskInstructions(intent);
}

// ── 联网搜索开关 ──

function isWebSearchEnabled(params: AskModelParams): boolean {
  return params.options?.webSearch === true;
}

function webSearchInstruction(params: AskModelParams): string {
  if (isWebSearchEnabled(params)) {
    return '用户已主动开启“联网搜索”。遇到最新、实时、外部政策、新闻或网页资料问题时，可以调用 web_search 工具，并基于搜索结果回答；不要编造未在搜索结果中出现的来源。';
  }
  return '联网搜索未开启。遇到需要最新、实时、联网查询或外部政策检索的问题时，明确告知用户需要先点亮“联网搜索”，不要声称已经联网，也不要编造来源或不存在的数据。';
}

// ── 联网搜索未开启时的拦截 ──

function isUnavailableWebSearchIntent(prompt: string): boolean {
  return /搜索|搜一下|查一下|网上查|联网查|联网搜索|最新|新闻|实时|政策.*最新|今年[的的]|最近[的的]|现在[的的]|当前政策|最新政策|有什么新|最新的/.test(prompt);
}

function unavailableWebSearchMessage() {
  return '当前未开启联网搜索。请先点亮输入框里的“联网搜索”，我再帮你查询最新政策、新闻或外部网页信息。';
}

// ── LLM 搜索查询词生成 ──

async function generateSearchQuery(userPrompt: string, runtimeModel: RuntimeModelConfig): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetch(`${runtimeModel.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${runtimeModel.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: runtimeModel.model,
        temperature: 0,
        max_tokens: 80,
        messages: [
          {
            role: 'system',
            content: '你是搜索引擎查询优化器。将用户问题转化为精准的搜索关键词（中文，5-15个词）。只输出关键词，不要解释、不要标点、不要引号。'
          },
          { role: 'user', content: userPrompt }
        ]
      })
    });

    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const query = data.choices?.[0]?.message?.content?.trim();
    return query || extractSearchQueryFallback(userPrompt);
  } catch {
    return extractSearchQueryFallback(userPrompt);
  } finally {
    clearTimeout(timer);
  }
}

function extractSearchQueryFallback(prompt: string): string {
  return prompt
    .replace(/请?帮?我?(搜索|搜一下|查一下|查一查|网上查|联网查|检索|找一下)/g, '')
    .replace(/最新的?/g, '最新')
    .trim()
    .slice(0, 120);
}

// ── 任务意图识别 + 专用指令 ──

function inferTaskIntent(question: string): string {
  const q = question.toLowerCase();
  if (/总结|摘要|汇总|概括|归纳|概览|整体|全貌|报告/.test(q)) return 'summary';
  if (/为什么|原因|解释|分析.*风险|什么情况|怎么.*触发|如何.*理解/.test(q)) return 'risk_explain';
  if (/税|销项|进项|抵扣|增值税|所得税|个税|申报|税率|发票|虚开/.test(q)) return 'tax_analysis';
  if (/上月|上期|上个月|去年|同期|对比|变化|趋势|跨期|连续|历史/.test(q)) return 'cross_period';
  if (/建议|怎么办|如何.*处理|怎么改|修正|调整|分录|补/.test(q)) return 'action_advice';
  if (/生成.*报告|撰写|写.*报告|出具|起草|编写/.test(q)) return 'report_writing';
  return 'general';
}

function getTaskInstructions(intent: string): string {
  const base = '## 当前任务要求\n';
  const format = '\n\n## 输出格式\n请使用 Markdown 格式回答，结构清晰。涉及结论时，在开头用**加粗**写一句核心结论。不确定的地方请用 > 引用块标注。';

  const instructions: Record<string, string> = {
    summary: base + '请对当前检查报告做一个简洁的总体摘要：1) 整体评分和风险分布 2) 最严重的前3个问题 3) 需要优先处理的事项。不要逐条复述finding，要提炼归纳。' + format,
    risk_explain: base + '请解释为什么规则引擎会标记这个问题：1) 背后的会计逻辑和准则依据 2) 什么业务场景下会出现 3) 如果不处理会导致什么后果。必须引用具体证据，不确定处明确标注。' + format,
    tax_analysis: base + '请从税务合规角度分析：1) 适用的具体税法条款和文号 2) 计算是否正确 3) 是否存在少缴/多缴/漏缴风险 4) 与申报表的勾稽关系。触及红线问题时必须明确指出法律后果。' + format,
    cross_period: base + '请对比分析不同期间的数据变化：1) 变化的幅度和方向 2) 可能的原因（业务/季节/错误）3) 是否需要进一步调查。只基于当前已有的数据，不要假设不存在的数据。' + format,
    action_advice: base + '请给出可操作的处理建议：1) 具体分录（借贷科目和金额确定方法）2) 需要收集的外部资料 3) 处理优先级和时间建议。分录建议必须注明"金额需人工根据实际确定"。' + format,
    report_writing: base + '请生成正式的检查报告章节：1) 使用规范的财务报告语言 2) 问题按严重程度排序 3) 每个问题包含：凭证定位、证据链、改进建议 4) 结尾附改进清单。不得编造数据，所有引用必须有原始finding支撑。' + format,
    general: base + '请基于当前上下文回答用户问题。涉及财务数据时必须引用具体证据，不确定处必须标注。' + format,
  };
  return instructions[intent] ?? instructions.general;
}

// ── 答案校验器（正则 + LLM 双重校验）──

async function verifyAnswer(
  answer: string,
  report: CheckReport,
  runtimeModel: RuntimeModelConfig
): Promise<{ passed: boolean; issues: string[]; verifiedAnswer?: string }> {
  // 第一层：正则快速校验
  const issues: string[] = [];
  const findingIds = new Set(report.findings.map(f => f.finding_id).filter(Boolean));
  const ruleIds = new Set(report.findings.map(f => f.rule_id).filter(Boolean));
  const voucherNos = new Set(report.findings.map(f => f.voucher_no).filter(Boolean));

  const citedVouchers = answer.match(/([记收发转]-\d+[-\d]*)/g) ?? [];
  for (const v of citedVouchers) {
    if (!voucherNos.has(v) && ![...voucherNos].some(vn => v.includes(vn as string))) {
      issues.push(`引用了报告中不存在的凭证号：${v}`);
    }
  }

  const citedRules = answer.match(/(L[123][-_]\w+[-_]\d+)/gi) ?? [];
  for (const r of citedRules) {
    if (!ruleIds.has(r.toUpperCase())) {
      const known = [...ruleIds].some(kr => r.toUpperCase().includes(kr.slice(0, 5)));
      if (!known) issues.push(`引用了报告中不存在的规则ID：${r}`);
    }
  }

  // 第二层：LLM 深度校验（有报告上下文时）
  if (report.findings.length > 0) {
    try {
      const findingsSummary = report.findings.slice(0, 10).map((f, i) =>
        `${i + 1}. [${f.severity}] ${f.rule_id} ${f.rule_name} | 凭证${f.voucher_no ?? '-'} | ${f.account_name ?? '-'} | 金额${f.amount ?? '-'}`
      ).join('\n');

      const cap = getModelCapability(runtimeModel.id);
      const body: any = {
        model: runtimeModel.model,
        temperature: 0,
        max_tokens: 300,
        messages: [{
          role: 'user',
          content: `你是答案质量校验器。请检查以下AI生成的答案是否存在问题。\n\n## 可用的Finding和凭证数据：\n${findingsSummary}\n\n## AI答案：\n${answer}\n\n## 检查规则：\n1. AI引用的凭证号、规则ID、金额是否在可用数据中存在？\n2. AI是否把"风险信号"说成了"确定违规/违法"？\n3. AI是否编造了不存在的分录或数据？\n4. 高风险结论是否标注了不确定性？\n\n请用中文回答："通过"（无问题）或列出具体问题（每行一个，以"- "开头）。`
        }]
      };
      if (cap.structuredOutput) body.response_format = { type: 'json_object' };

      const response = await fetch(`${runtimeModel.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${runtimeModel.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const data = await response.json().catch(() => ({}));
      const verification = data.choices?.[0]?.message?.content?.trim() ?? '';

      if (verification && !verification.includes('通过')) {
        const llmIssues = verification.split('\n').filter((l: string) => l.trim().startsWith('-'));
        for (const issue of llmIssues) {
          issues.push(`[LLM校验] ${issue.replace(/^-\s*/, '')}`);
        }
      }
      if (data.usage) logUsage(runtimeModel.model, data.usage, calcCost(runtimeModel.model, data.usage));
    } catch {
      // LLM 校验失败不阻塞主流程
    }
  }

  return { passed: issues.length === 0, issues };
}

/**
 * 构建上传文件内容上下文——向 LLM 提供可用数据的"目录" + 智能采样。
 *
 * 策略：
 * 1. 文件清单：所有文件的 Sheet/列名/行数（紧凑索引）
 * 2. 财务速览：预计算的资产/负债/权益总计 + Top20 科目
 * 3. 智能采样：小文件全量展开，大文件取前N行
 *    - 这样做是因为流式路径暂不支持 Function Calling 工具调用，
 *    - 所以必须在上下文中提供足够的数据来回答常见问题。
 */
function buildDataContext(params: AskModelParams): string {
  const snapshotPath = params.context?.dataSnapshotPath;
  if (!snapshotPath) return '';

  let snapshot: any = null;
  try {
    if (existsSync(snapshotPath)) {
      snapshot = JSON.parse(readFileSync(snapshotPath, 'utf-8'));
    }
  } catch {
    return '';
  }

  const fileList: Array<{ name: string; path: string; type: string }> = snapshot?.files || [];
  if (!fileList.length) return '';

  const EXCEL_EXTS = new Set(['.xlsx', '.xls', '.xlsm', '.csv']);
  let manifest: Array<any> = snapshot?._manifest || [];
  const summary: any = snapshot?._summary || null;
  const rawSheets: Record<string, Record<string, string[][]>> = snapshot?.raw_sheets || {};

  // 向后兼容：旧版快照没有 _manifest，从 raw_sheets 临时构建
  if (!manifest.length && Object.keys(rawSheets).length > 0) {
    for (const f of fileList) {
      const name = f.name || '';
      const ext = name.toLowerCase().split('.').pop();
      if (!ext || !EXCEL_EXTS.has('.' + ext)) continue;
      const sheets = rawSheets[name];
      if (!sheets) continue;
      const sheetList: Array<any> = [];
      for (const [sname, rows] of Object.entries(sheets)) {
        const header = rows[0] || [];
        const dataRows = rows.length > 1 ? rows.length - 1 : 0;
        sheetList.push({
          name: sname,
          columns: header,
          column_count: header.length,
          data_rows: dataRows,
          sample_rows: rows.slice(1, 4),
        });
      }
      manifest.push({
        name,
        path: f.path || '',
        type: f.type || 'unknown',
        purpose: '',
        sheets: sheetList,
      });
    }
  }

  const MAX_TOTAL_ROWS = 2000;
  const SMALL_SHEET_THRESHOLD = 100;  // 小于此值的sheet全量展示
  const LARGE_SHEET_SAMPLE = 30;       // 大sheet取前N行

  let totalRows = 0;
  const lines: string[] = [];

  // ═══════════════════════════════════════════
  // 第1部分：财务数据速览（如果有余额表）
  // ═══════════════════════════════════════════
  if (summary && summary.account_count) {
    lines.push('## 📈 财务数据速览');
    lines.push('');
    lines.push('| 指标 | 金额（元） |');
    lines.push('|------|-----------|');
    if (summary.total_assets !== undefined) lines.push(`| 资产总计 | ${summary.total_assets.toLocaleString('zh-CN')} |`);
    if (summary.total_liabilities !== undefined) lines.push(`| 负债总计 | ${summary.total_liabilities.toLocaleString('zh-CN')} |`);
    if (summary.total_equity !== undefined) lines.push(`| 权益总计 | ${summary.total_equity.toLocaleString('zh-CN')} |`);
    if (summary.total_revenue !== undefined && summary.total_revenue !== 0) lines.push(`| 本期收入 | ${summary.total_revenue.toLocaleString('zh-CN')} |`);
    if (summary.total_cost !== undefined && summary.total_cost !== 0) lines.push(`| 本期成本 | ${summary.total_cost.toLocaleString('zh-CN')} |`);
    lines.push(`| 科目总数 | ${summary.account_count} |`);
    lines.push('');

    const top10 = (summary.top20_accounts || []).slice(0, 10);
    if (top10.length > 0) {
      lines.push('**期末余额最大的 10 个科目：**');
      lines.push('');
      lines.push('| 编码 | 科目名称 | 期末余额 |');
      lines.push('|------|---------|---------|');
      for (const a of top10) {
        const bal = a.ending_balance || 0;
        lines.push(`| ${a.code || ''} | ${(a.name || '').replace(/\|/g, '\\|')} | ${bal.toLocaleString('zh-CN')} |`);
      }
      lines.push('');
    }
  }

  // ═══════════════════════════════════════════
  // 第2部分：逐个文件展开数据（智能采样）
  // ═══════════════════════════════════════════
  lines.push('## 📁 上传文件内容');
  lines.push('');

  let fileIndex = 0;
  for (const entry of manifest) {
    const name = entry.name || '';
    const ext = name.toLowerCase().split('.').pop();
    if (!ext || !EXCEL_EXTS.has('.' + ext)) continue;

    if (totalRows >= MAX_TOTAL_ROWS) {
      lines.push(`> ⚠ 上下文已达上限（${MAX_TOTAL_ROWS} 行），其余文件未展开。可针对具体文件使用工具查询。`);
      break;
    }

    const purpose = entry.purpose || '';
    const sheets = entry.sheets || [];
    fileIndex++;

    lines.push(`### ${fileIndex}. ${purpose ? `📊 ${purpose}：` : '📄'}${name}`);
    lines.push('');

    // 获取该文件的原始数据
    const fileRawSheets = rawSheets[name] || {};

    for (const sheet of sheets) {
      if (totalRows >= MAX_TOTAL_ROWS) break;

      const sheetName = sheet.name || '';
      const dataRows = sheet.data_rows || 0;
      const colHeaders: string[] = sheet.columns || [];

      if (!dataRows) {
        lines.push(`- **${sheetName}**：空表`);
        lines.push('');
        continue;
      }

      // 决定采样策略
      const rawRows = fileRawSheets[sheetName];
      const isSmall = dataRows <= SMALL_SHEET_THRESHOLD;
      const sampleCount = isSmall ? dataRows : Math.min(LARGE_SHEET_SAMPLE, dataRows);

      lines.push(`**${sheetName}** — ${dataRows} 行 × ${colHeaders.length} 列${isSmall ? '' : `（展示前 ${sampleCount} 行，剩余 ${dataRows - sampleCount} 行可使用工具查询）`}`);
      lines.push('');

      // Markdown 表格
      lines.push('| ' + colHeaders.map((c, i) => c || `列${i + 1}`).join(' | ') + ' |');
      lines.push('|' + colHeaders.map(() => '------').join('|') + '|');

      if (rawRows && rawRows.length > 1) {
        const dataOnly = rawRows.slice(1);
        const display = dataOnly.slice(0, sampleCount);
        for (const row of display) {
          const cells = row.map(c => (c ?? '').replace(/\|/g, '\\|').slice(0, 200));
          while (cells.length < colHeaders.length) cells.push('');
          lines.push('| ' + cells.slice(0, colHeaders.length).join(' | ') + ' |');
        }
        totalRows += display.length;
      }

      lines.push('');

      if (!isSmall && dataRows > sampleCount) {
        lines.push(`> 还有 ${dataRows - sampleCount} 行未展示。如需查看，可使用 \`search_file_content\` 工具搜索。`);
        lines.push('');
      }
    }
  }

  lines.push('---');
  const excelCount = fileList.filter(f => EXCEL_EXTS.has('.' + (f.name || '').toLowerCase().split('.').pop())).length;
  lines.push(`> 💡 共 ${excelCount} 个文件、${totalRows.toLocaleString()} 行数据已展开。`);
  lines.push('> 如需搜索未展示的数据，可使用 **`search_file_content`**（全文搜索）或 **`query_financial_data`**（结构化聚合查询）。');
  lines.push('');

  return lines.join('\n');
}

/** 格式化数字：千分位 + 2 位小数，空值返回 0 */
function fmtNum(val: any): string {
  const n = Number(val);
  if (isNaN(n)) return '0.00';
  return n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function buildUserPrompt(params: AskModelParams, auditCtx?: string): string {
  const context = params.context;
  const hasClientContext = Boolean(context?.clientName);
  const dataContext = buildDataContext(params);

  const lines = [
    hasClientContext ? `客户：${context?.clientName}` : '',
    context?.period ? `期间：${context.period}` : '',
    context?.industry ? `行业：${context.industry}` : '',
    context?.taxpayerType ? `纳税人类型：${formatTaxpayerType(context.taxpayerType)}` : '',
    context?.accountingStandard ? `会计准则/制度：${formatAccountingStandard(context.accountingStandard)}` : '',
    auditCtx ? `当前检查报告（按问题相关性排序）：\n${auditCtx}` : '',
    dataContext,
    `用户问题：${params.prompt}`
  ].filter(Boolean);

  return lines.join('\n\n');
}

function formatIndustry(value: string): string {
  const labels: Record<string, string> = {
    manufacturing: '制造业', retail: '零售业', service: '服务业',
    construction: '建筑业', technology: '科技公司'
  };
  return labels[value] ?? value;
}

function formatTaxpayerType(value: string): string {
  const labels: Record<string, string> = {
    general_vat: '一般纳税人', small_scale_vat: '小规模纳税人', non_vat: '非增值税纳税主体'
  };
  return labels[value] ?? value;
}

function formatAccountingStandard(value: string): string {
  const labels: Record<string, string> = {
    enterprise_standard: '企业会计准则', small_business_standard: '小企业会计准则',
    business_entity_standard: '事业单位会计制度'
  };
  return labels[value] ?? value;
}

function formatEntityType(value: string): string {
  const labels: Record<string, string> = {
    corporate: '法人有限公司', small_low_profit: '小型微利企业', high_tech: '高新技术企业',
    individual_business: '个体工商户', sole_proprietorship: '个人独资企业', partnership: '合伙企业'
  };
  return labels[value] ?? value;
}

// ── 语义检索：用 LLM 做 relevance ranking ──

async function semanticSearchFindings(
  question: string,
  findings: Array<any>,
  runtimeModel: RuntimeModelConfig
): Promise<number[]> {
  if (!findings.length) return [];
  if (findings.length <= 10) return findings.map((_, i) => i); // 少量 finding 全返回

  // 构建简洁的 finding 列表供 LLM 筛选
  const findingList = findings.map((f, i) =>
    `${i}|[${f.severity}] ${f.rule_id} ${f.rule_name}|${f.voucher_no ?? '-'}|${f.account_name ?? '-'}|${f.recommendation?.slice(0, 40) ?? '-'}`
  ).join('\n');

  try {
    const response = await fetch(
      `${runtimeModel.baseUrl.replace(/\/$/, '')}/chat/completions`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${runtimeModel.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: runtimeModel.model,
          temperature: 0,
          max_tokens: 200,
          messages: [{
            role: 'user',
            content: `用户问题："${question}"\n\n以下是finding列表（格式：序号|等级|规则|凭证号|科目|建议）：\n${findingList}\n\n请选出与用户问题最相关的finding序号（最多10个），用逗号分隔返回，只返回数字如"0,3,7,12"。不要解释。`
          }]
        })
      }
    );
    const data = await response.json().catch(() => ({}));
    const text = data.choices?.[0]?.message?.content?.trim() ?? '';
    const indices: number[] = text.match(/\d+/g)?.map(Number).filter((n: number) => n >= 0 && n < findings.length) ?? [];
    if (data.usage) logUsage(runtimeModel.model, data.usage, calcCost(runtimeModel.model, data.usage));
    return indices.slice(0, 10);
  } catch {
    return []; // 失败时回退到关键词匹配
  }
}

// ── 动态上下文构造器：按用户问题检索相关 Finding ──

function buildAuditContext(question: string, report: CheckReport, params: AskModelParams, semanticIndices?: number[]): string {
  if (!report || !report.findings?.length) return '';

  const ctx = params.context;
  const findings = report.findings;

  // 1. 从用户问题提取搜索词
  const searchTerms = extractSearchTerms(question, findings);

  // 2. 对每条 finding 评分
  const scored = findings.map((f, idx) => ({
    finding: f,
    originalIndex: idx,
    score: scoreRelevance(f, searchTerms),
  }));

  // 3. 按相关性排序，取前 10
  const relevant = scored
    .filter(s => s.score > 0 || s.finding.severity === 'HIGH')
    .sort((a, b) => b.score - a.score || severityOrder(b.finding.severity) - severityOrder(a.finding.severity))
    .slice(0, 10);

  if (!relevant.length) return '';

  // 4. 构建完整上下文
  const lines: string[] = [
    `## 当前检查报告`,
    `评分：${report.score}/100 | HIGH ${report.issues_by_severity.HIGH} / MEDIUM ${report.issues_by_severity.MEDIUM} / LOW ${report.issues_by_severity.LOW}`,
    report.import_errors?.length ? `导入问题：${report.import_errors.slice(0,3).map((e:any) => e.message).join('；')}` : '',
    '',
    `### 与问题相关的 Finding（按相关性排序，共 ${relevant.length}/${findings.length} 条）`,
    '',
  ];

  for (const { finding: f, originalIndex: i, score } of relevant) {
    const statusLabel = formatFindingStatus(f);
    const ruleId = f.rule_id ?? '';
    const ruleName = f.rule_name ?? '';
    const sev = f.severity ?? '';
    const severityMark = { HIGH: '🔴', MEDIUM: '🟡', LOW: '🟢', INFO: 'ℹ️' }[sev] ?? '';

    lines.push(`#### ${i + 1}. ${severityMark} [${sev}] ${ruleId} ${ruleName} ${statusLabel}`);
    if (f.voucher_no) lines.push(`- 凭证号：${f.voucher_no}（${f.voucher_date ?? '-'}）`);
    if (f.account_name) lines.push(`- 科目：${f.account_name}`);
    if (f.amount != null) lines.push(`- 金额：${f.amount.toLocaleString()} 元`);

    // 完整证据
    if (f.evidence?.length) {
      lines.push(`- 证据：`);
      for (const ev of f.evidence.slice(0, 5)) lines.push(`    - ${ev}`);
    }

    if (f.calculation) lines.push(`- 计算过程：${f.calculation}`);
    if (f.recommendation) lines.push(`- 改进建议：${f.recommendation}`);
    if (f.requires_human_review) lines.push(`- ⚠ 需人工复核`);

    // 来源定位
    if (f.source_refs?.length) {
      lines.push(`- 来源定位：`);
      for (const ref of f.source_refs.slice(0, 5)) {
        const loc = [ref.source_file, ref.row_no ? `第${ref.row_no}行` : '', ref.voucher_no, ref.account_name].filter(Boolean).join(' / ');
        if (loc) lines.push(`    - ${loc}`);
      }
    }

    lines.push('');
  }

  // 5. 附：其他 Finding 概览（供模型了解全貌）
  const others = scored.filter(s => s.score === 0 && s.finding.severity !== 'HIGH');
  if (others.length > 0) {
    lines.push(`### 未匹配但仍需关注的 Finding（${others.length} 条）`);
    for (const { finding: f } of others.slice(0, 5)) {
      lines.push(`- [${f.severity}] ${f.rule_id} ${f.rule_name} ${f.voucher_no ? `(凭证 ${f.voucher_no})` : ''} —— ${f.recommendation?.slice(0, 40) ?? ''}`);
    }
    lines.push('');
  }

  // 6. 提示
  lines.push('注意：以上 finding 状态可能已被用户修改（确认/忽略/豁免），回答时应以用户的后续描述为准。');

  return lines.join('\n');
}

// ── 搜索词提取 ──

function extractSearchTerms(question: string, findings: Array<any>): string[] {
  const terms: string[] = [];
  const q = question.toLowerCase();

  // 凭证号：记-XXX, 收-XXX, 付-XXX, 转-XXX
  const voucherMatch = q.match(/([记收发转]-\d+[-\d]*)/g);
  if (voucherMatch) terms.push(...voucherMatch);

  // 规则ID：L1-XXX, L2-XXX, L3-XXX
  const ruleMatch = q.match(/(L[123][-_]\w+[-_]\d+)/gi);
  if (ruleMatch) terms.push(...ruleMatch.map(t => t.toUpperCase()));

  // Finding ID：F-L1-XXX, F-L2-XXX
  const fidMatch = q.match(/(F-L\d[-_]\w+[-_]\d+)/gi);
  if (fidMatch) terms.push(...fidMatch.map(t => t.toUpperCase()));

  // 科目名称：从 finding 中提取匹配的科目
  const allAccounts = new Set(findings.map(f => f.account_name).filter(Boolean));
  for (const acct of allAccounts) {
    if (q.includes(acct as string)) terms.push(acct as string);
  }

  // 关键词：税/销项/进项/发票/折旧/结转/冲销/红字/往来/预收/存货/成本/收入/借贷/不平
  const keywords = ['税', '销项', '进项', '发票', '折旧', '结转', '冲销', '红字', '往来', '预收', '存货', '成本', '收入', '借贷', '不平', '跳号', '摘要', '科目', '金额', '余额'];
  for (const kw of keywords) {
    if (q.includes(kw)) terms.push(kw);
  }

  return [...new Set(terms)];
}

// ── 相关性评分 ──

function scoreRelevance(finding: any, searchTerms: string[]): number {
  if (!searchTerms.length) return 1; // 无搜索词时默认全部相关
  let score = 0;
  const fields = [
    finding.voucher_no ?? '',
    finding.account_name ?? '',
    finding.rule_id ?? '',
    finding.rule_name ?? '',
    finding.finding_id ?? '',
    finding.title ?? '',
    (finding.evidence ?? []).join(' '),
    finding.recommendation ?? '',
    finding.calculation ?? ''
  ];

  for (const term of searchTerms) {
    const t = term.toLowerCase();
    for (const field of fields) {
      if (field.toLowerCase().includes(t)) {
        score += t.length >= 4 ? 3 : 2; // 长匹配权重更高
      }
    }
  }
  return score;
}

function severityOrder(sev: string): number {
  return { HIGH: 3, MEDIUM: 2, LOW: 1, INFO: 0 }[sev] ?? 0;
}

function formatFindingStatus(f: any): string {
  const status = f.status ?? 'open';
  const labels: Record<string, string> = {
    open: '', confirmed: '【已确认】', ignored: '【已忽略】',
    waived: '【已豁免】', review_required: ''
  };
  return labels[status] ?? '';
}
