import express, { Request, Response } from 'express';
import { selectModel, getServers, ServerConfig, ModelConfig } from '../config';
import { ExtendedRequest } from '../middleware/auth';
import { extractMultipartField, proxyRequestToLlama } from '../utils/proxy-util';
import { getModelInfo } from '../utils/serverHealth';
import { mintGatewayRequestId, RequestKind } from '../utils/requestRegistry';

const router = express.Router();

const rawBodyLimit = process.env.MAX_BODY_SIZE || '50mb';
router.use(
  '/images',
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

router.get('/models', (req: ExtendedRequest, res: Response) => {
  const modelInfo = getModelInfo();
  const servers = getServers();

  const data: any[] = [];
  for (const server of servers) {
    for (const model of server.models) {
      const info = modelInfo[model.name];
      if (!info) continue;

      const obj: any = {
        id: model.name,
        object: 'model',
        owned_by: info.ownedBy || server.name,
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

      data.push(obj);
    }
  }

  res.json({ object: 'list', data });
});

router.get('/models/:modelId', (req: ExtendedRequest, res: Response) => {
  const modelId = Array.isArray(req.params.modelId) ? req.params.modelId[0] : req.params.modelId;
  const modelInfo = getModelInfo();
  const info = modelInfo[modelId];

  if (!info) {
    return res.status(404).json({
      error: 'Model not found',
      message: `Model "${modelId}" not found`,
    });
  }

  const obj: any = {
    id: modelId,
    object: 'model',
    owned_by: info.ownedBy || '',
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

  res.json(obj);
});

router.all('/*', (req: ExtendedRequest, res: Response, next: (err?: any) => void) => {
  const isImagePath = req.path.startsWith('/images/');
  const kind: RequestKind = isImagePath
    ? 'image'
    : req.path.startsWith('/chat/')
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

  const match =
    !modelName && isImagePath ? selectImageModel() : selectModel(modelName);

  if (!match) {
    return res.status(404).json({
      error: 'Model not found',
      message: `No server configured for model "${modelName}"`,
    });
  }

  const pathWithoutLeadingSlash = req.path.substring(1);
  (req as ExtendedRequest & { proxyPath: string }).proxyPath = pathWithoutLeadingSlash;
  (req as ExtendedRequest & { proxyServer: any }).proxyServer = match.server;
  (req as ExtendedRequest & { proxyModelConfig: any }).proxyModelConfig = match.model;
  (req as ExtendedRequest & { proxyModel: string }).proxyModel = modelName || match.model.name;
  (req as ExtendedRequest & { proxyKind: RequestKind }).proxyKind = kind;

  next();
}, (req: ExtendedRequest, res: Response) => {
  const keyData = req.keyData;

  const server = (req as ExtendedRequest & { proxyServer: any }).proxyServer;
  const modelConfig = (req as ExtendedRequest & { proxyModelConfig: any }).proxyModelConfig;
  const modelName = (req as ExtendedRequest & { proxyModel: string }).proxyModel;
  const pathWithoutLeadingSlash = (req as ExtendedRequest & { proxyPath: string }).proxyPath;
  const kind = (req as ExtendedRequest & { proxyKind: RequestKind }).proxyKind;
  const fullUrl = `${modelConfig.url}/${pathWithoutLeadingSlash}`;
  const gatewayRequestId = mintGatewayRequestId();

  console.log(`[SERVER:${server.name}] [KEY:${req.apiKeyId}] [REQ:${gatewayRequestId}] ${req.method} ${fullUrl}`);

  proxyRequestToLlama(fullUrl, req.body, req.apiKeyId, req.method, res, req.headers, modelName, {
    gatewayRequestId,
    kind,
    userId: keyData?.user_id ?? null,
    apiKeyName: keyData?.name ?? null,
    source: 'api',
    serverName: server.name,
  });
});

export default router;