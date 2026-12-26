# Chat Assistant Harness & Actionable Roadmap

> **Status**: Proposal / Planning (no application code changed yet).
> **Origin**: Consolidated from `C:\Users\djdenpa\.denpa\projects\local-llm-gateway-085676a9\plans\chat-enhancement-plan.md` and expanded to extend [ROADMAP.md](../ROADMAP.md) Phase 5.
> **Scope**: Evolve Gateway Web Chat into a server-managed personal assistant harness centered on **explicit, user-supplied inputs and concrete deliverables**.

---

## Core Principles & Hard Guardrails

1. **User-Provided Inputs Only (No Auto-Integrations)**:
   - The assistant only works on material the user explicitly provides (messages, uploaded images, uploaded documents, manually attached past chats, or explicitly saved notes).
   - **Explicit Non-Goals (Out of Scope)**: No automatic background scanning of local drives, no email/calendar/drive OAuth hookups, no ambient OS monitoring, and no autonomous scraping of personal data.
2. **Preserve Compatibility APIs**:
   - Keep `/v1/chat/completions` and `/api/chat/completions` as deterministic passthrough proxies for external API clients and tests.
   - Build the assistant harness on a new authenticated server-managed endpoint: `POST /api/chat/turns`.
3. **No Silent Mid-Turn Model Hot-Swaps**:
   - Deterministic operations (runtime clock, file parsing, document export, FTS archive search, memory CRUD) run in-process in the Node.js gateway.
   - Any LLM-assisted operation (auto-titling, compaction summaries, optional memory extraction) uses the active conversation model, is bounded and optional, and never silently triggers a VRAM/KV hot-swap mid-turn.
4. **Two-Track State & Ownership Isolation**:
   - Continue separating the user-visible UI feed (`conversation_events`) from the exact upstream prompt snapshot (`conversations.context_json`).
   - Enforce strict `user_id` ownership checks on every conversation, media asset, document artifact, search hit, and memory row.

---

## Ground Truth: Current Repo State & Verified Gaps

Cross-checked against the codebase as of 2026-12-26:

- **Already Built**:
  - **Persistence & Archives (`ROADMAP.md` Phase 3)**: SQLite tables `conversations`, `conversation_events`, and `media_assets` are live ([backend/database.ts](../backend/database.ts), [backend/utils/conversationStore.ts](../backend/utils/conversationStore.ts)). Archive-by-default, Active/Archived sidebar toggle, pin/unpin, title search, fork, revert, and permanent delete already work ([ConversationSidebar.tsx](../frontend/src/components/chat/ConversationSidebar.tsx)).
  - **Image Studio & Editing**: `backend/routes/images.ts`, `backend/utils/mediaStore.ts` (disk storage + PNG metadata + thumbnails + soft-delete trash), `ImageStudio.tsx`, `PhotoEditorPage.tsx`, and `MaskEditorScreen.tsx` are implemented (note: `ROADMAP.md` still marks Phase 4 as `Planned` despite substantial implementation).
  - **Model Discovery & Telemetry**: `backend/utils/serverHealth.ts` discovers `contextLength`, `type` (`chat` vs `image`), and `loras[]`. `flex-rocm-inference` supports native OpenAI `tools`, streaming `tool_calls`, `reasoning_content`, `X-Request-ID` cancellation, and `X-Session-ID` KV cache alignment.
  - **Large Payloads & Image Processing**: `backend/index.ts` already allows up to `100mb` JSON bodies, and `jimp` is already installed in `backend/package.json`.
- **Verified Gaps to Close**:
  - **Client-side prompt assembly**: `ChatContext.tsx` still builds the system prompt and full raw message history in the browser and calls `/api/chat/completions`, then overwrites `conversation_events` via `PUT /api/conversations/:id/messages`.
  - **Broken/incomplete chat image attachment path**: `ChatInput.tsx` + `ChatContext.tsx` expose image upload calling `POST /api/media`, but `backend/routes/media.ts` currently only defines `GET` and `DELETE` routes (no `POST /api/media`). Furthermore, `ChatContext.tsx`'s `sendMessage()` omits `m.attachments` when building the upstream `messages[]` array, so chat models never see attached images.
  - **No vision capability metadata**: `serverHealth.ts` does not yet track whether a chat model supports image input (`vision` / `modalities`).
  - **No document ingestion or artifact output**: `mediaStore.ts` only maps image MIME types (`image/png`, `jpeg`, `webp`, `gif`), and there is no text/PDF/DOCX/XLSX extractor or downloadable artifact generator.
  - **No cross-conversation search/recall or memory tables**: Sidebar search currently only filters titles client-side (backend `LIKE` search exists in `listConversations` but has no FTS5 index, snippets, or assistant recall tools), and no `memory_facts` tables exist.
  - **No context compaction or real token budgeting**: Frontend falls back to 128k context and estimates tokens as `chars / 4`.

---

## Phased Actionable Roadmap

Each phase is shippable on its own with focused Jest tests and a clean TypeScript build.

### Phase 1 — Server-Managed Turn Runner & Harness Foundation

**Goal**: Move prompt construction, streaming orchestration, and state persistence into the backend without breaking legacy endpoints.

- **Backend Turn Endpoint (`POST /api/chat/turns`)**:
  - Accept `{ conversationId, keyId, model, message, attachmentIds?, referencedConversationIds?, profileId? }`.
  - Assemble upstream prompt on the server from four bounded sections:
    1. Runtime/system header (current local date/time, timezone, selected harness profile, enabled tools).
    2. Optional user-pinned/relevant memory or explicitly attached context (empty in Phase 1).
    3. Conversation history from `conversations.context_json`.
    4. New user message.
  - Stream typed SSE events to the frontend: `status`, `thinking`, `token`, `tool_call`, `tool_progress`, `tool_result`, `artifact`, `metrics`, `done`, `error`.
  - Append events atomically to `conversation_events` and update `context_json` on turn completion/abort (replacing full-rewrite `PUT /api/conversations/:id/messages` for harness turns).
  - Forward `X-Request-ID` and `X-Session-ID` so `<LiveJobStatusBanner />`, cancellation, and `flex-rocm-inference` KV caching continue working seamlessly.
- **Modular System Prompts & Profiles** (`backend/utils/systemPrompts.ts`):
  - Replace the placeholder `"No tool call support is available."` prompt with clean profiles: **General Assistant**, **Document & Analysis**, **Technical / Concise**, and **Creative Studio**, plus optional user custom instructions.
- **Auto-Titling**:
  - Replace naive 35-char truncation with a clean server-side title update (deterministic cleanup first; optional idle same-model 4-8 word title generation later), always respecting `custom_title`.
- **Verification**:
  - Backend Jest tests for turn lifecycle, SSE event ordering, abort handling, and persistence; confirm `/v1/chat/completions` and `/api/chat/completions` remain unchanged.

---

### Phase 2 — Native Vision Input (User-Provided Images in Chat)

**Goal**: Let users paste, drag-drop, or attach images in Chat and have vision-capable chat models (VLMs) analyze them directly, with zero external OCR servers required.

- **Upload Endpoint (`POST /api/media`)**:
  - Add authenticated upload handling to `backend/routes/media.ts` (accept multipart or base64 JSON, enforce MIME allowlist and size cap, extract dimensions via `jimp`, persist via `mediaStore.ts` linked to `userId` and `conversationId`).
- **Model Vision Capability Detection**:
  - Extend `ModelInfo` in `backend/utils/serverHealth.ts` (and optional per-model override in `backend/config.ts`) to record `supportsVision?: boolean` (from upstream `/v1/models` metadata if exposed, e.g., `modalities` / `vision` / `mmproj`, plus manual config override).
  - Surface a subtle "Vision" capability indicator in the model picker; if the user attaches an image while a text-only model is selected, show an inline warning and quick model switch instead of sending an unsupported payload.
- **Multimodal Context Hydration (Keep SQLite Slim)**:
  - Extend `ConversationContextMessage` to allow structured content blocks containing lightweight references (`{ type: "image_ref", assetId }`) in `context_json`—never persist multi-MB base64 blobs inside SQLite rows.
  - When dispatching a turn to upstream `/chat/completions`, hydrate `image_ref` blocks from disk, resize/re-encode via `jimp` to a configurable max edge (e.g., `1568px` JPEG/PNG) to cap visual token cost, and emit standard OpenAI `{ type: "image_url", image_url: { url: "data:image/...;base64,..." } }` content parts.
  - Apply a **visual recency window** (e.g., hydrate full image bytes for the most recent 2-3 turns or explicitly referenced attachments; replace older images in the prompt with `[Earlier attached image: <filename/assetId>]`) so long chats do not re-encode old images every turn.
- **Verification**:
  - Unit tests for `POST /api/media` ownership/validation, `image_ref` hydration + downscaling, visual recency replacement, and text-only model guardrails.
  - Manual E2E test with a local VLM (reading a screenshot, table, or diagram).

---

### Phase 3 — Document Ingestion & Downloadable Output Artifacts

**Goal**: Turn the chat into a practical "give it files -> get real deliverables back" assistant without requiring external services.

- **Expand Asset Store for Documents & Artifacts**:
  - Generalize `mediaStore.ts` (or add a sibling `artifactStore.ts` sharing the same disk layout and ownership model) to support non-image MIME types and new kinds: `document_upload`, `generated_document`.
  - Serve downloads with `Content-Disposition: attachment` (and safe `X-Content-Type-Options: nosniff`) while allowing safe inline preview for Markdown/text/CSV/JSON.
- **In-Process Document Ingestion (User-Provided Files)**:
  - Support uploading `.txt`, `.md`, `.json`, `.csv`, `.tsv`, `.pdf`, `.docx`, `.xlsx`, and common code/config files from the `+` button or drag-and-drop.
  - Extract clean structured text/tables in Node.js (no separate microservice):
    - Plain text / Markdown / JSON / code: UTF-8 read with size cap and encoding sanitization.
    - CSV / XLSX: parse sheets and columns (e.g., `exceljs` or `xlsx`) into bounded Markdown/CSV summaries + row/column schema metadata.
    - DOCX: extract clean paragraphs/tables (e.g., `mammoth`).
    - Digital PDF: extract text per page (e.g., `pdf-parse` or `pdfjs-dist`).
    - **Scanned / Image-Only PDF Fallback**: if extracted text per page is below a threshold (e.g., `< 30 chars/page`), render bounded pages (user-selectable page range, default first N pages) to PNG and pass them through the Phase 2 VLM vision path—no external OCR server needed.
  - Persist extracted text alongside the upload (e.g., `document_extracts` table or sidecar JSON) so follow-up turns do not re-parse the binary file.
  - For small documents (under a token threshold), inject directly into the user turn context; for large documents, inject a compact manifest (filename, pages/sheets, headings, token count) and expose bounded read tools (`read_document_section`, `search_document`) so the model inspects only relevant chunks.
- **Assistant Output Actions (Deliverable Artifacts)**:
  - Add a bounded tool registry (`backend/utils/tools/`) and multi-step tool loop inside `POST /api/chat/turns`.
  - Implement initial document-output tools:
    - `create_document`: writes structured `.md`, `.txt`, `.json`, `.csv`, or `.html` (sanitized/sandboxed preview) deliverables as persisted artifacts.
    - `export_office_document`: generates formatted `.docx` (e.g., `docx`), `.xlsx` (e.g., `exceljs`), or `.pdf` (e.g., `pdfkit` / markdown-to-pdf) from structured sections/tables supplied by the model.
  - Render inline **Artifact Cards** in `ChatMessage` showing filename, type badge, size, collapsible preview, Copy, and Download buttons.
- **Verification**:
  - Tests for parsing each file format, oversized-file rejection, scanned-PDF detection, tool execution ownership checks, and downloadable artifact generation + cleanup on conversation deletion.

---

### Phase 4 — Archive Search & Scrolling Cross-Conversation Memory

**Goal**: Make archived and past conversations genuinely useful as a searchable working archive—strictly scoped to the user's own chats and always transparent.

- **Full-Text Search Index (SQLite FTS5)**:
  - Add an FTS5 virtual table indexing conversation titles, user/assistant message text, and optional per-conversation rolling summaries, kept in sync inside `conversationStore.ts` transactions.
  - Upgrade the sidebar Archive/Active search to use backend FTS5 search with highlighted snippet previews, date/model filters, and match counts.
- **Rolling Conversation Digests ("Scrolling Memory")**:
  - Maintain a compact `summary_text` + `topics_json` per conversation (deterministic extractive digest by default; optional idle same-model summary refresh when a conversation is archived or reaches a turn threshold).
  - Give the user an optional **"Recent Context Window"** toggle (off or bounded by default, e.g., last 5-10 recent conversation one-line digests with dates and IDs injected into the runtime header) so the assistant knows what you were working on recently without bloating tokens or reading full transcripts unprompted.
- **Explicit Cross-Conversation Recall Tools & Manual Reference Picker**:
  - Tools: `search_conversations(query, includeArchived?, limit?)` and `read_conversation_excerpt(conversationId, aroundSeq?, maxChars?)` (strictly `user_id`-scoped, bounded output, visible as tool cards in the feed so the user always sees what past chat was consulted).
  - UI: allow the user to explicitly attach/reference a past conversation from the `+` menu ("Reference past chat") to pull its digest or selected turns into the current thread.
- **Verification**:
  - Tests verifying FTS5 sync on insert/revert/delete, cross-user isolation (`user A` can never search or read `user B`'s chats), archived chat inclusion, and bounded excerpt sizes.

---

### Phase 5 — Canonical Durable Memory & Provenance Semantics

**Goal**: Support durable facts, preferences, and project decisions across conversations without duplicating memory per chat or leaving orphaned data after deletion.

- **Two-Table Schema** (retained from the original `.denpa` plan):
  1. `memory_facts`: `id`, `user_id`, `topic_key`, `content`, `kind` (`preference` | `fact` | `project` | `decision`), `pinned`, `status` (`active` | `superseded`), `created_at`, `updated_at`, `last_used_at`, `superseded_by`.
  2. `memory_fact_sources`: `memory_id`, `conversation_id`, `event_id` (nullable), `created_at` (many-to-many provenance).
- **Lifecycle & Deletion Rules**:
  - Archiving a conversation never removes memory.
  - Permanently deleting a conversation deletes its `memory_fact_sources` rows. Any automatic, unpinned fact with zero remaining sources is deleted in the same transaction; facts still linked to other conversations remain intact.
  - Explicitly saved or pinned facts survive conversation deletion (detached from source links) and are clearly marked as global/pinned in the UI.
  - Permanent delete confirmation dialog discloses exact impact (facts removed vs. retained because shared/pinned).
  - Updates supersede the prior canonical row (`superseded_by`) instead of creating duplicates.
- **Action-First Defaults**:
  - Start with **explicit user/tool control**: `memory_list`, `memory_save`, `memory_forget` plus a clean Memory Manager drawer/modal (Add, Edit, Pin/Unpin, Forget, View Source Chats).
  - Keep automatic background memory extraction **off** or **review-before-save** (staged suggestions the user clicks Accept/Dismiss on) until proven reliable.
- **Verification**:
  - Tests covering 1 fact shared across 5 conversations, deleting 1 vs. all 5 sources, pinned fact survival, archiving preservation, superseding updates, and cross-user isolation.

---

### Phase 6 — Real Token Budgeting, Context Compaction & Extended Local Tools

**Goal**: Make long multi-document, multi-turn sessions rock-solid across models of any context size, and unify existing image studio capabilities into the harness.

- **Real Context Budgeting**:
  - Use discovered `contextLength` from `serverHealth.ts` (falling back to a conservative configurable default rather than assuming 128k/1M).
  - Reserve explicit headroom for output tokens, tool schemas, and tool results; allocate bounded budgets across system header, memory/digests, attachments, and recent turns.
- **Two-Track Context Compaction**:
  - Update `conversations.context_json` while preserving the full uncompacted UI feed in `conversation_events` plus a visible `system` compaction marker.
  - Ship deterministic extractive trimming first; add optional idle same-model summarization later (never hot-swapping models).
  - Send `X-Cache-Action: purge-parent` (`session_action: "compact"`) to `flex-rocm-inference` when compacting or resetting context.
  - Expose manual **Compact Context** and **Reset Context** controls in the chat header.
- **Built-In Action Tools (Unifying Existing Gateway Features)**:
  - `list_capabilities`: returns available chat/image models, vision support, and LoRAs.
  - `generate_image` and `edit_image`: invokes existing FLUX.2 `/api/images/*` pipeline with live `<LiveJobStatusBanner />` progress during tool execution.
  - Optional (later, strictly opt-in per turn/profile): `web_fetch` / `web_search` with SSRF/private-IP blocking, domain policy, response size caps, and citations—only if the user explicitly wants internet lookup.
- **Verification**:
  - Tests for small/unknown context windows, memory & attachment budgeting, compaction markers, fork/revert after compaction, and zero model hot-swaps during compaction.

---

## Decisions to Confirm Before Phase 1 Implementation

1. **Vision Upstream Support**: Does your active `flex-rocm-inference` build already serve a VLM (e.g., Qwen-VL / Gemma 3 with `image_url` content parts), or should Phase 2 include a manual `supportsVision: true` config flag in `backend/config.ts` until upstream exposes it in `/v1/models`?
2. **Document Output Formats Priority**: For Phase 3 deliverables, is starting with Markdown, CSV, JSON, plain text, and DOCX/XLSX/PDF (all in-process Node.js) the right priority order?
3. **Scrolling Memory Default**: For Phase 4, should the rolling list of recent conversation digests be **off by default** (tool-called only when you ask "what did we decide last week?") or **on by default** (compact top-5 recent titles/digests in system context)?
4. **Memory Extraction Policy (Phase 5)**: Confirm preference: explicit-only (`memory_save` / UI button), review-before-save suggestions, or automatic extraction?
5. **External Web Tools (Phase 6)**: Keep web search/fetch out completely for now, or keep it as a strictly opt-in toggle later?
