# LLM Gateway Backend

Node.js proxy server for local LLM with authentication and usage tracking.

## Setup

```bash
npm install
# Copy .env.example to .env and configure
cp .env.example .env
npm run dev
```

Access API at: http://localhost:3000

## API Endpoints

### Authentication

- `GET /auth/session` - Get current user session
- `POST /auth/logout` - Logout current session
- `POST /auth/test-login` - Development test login (bypasses OAuth)
- `GET /auth/google` - Start Google OAuth flow
- `GET /auth/google/callback` - Google OAuth callback

### Proxy (OpenAI API compatible)

**Public / Discovery (no API key required):**
- `GET /v1/models` - Consolidated list of available models across all configured servers (includes `type`, `loras`, `max_model_len`, `meta.n_ctx`)
- `GET /v1/models/:modelId` - Metadata for a single model
- `GET /v1/health` - Consolidated gateway and per-server/model health summary (strips internal LAN URLs)

**Telemetry (optional API key — anonymous callers receive job-redacted busy slots; valid API keys unredact only their own jobs):**
- `GET /v1/telemetry` - Always returns `{ object: "list", data: [...] }` with each discovered `flex-rocm-inference` instance wrapping its unmodified (job-sanitized) upstream `telemetry` snapshot (`?live=true` forces an immediate upstream refresh)
- `GET /v1/models/:modelId/telemetry` - Resolves the `flex-rocm-inference` instance backing `:modelId` and returns the exact top-level `FlexTelemetrySnapshot` (job-sanitized; returns `404` if not backed by a flex instance)

**Inference & Job Control (API key required via `Authorization: Bearer <key>` or `X-API-Key: <key>`):**
- `POST /v1/chat/completions` - Chat completions
- `POST /v1/completions` - Legacy text completions
- `POST /v1/embeddings` - Embeddings
- `POST /v1/responses` - Responses API
- `POST /v1/images/generations` - Image generation (JSON)
- `POST /v1/images/edits` - Image editing / inpainting (JSON or `multipart/form-data`)
- `POST /v1/images/variations` - Image variations
- `POST /v1/audio/transcriptions`, `/v1/audio/translations`, `/v1/audio/speech` - Audio endpoints
- `POST /v1/rerank`, `/v1/tokenize`, `/v1/detokenize` - Utility inference endpoints
- `POST /v1/jobs/:requestId/cancel` / `DELETE /v1/jobs/:requestId` - Cancel an active or queued job owned by the API key's user (cross-user cancels return `404`)

Control endpoints such as `/v1/switch` and `/v1/cache/purge` are blocked on `/v1/*` and remain session-authenticated under `/api/flex-telemetry/*`.

##### Web research (API key required)
- `POST /v1/web/search` — deterministic web search with normalized results, TTL caching, and provider rate limiting.
- `POST /v1/web/fetch` — SSRF-guarded page fetch with bounded streaming, redirect revalidation, and HTML-to-Markdown/text extraction.
- `GET /v1/status` — includes optional `capabilities.web_search`, `capabilities.web_fetch`, and `capabilities.web_search_provider` fields.

Web research is disabled by default. See `.env.example` for `WEB_RESEARCH_ENABLED`, provider, timeout, byte-limit, cache, and domain-policy settings. These endpoints do not call an LLM or require an inference model.

# Metrics & Usage (`/api/metrics/*`)

- `GET /api/metrics/usage` - Get usage logs (paginated)
- `GET /api/metrics/usage/aggregated` - Get aggregated usage by period
- `GET /api/metrics/usage/summary` - Get usage summary statistics
- `GET /api/metrics/trends` - Get usage trends between dates
- `GET /api/metrics/lifetime` - Get lifetime metrics (with optional user/apiKey filters)
- `GET /api/metrics/range` - Get range metrics (requires start/end dates)
- `GET /api/metrics/users` - Get all users
- `GET /api/metrics/users/:userId/api-keys` - Get API keys for a user
- `GET /api/metrics/progressive` - Get progressive chart data
- `GET /api/metrics/timestamps` - Get timestamp template for graphs
- `POST /api/metrics/insights` - Get insights scatter data
- `POST /api/metrics/insights/heatmap` - Get heat map data
- `GET /api/metrics/insights/log/:id` - Get detailed log for a request
- `GET /api/metrics/insights/presets` - Get preset chart configurations
- `GET /api/metrics/cache-summary` - Get cache usage summary

### API Keys (`/api/api-keys/*`)

- `POST /api/api-keys` - Create a new API key
- `GET /api/api-keys` - List current user's API keys
- `PUT /api/api-keys/:id` - Update API key name/description
- `DELETE /api/api-keys/:id` - Revoke or permanently delete an API key
- `GET /api/api-keys/:id/stats` - Get API key usage statistics

### Server Stats (`/api/server-stats/*`)

- `GET /api/server-stats` - Get server health and hardware stats

### Other

- `GET /health` - Health check

## Testing

```bash
# Health check
curl http://localhost:3000/health
curl http://localhost:3000/v1/health

# List models (public, no API key required)
curl http://localhost:3000/v1/models

# Consolidated telemetry list (public; pass API key to unredact your own jobs)
curl http://localhost:3000/v1/telemetry

# Exact upstream telemetry schema for the instance backing a specific model
curl http://localhost:3000/v1/models/qwen3/telemetry -H "Authorization: Bearer lf_your_key"
```

## Client Integration

### Python (OpenAI SDK)

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://localhost:3000/v1",
    api_key="lf_your_api_key"
)

response = client.chat.completions.create(
    model="llama3",
    messages=[{"role": "user", "content": "Hello"}]
)
```

### JavaScript

```javascript
const response = await fetch('http://localhost:3000/v1/chat/completions', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Authorization': 'Bearer lf_your_api_key'
  },
  body: JSON.stringify({
    model: 'llama3',
    messages: [{ role: 'user', content: 'Hello' }]
  })
});
```

## Project Structure

```
backend/
├── index.ts              # Main application entry point
├── config.ts             # Configuration (reads from .env)
├── database.ts           # SQLite database with better-sqlite3
├── middleware/
│   └── auth.ts           # API key validation middleware
├── routes/
│   ├── apiKeys.ts        # API key CRUD operations
│   ├── chat.ts           # Chat session management
│   ├── metrics.ts        # Usage metrics and analytics
│   ├── proxy.ts          # LLM proxy forwarding
│   └── serverStats.ts    # Server health monitoring
├── types/
│   └── metrics.ts        # Metric type definitions
├── utils/
│   ├── granularity.ts    # Time bucketing utilities
│   ├── hash.ts           # API key hashing
│   ├── passport.ts       # Google OAuth strategy
│   ├── proxy-util.ts     # Proxy request helpers
│   ├── serverHealth.ts   # Model context length detection
│   ├── streaming-token-parser.ts  # Token counting from streams
│   └── systemMetrics.ts  # System hardware monitoring
├── tests/                # Jest test suite
├── .env.example          # Environment variable template
├── Dockerfile            # Docker image definition
└── package.json          # Dependencies and scripts
```

## Build & Production

```bash
npm run build    # Compile TypeScript to dist/
npm start        # Run compiled production build
```
