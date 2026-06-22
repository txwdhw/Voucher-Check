import type { IpcMain, WebContents } from 'electron';
import type { AskModelParams, AskModelResult, CheckReport } from '../../src/types/api.js';
import { runAgentTool, TAX_TOOL_DEFINITIONS, executeTaxTool, setTaxToolContext, type TaxToolContext } from '../services/agent-tools.js';
import { getRuntimeModelConfig, type RuntimeModelConfig } from './settings-ipc.js';

type ChatMessage = { role: 'system' | 'user' | 'assistant' | 'tool'; content: string; tool_call_id?: string };
type ChatResponse = {
  choices?: Array<{
    message?: { content?: string; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> };
    delta?: { content?: string };
  }>;
  error?: { message?: string };
};

// ── 简单 token 估算（中文 ~1.5 字/token）──
function estimateTokens(text: string): number {
  const chinese = (text.match(/[一-鿿]/g) ?? []).length;
  const other = text.length - chinese;
  return Math.ceil(chinese / 1.5 + other / 4);
}

// ── 响应缓存 ──
const responseCache = new Map<string, { answer: string; expires: number }>();
const CACHE_TTL = 5 * 60 * 1000; // 5 分钟

function cacheKey(params: AskModelParams): string {
  return `${params.modelId}|${params.taskType}|${params.prompt}|${params.context?.clientName ?? ''}`;
}

// ── 模型回退链 ──
const FALLBACK_CHAIN = ['deepseek-v4-pro', 'deepseek-v4-flash', 'glm', 'kimi'];

function sleep(ms: number) { return new Promise((r) => setTimeout(r, ms)); }

export function registerLlmIpc(ipcMain: IpcMain) {
  // ── 非流式（保留兼容 + 函数调用 + 缓存）──
  ipcMain.handle('llm:ask', async (_event, params: AskModelParams): Promise<AskModelResult> => {
    // 缓存检查（仅 short-chat 非客户模式）
    if (params.taskType === 'short-chat' && !params.context?.clientName) {
      const key = cacheKey(params);
      const cached = responseCache.get(key);
      if (cached && cached.expires > Date.now()) {
        return { answer: cached.answer, modelId: params.modelId, model: 'cached' };
      }
    }

    if (!params.context?.clientName) {
      const toolResult = await runAgentTool(params.prompt);
      if (toolResult.handled) {
        if (toolResult.synthesize) {
          const runtimeModel = await resolveModelWithFallback(params.modelId, params.taskType);
          const answer = await askModelWithRetry(runtimeModel, [
            { role: 'system', content: '你是一个通用智能体。用户问题需要结合工具结果回答。请基于工具结果综合，不要编造工具结果中没有的事实；涉及网页或搜索结果时，保留关键链接。' },
            ...buildHistoryMessages(params),
            { role: 'user', content: [`用户问题：${params.prompt}`, `工具：${toolResult.toolName}`, `工具结果：\n${toolResult.answer}`].join('\n\n') }
          ], 0.2);

          return { answer, modelId: runtimeModel.id, model: `${runtimeModel.model}+${toolResult.toolName}` };
        }
        return { answer: toolResult.answer, modelId: `tool:${toolResult.toolName}`, model: toolResult.toolName };
      }
    }

    // 设置财税工具上下文
    if (params.context?.clientName) {
      setTaxToolContext(buildTaxContext(params));
    }

    const runtimeModel = await resolveModelWithFallback(params.modelId, params.taskType);
    const messages: ChatMessage[] = [
      { role: 'system', content: buildSystemPrompt(params) },
      ...buildHistoryMessages(params),
      { role: 'user', content: buildUserPrompt(params) }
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
    const streamId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    try {
      const runtimeModel = await resolveModelWithFallback(params.modelId, params.taskType);
      const temperature = params.context?.clientName ? 0.1 : 0.3;
      const messages: ChatMessage[] = [
        { role: 'system', content: buildSystemPrompt(params) },
        ...buildHistoryMessages(params),
        { role: 'user', content: buildUserPrompt(params) }
      ];

      const response = await fetchWithRetry(
        `${runtimeModel.baseUrl.replace(/\/$/, '')}/chat/completions`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${runtimeModel.apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: runtimeModel.model,
            temperature,
            messages,
            stream: true
          })
        }
      );

      if (!response.ok || !response.body) {
        const errorText = await response.text().catch(() => '');
        sender.send('llm:stream-error', { streamId, error: `HTTP ${response.status}: ${errorText}` });
        return { answer: '', modelId: runtimeModel.id, model: runtimeModel.model };
      }

      sender.send('llm:stream-start', { streamId, modelId: runtimeModel.id, model: runtimeModel.model });

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullContent = '';

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? ''; // 保留未完成行

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || !trimmed.startsWith('data:')) continue;
            const data = trimmed.slice(5).trim();
            if (data === '[DONE]') {
              sender.send('llm:stream-end', { streamId });
              return { answer: fullContent, modelId: runtimeModel.id, model: runtimeModel.model };
            }

            try {
              const parsed = JSON.parse(data) as ChatResponse;
              const delta = parsed.choices?.[0]?.delta?.content;
              if (delta) {
                fullContent += delta;
                sender.send('llm:stream-chunk', { streamId, content: delta });
              }
            } catch {
              // 非 JSON 行（如注释），跳过
            }
          }
        }
      } finally {
        reader.releaseLock();
      }

      // 流正常结束但未收到 [DONE]
      sender.send('llm:stream-end', { streamId });
      return { answer: fullContent, modelId: runtimeModel.id, model: runtimeModel.model };

    } catch (error: any) {
      sender.send('llm:stream-error', { streamId, error: error?.message ?? String(error) });
      return { answer: '', modelId: 'error', model: '' };
    }
  });

  // ── 流式取消 ──
  ipcMain.handle('llm:cancel-stream', async () => {
    // 当前仅做标记，实际的 AbortController 需要更复杂的生命周期管理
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

async function fetchWithRetry(url: string, init: RequestInit, maxRetries = 2): Promise<Response> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30000);
      const response = await fetch(url, { ...init, signal: controller.signal });
      clearTimeout(timeout);
      return response;
    } catch (error: any) {
      lastError = error;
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
) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  const response = await fetch(
    `${runtimeModel.baseUrl.replace(/\/$/, '')}/chat/completions`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${runtimeModel.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: runtimeModel.model,
        temperature,
        messages
      }),
      signal: controller.signal
    }
  );
  clearTimeout(timeout);

  const data = (await response.json().catch(() => ({}))) as ChatResponse;
  if (!response.ok) {
    throw new Error(data.error?.message ?? `请求失败：HTTP ${response.status}`);
  }

  const answer = data.choices?.[0]?.message?.content?.trim();
  if (!answer) {
    throw new Error('模型没有返回有效回答。');
  }

  return answer;
}

// ── 函数调用循环（最多3轮）──

async function askWithFunctionCalling(
  runtimeModel: RuntimeModelConfig,
  messages: ChatMessage[],
  params: AskModelParams
): Promise<string> {
  const hasClientContext = Boolean(params.context?.clientName);
  const tools = hasClientContext ? TAX_TOOL_DEFINITIONS : undefined;
  const temperature = hasClientContext ? 0.1 : 0.3;

  let currentMessages = [...messages];
  let round = 0;
  const maxRounds = 3;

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
        body: JSON.stringify({
          model: runtimeModel.model,
          temperature,
          messages: currentMessages,
          ...(tools ? { tools } : {})
        })
      }
    );

    const data = (await response.json().catch(() => ({}))) as ChatResponse;
    if (!response.ok) throw new Error(data.error?.message ?? `请求失败：HTTP ${response.status}`);

    const choice = data.choices?.[0];
    const msg = choice?.message;

    // 文本回复 → 结束
    if (msg?.content && !msg.tool_calls?.length) {
      return msg.content.trim();
    }

    // 函数调用
    if (msg?.tool_calls?.length) {
      currentMessages.push({ role: 'assistant', content: '', tool_calls: msg.tool_calls } as any);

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

function buildSystemPrompt(params: AskModelParams): string {
  const ctx = params.context;

  // 无客户上下文 → 通用模式
  if (!ctx?.clientName) {
    return [
      '你是一个通用智能体，可以帮助用户完成写作、代码、分析、计划、解释、翻译、学习、办公等一般任务。',
      '回答要直接、清楚、可执行。',
      '如果用户的问题信息不足，先基于合理假设回答，并指出需要补充的信息。',
      '不要把当前对话强行限定为凭证检查或财务场景。'
    ].join('\n');
  }

  // ── 客户上下文 → 财税专家模式 ──
  const industryLabel = formatIndustry(ctx.industry ?? '');
  const taxpayerLabel = formatTaxpayerType(ctx.taxpayerType ?? '');
  const standardLabel = formatAccountingStandard(ctx.accountingStandard ?? '');
  const entityLabel = formatEntityType(ctx.entityType ?? '');

  return [
    `你是一名资深中国财税专家，拥有注册会计师和税务师资质，目前正在协助${industryLabel}行业的客户进行账务复核。`,
    '',
    `## 客户背景`,
    `- 行业：${industryLabel}`,
    `- 纳税人类型：${taxpayerLabel}`,
    `- 会计准则：${standardLabel}`,
    entityLabel ? `- 实体类型：${entityLabel}` : '',
    `- 客户名称：${ctx.clientName}`,
    ctx.period ? `- 检查期间：${ctx.period}` : '',
    '',
    '## 回答原则',
    '1. **基于证据**：涉及凭证检查、风险、复核时，必须以本地规则引擎报告为事实基础，不得自行编造凭证号、科目、金额或审计结论。',
    '2. **区分确定性**：明确区分"基于凭证数据可以判断"和"需要外部资料核实"两类结论。不确定的地方必须标注。',
    '3. **引用法规**：涉及税法时引用具体文号（如财税〔2016〕36号、国家税务总局公告等），并注明适用条件。',
    '4. **实用导向**：给出可操作的处理建议（具体分录、申报表栏次、补税计算过程），而非泛泛而谈。',
    '5. **行业匹配**：考虑该企业所在行业（' + industryLabel + '）和纳税人类型（' + taxpayerLabel + '）的特殊性，不给出与客户税务身份矛盾的答案。',
    '6. **底线意识**：触及虚开发票、隐匿收入、骗取退税等红线问题时，必须明确指出法律后果。',
    '',
    ctx.report ? `## 当前检查报告\n${summarizeReportBrief(ctx.report)}` : '',
    ctx.report ? '\n注意：以上报告可能被用户进一步修改（确认/忽略/豁免），回答时应以用户的后续描述为准。' : ''
  ].filter(Boolean).join('\n');
}

function buildUserPrompt(params: AskModelParams): string {
  const context = params.context;
  const hasClientContext = Boolean(context?.clientName);
  const lines = [
    hasClientContext ? `客户：${context?.clientName}` : '当前模式：通用对话，无客户凭证上下文',
    context?.period ? `期间：${context.period}` : '',
    context?.industry ? `行业：${context.industry}` : '',
    context?.taxpayerType ? `纳税人类型：${formatTaxpayerType(context.taxpayerType)}` : '',
    context?.accountingStandard ? `会计准则/制度：${formatAccountingStandard(context.accountingStandard)}` : '',
    context?.report ? `当前检查报告摘要：\n${summarizeReportForUser(context.report)}` : '',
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

function summarizeReportForUser(report: CheckReport): string {
  const topFindings = report.findings.slice(0, 8).map((f, i) => {
    return [
      `${i + 1}. [${f.severity}] ${f.rule_id} ${f.rule_name}`,
      f.voucher_no ? `凭证：${f.voucher_no}` : '',
      f.account_name ? `科目：${f.account_name}` : '',
      `建议：${f.recommendation?.slice(0, 50) ?? ''}`
    ].filter(Boolean).join('；');
  });

  return [
    `评分：${report.score}/100`,
    `风险统计：HIGH ${report.issues_by_severity.HIGH} / MEDIUM ${report.issues_by_severity.MEDIUM} / LOW ${report.issues_by_severity.LOW} / INFO ${report.issues_by_severity.INFO}`,
    topFindings.length ? `主要发现：\n${topFindings.join('\n')}` : '当前规则范围内未发现异常。'
  ].filter(Boolean).join('\n');
}

function summarizeReportBrief(report: CheckReport): string {
  const highCount = report.issues_by_severity.HIGH;
  const mediumCount = report.issues_by_severity.MEDIUM;
  const totalFindings = report.findings.length;

  if (totalFindings === 0) {
    return '本期检查未发现异常问题，账目在规则范围内基本干净。';
  }

  const top3 = report.findings.slice(0, 3).map((f, i) =>
    `${i + 1}. ${f.rule_name}（${f.severity}）——${f.recommendation?.slice(0, 40) ?? '请人工复核'}`
  ).join('\n');

  let summary = `评分 ${report.score}/100，共发现 ${totalFindings} 个问题（`;
  if (highCount) summary += `🔴${highCount}个需立即处理、`;
  if (mediumCount) summary += `🟡${mediumCount}个需关注、`;
  summary += `）。`;
  if (highCount) summary += `\n重点问题：\n${top3}`;

  return summary;
}
