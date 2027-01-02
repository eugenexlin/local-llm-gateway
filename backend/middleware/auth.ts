import { Request, Response, NextFunction } from 'express';
import * as database from '../database';
import { extractKeyPrefix, hashKey } from '../utils/hash';

export interface ExtendedRequest extends Request {
  apiKeyId?: string;
  apiKeyHash?: string;
  keyData?: any;
  user?: any;
}

export interface SessionRequest extends Request {
  session: any;
  user?: any;
}

function tryAttachRawKey(req: ExtendedRequest, rawKey: string): boolean {
  const keyHash = hashKey(rawKey);
  const keyData = database.validateApiKey(keyHash);

  if (!keyData) {
    return false;
  }

  if (!keyData.key_prefix && typeof database.updateApiKeyPrefix === 'function') {
    const prefix = extractKeyPrefix(rawKey);
    database.updateApiKeyPrefix(keyData.id, prefix);
    keyData.key_prefix = prefix;
  }

  req.apiKeyId = keyData.id;
  req.apiKeyHash = keyHash;
  req.keyData = keyData;
  return true;
}

function attachApiKeyFromRequest(req: ExtendedRequest): boolean {
  // Check X-API-Key header first
  const xApiKey = req.headers['x-api-key'];
  if (xApiKey && typeof xApiKey === 'string' && tryAttachRawKey(req, xApiKey)) {
    return true;
  }

  // Check Authorization header with Bearer token
  const authHeader = req.headers.authorization;
  if (authHeader && typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const bearerKey = authHeader.substring(7);
    if (tryAttachRawKey(req, bearerKey)) {
      return true;
    }
  }

  return false;
}

function validateApiKey(req: ExtendedRequest, res: Response, next: NextFunction): void {
  if (!database.isReady()) {
    res.status(503).json({
      error: 'Service unavailable',
      message: 'Database not initialized'
    });
    return;
  }

  if (attachApiKeyFromRequest(req)) {
    return next();
  }

  res.status(401).json({
    error: 'API key required',
    message: 'Please provide an API key using either: Authorization: Bearer <key> or X-API-Key: <key>'
  });
}

// Web research uses the same API-key authentication but the contract's
// OpenAI-style error envelope for clients that inspect error.code.
function validateWebApiKey(req: ExtendedRequest, res: Response, next: NextFunction): void {
  if (!database.isReady()) {
    res.status(503).json({
      error: { code: 'service_unavailable', message: 'Database not initialized' }
    });
    return;
  }

  if (attachApiKeyFromRequest(req)) {
    return next();
  }

  res.status(401).json({
    error: {
      code: 'unauthorized',
      message: 'Invalid or missing gateway Bearer token.'
    }
  });
}

// Middleware that attaches API key info when a valid key is provided,
// but allows unauthenticated (or unrecognized-key) callers to proceed anonymously.
function optionalApiKey(req: ExtendedRequest, _res: Response, next: NextFunction): void {
  if (database.isReady()) {
    attachApiKeyFromRequest(req);
  }
  next();
}

// Middleware to ensure request is authenticated via session
function requireAuth(req: SessionRequest, res: Response, next: NextFunction): void {
  if (!req.user || !req.session) {
    res.status(401).json({
      error: 'Authentication required',
      message: 'Please log in to access this resource'
    });
    return;
  }
  next();
}

export { validateApiKey, validateWebApiKey, optionalApiKey, requireAuth };
