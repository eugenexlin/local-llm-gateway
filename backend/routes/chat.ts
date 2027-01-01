import express, { Response } from 'express';
import database from '../database';
import { selectModel } from '../config';
import { proxyRequestToLlama } from '../utils/proxy-util';
import { resolveVirtualModelRoute } from '../utils/loraModelAlias';
import { requireAuth, SessionRequest } from '../middleware/auth';
import { mintGatewayRequestId } from '../utils/requestRegistry';
import { listHarnessProfiles } from '../utils/systemPrompts';
import { runChatTurn } from '../utils/chatTurnRunner';
import { checkSandboxHealth } from '../utils/sandboxClient';

const router = express.Router();

// Available server-managed harness profiles for Web Chat
router.get('/profiles', requireAuth, (_req: SessionRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.json({ profiles: listHarnessProfiles() });
});

// Live sandbox sidecar status for Settings UI
router.get('/sandbox-status', requireAuth, async (_req: SessionRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const status = await checkSandboxHealth();
  return res.json(status);
});

// Server-managed harness turn endpoint (typed SSE + append-only persistence)
router.post('/turns', requireAuth, async (req: SessionRequest, res: Response) => {
  try {
    const {
      key_id,
      conversationId,
      model,
      message,
      profileId,
      customInstructions,
      includeReasoningInContext,
      includeMemories,
      includeRecentMemory,
      attachments,
      documentIds,
      referencedConversationIds,
    } = req.body || {};
    const userId = req.user?.id;

    if (!key_id || typeof key_id !== 'string') {
      return res.status(400).json({ error: 'key_id is required' });
    }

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

    await runChatTurn({
      userId,
      keyId: key_id,
      apiKeyName: keyData.name ?? null,
      conversationId: typeof conversationId === 'string' ? conversationId : undefined,
      model: typeof model === 'string' ? model : '',
      message: typeof message === 'string' ? message : '',
      profileId: typeof profileId === 'string' ? profileId : undefined,
      customInstructions:
        typeof customInstructions === 'string' || customInstructions === null
          ? customInstructions
          : undefined,
      includeReasoningInContext: Boolean(includeReasoningInContext),
      includeMemories: includeMemories !== false,
      includeRecentMemory: Boolean(includeRecentMemory),
      attachments: Array.isArray(attachments) ? attachments : undefined,
      documentIds: Array.isArray(documentIds) ? documentIds : undefined,
      referencedConversationIds: Array.isArray(referencedConversationIds)
        ? referencedConversationIds
        : undefined,
      incomingHeaders: req.headers,
      res,
    });
  } catch (error) {
    console.error('Chat turn error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    } else if (!res.writableEnded && !res.destroyed) {
      res.write(
        `event: error\ndata: ${JSON.stringify({ message: 'Internal server error' })}\n\n`,
      );
      res.end();
    }
  }
});

// Session-authenticated chat completions endpoint (legacy deterministic passthrough)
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
    delete req.body.key_id;
    const resolvedRoute = resolveVirtualModelRoute(
      modelName,
      req.body,
      req.headers,
      selectModel,
    );
    if (!resolvedRoute) {
      return res.status(404).json({
        error: 'Model not found',
        message: `No server configured for model "${modelName}"`,
      });
    }

    const { match, loggedModel, loraSpec, upstreamBody, upstreamHeaders } =
      resolvedRoute;
    const fullUrl = `${match.model.url}/chat/completions`;
    const gatewayRequestId = mintGatewayRequestId();

    if (process.env.SUPPRESS_CONSOLE !== 'true') {
      const loraTag = loraSpec ? ` [LORA:${loraSpec}]` : '';
      console.log(`[SERVER:${match.server.name}] [KEY:${key_id}] [REQ:${gatewayRequestId}]${loraTag} ${req.method} ${fullUrl}`);
    }

    proxyRequestToLlama(fullUrl, upstreamBody, key_id, req.method, res, upstreamHeaders, loggedModel, {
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