import type { IpcMain } from 'electron';
import type { AskModelParams, AskModelResult, CheckReport } from '../../src/types/api.js';
import { runAgentTool } from '../services/agent-tools.js';
import { getRuntimeModelConfig } from './settings-ipc.js';

type ChatResponse = {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
  error?: {
    message?: string;
  };
};

export function registerLlmIpc(ipcMain: IpcMain) {
  ipcMain.handle('llm:ask', async (_event, params: AskModelParams): Promise<AskModelResult> => {
    if (!params.context?.clientName) {
      const toolResult = await runAgentTool(params.prompt);
      if (toolResult.handled) {
        if (toolResult.synthesize) {
          const runtimeModel = await getRuntimeModelConfig(params.modelId, params.taskType);
          const answer = await askModelWithMessages(runtimeModel, [
            {
              role: 'system',
              content:
                '你是一个通用智能体。用户问题需要结合工具结果回答。请基于工具结果综合，不要编造工具结果中没有的事实；涉及网页或搜索结果时，保留关键链接。'
            },
            ...buildHistoryMessages(params),
            {
              role: 'user',
              content: [`用户问题：${params.prompt}`, `工具：${toolResult.toolName}`, `工具结果：\n${toolResult.answer}`].join('\n\n')
            }
          ], 0.2);

          return {
            answer,
            modelId: runtimeModel.id,
            model: `${runtimeModel.model}+${toolResult.toolName}`
          };
        }

        return {
          answer: toolResult.answer,
          modelId: `tool:${toolResult.toolName}`,
          model: toolResult.toolName
        };
      }
    }

    const runtimeModel = await getRuntimeModelConfig(params.modelId, params.taskType);
    const answer = await askModelWithMessages(runtimeModel, [
      {
        role: 'system',
        content: buildSystemPrompt(params)
      },
      ...buildHistoryMessages(params),
      {
        role: 'user',
        content: buildUserPrompt(params)
      }
    ], params.context?.clientName ? 0.1 : 0.3);

    return {
      answer,
      modelId: runtimeModel.id,
      model: runtimeModel.model
    };
  });
}

async function askModelWithMessages(
  runtimeModel: { baseUrl: string; apiKey: string; model: string },
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  temperature: number,
) {
  const response = await fetch(`${runtimeModel.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${runtimeModel.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: runtimeModel.model,
        temperature,
        messages
      })
    });

    const data = (await response.json().catch(() => ({}))) as ChatResponse;
    if (!response.ok) {
      throw new Error(data.error?.message ?? `DeepSeek 请求失败：HTTP ${response.status}`);
    }

    const answer = data.choices?.[0]?.message?.content?.trim();
    if (!answer) {
      throw new Error('DeepSeek 没有返回有效回答。');
    }

    return answer;
}

function buildHistoryMessages(params: AskModelParams): Array<{ role: 'user' | 'assistant'; content: string }> {
  const history = params.history ?? [];
  const withoutCurrentDuplicate = history.filter((message, index) => {
    const isLast = index === history.length - 1;
    return !(isLast && message.role === 'user' && message.content.trim() === params.prompt.trim());
  });

  return withoutCurrentDuplicate
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .map((message) => ({
      role: message.role,
      content: message.content
    }));
}

function buildSystemPrompt(params: AskModelParams) {
  if (!params.context?.clientName) {
    return [
      '你是一个通用智能体，可以帮助用户完成写作、代码、分析、计划、解释、翻译、学习、办公等一般任务。',
      '回答要直接、清楚、可执行。',
      '如果用户的问题信息不足，先基于合理假设回答，并指出需要补充的信息。',
      '不要把当前对话强行限定为凭证检查或财务场景。'
    ].join('\n');
  }

  return [
    '你是一个面向中国财务人员的客户工作区助手。',
    '当前对话带有客户、期间、行业等上下文；用户可能询问凭证检查，也可能询问该客户相关的其他事务。',
    '涉及凭证检查、风险、复核、报告解释时，必须以本地规则引擎报告为证据，不要自行编造审计结论。',
    '涉及普通办公、写作、解释、计划等非凭证问题时，可以正常回答，但要尊重客户上下文。'
  ].join('\n');
}

function buildUserPrompt(params: AskModelParams) {
  const context = params.context;
  const hasClientContext = Boolean(context?.clientName);
  const lines = [
    hasClientContext ? `客户：${context?.clientName}` : '当前模式：通用对话，无客户凭证上下文',
    context?.period ? `期间：${context.period}` : '',
    context?.industry ? `行业：${context.industry}` : '',
    context?.taxpayerType ? `纳税人类型：${formatTaxpayerType(context.taxpayerType)}` : '',
    context?.accountingStandard ? `会计准则/制度：${formatAccountingStandard(context.accountingStandard)}` : '',
    context?.report ? `当前检查报告摘要：\n${summarizeReport(context.report)}` : '',
    `用户问题：${params.prompt}`
  ].filter(Boolean);

  return lines.join('\n\n');
}

function formatTaxpayerType(value: string) {
  const labels: Record<string, string> = {
    general_vat: '一般纳税人',
    small_scale_vat: '小规模纳税人',
    non_vat: '非增值税纳税主体'
  };
  return labels[value] ?? value;
}

function formatAccountingStandard(value: string) {
  const labels: Record<string, string> = {
    enterprise_standard: '企业会计准则',
    small_business_standard: '小企业会计准则',
    business_entity_standard: '事业单位会计制度'
  };
  return labels[value] ?? value;
}

function summarizeReport(report: CheckReport) {
  const topFindings = report.findings.slice(0, 8).map((finding, index) => {
    return [
      `${index + 1}. ${finding.rule_id} ${finding.rule_name} ${finding.severity}`,
      finding.voucher_no ? `凭证号：${finding.voucher_no}` : '',
      finding.account_name ? `科目：${finding.account_name}` : '',
      finding.amount !== undefined ? `金额：${finding.amount}` : '',
      `计算：${finding.calculation}`,
      `建议：${finding.recommendation}`
    ]
      .filter(Boolean)
      .join('；');
  });

  return [
    `评分：${report.score}`,
    `风险统计：高 ${report.issues_by_severity.HIGH}，中 ${report.issues_by_severity.MEDIUM}，低 ${report.issues_by_severity.LOW}，提示 ${report.issues_by_severity.INFO}`,
    report.import_errors.length ? `导入问题：${report.import_errors.slice(0, 5).map((error) => error.message).join('；')}` : '',
    topFindings.length ? `主要问题：\n${topFindings.join('\n')}` : '当前规则范围内未发现异常。'
  ]
    .filter(Boolean)
    .join('\n');
}
