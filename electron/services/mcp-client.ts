export type RuntimeMcpServerConfig = {
  id: string;
  name: string;
  url: string;
  transport: 'streamable-http' | 'sse';
  enabled: boolean;
  toolName?: string;
  authToken?: string;
};

type JsonRpcResponse<T = unknown> = {
  jsonrpc?: '2.0';
  id?: string | number | null;
  result?: T;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
};

type McpTool = {
  name: string;
  description?: string;
};

type ToolsListResult = {
  tools?: McpTool[];
};

type ToolCallResult = {
  content?: Array<{
    type?: string;
    text?: string;
  }>;
  structuredContent?: unknown;
  isError?: boolean;
};

const requestTimeoutMs = 12000;

export async function callRemoteMcpTool(
  server: RuntimeMcpServerConfig,
  preferredToolName: string | undefined,
  args: Record<string, unknown>,
) {
  if (!server.enabled || !server.url.trim()) {
    throw new Error('MCP server is not enabled or URL is empty.');
  }

  await sendMcpRequest(server, 'initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: {
      name: 'voucher-checker-desktop',
      version: '0.1.0'
    }
  });

  await sendMcpNotification(server, 'notifications/initialized', {});

  const toolName = preferredToolName || server.toolName || (await resolveFirstTool(server));
  const result = await sendMcpRequest<ToolCallResult>(server, 'tools/call', {
    name: toolName,
    arguments: args
  });

  if (result.isError) {
    throw new Error(formatToolResult(result) || `MCP tool ${toolName} returned an error.`);
  }

  return formatToolResult(result);
}

async function resolveFirstTool(server: RuntimeMcpServerConfig) {
  const result = await sendMcpRequest<ToolsListResult>(server, 'tools/list', {});
  const tool = result.tools?.find((item) => /weather|forecast|temperature/i.test(item.name)) ?? result.tools?.[0];
  if (!tool?.name) {
    throw new Error('No callable tools were returned by the MCP server.');
  }
  return tool.name;
}

async function sendMcpNotification(server: RuntimeMcpServerConfig, method: string, params: Record<string, unknown>) {
  await postJsonRpc(server, {
    jsonrpc: '2.0',
    method,
    params
  });
}

async function sendMcpRequest<T>(server: RuntimeMcpServerConfig, method: string, params: Record<string, unknown>) {
  const response = await postJsonRpc<T>(server, {
    jsonrpc: '2.0',
    id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    method,
    params
  });

  if (response.error) {
    throw new Error(response.error.message || `MCP request failed: ${method}`);
  }

  return response.result as T;
}

async function postJsonRpc<T>(server: RuntimeMcpServerConfig, body: Record<string, unknown>) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), requestTimeoutMs);

  try {
    const response = await fetch(server.url, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        ...(server.authToken ? { Authorization: `Bearer ${server.authToken}` } : {})
      },
      body: JSON.stringify(body)
    });

    const text = await response.text();
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${text.slice(0, 240)}`);
    }

    return parseMcpResponse<T>(text, response.headers.get('content-type') ?? '');
  } finally {
    clearTimeout(timeout);
  }
}

function parseMcpResponse<T>(text: string, contentType: string): JsonRpcResponse<T> {
  if (contentType.includes('text/event-stream') || text.includes('\ndata:')) {
    const dataLine = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.startsWith('data:'));
    if (!dataLine) {
      return {};
    }
    return JSON.parse(dataLine.slice(5).trim()) as JsonRpcResponse<T>;
  }

  if (!text.trim()) {
    return {};
  }
  return JSON.parse(text) as JsonRpcResponse<T>;
}

function formatToolResult(result: ToolCallResult) {
  const text = result.content
    ?.map((item) => item.text)
    .filter(Boolean)
    .join('\n')
    .trim();

  if (text) {
    return text;
  }

  if (result.structuredContent !== undefined) {
    return JSON.stringify(result.structuredContent, null, 2);
  }

  return '';
}
