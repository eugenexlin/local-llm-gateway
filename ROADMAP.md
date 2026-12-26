# Local LLM Gateway — Evolution Roadmap

> **Last Updated**: 2026-12-11
> **Goal**: Evolve `local-llm-gateway` from a basic OpenAI chat proxy + proof-of-concept chat UI into a cohesive home AI server hub built around `flex-rocm-inference` (multi-GPU LLMs, FLUX.2 image generation/editing, cross-swap parked KV caches, FIFO job queues, and live telemetry) and `denpa-harness`-inspired session persistence and tool-calling workflows.

---

## Status Overview

| Phase | Title | Status | Depends On |
|-------|-------|--------|------------|
| Phase 0 | Foundation: Request Ownership, Multimodal Proxy & Model Metadata | Done | — |
| Phase 1 | Flex Telemetry v2: Privacy-Safe Queue, Job Cancel, Image Progress & Parked KV | Done | Phase 0 |
| Phase 2 | Live Execution Status: Hot-Swap, Queue & Denoise Progress in UI | Done | Phase 1 |
| Phase 3 | Server-Side Chat Persistence & Archive-by-Default Lifecycle | Done | Phase 0 |
| Phase 4 | Image Generation & Image Editing (Studio + Chat Attachments & Masking) | Planned | Phases 2, 3 |
| Phase 5 | Chat-as-a-Harness: System Prompt Overhaul & Built-In Tool Loop | Planned | Phases 3, 4 |
| Phase 6 | Page-by-Page Gateway Polish & Home-Server Cohesion | Planned | Phases 1–5 |

---

## Upstream Capabilities Inventory (`flex-rocm-inference`)

As of commits `85e9838`, `4edc15b`, and `eb87927`, `flex-rocm-inference` now exposes:

- **Models & Modalities (`GET /v1/models`)**:
  - `type`: `"chat"` or `"image"`
  - `loras[]`: available LoRA names on `"image"` models
  - `active`, `architecture`, `format`, `size_bytes`, `context_window`
- **Image API (`POST /v1/images/generations`, `POST /v1/images/edits`)**:
  - Accepts both `application/json` (base64 / data URLs) and `multipart/form-data`
  - Supports `model`, `prompt`, `image` / `images[]` (multi-reference), `mask`, `mask_dilate_px`, `mask_feather_px`, `size` / `width` / `height`, `steps`, `guidance_scale`, `seed`, `lora`, `lora_scale`
  - Automatically hot-swaps LLM <-> FLUX.2 while parking outgoing LLM KV caches in Host RAM / NVMe
  - Returns `created`, `model`, `width`, `height`, `timings_ms: { text, ref, dit, vae, total }`, `data: [{ b64_json }]`
- **Telemetry (`GET /v1/telemetry`, `GET /v1/status`)**:
  - `active_model.type` (`"chat"` | `"image"`)
  - `jobs[]`: FIFO queue `[{ queue_pos, request_id, kind, model, state, elapsed_sec }]` where `request_id` honors incoming `X-Request-ID`
  - `image_generation`: `{ active, stage, current_step, total_steps, width, height }`
  - `hot_swap`: `{ in_progress, source_model, target_model, phase, bytes_transferred, total_bytes, progress_percent, elapsed_sec, estimated_remaining_sec }` (with live-ticking `elapsed_sec`)
  - `parked_kv_caches`: `{ model_count, total_sessions, total_tokens, total_ram_mb, total_ssd_mb, models[] }`
  - `tier2_host_ram.{active_kv_cache_mb, parked_kv_cache_mb}`, `tier3_ssd.parked_cache_mb`
  - `registered_models[]`: adds `type`, `parked_sessions`, `parked_tokens`, `parked_kv_ram_mb`, `parked_kv_ssd_mb`
- **Control Endpoints**:
  - `POST /v1/jobs/{request_id}/cancel` / `DELETE /v1/jobs/{request_id}` (plus automatic TCP disconnect abort)
  - `POST /v1/cache/purge` (now also reclaims parked KV caches even while FLUX.2 is active)
  - `POST /v1/switch` (manual model hot-swap)
- **Native Tool Calling (Track D)**:
  - OpenAI `tools`, `tool_choice`, streaming `delta.tool_calls`, `finish_reason: "tool_calls"`, `role: "tool"`, and `delta.reasoning_content`

---

## Key Architectural Decisions

1. **Zero Cross-User Task Leakage**:
   - The gateway mints and injects an opaque `X-Request-ID` (`gw-<uuid>`) on every upstream request (both `/v1/*` API-key traffic and `/api/*` web traffic) and tracks `requestId -> { userId, apiKeyId, apiKeyName, source, kind, model, createdAt }` in gateway memory.
   - When returning `jobs[]` from `/api/flex-telemetry/*`, only jobs owned by the currently authenticated `req.user.id` (across all of their API keys and web sessions) expose `request_id`, `model`, `kind`, `apiKeyName`, and cancel permission.
   - Other users' jobs (or untracked external jobs) are redacted into anonymous queue-slot entries (`queue_pos`, `isMine: false`, `state: "busy"`, no `request_id`, no model/user info) so users know their exact queue position without leaking anyone else's activity.
2. **Hybrid Image Workflow (Direct Studio + Chat Integration)**:
   - Support **both** direct image generation/editing (fast iteration on FLUX.2 without triggering LLM <-> FLUX.2 hot-swap ping-pong on every tweak) **and** conversational image generation/editing inside Chat (via `+` image attachments, inline mask editor, and LLM tool calls).
   - Both paths share one backend `/api/images/*` service, one disk media asset store, one mask canvas component, and one live progress bar.
3. **Two-Track Server-Side Chat Persistence (from `denpa-harness`)**:
   - Move chats out of browser `localStorage` into per-user backend storage (SQLite + disk media assets) so images do not hit the 5 MB browser quota and conversations sync across devices.
   - Separate **LLM Context (`context[]`)** from **UI Output Feed (`events[]`)** so thinking blocks, tool calls, image artifacts, status notices, and compaction markers persist cleanly without polluting upstream prompts.
   - **Archive by default**: dismissing a conversation archives it instead of destroying it; archived chats stay browsable/searchable in an Archive view with explicit Unarchive and Delete Permanently actions.
4. **Session KV Alignment**:
   - Send `X-Session-ID: <conversationId>` (which `proxy-util.ts` already namespaces with `${apiKeyId}:`) so `flex-rocm-inference` prefix caches and `ParkedKvCache` align cleanly with gateway conversations.

---

## Phase 0: Foundation — Request Ownership, Multimodal Proxy & Model Metadata

**Goal**: Make the gateway aware of model modalities (`chat` vs `image`), LoRAs, multipart image requests, and per-user `X-Request-ID` ownership before building higher-level UIs.

### Tasks
- [x] **P0.1 — Enrich model discovery metadata** (`backend/utils/serverHealth.ts`, `backend/routes/serverStats.ts`, `backend/routes/proxy.ts`, `frontend/src/types/metrics.ts`)
  - Capture `type` (`"chat" | "image"`) and `loras?: string[]` from upstream `GET /v1/models`.
  - Expose `type` and `loras` in `/api/server-stats/config` and `/v1/models` responses.
  - Filter chat model pickers to `type !== "image"` so image models cannot be sent to `/chat/completions`.
- [x] **P0.2 — Gateway `X-Request-ID` ownership registry** (new `backend/utils/requestRegistry.ts`, `backend/utils/proxy-util.ts`, `backend/routes/proxy.ts`, `backend/routes/chat.ts`)
  - Mint `gw-<uuid>` for every proxied/web upstream request (preserving client `X-Request-ID` internally if desired, or forwarding `gw-<uuid>` upstream as `X-Request-ID`).
  - Record `{ requestId, userId, apiKeyId, apiKeyName, source, kind, model, startedAt }` in memory with automatic cleanup on response finish + TTL safety sweep.
  - Return `X-Gateway-Request-ID` response header (or initial metadata event) so web clients can track their own in-flight request in telemetry.
- [x] **P0.3 — Proxy support for `/v1/images/generations` and `/v1/images/edits`** (`backend/index.ts`, `backend/routes/proxy.ts`, `backend/utils/proxy-util.ts`)
  - Support large base64 JSON payloads (raise JSON limit on image routes or stream raw request body) and `multipart/form-data` pass-through for `/v1/images/edits` (extracting `model` from multipart or falling back to configured image model).
  - Record image requests in `usage_logs` (duration, model, api_key_id, request kind) without breaking token-based charts.
- [x] **P0.4 — Config & doc cleanup** (`backend/.env.example`)
  - Fix `statsUrl` -> `baseUrl` mismatch in `backend/.env.example` and document multi-model `flex-rocm-inference` routing.

### Verification
- Unit tests for `requestRegistry` ownership lookup & expiry, `serverHealth` modality/LoRA parsing, and multipart/JSON image proxy header/body handling.

---

## Phase 1: Flex Telemetry v2 — Privacy-Safe Queue, Job Cancel, Image Progress & Parked KV

**Goal**: Surface all new `flex-rocm-inference` telemetry fields while strictly protecting cross-user privacy on the task queue.

### Tasks
- [x] **P1.1 — Expand telemetry TypeScript types & poller** (`backend/types/flexTelemetry.ts`, `frontend/src/types/flexTelemetry.ts`, `backend/utils/flexTelemetry.ts`)
  - Add `active_model.type`, `image_generation`, `jobs[]`, `parked_kv_caches`, `tier2_host_ram.{active_kv_cache_mb, parked_kv_cache_mb}`, `tier3_ssd.parked_cache_mb`, and `registered_models[].{type, parked_sessions, parked_tokens, parked_kv_ram_mb, parked_kv_ssd_mb}`.
- [x] **P1.2 — Privacy-filtered `jobs[]` & ownership-checked cancellation** (`backend/routes/flexTelemetry.ts`, `backend/utils/flexTelemetry.ts`)
  - Require session auth (`requireAuth`) on `/api/flex-telemetry/latest` (or redact all jobs when unauthenticated) and filter `jobs[]` against `requestRegistry`:
    - Own jobs (`owner.userId === req.user.id`): include `queue_pos`, `request_id`, `kind`, `model`, `state`, `elapsed_sec`, `apiKeyName`, `source`, `isMine: true`, `cancellable: true`.
    - Other jobs: emit `{ queue_pos, isMine: false, state: "busy", cancellable: false }` only.
  - Add `POST /api/flex-telemetry/jobs/:requestId/cancel` (`requireAuth`) — verifies `owner.userId === req.user.id` before calling `POST /v1/jobs/{requestId}/cancel`.
  - Add `GET /api/flex-telemetry/job-status?id=<instanceId>&requestId=<reqId>` (`requireAuth`) returning a compact status payload tailored for live UI progress bars (`job`, `queuePosition`, `aheadCount`, `hotSwap`, `imageGeneration`, `estimatedWaitSec`).
  - Optional: add `POST /api/flex-telemetry/switch-model` (`requireAuth`) for manual hot-swap from the telemetry page.
- [x] **P1.3 — Upgrade Flex Telemetry UI** (`frontend/src/pages/FlexTelemetry.tsx`)
  - **Task Queue Card**: Shows total queue depth, your exact position(s) across your API keys/web sessions, elapsed time, state chip, API key badge, and per-job **Cancel** button. Other users' slots render strictly as anonymous occupied positions.
  - **Live Image Generation Card**: Appears prominently when `image_generation.active` (or `active_model.type === "image"`), showing stage (`encoding_text`, `encoding_ref`, `denoising`, `decoding_vae`), step counter (`current_step / total_steps`), progress bar, and target `width x height`.
  - **Parked KV Caches Card & Tier Breakdown**: Split Tier 2 Host RAM bar into `Weights`, `Active KV`, `Parked KV`, `System/Other`, `Free`; show `parked_kv_caches.models[]` (sessions, cached tokens, RAM/SSD MB, parked duration) and parked badges inside `Registered Models` alongside modality chips (`Chat` / `Image`).

### Verification
- Backend Jest tests proving user A cannot see user B's `request_id`/`model`/`apiKeyName` in `jobs[]` and receives `403`/`404` if attempting to cancel user B's job.
- Visual verification on `/flex-telemetry` with mocked and live `flex-rocm-inference` payloads.

---

## Phase 2: Live Execution Status — Hot-Swap, Queue & Denoise Progress in UI

**Goal**: Eliminate "blind waiting" in Chat and Image flows by polling telemetry whenever a request is in flight and giving accurate status, progress bars, and ETAs.

### Tasks
- [x] **P2.1 — Shared telemetry status hook & ETA estimator** (new `frontend/src/hooks/useFlexJobStatus.ts`)
  - Given `{ modelName, requestId, active }`, resolves the target flex instance (if the selected model runs on a `flex-rocm-inference` backend) and polls `/api/flex-telemetry/job-status` every 750ms–1000ms while active.
  - Computes rolling step ETA during `image_generation.stage === "denoising"` (`(total_steps - current_step) * avg_sec_per_step`) and uses `hot_swap.estimated_remaining_sec` during model swaps.
- [x] **P2.2 — Reusable `<LiveJobStatusBanner />` component** (new `frontend/src/components/ui/LiveJobStatusBanner.tsx`)
  - Renders clear, compact live feedback for every stage:
    1. **Pre-flight hint** (before submit, optional): shows `"Hot-swap required (currently loaded: X -> Y)"` when switching between chat/image models so the user expects the warmup delay.
    2. **Queued**: `"Queued (#3 of 4) — 2 tasks ahead | est. wait ~18s"`
    3. **Hot-Swapping**: `"Swapping Qwen3.8 -> FLUX.2 (loading_weights) — 64% | 18.2 / 28.4 GB | ETA 9s"` with determinate `LinearProgress`.
    4. **Image Pipeline**: Stage chips (`Text Encode -> Ref Encode -> Denoise -> VAE Decode`) + determinate step progress bar (`Step 14 / 28 — 50% | ~11s left`).
    5. **Chat Prefill / Generating**: `"Prefilling prompt..."` -> fades once first token streams.
  - Built-in **Cancel** button wired to abort the HTTP call AND fire `POST /api/flex-telemetry/jobs/:requestId/cancel`.
- [x] **P2.3 — Wire into Chat UI** (`frontend/src/context/ChatContext.tsx`, `frontend/src/components/layout/ChatLayout.tsx`)
  - Generate client request IDs (or read gateway request ID) and pass `X-Request-ID` on `/api/chat/completions`.
  - Mount `<LiveJobStatusBanner />` above `ChatInput` while waiting for first token (especially during LLM <-> FLUX.2 swap-back or queued requests).

### Verification
- Trigger a chat request while FLUX.2 is loaded on `flex-rocm-inference`: confirm hot-swap progress bar & ETA display in Chat before first token arrives, and confirm Cancel aborts cleanly.

---

## Phase 3: Server-Side Chat Persistence & Archive-by-Default Lifecycle

**Goal**: Replace brittle browser `localStorage` chat storage with durable, per-user backend persistence modeled after `denpa-harness` (two-track state, archive-by-default, full archive browsing, disk-backed media assets).

### Tasks
- [x] **P3.1 — Database schema & disk asset store** (`backend/database.ts`, new `backend/utils/conversationStore.ts`, new `backend/utils/mediaStore.ts`)
  - Add SQLite tables:
    - `conversations`: `id`, `user_id`, `title`, `custom_title`, `model`, `profile_id`, `archived` (`INTEGER DEFAULT 0`), `archived_at`, `pinned` (`INTEGER DEFAULT 0`), `turn_count`, `estimated_tokens`, `created_at`, `updated_at`
    - `conversation_events` (append-only feed track): `id`, `conversation_id`, `seq`, `type` (`user` | `thinking` | `assistant` | `tool_call` | `image_artifact` | `metrics` | `system`), `payload_json`, `created_at`
    - `conversation_context` (or `context_json` snapshot): exact OpenAI `messages[]` array for upstream calls (supports compaction, fork, revert without losing feed history)
    - `media_assets`: `id`, `user_id`, `conversation_id`, `kind` (`upload` | `mask` | `generated` | `edited`), `mime_type`, `width`, `height`, `file_path`, `metadata_json` (prompt, seed, steps, lora, timings), `created_at`
  - Store binary PNG/JPEG/WebP files on disk under `backend/data/media/<userId>/<assetId>.<ext>` and serve via authenticated `GET /api/media/:assetId` (strict `user_id` ownership check).
- [x] **P3.2 — Conversation CRUD & Archive REST API** (new `backend/routes/conversations.ts`)
  - `GET /api/conversations?filter=active|archived|all&q=<search>`
  - `POST /api/conversations` (create)
  - `GET /api/conversations/:id?beforeSeq=&limit=50` (paginated feed events + summary)
  - `PATCH /api/conversations/:id` (rename, pin/unpin, archive/unarchive, change model/profile)
  - `POST /api/conversations/:id/fork` and `POST /api/conversations/:id/revert`
  - `DELETE /api/conversations/:id` (permanent delete + media asset cleanup; optionally purge session KV cache on flex instance)
  - `POST /api/conversations/import` (one-time migration from legacy browser `localStorage`)
- [x] **P3.3 — Archive-by-Default Sidebar & Archive Browser UI** (`frontend/src/context/ChatContext.tsx`, `frontend/src/components/chat/ConversationSidebar.tsx`)
  - Switch `ChatContext` from `localStorage` to `/api/conversations` with automatic one-time migration prompt/import for existing local chats.
  - Sidebar shows **Pinned** + **Active** chats by default; primary menu action is **Archive** (non-destructive).
  - Add **Archived** toggle/section (or Archive drawer/modal) with search, preview, **Restore (Unarchive)**, and explicit **Delete Permanently** (with confirmation dialog).
  - Send `X-Session-ID: <conversationId>` on chat requests so `flex-rocm-inference` keeps KV cache warm per conversation.

### Verification
- Backend Jest tests for conversation lifecycle (create, append events, archive/unarchive, search, fork/revert, permanent delete + file cleanup, cross-user 403 isolation).
- Confirm existing `localStorage` chats migrate cleanly and survive browser reload / cross-device login.

---

## Phase 4: Image Generation & Image Editing (Studio + Chat Attachments & Masking)

**Goal**: Deliver full FLUX.2 text-to-image, multi-reference image editing, feathered mask inpainting, and LoRA support across both a direct **Image Studio** and inline **Chat** workflows.

### Tasks
- [ ] **P4.1 — Authenticated Image API & Gallery Backend** (new `backend/routes/images.ts`)
  - `POST /api/images/generations` (`requireAuth`): validates `key_id`, routes to selected FLUX.2 model, injects `X-Request-ID`, persists output PNG to `mediaStore` + `media_assets` table, logs usage, returns asset URL + dimensions + `timings_ms` + parameters.
  - `POST /api/images/edits` (`requireAuth`): accepts uploaded image(s) or existing `asset_ids[]` + optional `mask` PNG + `mask_dilate_px` / `mask_feather_px` + `lora` / `lora_scale` + `steps` / `guidance_scale` / `seed`, forwards to `flex-rocm-inference` `/v1/images/edits`, persists result, returns asset URL + metadata.
  - `GET /api/images` (`requireAuth`): paginated user gallery of generated/edited images (with filter by active/archived or standalone vs chat-linked) + `DELETE /api/images/:assetId`.
- [ ] **P4.2 — Interactive Mask Editor Canvas** (new `frontend/src/components/images/MaskEditorDialog.tsx`)
  - HTML5 Canvas overlay over any source image: brush & eraser tools, adjustable brush radius, zoom/pan or fit-to-view, clear/invert/undo stack, translucent mask overlay, plus `mask_dilate_px` and `mask_feather_px` sliders.
  - Exports binary black/white mask PNG matching FLUX.2's expected mask contract.
- [ ] **P4.3 — Direct Image Studio Workspace** (new `frontend/src/pages/ImageStudio.tsx`, route `/images`, sidebar nav entry)
  - Dedicated workspace for rapid FLUX.2 iteration without LLM hot-swap overhead:
    - Model selector (auto-filtered to `type === "image"`), LoRA selector (from `model.loras[]`) + `lora_scale` slider.
    - Prompt input, aspect-ratio / resolution presets (`1024x1024`, `1280x768`, `768x1280`, custom), `steps`, `guidance_scale`, `seed` (random or locked).
    - Multi-reference image upload dropzone + "Paint Mask" button opening `<MaskEditorDialog />`.
    - Embedded `<LiveJobStatusBanner />` showing hot-swap progress + per-step denoise progress bar + Cancel.
    - Result viewer with timings breakdown (`text / ref / dit / vae / total`), Download, "Use as Reference for Edit", "Paint Mask & Inpaint", and persistent user gallery strip.
- [ ] **P4.4 — Chat `+` Button Attachments & Quick Image Actions** (`frontend/src/components/chat/ChatInput.tsx`, `frontend/src/components/chat/ChatMessage.tsx`)
  - Wire the existing `+` button (plus drag-and-drop & clipboard paste) to upload images into `/api/media` and display removable attachment thumbnails above the input.
  - Add a quick-action menu on the `+` button: **Attach Image**, **Generate Image (Direct)**, **Edit / Inpaint Attached Image** (opens `<MaskEditorDialog />`), allowing users to either run FLUX.2 directly inside the conversation thread or pass attached images into the LLM/harness loop.
  - Render inline image cards in `ChatMessage` with lightbox zoom, Download, "Edit / Inpaint", and timings/parameter popover.

### Verification
- End-to-end test: generate an image, paint an inpainting mask, run `/api/images/edits` with a LoRA, observe live hot-swap + denoise step progress bar, verify PNG persists on disk and reloads after page refresh.

---

## Phase 5: Chat-as-a-Harness — System Prompt Overhaul & Built-In Tool Loop

> **Detailed Plan**: See [plans/chat-enhancement-plan.md](plans/chat-enhancement-plan.md) for the expanded, actionable assistant harness roadmap (server-managed turns, native VLM vision input, document ingestion/export artifacts, FTS5 archive search & scrolling memory, canonical memory with provenance, and context compaction).

**Goal**: Upgrade Gateway Chat from a single-turn streaming passthrough into a structured, feature-rich personal AI harness with curated system prompts, server-side tool execution, and rich feed cards.

### Tasks
- [ ] **P5.1 — Modular System Prompt & Harness Profiles** (new `backend/utils/systemPrompts.ts`, `frontend/src/components/layout/SettingsDialog.tsx`)
  - Replace the placeholder `DEFAULT_SYSTEM_PROMPT` (`"No tool call support is available."`) with structured prompt templates inspired by `denpa-harness`:
    - Dynamic runtime header (current date/time, active chat model, available image models & LoRAs, enabled tools).
    - Selectable profiles: **General Assistant**, **Creative Studio** (optimized for prompt crafting + iterative FLUX.2 image generation/editing), **Technical / Concise**, plus optional per-user custom instructions.
- [ ] **P5.2 — Backend Agentic Tool Loop (SSE)** (new `backend/utils/chatHarness.ts`, `backend/routes/chat.ts`)
  - Build a gateway-managed turn runner (`POST /api/chat/turns`) that streams typed SSE events (`status`, `thinking`, `token`, `tool_call`, `tool_progress`, `tool_result`, `image_artifact`, `metrics`, `done`, `error`) and persists both `context[]` and `events[]` atomically after each turn.
  - Execute multi-step OpenAI `tool_calls` loops cleanly (bounded max tool rounds, clean abort propagation, automatic `X-Request-ID` propagation so `<LiveJobStatusBanner />` reflects hot-swaps and denoise steps even mid-tool-call!).
- [ ] **P5.3 — Built-In Gateway Tools** (new `backend/utils/tools/`)
  - `generate_image`: lets the LLM craft/refine a prompt and invoke FLUX.2, streaming live progress into the tool card and attaching the resulting `asset_id` to the conversation.
  - `edit_image`: lets the LLM edit a previously attached or generated image in the conversation by `asset_id` (optionally honoring a user-painted mask).
  - `list_capabilities`: inspects available models/LoRAs so the model never guesses invalid LoRA or image model names.
  - Clean tool registry interface (`ToolDefinition` + handler) ready for future home-server tools (e.g., web search/fetch, user memory).
- [ ] **P5.4 — Rich Feed UI, Auto-Titling & Context Compaction** (`frontend/src/components/chat/ChatMessage.tsx`, `frontend/src/components/chat/ToolCallCard.tsx`)
  - Render collapsible tool-call cards (tool name, parameters, live progress bar when running, image previews or structured output, error state).
  - Auto-generate concise 4–8 word conversation titles after the first turn (replacing naive 40-char truncation) while preserving user `custom_title`.
  - Add manual/automatic context compaction button ("Compact Context") that summarizes older turns in `context[]`, logs a system marker in `events[]`, and sends `X-Cache-Action: purge-parent` (`session_action: "compact"`) to `flex-rocm-inference`.

### Verification
- Multi-turn chat test: ask the assistant to design a poster, generate it via `generate_image`, then ask for a follow-up edit via `edit_image`; verify tool cards, live hot-swap/denoise progress, persisted reload, and clean context compaction.

---

## Phase 6: Page-by-Page Gateway Polish & Home-Server Cohesion

**Goal**: Bring every existing page in `local-llm-gateway` up to the same standard so the entire web app feels like one cohesive home AI server console.

### Tasks
- [ ] **P6.1 — Models Page (`/models`)**: Show `Chat` vs `Image` modality chips, available `loras[]`, `Loaded` / `Standby` / `Parked KV` indicators from `flex-rocm-inference`, and optional admin quick-swap action.
- [ ] **P6.2 — Dashboard & Usage (`/dashboard`)**: Display image generation/edit request counts and average latency alongside LLM token throughput, with modality filter support.
- [ ] **P6.3 — Server Stats (`/server-stats`) & Flex Telemetry (`/flex-telemetry`) Cohesion**: Cross-link host hardware stats with the flex instance(s) running on that host; keep host hardware monitoring and inference telemetry clearly separated yet easy to jump between.
- [ ] **P6.4 — Codebase Hygiene**: Clean up pre-existing unused-variable TypeScript warnings in frontend components (`ProgressiveGraph.tsx`, `ServerStats.tsx`, `SparklineChart.tsx`, etc.) so `npx tsc --noEmit` exits 0 cleanly across the entire repo.

---

## Execution Protocol

1. Tackle **one phase at a time** in order (Phase 0 -> Phase 6), updating the checkboxes and status table in this file as tasks complete.
2. Keep each phase shippable on its own with backend Jest tests and clean frontend builds before moving to the next phase.
3. Revisit open UX tweaks before starting Phases 4 and 5 (e.g., default LoRA/step presets, desired built-in tools beyond image gen/edit, and whether manual model hot-swap should be exposed to all authenticated users or restricted).
