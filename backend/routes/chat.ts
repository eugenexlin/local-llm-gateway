import express, { Request, Response } from 'express';
import database from '../database';
import { selectModel } from '../config';
import { proxyRequestToLlama } from '../utils/proxy-util';
import { requireAuth, SessionRequest } from '../middleware/auth';
import { mintGatewayRequestId } from '../utils/requestRegistry';

const router = express.Router();

// Session-authenticated chat completions endpoint
// The API key ID is used purely for usage logging, not for authentication
router.post('/completions', requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const { key_id } = req.body as { key_id?: string };
    const userId = req.user?.id;

    if (!key_id) {
      return res.status(400).json({ error: 'key_id is required' });
    }

    // Validate the API key exists and belongs to the current user
    const keyData = database.getApiKeyById(key_id);
    if (!keyData) {
      return res.status(404).json({ error: 'API key not found' });
    }

    if (keyData.user_id !== userId) {
      return res.status(403).json({ error: 'API key does not belong to this user' });
    }

    if (keyData.is_active !== 1) {
      return res.status(400).json({ error: 'API key is not active' });
    }

    const modelName = (req.body as any).model || '';
    const match = selectModel(modelName);
    if (!match) {
      return res.status(404).json({
        error: 'Model not found',
        message: `No server configured for model "${modelName}"`,
      });
    }

    const fullUrl = `${match.model.url}/chat/completions`;
    const gatewayRequestId = mintGatewayRequestId();

    if (process.env.SUPPRESS_CONSOLE !== 'true') {
      console.log(`[SERVER:${match.server.name}] [KEY:${key_id}] [REQ:${gatewayRequestId}] ${req.method} ${fullUrl}`);
    }

    delete req.body.key_id
    proxyRequestToLlama(fullUrl, req.body, key_id, req.method, res, req.headers, modelName || match.model.name, {
      gatewayRequestId,
      kind: 'chat',
      userId: userId ?? null,
      apiKeyName: keyData.name ?? null,
      source: 'web',
      serverName: match.server.name,
    });
  } catch (error) {
    console.error('Chat completions error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

export default router;