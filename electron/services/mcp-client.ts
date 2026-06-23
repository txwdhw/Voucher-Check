import { spawn, type ChildProcess } from 'child_process';
import { createInterface, type Interface } from 'readline';

export type RuntimeMcpServerConfig = {
  id: string;
  name: string;
  url: string;
  transport: 'streamable-http' | 'sse' | 'stdio';
  enabled: boolean;
  toolName?: string;
  authToken?: string;
  command?: string;
  args?: string[];
  envVars?: string[];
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

// ── stdio 子进程管理 ──

const stdioProcesses = new Map<string, { process: ChildProcess; reader: Interface; pending: Map<string, { resolve: (v: JsonRpcResponse) => void; reject: (e: Error) => void }> }>();

function getStdioTransport(server: RuntimeMcpServerConfig) {
  const key = server.id;
  let entry = stdioProcesses.get(key);

  if (!entry || entry.process.exitCode !== null) {
    const env = { ...process.env };
    if (server.envVars) {
      for (const ev of server.envVars) {
        const eq = ev.indexOf('=');
        if (eq > 0) env[ev.slice(0, eq)] = ev.slice(eq + 1);
      }
    }

    const child = spawn(server.command ?? 'npx', server.args ?? [], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: true
    });

    const reader = createInterface({ input: child.stdout! });
    const pending = new Map<string, { resolve: (v: JsonRpcResponse) => void; reject: (e: Error) => void }>();

    reader.on('line', (line: string) => {
      try {
        const parsed = JSON.parse(line.trim()) as JsonRpcResponse;
        if (parsed.id !== undefined && parsed.id !== null) {
          const waiter = pending.get(String(parsed.id));
          if (waiter) {
            pending.delete(String(parsed.id));
            waiter.resolve(parsed);
          }
        }
      } catch { /* 跳过非 JSON 行 */ }
    });

    child.stderr?.on('data', () => { /* 忽略 stderr */ });

    child.on('exit', () => {
      stdioProcesses.delete(key);
      for (const [, waiter] of pending) {
        waiter.reject(new Error(`MCP process exited unexpectedly: ${server.name}`));
      }
    });

    entry = { process: child, reader, pending };
    stdioProcesses.set(key, entry);
  }

  return entry;
}

async function sendStdioRequest<T>(server: RuntimeMcpServerConfig, body: Record<string, unknown>): Promise<JsonRpcResponse<T>> {
  const transport = getStdioTransport(server);
  const id = String(body.id ?? `${Date.now()}`);

  return new Promise<JsonRpcResponse<T>>((resolve, reject) => {
    const timer = setTimeout(() => {
      transport.pending.delete(id);
      reject(new Error(`MCP request timed out: ${body.method}`));
    }, requestTimeoutMs);

    transport.pending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v as JsonRpcResponse<T>); },
      reject: (e) => { clearTimeout(timer); reject(e); }
    });

    transport.process.stdin!.write(JSON.stringify(body) + '\n');
  });
}

async function sendStdioNotification(server: RuntimeMcpServerConfig, body: Record<string, unknown>): Promise<void> {
  const transport = getStdioTransport(server);
  transport.process.stdin!.write(JSON.stringify(body) + '\n');
}

// ── HTTP 传输 ──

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

// ── 统一发送逻辑 ──

function isStdio(server: RuntimeMcpServerConfig) {
  return server.transport === 'stdio';
}

async function sendMcpRequest<T>(server: RuntimeMcpServerConfig, method: string, params: Record<string, unknown>) {
  const body = {
    jsonrpc: '2.0' as const,
    id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    method,
    params
  };

  const response = isStdio(server)
    ? await sendStdioRequest<T>(server, body)
    : await postJsonRpc<T>(server, body);

  if (response.error) {
    throw new Error(response.error.message || `MCP request failed: ${method}`);
  }

  return response.result as T;
}

async function sendMcpNotification(server: RuntimeMcpServerConfig, method: string, params: Record<string, unknown>) {
  const body = {
    jsonrpc: '2.0' as const,
    method,
    params
  };

  if (isStdio(server)) {
    await sendStdioNotification(server, body);
  } else {
    await postJsonRpc(server, body);
  }
}

// ── 公共 API ──

export async function callRemoteMcpTool(
  server: RuntimeMcpServerConfig,
  preferredToolName: string | undefined,
  args: Record<string, unknown>,
) {
  const enabled = server.enabled;
  const hasUrl = server.url?.trim();
  const isStdioMode = server.transport === 'stdio';

  if (!enabled) {
    throw new Error(`MCP server "${server.name}" is not enabled.`);
  }
  if (!isStdioMode && !hasUrl) {
    throw new Error(`MCP server "${server.name}" URL is empty.`);
  }
  if (isStdioMode && !server.command) {
    throw new Error(`MCP server "${server.name}" command is empty.`);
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
  const tool = result.tools?.find((item) => /search|weather|forecast|temperature/i.test(item.name)) ?? result.tools?.[0];
  if (!tool?.name) {
    throw new Error('No callable tools were returned by the MCP server.');
  }
  return tool.name;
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
