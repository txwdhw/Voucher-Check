import { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  timeout: NodeJS.Timeout;
};

export class JsonRpcClient {
  private nextId = 1;
  private pending = new Map<string, PendingRequest>();

  constructor(
    private readonly process: ChildProcessWithoutNullStreams,
    private readonly onNotification: (method: string, params: unknown) => void
  ) {
    const reader = createInterface({ input: process.stdout });
    reader.on('line', (line) => this.handleLine(line));

    process.stderr.on('data', (chunk) => {
      console.error(`[python-engine] ${chunk.toString()}`);
    });

    process.on('error', (error) => {
      this.rejectAll(error);
    });

    process.on('exit', (code) => {
      this.rejectAll(new Error(`Python engine exited with code ${code}`));
    });
  }

  request<T>(method: string, params: unknown, timeoutMs = 60_000): Promise<T> {
    const id = String(this.nextId++);
    const payload = {
      jsonrpc: '2.0',
      id,
      method,
      params
    };

    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Python engine request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timeout
      });
      this.process.stdin.write(`${escapeNonAscii(JSON.stringify(payload))}\n`, 'utf8');
    });
  }

  private handleLine(line: string) {
    if (!line.trim()) {
      return;
    }

    let message: {
      id?: string;
      method?: string;
      result?: unknown;
      error?: { message?: string };
      params?: unknown;
    };

    try {
      message = JSON.parse(line);
    } catch {
      console.error(`[python-engine] invalid JSON: ${line}`);
      return;
    }

    if (message.method && !message.id) {
      this.onNotification(message.method, message.params);
      return;
    }

    if (!message.id) {
      return;
    }

    const pending = this.pending.get(message.id);
    if (!pending) {
      return;
    }

    this.pending.delete(message.id);
    clearTimeout(pending.timeout);

    if (message.error) {
      pending.reject(new Error(message.error.message ?? 'Python engine error'));
    } else {
      pending.resolve(message.result);
    }
  }

  private rejectAll(error: Error) {
    for (const request of this.pending.values()) {
      clearTimeout(request.timeout);
      request.reject(error);
    }
    this.pending.clear();
  }
}

function escapeNonAscii(value: string): string {
  return value.replace(/[^\x00-\x7F]/g, (char) => {
    const code = char.charCodeAt(0).toString(16).padStart(4, '0');
    return `\\u${code}`;
  });
}
