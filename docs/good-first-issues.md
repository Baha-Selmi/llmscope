# Good first issues (drafts)

Ready to paste into GitHub with the `good first issue` label. Each one is self-contained and has a clear "done" bar.

---

## 1. Add a "Copy as cURL" button to LLM spans

**Area:** `apps/dashboard/src/pages/TraceDetail.tsx`

LLM spans store the normalized request (`prompt.messages` + `prompt.params`). Add a button next to "Compare with another model" that copies a `curl` command which replays the request against the local proxy (`/v1/chat/completions`, `x-llmscope-provider` header set to the span's provider).

**Done when:** the button copies a valid command for OpenAI- and Anthropic-recorded spans; redacted values stay redacted; a unit test covers the command builder.

---

## 2. Show a relative-time tooltip that updates in the Traces list

**Area:** `apps/dashboard/src/pages/Traces.tsx`

"When" shows `5m ago` but never refreshes while the page is open. Re-render the column every 30 s (one interval for the whole table, not per row) and keep the absolute timestamp in the `title`.

**Done when:** values update without refetching; no extra network requests; existing e2e passes.

---

## 3. Add `--open` to the CLI

**Area:** `packages/collector/src/cli.ts`

Add an opt-in `--open` flag that opens the dashboard in the default browser after the server starts (use `open` on macOS, `xdg-open` on Linux, `start ""` on Windows via `child_process.spawn`, no new dependency). Default stays off.

**Done when:** documented in `--help` and README; failure to open never crashes the CLI.

---

## 4. Price lookup preview in Settings → Pricing

**Area:** `apps/dashboard/src/pages/Settings.tsx`, `packages/collector/src/pricing.ts`

Users can't easily tell which pricing row a dated model id (e.g. `gpt-4o-2024-08-06`) will match. Add a small "Test a model id" input that shows the matched row (exact or longest prefix) or "no price → cost will be empty". Reuse the same matching rules as `CostEngine.lookup` (port the function or expose `GET /api/pricing/lookup?model=`).

**Done when:** matching logic is covered by a test on whichever side implements it.

---

## 5. Redact phone numbers (opt-in)

**Area:** `packages/collector/src/redact.ts`, settings UI

Add an optional `phoneNumbers` redaction toggle (default **off** to avoid false positives) that redacts E.164 and common US/EU formats to `[REDACTED_PHONE]`.

**Done when:** new tests in `test/redact.test.ts` cover positives *and* things that must not match (order ids, timestamps, version numbers); the toggle appears in Settings; DECISIONS.md explains the default.
