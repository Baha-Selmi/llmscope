// A fake OpenAI + Anthropic upstream for tests. Never touches the network beyond 127.0.0.1.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Received {
  path: string;
  headers: IncomingMessage['headers'];
  body: Record<string, unknown>;
}

export interface MockUpstream {
  url: string;
  received: Received[];
  /** Set to true once a streaming response finished writing (or was aborted). */
  streamFinished: () => boolean;
  aborted: () => boolean;
  close: () => Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface MockOptions {
  /** Delay before first streamed chunk and between chunks. */
  firstChunkDelayMs?: number;
  chunkDelayMs?: number;
}

export async function startMockUpstream(opts: MockOptions = {}): Promise<MockUpstream> {
  const received: Received[] = [];
  let finished = false;
  let wasAborted = false;
  const first = opts.firstChunkDelayMs ?? 60;
  const gap = opts.chunkDelayMs ?? 30;

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString('utf8')));
    req.on('end', () => {
      const body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
      received.push({ path: req.url ?? '', headers: req.headers, body });
      void handle(req.url ?? '', body, res).catch(() => res.destroy());
    });
  });

  async function handle(path: string, body: Record<string, unknown>, res: ServerResponse): Promise<void> {
    const model = String(body.model ?? '');
    if (model === 'fail-model') {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Rate limit exceeded', type: 'rate_limit' } }));
      return;
    }
    const words = ['Hello', ' from', ' the', ' mock', ' upstream', '.'];
    res.on('close', () => {
      if (!res.writableEnded) wasAborted = true;
    });

    if (path === '/v1/chat/completions') {
      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          id: 'chatcmpl-1', object: 'chat.completion', created: 1, model: `${model}-2024-01-01`,
          choices: [{ index: 0, message: { role: 'assistant', content: words.join('') }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 11, completion_tokens: 6, total_tokens: 17 },
        }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      await sleep(first);
      for (const [i, w] of words.entries()) {
        if (res.destroyed) return;
        const chunk = { id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: i === 0 ? { role: 'assistant', content: w } : { content: w }, finish_reason: null }] };
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        await sleep(gap);
      }
      res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
      const so = body.stream_options as { include_usage?: boolean } | undefined;
      if (so?.include_usage) {
        res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [], usage: { prompt_tokens: 11, completion_tokens: 6, total_tokens: 17 } })}\n\n`);
      }
      res.write('data: [DONE]\n\n');
      finished = true;
      res.end();
      return;
    }

    if (path === '/v1/messages') {
      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          id: 'msg_1', type: 'message', role: 'assistant', model,
          content: [{ type: 'text', text: words.join('') }],
          stop_reason: 'end_turn', usage: { input_tokens: 21, output_tokens: 7 },
        }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (name: string, data: unknown) => res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
      await sleep(first);
      ev('message_start', { type: 'message_start', message: { id: 'msg_1', model, usage: { input_tokens: 21, output_tokens: 1 } } });
      ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      ev('ping', { type: 'ping' });
      for (const w of words) {
        ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: w } });
        await sleep(gap);
      }
      ev('content_block_stop', { type: 'content_block_stop', index: 0 });
      ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } });
      ev('message_stop', { type: 'message_stop' });
      finished = true;
      res.end();
      return;
    }

    res.writeHead(404).end();
  }

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    received,
    streamFinished: () => finished,
    aborted: () => wasAborted,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

/** Parses an OpenAI-style SSE body into the JSON payloads (and the [DONE] marker). */
export function parseSse(text: string): (Record<string, unknown> | '[DONE]')[] {
  return text
    .split(/\n\n/)
    .map((e) => e.split('\n').find((l) => l.startsWith('data: '))?.slice(6))
    .filter((d): d is string => d !== undefined)
    .map((d) => (d === '[DONE]' ? '[DONE]' : (JSON.parse(d) as Record<string, unknown>)));
}
