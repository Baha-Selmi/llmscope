# @llmscope/sdk

Node SDK for [llmscope](https://github.com/Baha-Selmi/llmscope) — local-first LLM observability.

```bash
npm install @llmscope/sdk
npx llmscope            # start the local collector + dashboard on http://127.0.0.1:7337
```

```ts
import OpenAI from 'openai';
import { configure, wrap, trace, span, flush } from '@llmscope/sdk';

configure({ endpoint: 'http://127.0.0.1:7337' }); // default; or LLMSCOPE_URL
const openai = wrap(new OpenAI());                // also works with new Anthropic()

await trace('agent', async () => {
  await span('retrieve', () => search(q), { kind: 'retrieval' });
  await openai.chat.completions.create({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: q }] });
});
await flush();
```

- `wrap(client)` instruments `chat.completions.create` (OpenAI) and `messages.create` (Anthropic), streaming included (TTFT measured).
- `trace(name, fn, { tags, metadata })` / `span(name, fn, { kind, input })` build nested spans via AsyncLocalStorage.
- `currentSpan()` returns a handle with `setMetadata`, `setInput`, `setOutput`, `setTokens`, `tag`.
- Zero dependencies. Never throws when the collector is unreachable. Set `LLMSCOPE_DISABLED=1` to turn it off.

Known limits: traces are sent when the root `trace()` callback settles, so consume streams inside it; `responses.create` and Anthropic's `messages.stream()` helper are not instrumented yet.

MIT licensed.
