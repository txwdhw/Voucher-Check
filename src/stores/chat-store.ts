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
  files?: FileInfo[];
  report?: CheckReport;
}

export interface GeneralConversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  updatedAt: string;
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
  generalConversations: GeneralConversation[];
  activeGeneralConversationId: string | null;
  generalMessages: ChatMessage[];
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
  startGeneralConversation: () => string;
  setActiveGeneralConversation: (conversationId: string) => void;
  renameGeneralConversation: (conversationId: string, title: string) => void;
  deleteGeneralConversation: (conversationId: string) => void;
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
  | 'generalConversations'
  | 'activeGeneralConversationId'
  | 'generalMessages'
  | 'workspaceRoot'
  | 'activeModelId'
  | 'activeClientId'
  | 'industry'
>;

const seededClientIds = new Set(['client-hengyuan', 'client-yunqi', 'client-ruihe']);
const defaultWorkspaceRoot = 'D:\\VoucherAI工作空间';

const initialGeneralMessages: ChatMessage[] = [];

const initialGeneralConversation: GeneralConversation = {
  id: 'general-welcome',
  title: '开始使用',
  messages: initialGeneralMessages,
  updatedAt: new Date().toISOString()
};

function createGeneralConversation(): GeneralConversation {
  const now = new Date().toISOString();
  return {
    id: `general-${Date.now()}`,
    title: `新对话 ${formatConversationTime(new Date())}`,
    updatedAt: now,
    messages: []
  };
}

export const useChatStore = create<ChatState>()(
  persist(
    (set) => ({
      clients: [],
      workspaceData: {},
      generalConversations: [initialGeneralConversation],
      activeGeneralConversationId: initialGeneralConversation.id,
      generalMessages: initialGeneralMessages,
      workspaceRoot: defaultWorkspaceRoot,
      activeModelId: 'auto',
      activeClientId: null,
      messages: initialGeneralMessages,
      files: [],
      industry: 'manufacturing',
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

      startGeneralConversation: () => {
        const conversation = createGeneralConversation();
        set((state) => ({
          activeClientId: null,
          activeGeneralConversationId: conversation.id,
          generalConversations: [conversation, ...state.generalConversations],
          generalMessages: conversation.messages,
          files: [],
          messages: conversation.messages,
          activeReport: null,
          progress: null,
          industry: state.industry
        }));
        return conversation.id;
      },

      setActiveGeneralConversation: (conversationId) =>
        set((state) => {
          const conversation = state.generalConversations.find((item) => item.id === conversationId);
          if (!conversation) {
            return {};
          }
          return {
            activeClientId: null,
            activeGeneralConversationId: conversation.id,
            generalMessages: conversation.messages,
            files: [],
            messages: conversation.messages,
            activeReport: null,
            progress: null
          };
        }),

      renameGeneralConversation: (conversationId, title) =>
        set((state) => {
          const nextTitle = title.trim();
          if (!nextTitle) {
            return {};
          }
          const conversations = state.generalConversations.map((conversation) =>
            conversation.id === conversationId
              ? { ...conversation, title: nextTitle, updatedAt: new Date().toISOString() }
              : conversation
          );
          const activeConversation = conversations.find((item) => item.id === state.activeGeneralConversationId);
          return {
            generalConversations: conversations,
            ...(activeConversation
              ? {
                  generalMessages: activeConversation.messages,
                  messages: !state.activeClientId ? activeConversation.messages : state.messages
                }
              : {})
          };
        }),

      deleteGeneralConversation: (conversationId) =>
        set((state) => {
          const remaining = state.generalConversations.filter((conversation) => conversation.id !== conversationId);
          if (!remaining.length) {
            return {
              generalConversations: [],
              activeGeneralConversationId: null,
              generalMessages: [],
              ...(!state.activeClientId
                ? {
                    messages: [],
                    files: [],
                    activeReport: null,
                    progress: null
                  }
                : {})
            };
          }
          const conversations = remaining;
          const shouldSwitch = !state.activeClientId && state.activeGeneralConversationId === conversationId;
          const activeConversation =
            conversations.find((conversation) => conversation.id === state.activeGeneralConversationId) ??
            conversations[0];
          return {
            generalConversations: conversations,
            ...(shouldSwitch
              ? {
                  activeGeneralConversationId: activeConversation.id,
                  generalMessages: activeConversation.messages,
                  messages: activeConversation.messages,
                  files: [],
                  activeReport: null,
                  progress: null
                }
              : state.activeGeneralConversationId === conversationId
                ? {
                    activeGeneralConversationId: activeConversation.id,
                    generalMessages: activeConversation.messages
                  }
                : {})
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
            return {
              clients,
              workspaceData
            };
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

          const conversation =
            state.generalConversations.find((item) => item.id === state.activeGeneralConversationId) ??
            state.generalConversations[0] ??
            initialGeneralConversation;
          return {
            clients,
            workspaceData,
            activeClientId: null,
            activeGeneralConversationId: conversation.id,
            generalMessages: conversation.messages,
            files: [],
            messages: conversation.messages,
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
            const conversation =
              state.generalConversations.find((item) => item.id === state.activeGeneralConversationId) ??
              state.generalConversations[0] ??
              createGeneralConversation();
            const messages = [...conversation.messages, message];
            const nextTitle = inferConversationTitle(conversation, message);
            const updatedConversation: GeneralConversation = {
              ...conversation,
              title: nextTitle,
              messages,
              updatedAt: new Date().toISOString()
            };
            const others = state.generalConversations.filter((item) => item.id !== conversation.id);
            return {
              activeGeneralConversationId: updatedConversation.id,
              generalConversations: [updatedConversation, ...others],
              generalMessages: messages,
              messages
            };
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
            const conversation =
              state.generalConversations.find((item) => item.id === state.activeGeneralConversationId) ??
              state.generalConversations[0];
            if (!conversation) return { messages: update(state.messages) };
            const updatedMessages = update(conversation.messages);
            const updatedConversation = { ...conversation, messages: updatedMessages, updatedAt: new Date().toISOString() };
            return {
              messages: updatedMessages,
              generalMessages: updatedMessages,
              generalConversations: state.generalConversations.map((c) =>
                c.id === conversation.id ? updatedConversation : c
              )
            };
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
          if (!state.activeClientId) {
            const reportMessage: ChatMessage = {
              id: report.report_id,
              role: 'assistant',
              content: `检查完成，完整性评分 ${report.score}/100。`,
              report
            };
            const conversation =
              state.generalConversations.find((item) => item.id === state.activeGeneralConversationId) ??
              state.generalConversations[0] ??
              initialGeneralConversation;
            const messages = [...conversation.messages, reportMessage];
            const updatedConversation: GeneralConversation = {
              ...conversation,
              messages,
              updatedAt: new Date().toISOString()
            };
            const others = state.generalConversations.filter((item) => item.id !== conversation.id);
            return {
              activeReport: report,
              messages,
              generalMessages: messages,
              activeGeneralConversationId: updatedConversation.id,
              generalConversations: [updatedConversation, ...others]
            };
          }
          const data = getActiveWorkspaceData(state);
          const reportMessage: ChatMessage = {
            id: report.report_id,
            role: 'assistant',
            content: `检查完成，完整性评分 ${report.score}/100。`,
            report
          };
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
            if (!report) {
              return report;
            }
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
                ? {
                    ...message,
                    report: updateReport(message.report) ?? message.report
                  }
                : message
            );

          if (!state.activeClientId) {
            const conversation =
              state.generalConversations.find((item) => item.id === state.activeGeneralConversationId) ??
              state.generalConversations[0];
            if (!conversation) {
              return { activeReport: updateReport(state.activeReport) };
            }
            const messages = updateMessages(conversation.messages);
            const updatedConversation: GeneralConversation = {
              ...conversation,
              messages,
              updatedAt
            };
            const others = state.generalConversations.filter((item) => item.id !== conversation.id);
            return {
              activeReport: updateReport(state.activeReport),
              messages,
              generalMessages: messages,
              generalConversations: [updatedConversation, ...others]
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
      version: 4,
      partialize: (state) => ({
        clients: state.clients,
        workspaceData: state.workspaceData,
        generalConversations: state.generalConversations,
        activeGeneralConversationId: state.activeGeneralConversationId,
        generalMessages: state.generalMessages,
        workspaceRoot: state.workspaceRoot,
        activeModelId: state.activeModelId,
        activeClientId: state.activeClientId,
        industry: state.industry
      }),
      migrate: (persistedState): PersistedChatState => {
        const state = persistedState as Partial<ChatState>;
        const clients = (state.clients ?? [])
          .filter((client) => !seededClientIds.has(client.id))
          .map(normalizeClientWorkspace);
        const workspaceData = Object.fromEntries(
          Object.entries(state.workspaceData ?? {}).filter(([clientId]) => !seededClientIds.has(clientId))
        );
        const activeClientId = clients.some((client) => client.id === state.activeClientId)
          ? state.activeClientId ?? null
          : null;
        const migratedGeneralConversations =
          state.generalConversations?.length
            ? state.generalConversations.map(sanitizeGeneralConversation)
            : [
                {
                  ...initialGeneralConversation,
                  messages: state.generalMessages?.length ? removeGeneralWelcomeMessages(state.generalMessages) : initialGeneralMessages
                }
              ];
        const activeGeneralConversationId =
          migratedGeneralConversations.some((item) => item.id === state.activeGeneralConversationId)
            ? state.activeGeneralConversationId ?? migratedGeneralConversations[0].id
            : migratedGeneralConversations[0].id;

        return {
          clients,
          workspaceData,
          activeClientId,
          generalConversations: migratedGeneralConversations,
          activeGeneralConversationId,
          generalMessages:
            migratedGeneralConversations.find((item) => item.id === activeGeneralConversationId)?.messages ??
            migratedGeneralConversations[0].messages,
          workspaceRoot: normalizeWorkspaceRoot(state.workspaceRoot),
          activeModelId: state.activeModelId || 'auto',
          industry: state.industry || 'manufacturing'
        };
      },
      onRehydrateStorage: () => (state) => {
        if (!state) {
          return;
        }
        state.workspaceRoot = normalizeWorkspaceRoot(state.workspaceRoot);
        state.clients = state.clients.map(normalizeClientWorkspace);
        state.generalConversations = state.generalConversations.map(sanitizeGeneralConversation);
        if (!state.generalConversations.length) {
          state.activeGeneralConversationId = null;
          state.generalMessages = [];
          if (!state.activeClientId) {
            state.files = [];
            state.messages = [];
            state.activeReport = null;
          }
        } else if (!state.activeClientId) {
          const conversation =
            state.generalConversations.find((item) => item.id === state.activeGeneralConversationId) ??
            state.generalConversations[0];
          state.activeGeneralConversationId = conversation.id;
          state.generalMessages = conversation.messages;
          state.files = [];
          state.messages = conversation.messages;
          state.activeReport = null;
        } else {
          let client = state.clients.find((item) => item.id === state.activeClientId);
          // 如果记录的 activeClient 不存在但有其他客户，自动选第一个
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
          } else if (state.generalConversations.length > 0) {
            const conversation = state.generalConversations[0];
            state.activeGeneralConversationId = conversation.id;
            state.generalMessages = conversation.messages;
            state.files = [];
            state.messages = conversation.messages;
            state.activeReport = null;
          }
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

function sanitizeGeneralConversation(conversation: GeneralConversation): GeneralConversation {
  return {
    ...conversation,
    messages: removeGeneralWelcomeMessages(conversation.messages)
  };
}

function removeGeneralWelcomeMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.filter((message) => {
    if (message.role !== 'assistant') {
      return true;
    }
    if (message.id === 'welcome-general' || message.id.startsWith('general-welcome-')) {
      return false;
    }
    return !/已开始新对话|请先新增客户公司|不会自动带入任何客户公司/.test(message.content);
  });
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

/** 根据报告中的 findings 重新计算客户卡片状态 */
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

function formatConversationTime(date: Date): string {
  return `${date.getMonth() + 1}/${date.getDate()} ${date.getHours().toString().padStart(2, '0')}:${date
    .getMinutes()
    .toString()
    .padStart(2, '0')}`;
}

function inferConversationTitle(conversation: GeneralConversation, message: ChatMessage): string {
  if (message.role !== 'user') {
    return conversation.title;
  }
  if (!isPlaceholderConversationTitle(conversation.title)) {
    return conversation.title;
  }
  return summarizeConversationIntent(message.content) || conversation.title;
}

function isPlaceholderConversationTitle(title: string): boolean {
  return (
    title === '通用对话' ||
    title === '开始使用' ||
    title.startsWith('新对话') ||
    title.includes('通用') ||
    title.includes('新对话') ||
    title.includes('閫氱敤') ||
    title.includes('鏂板')
  );
}

function summarizeConversationIntent(content: string): string {
  const compact = content
    .replace(/\s+/g, ' ')
    .replace(/[。！？!?]+$/g, '')
    .trim();
  if (!compact) {
    return '';
  }

  const normalized = compact.toLowerCase();
  if (/凭证|报表|余额表|审计|复核|风险/.test(compact)) {
    if (/分析|检查|审查|复核/.test(compact)) {
      return trimTitle(compact.replace(/^(请|帮我|麻烦|能不能|可以|帮忙)/, ''), '凭证分析');
    }
    return trimTitle(compact, '财务问答');
  }
  if (/代码|bug|报错|接口|组件|页面|项目|函数|typescript|python|react|electron|css/.test(normalized)) {
    return trimTitle(compact, '代码问题');
  }
  if (/方案|计划|规划|流程|策略|设计|prd|需求/.test(compact)) {
    return trimTitle(compact, '方案规划');
  }
  if (/写|生成|起草|润色|改写|总结|提炼/.test(compact)) {
    return trimTitle(compact, '写作处理');
  }
  if (/解释|为什么|原因|区别|怎么/.test(compact)) {
    return trimTitle(compact, '问题解释');
  }

  return trimTitle(compact, '日常问答');
}

function trimTitle(value: string, fallback: string): string {
  const cleaned = value
    .replace(/^(请你?|麻烦你?|帮我|帮忙|能不能|可以|我想|我要|给我|请问|咨询一下|生成|写一份|写一个|做一份|做一个)\s*/g, '')
    .replace(/^(一下|一个|一份)\s*/g, '')
    .replace(/[，,。！？!?：:；;]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || fallback).slice(0, 16);
}
