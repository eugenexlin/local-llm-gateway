import express, { NextFunction, Response } from 'express';
import { selectModel, getServers, ServerConfig, ModelConfig } from '../config';
import { ExtendedRequest, optionalApiKey, validateApiKey } from '../middleware/auth';
import { extractMultipartField, proxyRequestToLlama } from '../utils/proxy-util';
import {
  parseVirtualModelAlias,
  resolveVirtualModelRoute,
} from '../utils/loraModelAlias';
import { getModelInfo, getServerHealth, ModelInfo } from '../utils/serverHealth';
import { mintGatewayRequestId, RequestKind } from '../utils/requestRegistry';
import {
  cancelFlexJobForUser,
  fetchLiveFlexTelemetry,
  findFlexInstanceForModel,
  getFlexInstances,
  getLatestFlexTelemetry,
  refreshFlexDiscovery,
} from '../utils/flexTelemetry';
import { FlexInstanceInfo } from '../types/flexTelemetry';
import { createWebRouter } from './web';

const router = express.Router();
const webResearchApiRouter = createWebRouter(undefined, { includeStatus: false });

export const ALLOWED_INFERENCE_POST_PATHS = new Set<string>([
  '/chat/completions',
  '/completions',
  '/embeddings',
  '/responses',
  '/images/generations',
  '/images/edits',
  '/images/variations',
  '/videos/generations',
  '/videos/edits',
  '/audio/transcriptions',
  '/audio/translations',
  '/audio/speech',
  '/rerank',
  '/tokenize',
  '/detokenize',
]);

const rawBodyLimit = process.env.MAX_BODY_SIZE || '50mb';
router.use(
  '/images',
  express.raw({ type: 'multipart/form-data', limit: rawBodyLimit }),
);
router.use(
  '/videos',
  express.raw({ type: 'multipart/form-data', limit: rawBodyLimit }),
);
router.use(
  '/audio',
  express.raw({ type: 'multipart/form-data', limit: rawBodyLimit }),
);

const selectImageModel = (): { server: ServerConfig; model: ModelConfig } | null => {
  const modelInfo = getModelInfo();
  for (const server of getServers()) {
    for (const model of server.models) {
      if (modelInfo[model.name]?.type === 'image') {
        return { server, model };
      }
    }
  }
  return selectModel('');
};

const selectVideoModel = (): { server: ServerConfig; model: ModelConfig } | null => {
  const modelInfo = getModelInfo();
  for (const server of getServers()) {
    for (const model of server.models) {
      if (modelInfo[model.name]?.type === 'video') {
        return { server, model };
      }
    }
  }
  return selectModel('');
};

const formatModelObject = (
  id: string,
  info: ModelInfo,
  fallbackOwnedBy: string,
): Record<string, unknown> => {
  const obj: Record<string, unknown> = {
    id,
    object: 'model',
    owned_by: info.ownedBy || fallbackOwnedBy,
  };

  if (info.type) {
    obj.type = info.type;
  }
  if (info.loras) {
    obj.loras = info.loras;
  }
  if (info.created !== undefined && info.created !== null) {
    obj.created = info.created;
  }
  if (info.contextLength !== null && info.contextLength !== undefined) {
    obj.max_model_len = info.contextLength;
    obj.meta = { n_ctx: info.contextLength };
  }

  return obj;
};

const getQueryFlag = (value: unknown): boolean => {
  if (typeof value === 'string') return value === 'true';
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0] === 'true';
  return false;
};

const getCallerUserId = (req: ExtendedRequest): string | null => {
  return req.keyData?.user_id ?? req.user?.id ?? null;
};

const assignPublicInstanceIds = (
  instances: FlexInstanceInfo[],
): Array<{ publicId: string; instance: FlexInstanceInfo }> => {
  const counts = new Map<string, number>();
  for (const inst of instances) {
    counts.set(inst.serverName, (counts.get(inst.serverName) ?? 0) + 1);
  }

  const seen = new Map<string, number>();
  return instances.map((instance) => {
    const total = counts.get(instance.serverName) ?? 1;
    const index = (seen.get(instance.serverName) ?? 0) + 1;
    seen.set(instance.serverName, index);
    const publicId = total > 1 ? `${instance.serverName}-${index}` : instance.serverName;
    return { publicId, instance };
  });
};

// Public consolidated gateway health endpoint (strips internal LAN URLs)
router.get('/health', (_req: ExtendedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const healthList = getServerHealth();
  const servers = healthList.map((s) => ({
    name: s.name,
    healthy: s.healthy && !s.offline,
    models: s.models.map((m) => ({
      name: m.name,
      healthy: m.healthy,
    })),
    last_checked: s.lastChecked,
  }));

  const status =
    servers.length === 0
      ? 'ok'
      : servers.every((s) => s.healthy)
        ? 'ok'
        : servers.some((s) => s.healthy)
          ? 'degraded'
          : 'unhealthy';

  res.json({ status, servers });
});

// Public consolidated model catalog across all configured servers
router.get('/models', (_req: ExtendedRequest, res: Response) => {
  const modelInfo = getModelInfo();
  const servers = getServers();

  const data: Record<string, unknown>[] = [];
  for (const server of servers) {
    for (const model of server.models) {
      const info = modelInfo[model.name];
      if (!info) continue;
      data.push(formatModelObject(model.name, info, server.name));
    }
  }

  res.json({ object: 'list', data });
});

// Optional-auth per-model telemetry: returns exact upstream FlexTelemetrySnapshot
// schema (with jobs[] sanitized for caller identity; anonymous callers see busy slots)
router.get(
  '/models/:modelId/telemetry',
  optionalApiKey,
  async (req: ExtendedRequest, res: Response) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const modelId = Array.isArray(req.params.modelId)
        ? req.params.modelId[0]
        : req.params.modelId;
      const live = getQueryFlag(req.query.live);
      const userId = getCallerUserId(req);

      if (getFlexInstances().length === 0) {
        await refreshFlexDiscovery(false);
      }

      const inst = findFlexInstanceForModel(modelId);
      if (!inst) {
        return res.status(404).json({
          error: 'Telemetry not available',
          message: `No flex telemetry instance backs model "${modelId}"`,
        });
      }

      const result = live
        ? await fetchLiveFlexTelemetry(inst.id, userId)
        : getLatestFlexTelemetry(inst.id, userId);

      if (!result?.snapshot) {
        return res.status(503).json({
          error: 'Telemetry unavailable',
          message: `No telemetry snapshot available yet for model "${modelId}"`,
        });
      }

      return res.json(result.snapshot);
    } catch (error) {
      console.error('Error fetching model telemetry:', error);
      return res.status(500).json({ error: 'Failed to fetch model telemetry' });
    }
  },
);

// Public single-model metadata lookup (also resolves model@lora_spec aliases)
router.get('/models/:modelId', (req: ExtendedRequest, res: Response) => {
  const modelId = Array.isArray(req.params.modelId)
    ? req.params.modelId[0]
    : req.params.modelId;
  const modelInfo = getModelInfo();
  const directInfo = modelInfo[modelId];

  if (directInfo) {
    return res.json(formatModelObject(modelId, directInfo, ''));
  }

  const parsed = parseVirtualModelAlias(modelId);
  if (parsed.isAlias && parsed.loraSpec && modelInfo[parsed.baseModel]) {
    const obj = formatModelObject(modelId, modelInfo[parsed.baseModel], '');
    obj.base_model = parsed.baseModel;
    obj.lora = parsed.loraSpec;
    return res.json(obj);
  }

  return res.status(404).json({
    error: 'Model not found',
    message: `Model "${modelId}" not found`,
  });
});

// Optional-auth consolidated multi-instance telemetry list
router.get('/telemetry', optionalApiKey, async (req: ExtendedRequest, res: Response) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const live = getQueryFlag(req.query.live);
    const userId = getCallerUserId(req);

    let instances = getFlexInstances();
    if (instances.length === 0) {
      const discovered = await refreshFlexDiscovery(false);
      instances = discovered.instances;
    }

    const withPublicIds = assignPublicInstanceIds(instances);
    const data = await Promise.all(
      withPublicIds.map(async ({ publicId, instance }) => {
        const latest = live
          ? await fetchLiveFlexTelemetry(instance.id, userId)
          : getLatestFlexTelemetry(instance.id, userId);

        return {
          id: publicId,
          server: instance.serverName,
          models: instance.models,
          online: latest?.instance.online ?? instance.online,
          last_seen: latest?.instance.lastSeen ?? instance.lastSeen,
          telemetry: latest?.snapshot ?? null,
        };
      }),
    );

    return res.json({ object: 'list', data });
  } catch (error) {
    console.error('Error fetching consolidated telemetry:', error);
    return res.status(500).json({ error: 'Failed to fetch telemetry' });
  }
});

// Authenticated ownership-checked job cancellation for API clients
const handleCancelJob = async (req: ExtendedRequest, res: Response) => {
  try {
    const userId = req.keyData?.user_id;
    if (!userId) {
      return res.status(403).json({
        error: 'Forbidden',
        message: 'API key is not associated with a user account',
      });
    }

    const rawParam = req.params.requestId;
    const requestId = Array.isArray(rawParam) ? rawParam[0] : rawParam;
    if (!requestId) {
      return res.status(400).json({ error: 'Missing requestId parameter' });
    }

    const result = await cancelFlexJobForUser({ userId, requestId });
    return res.status(result.status).json(result.data);
  } catch (error) {
    console.error('Error cancelling job via /v1:', error);
    return res.status(500).json({ error: 'Failed to cancel job' });
  }
};

router.post('/jobs/:requestId/cancel', validateApiKey, handleCancelJob);
router.delete('/jobs/:requestId', validateApiKey, handleCancelJob);

// Explicit inference allowlist proxy (requires valid API key)
const handleAllowedInferenceProxy = (
  req: ExtendedRequest,
  res: Response,
  next: NextFunction,
) => {
  const normalizedPath = req.path.replace(/\/+$/, '') || '/';
  if (req.method !== 'POST' || !ALLOWED_INFERENCE_POST_PATHS.has(normalizedPath)) {
    return next();
  }

  return validateApiKey(req, res, () => {
    const isImagePath = normalizedPath.startsWith('/images/');
    const isVideoPath = normalizedPath.startsWith('/videos/');
    const kind: RequestKind = isImagePath
      ? 'image'
      : isVideoPath
        ? 'video'
        : normalizedPath.startsWith('/chat/')
          ? 'chat'
          : 'other';

    let modelName = '';
    if (Buffer.isBuffer(req.body)) {
      const contentType = Array.isArray(req.headers['content-type'])
        ? req.headers['content-type'][0]
        : req.headers['content-type'];
      modelName = extractMultipartField(req.body, contentType, 'model') || '';
    } else if (req.body && typeof req.body === 'object' && typeof req.body.model === 'string') {
      modelName = req.body.model;
    }

    const resolvedRoute =
      !modelName && (isImagePath || isVideoPath)
        ? (() => {
            const mediaMatch = isVideoPath ? selectVideoModel() : selectImageModel();
            if (!mediaMatch) return null;
            return {
              match: mediaMatch,
              upstreamModel: mediaMatch.model.name,
              loggedModel: mediaMatch.model.name,
              loraSpec: null,
              upstreamBody: req.body,
              upstreamHeaders: req.headers,
            };
          })()
        : resolveVirtualModelRoute(modelName, req.body, req.headers, selectModel);

    if (!resolvedRoute) {
      return res.status(404).json({
        error: 'Model not found',
        message: `No server configured for model "${modelName}"`,
      });
    }

    const { match, loggedModel, loraSpec, upstreamBody, upstreamHeaders } =
      resolvedRoute;
    const keyData = req.keyData;
    const pathWithoutLeadingSlash = normalizedPath.substring(1);
    const fullUrl = `${match.model.url.replace(/\/+$/, '')}/${pathWithoutLeadingSlash}`;
    const gatewayRequestId = mintGatewayRequestId();

    if (process.env.SUPPRESS_CONSOLE !== 'true') {
      const loraTag = loraSpec ? ` [LORA:${loraSpec}]` : '';
      console.log(
        `[SERVER:${match.server.name}] [KEY:${req.apiKeyId}] [REQ:${gatewayRequestId}]${loraTag} ${req.method} ${fullUrl}`,
      );
    }

    proxyRequestToLlama(
      fullUrl,
      upstreamBody,
      req.apiKeyId,
      req.method,
      res,
      upstreamHeaders,
      loggedModel,
      {
        gatewayRequestId,
        kind,
        userId: keyData?.user_id ?? null,
        apiKeyName: keyData?.name ?? null,
        source: 'api',
        serverName: match.server.name,
      },
    );
  });
};

router.use(webResearchApiRouter);
router.use(handleAllowedInferenceProxy);

// Reject all other /v1/* paths (e.g. /v1/switch, /v1/cache/purge, unknown endpoints)
router.use((req: ExtendedRequest, res: Response) => {
  res.status(404).json({
    error: 'Endpoint not found',
    message: `Endpoint ${req.method} /v1${req.path} is not available`,
  });
});

export default router;
