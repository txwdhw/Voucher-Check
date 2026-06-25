import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { CheckReport, ClientRuleOverride, EngineProgress, EntityType, FieldMappingInfo, FileInfo, FindingStatus, WorkspaceFolder } from '../types/api';

export type MessageRole = 'assistant' | 'user' | 'system';
export type ClientStatus = 'ready' | 'review' | 'clean';
export type TaxpayerType = 'general_vat' | 'small_scale_vat' | 'non_vat';
export type AccountingStandard = 'enterprise_standard' | 'small_business_standard' | 'business_entity_standard';

export interface ClientWorkspace {
  id: string;
  name: string;
  shortName: string;
  industry: string;
  taxpayerType: TaxpayerType;
  accountingStandard: AccountingStandard;
  entityType: EntityType;
  period: string;
  status: ClientStatus;
  score?: number;
  updatedAt: string;
  fieldMapping?: FieldMappingInfo | null;
  ruleOverrides?: ClientRuleOverride[];
}

export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  images?: string[];
  files?: FileInfo[];
  report?: CheckReport;
}

interface WorkspaceData {
  files: FileInfo[];
  messages: ChatMessage[];
  activeReport: CheckReport | null;
  folder: WorkspaceFolder | null;
}

interface CreateClientInput {
  name: string;
  industry: string;
  taxpayerType: TaxpayerType;
  accountingStandard: AccountingStandard;
  entityType: EntityType;
  period: string;
  folder?: WorkspaceFolder | null;
}

interface UpdateClientInput {
  clientId: string;
  name: string;
  industry: string;
  taxpayerType: TaxpayerType;
  accountingStandard: AccountingStandard;
  entityType: EntityType;
  period: string;
  folder?: WorkspaceFolder | null;
  resetContext?: boolean;
}

interface ChatState {
  clients: ClientWorkspace[];
  workspaceData: Record<string, WorkspaceData>;
  workspaceRoot: string;
  activeModelId: string;
  activeClientId: string | null;
  messages: ChatMessage[];
  files: FileInfo[];
  industry: string;
  progress: EngineProgress | null;
  activeReport: CheckReport | null;
  isRunning: boolean;
  setActiveClient: (clientId: string) => void;
  createClient: (input: CreateClientInput) => void;
  deleteClient: (clientId: string) => void;
  updateClientInfo: (input: UpdateClientInput) => void;
  updateActiveClientPeriod: (period: string) => void;
  setWorkspaceRoot: (rootPath: string) => void;
  setActiveModelId: (modelId: string) => void;
  setActiveWorkspaceFolder: (folder: WorkspaceFolder) => void;
  setFiles: (files: FileInfo[]) => void;
  setIndustry: (industry: string) => void;
  addMessage: (message: ChatMessage) => void;
  updateMessage: (messageId: string, content: string) => void;
  setProgress: (progress: EngineProgress | null) => void;
  setReport: (report: CheckReport) => void;
  updateFindingStatus: (findingId: string, status: FindingStatus, note?: string) => void;
  setRunning: (isRunning: boolean) => void;
  saveClientFieldMapping: (clientId: string, mapping: FieldMappingInfo) => void;
  saveClientRuleOverrides: (clientId: string, overrides: ClientRuleOverride[]) => void;
}

type PersistedChatState = Pick<
  ChatState,
  | 'clients'
  | 'workspaceData'
  | 'workspaceRoot'
  | 'activeModelId'
  | 'activeClientId'
  | 'industry'
>;

const seededClientIds = new Set(['client-hengyuan', 'client-yunqi', 'client-ruihe']);
const defaultWorkspaceRoot = 'D:\\VoucherAI工作空间';

function stripImagesFromMessages(
  workspaceData: Record<string, WorkspaceData>
): Record<string, WorkspaceData> {
  const result: Record<string, WorkspaceData> = {};
  for (const [key, data] of Object.entries(workspaceData)) {
    result[key] = {
      ...data,
      messages: data.messages.map(({ images: _, ...rest }) => rest),
    };
  }
  return result;
}

export const useChatStore = create<ChatState>()(
  persist(
    (set) => ({
      clients: [],
      workspaceData: {},
      workspaceRoot: defaultWorkspaceRoot,
      activeModelId: 'auto',
      activeClientId: null,
      messages: [],
      files: [],
      industry: '制造业',
      progress: null,
      activeReport: null,
      isRunning: false,

      setActiveClient: (clientId) =>
        set((state) => {
          const client = state.clients.find((item) => item.id === clientId);
          const data = state.workspaceData[clientId] ?? createEmptyWorkspaceData(client?.name);
          return {
            activeClientId: clientId,
            industry: client?.industry ?? state.industry,
            files: data.files,
            messages: data.messages,
            activeReport: data.activeReport,
            progress: null
          };
        }),

      createClient: (input) =>
        set((state) => {
          const id = `client-${Date.now()}`;
          const client: ClientWorkspace = {
            id,
            name: input.name,
            shortName: makeShortName(input.name),
            industry: input.industry,
            taxpayerType: input.taxpayerType,
            accountingStandard: input.accountingStandard,
            entityType: input.entityType,
            period: input.period,
            status: 'ready',
            updatedAt: new Date().toISOString()
          };
          const data = createEmptyWorkspaceData(client.name, input.folder);
          return {
            clients: [client, ...state.clients],
            workspaceData: {
              ...state.workspaceData,
              [id]: data
            },
            activeClientId: id,
            industry: client.industry,
            files: data.files,
            messages: data.messages,
            activeReport: data.activeReport,
            progress: null
          };
        }),

      deleteClient: (clientId) =>
        set((state) => {
          const clients = state.clients.filter((client) => client.id !== clientId);
          const { [clientId]: _removed, ...workspaceData } = state.workspaceData;
          if (state.activeClientId !== clientId) {
            return { clients, workspaceData };
          }

          const fallbackClient = clients[0] ?? null;
          if (fallbackClient) {
            const data = workspaceData[fallbackClient.id] ?? createEmptyWorkspaceData(fallbackClient.name);
            return {
              clients,
              workspaceData,
              activeClientId: fallbackClient.id,
              industry: fallbackClient.industry,
              files: data.files,
              messages: data.messages,
              activeReport: data.activeReport,
              progress: null
            };
          }

          // 最后一个客户被删除，回到空白状态
          return {
            clients,
            workspaceData,
            activeClientId: null,
            files: [],
            messages: [],
            activeReport: null,
            progress: null
          };
        }),

      updateClientInfo: (input) =>
        set((state) => {
          const existingData = state.workspaceData[input.clientId] ?? createEmptyWorkspaceData(input.name);
          const nextData: WorkspaceData = input.resetContext
            ? {
                files: [],
                activeReport: null,
                folder: input.folder ?? existingData.folder,
                messages: [
                  {
                    id: `period-change-${Date.now()}`,
                    role: 'assistant',
                    content: `已切换到 ${input.name} 工作空间。请重新选择要分析的月份文件夹或文件。`
                  }
                ]
              }
            : {
                ...existingData,
                folder: input.folder ?? existingData.folder
              };
          const isActive = state.activeClientId === input.clientId;

          return {
            clients: state.clients.map((client) =>
              client.id === input.clientId
                ? {
                    ...client,
                    name: input.name,
                    shortName: makeShortName(input.name),
                    industry: input.industry,
                    taxpayerType: input.taxpayerType,
                    accountingStandard: input.accountingStandard,
                    entityType: input.entityType,
                    period: input.period,
                    status: input.resetContext ? 'ready' : client.status,
                    score: input.resetContext ? undefined : client.score,
                    updatedAt: new Date().toISOString()
                  }
                : client
            ),
            workspaceData: {
              ...state.workspaceData,
              [input.clientId]: nextData
            },
            ...(isActive
              ? {
                  industry: input.industry,
                  files: nextData.files,
                  messages: nextData.messages,
                  activeReport: nextData.activeReport,
                  progress: null
                }
              : {})
          };
        }),

      updateActiveClientPeriod: (period) =>
        set((state) => ({
          clients: state.clients.map((client) =>
            client.id === state.activeClientId
              ? { ...client, period, updatedAt: new Date().toISOString() }
              : client
          )
        })),

      setWorkspaceRoot: (rootPath) => set({ workspaceRoot: normalizeWorkspaceRoot(rootPath) }),
      setActiveModelId: (modelId) => set({ activeModelId: modelId }),

      setActiveWorkspaceFolder: (folder) =>
        set((state) => {
          if (!state.activeClientId) {
            return {};
          }
          const data = getActiveWorkspaceData(state);
          return {
            workspaceData: {
              ...state.workspaceData,
              [state.activeClientId]: {
                ...data,
                folder
              }
            }
          };
        }),

      setFiles: (files) =>
        set((state) => {
          if (!state.activeClientId) {
            return { files };
          }
          const data = getActiveWorkspaceData(state);
          return {
            files,
            workspaceData: {
              ...state.workspaceData,
              [state.activeClientId]: {
                ...data,
                files
              }
            },
            clients: touchActiveClient(state.clients, state.activeClientId)
          };
        }),

      setIndustry: (industry) =>
        set((state) => ({
          industry,
          clients: state.clients.map((client) =>
            client.id === state.activeClientId
              ? { ...client, industry, updatedAt: new Date().toISOString() }
              : client
          )
        })),

      addMessage: (message) =>
        set((state) => {
          if (!state.activeClientId) {
            return { messages: [...state.messages, message] };
          }
          const data = getActiveWorkspaceData(state);
          const messages = [...data.messages, message];
          return {
            messages,
            workspaceData: {
              ...state.workspaceData,
              [state.activeClientId]: {
                ...data,
                messages
              }
            },
            clients: touchActiveClient(state.clients, state.activeClientId)
          };
        }),

      updateMessage: (messageId, content) =>
        set((state) => {
          const update = (msgs: ChatMessage[]) =>
            msgs.map((m) => (m.id === messageId ? { ...m, content } : m));
          if (!state.activeClientId) {
            return { messages: update(state.messages) };
          }
          const data = getActiveWorkspaceData(state);
          const updatedMessages = update(data.messages);
          return {
            messages: updatedMessages,
            workspaceData: { ...state.workspaceData, [state.activeClientId]: { ...data, messages: updatedMessages } }
          };
        }),

      setProgress: (progress) => set({ progress }),

      setReport: (report) =>
        set((state) => {
          const reportMessage: ChatMessage = {
            id: report.report_id,
            role: 'assistant',
            content: `检查完成，完整性评分 ${report.score}/100。`,
            report
          };

          if (!state.activeClientId) {
            return {
              activeReport: report,
              messages: [...state.messages, reportMessage]
            };
          }

          const data = getActiveWorkspaceData(state);
          const messages = [...data.messages, reportMessage];
          const nextStatus: ClientStatus =
            report.issues_by_severity.HIGH > 0 || report.issues_by_severity.MEDIUM > 0
              ? 'review'
              : 'clean';

          return {
            activeReport: report,
            messages,
            workspaceData: {
              ...state.workspaceData,
              [state.activeClientId]: {
                ...data,
                activeReport: report,
                messages
              }
            },
            clients: state.clients.map((client) =>
              client.id === state.activeClientId
                ? {
                    ...client,
                    status: nextStatus,
                    score: report.score,
                    updatedAt: new Date().toISOString()
                  }
                : client
            )
          };
        }),

      updateFindingStatus: (findingId, status, note) =>
        set((state) => {
          const updatedAt = new Date().toISOString();
          const updateReport = (report: CheckReport | null): CheckReport | null => {
            if (!report) return report;
            return {
              ...report,
              findings: report.findings.map((finding) =>
                finding.finding_id === findingId
                  ? {
                      ...finding,
                      status,
                      handling_note: note?.trim() || finding.handling_note,
                      handled_at: updatedAt
                    }
                  : finding
              )
            };
          };
          const updateMessages = (messages: ChatMessage[]) =>
            messages.map((message) =>
              message.report
                ? { ...message, report: updateReport(message.report) ?? message.report }
                : message
            );

          if (!state.activeClientId) {
            return {
              activeReport: updateReport(state.activeReport),
              messages: updateMessages(state.messages)
            };
          }

          const data = getActiveWorkspaceData(state);
          const messages = updateMessages(data.messages);
          const nextReport = updateReport(data.activeReport);
          return {
            activeReport: updateReport(state.activeReport),
            messages,
            workspaceData: {
              ...state.workspaceData,
              [state.activeClientId]: {
                ...data,
                activeReport: nextReport,
                messages
              }
            },
            clients: state.clients.map((client) => {
              if (client.id !== state.activeClientId) return client;
              return {
                ...client,
                status: deriveStatusFromReport(nextReport),
                updatedAt,
              };
            }),
          };
        }),

      setRunning: (isRunning) => set({ isRunning }),

      saveClientFieldMapping: (clientId, mapping) =>
        set((state) => ({
          clients: state.clients.map((client) =>
            client.id === clientId
              ? { ...client, fieldMapping: mapping, updatedAt: new Date().toISOString() }
              : client
          )
        })),

      saveClientRuleOverrides: (clientId, overrides) =>
        set((state) => ({
          clients: state.clients.map((client) =>
            client.id === clientId
              ? { ...client, ruleOverrides: overrides, updatedAt: new Date().toISOString() }
              : client
          )
        })),
    }),
    {
      name: 'voucher-ai-workspaces',
      version: 5,
      partialize: (state) => ({
        clients: state.clients,
        workspaceData: stripImagesFromMessages(state.workspaceData),
        workspaceRoot: state.workspaceRoot,
        activeModelId: state.activeModelId,
        activeClientId: state.activeClientId,
        industry: state.industry
      }),
      migrate: (persistedState): PersistedChatState => {
        const state = persistedState as Partial<ChatState & { generalConversations?: unknown; activeGeneralConversationId?: unknown; generalMessages?: unknown }>;
        const clients = (state.clients ?? [])
          .filter((client) => !seededClientIds.has(client.id))
          .map(normalizeClientWorkspace);
        const workspaceData = Object.fromEntries(
          Object.entries(state.workspaceData ?? {}).filter(([clientId]) => !seededClientIds.has(clientId))
        );
        const activeClientId = clients.some((client) => client.id === state.activeClientId)
          ? state.activeClientId ?? null
          : null;

        return {
          clients,
          workspaceData,
          activeClientId,
          workspaceRoot: normalizeWorkspaceRoot(state.workspaceRoot),
          activeModelId: state.activeModelId || 'auto',
          industry: state.industry || '制造业'
        };
      },
      onRehydrateStorage: () => (state) => {
        if (!state) return;

        state.workspaceRoot = normalizeWorkspaceRoot(state.workspaceRoot);
        state.clients = state.clients.map(normalizeClientWorkspace);

        if (state.activeClientId) {
          let client = state.clients.find((item) => item.id === state.activeClientId);
          if (!client && state.clients.length > 0) {
            client = state.clients[0];
            state.activeClientId = client.id;
          }
          if (client) {
            const data = state.workspaceData[client.id] ?? createEmptyWorkspaceData(client.name);
            state.industry = client.industry;
            state.files = data.files;
            state.messages = data.messages;
            state.activeReport = data.activeReport;
          } else {
            // 记录的客户已不存在且没有其他客户
            state.activeClientId = null;
            state.files = [];
            state.messages = [];
            state.activeReport = null;
          }
        } else {
          state.files = [];
          state.messages = [];
          state.activeReport = null;
        }

        state.progress = null;
        state.isRunning = false;
      }
    }
  )
);

function createEmptyWorkspaceData(clientName = '客户', folder: WorkspaceFolder | null = null): WorkspaceData {
  return {
    files: [],
    activeReport: null,
    folder,
    messages: [
      {
        id: `welcome-${Date.now()}`,
        role: 'assistant',
        content: folder
          ? `已创建 ${clientName} 工作空间：${folder.clientPath}。右键客户卡片选择要分析的月份文件夹或文件。`
          : `已创建 ${clientName} 工作空间。右键客户卡片选择要分析的月份文件夹或文件。`
      }
    ]
  };
}

function normalizeClientWorkspace(client: ClientWorkspace): ClientWorkspace {
  return {
    ...client,
    taxpayerType: client.taxpayerType ?? 'general_vat',
    accountingStandard: client.accountingStandard ?? 'enterprise_standard',
    entityType: client.entityType ?? 'corporate',
  };
}

export function normalizeWorkspaceRoot(rootPath?: string | null): string {
  const trimmed = rootPath?.trim();
  if (!trimmed) {
    return defaultWorkspaceRoot;
  }

  const withoutTrailingSlash = trimmed.replace(/[\\/]+$/, '');
  const segments = withoutTrailingSlash.split(/[\\/]+/);
  const workspaceIndex = segments.findIndex((segment) => /^Vo[un]cherAI工作空间$/i.test(segment));

  if (workspaceIndex >= 0) {
    return segments.slice(0, workspaceIndex + 1).join('\\');
  }

  return withoutTrailingSlash;
}

function getActiveWorkspaceData(state: ChatState): WorkspaceData {
  if (!state.activeClientId) {
    return createEmptyWorkspaceData();
  }
  return state.workspaceData[state.activeClientId] ?? createEmptyWorkspaceData();
}

function touchActiveClient(clients: ClientWorkspace[], activeClientId: string | null): ClientWorkspace[] {
  return clients.map((client) =>
    client.id === activeClientId ? { ...client, updatedAt: new Date().toISOString() } : client
  );
}

function deriveStatusFromReport(report: CheckReport | null): ClientStatus {
  if (!report || !report.findings.length) return 'ready';
  const hasOpenIssue = report.findings.some(
    (f) => (f.severity === 'HIGH' || f.severity === 'MEDIUM') && f.status === 'open'
  );
  return hasOpenIssue ? 'review' : 'clean';
}

function makeShortName(name: string): string {
  return name.replace(/有限公司|有限责任公司|股份有限公司|公司|门店/g, '').slice(0, 4) || name.slice(0, 4);
}
