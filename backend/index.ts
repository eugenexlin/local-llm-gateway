import express, { Application, NextFunction, Request, Response } from 'express';
import cors from 'cors';
import session from 'express-session';
import cookieParser from 'cookie-parser';
import passport from 'passport';
import * as crypto from 'crypto';
import 'dotenv/config';

import * as database from './database';
import apiKeys from './routes/apiKeys';
import metrics from './routes/metrics';
import proxy from './routes/proxy';
import serverStats from './routes/serverStats';
import flexTelemetry from './routes/flexTelemetry';
import flexAbliterate from './routes/flexAbliterate';
import abliterate from './routes/abliterate';
import conversations from './routes/conversations';
import media from './routes/media';
import documents from './routes/documents';
import memories from './routes/memories';
import { startStatsHistoryCollector, startRemoteStatsPolling } from './utils/systemMetrics';
import { startServerHealthChecks, getServerHealth } from './utils/serverHealth';
import { startFlexTelemetryPolling } from './utils/flexTelemetry';
import chat from './routes/chat';
import webResearch from './routes/web';
import images from './routes/images';
import videos from './routes/videos';
import config, { getBaseUrl, getFrontendUrl } from './config';
import './utils/passport';
import { purgeExpiredMediaAssets } from './utils/mediaStore';
import { purgeExpiredScratchWorkspaces } from './utils/scratchStore';
import { backfillMissingConversationFts } from './utils/conversationSearch';
import { ensureDefaultWorkspace } from './utils/abliterateDataset';

interface SessionRequest extends Request {
  session: any;
  user?: any;
}

const app: Application = express();
const PORT = process.env.PORT || 3000;

// Trust proxy
app.set('trust proxy', 1);

// Determine if secure cookies should be used
// Checks X-Forwarded-Proto header (set by nginx) or falls back to NODE_ENV
const shouldUseSecureCookies = (req: express.Request): boolean => {
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (forwardedProto) {
    return forwardedProto === 'https';
  }
  return process.env.NODE_ENV === 'production';
};

// Middleware
app.use(cors({
  origin: (origin: string | undefined, callback: (err: Error | null, origin?: boolean | string) => void) => {
    if (!origin) {
      callback(null, false);
      return;
    }
    
    if (config.allowedDomains.length > 0) {
      try {
        const url = new URL(origin);
        const host = url.host;
        const matches = config.allowedDomains.some(domain => {
          const domainHost = domain.includes(':') ? domain.split(':')[0] : domain;
          const domainPort = domain.includes(':') ? domain.split(':')[1] : '';
          return host === domainHost && (!domainPort || url.port === domainPort);
        });
        callback(null, matches ? origin : false);
        return;
      } catch {
        callback(null, false);
        return;
      }
    }
    
    callback(null, origin);
  },
  credentials: true
}));
const bodyLimit = process.env.MAX_BODY_SIZE || '100mb';
app.use(cookieParser());
app.use(express.json({ limit: bodyLimit }));
app.use(express.urlencoded({ limit: bodyLimit, extended: true }));

// Session middleware - secure flag is set dynamically per-request below
app.use(session({
  secret: config.secretKey,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: config.sessionExpiryHours * 60 * 60 * 1000,
  },
  proxy: true
}));

// Set secure cookie flag based on X-Forwarded-Proto before response is sent
app.use((req, res, next) => {
  if (req.session && req.session.cookie) {
    req.session.cookie.secure = shouldUseSecureCookies(req);
  }
  next();
});

app.use(passport.initialize());
app.use(passport.session());

// Routes
app.use('/api/api-keys', apiKeys);
app.use('/api/metrics', metrics);
app.use('/api/server-stats', serverStats);
app.use('/api/flex-telemetry', flexTelemetry);
app.use('/api/flex', flexAbliterate);
app.use('/api/abliterate', abliterate);
app.use('/api/conversations', conversations);
app.use('/api/media', media);
app.use('/api/documents', documents);
app.use('/api/memories', memories);
app.use('/api/chat', chat);
// Web research is deterministic gateway functionality and must be handled
// before the inference-only /v1 proxy allowlist.
app.use('/v1', webResearch);
app.use('/api/images', images);
app.use('/api/videos', videos);
app.use('/v1', (req, res, next) => {
  if (process.env.SUPPRESS_CONSOLE !== 'true') {
    console.log(`${req.method} ${req.path} | Query: ${JSON.stringify(req.query)}`);
  }
  next();
}, proxy);

// Session Auth Routes
app.get('/auth/session', (req: SessionRequest, res: Response) => {
  if (req.user) {
    res.json({ user: req.user });
  } else {
    res.json({ user: null });
  }
});

app.post('/auth/logout', (req: SessionRequest, res: Response) => {
  req.session.destroy((err: any) => {
    if (err) {
      console.error('Failed to destroy session:', err);
    }
    res.json({ success: true });
  });
});

app.post('/auth/test-login', (req: SessionRequest, res: Response) => {
  const { email, name } = req.body;
  
  if (!email) {
    return res.status(400).json({ error: 'Email is required' });
  }

  let user = database.findUserByEmail(email);
  
  if (!user) {
    user = database.createUser({
      id: `user-${crypto.randomUUID()}`,
      email: email.toLowerCase().trim(),
      name: name || email.split('@')[0],
      oauth_id: null,
      oauth_provider: 'test',
    });
  }

  const sessionUser = {
    id: user.id,
    email: user.email,
    name: user.name,
    oauthProvider: user.oauth_provider || 'test',
  };

  req.login(sessionUser, (err) => {
    if (err) {
      console.error('Login error:', err);
      return res.status(500).json({ error: 'Login failed' });
    }
    res.json({ user: sessionUser });
  });
});

// OAuth Routes
app.get('/auth/google', passport.authenticate('google', {
  scope: ['profile', 'email'],
  session: false
}));

app.get('/auth/google/callback', 
  (req: SessionRequest, res: Response, next: NextFunction) => {
    passport.authenticate('google', { session: false }, (err, user, info) => {
      if (err) {
        console.error('OAuth error:', err);
        return res.redirect(`${getFrontendUrl(req)}/login?error=session_error`);
      }
      if (!user) {
        return res.redirect(`${getFrontendUrl(req)}/login?error=authentication_failed`);
      }
      
      const sessionUser = {
        id: user.id,
        email: user.email,
        name: user.name,
        oauthProvider: user.oauth_provider || 'google',
      };

      req.login(sessionUser, (loginErr: any) => {
        if (loginErr) {
          console.error('OAuth login error:', loginErr);
          return res.redirect(`${getFrontendUrl(req)}/login?error=session_error`);
        }
        res.redirect(`${getFrontendUrl(req)}/?authenticated=true`);
      });
    })(req, res, next);
  }
);

// Health check
app.get('/health', (req: Request, res: Response) => {
  res.json({ status: 'ok' });
});

// Error handling
app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  if (req.path.startsWith('/v1/web/') || req.path === '/v1/status') {
    const status = typeof err?.status === 'number' && err.status >= 400 && err.status < 500
      ? err.status
      : 400;
    return res.status(status).json({
      error: { code: 'invalid_request', message: 'Malformed web research request.' },
    });
  }
  console.error(err.stack);
  res.status(500).json({ error: 'Internal server error' });
});

// Initialize database and start server
try {
  database.init();
  try { backfillMissingConversationFts(); } catch { /* non-fatal */ }
  startStatsHistoryCollector();
  startRemoteStatsPolling();

  // Purge expired media assets (7-day soft-delete cleanup) and expired scratch workspaces: once on boot, hourly thereafter
  const PURGE_INTERVAL_MS = 3_600_000; // 1 hour
  const PURGE_AGE_MS = 7 * 86_400_000; // 7 days
  try { purgeExpiredMediaAssets(PURGE_AGE_MS); } catch { /* non-fatal */ }
  try { purgeExpiredScratchWorkspaces(); } catch { /* non-fatal */ }
  setInterval(() => {
    try { purgeExpiredMediaAssets(PURGE_AGE_MS); } catch { /* non-fatal */ }
    try { purgeExpiredScratchWorkspaces(); } catch { /* non-fatal */ }
  }, PURGE_INTERVAL_MS);

  if (!config.agentMode) {
    try { ensureDefaultWorkspace(); } catch { /* non-fatal */ }
    startServerHealthChecks();
    startFlexTelemetryPolling();
  }

  const server = app.listen(PORT, () => {
    if (config.agentMode) {
      console.log(`Agent running on port ${PORT}`);
    } else {
      console.log(`LLM Gateway Proxy running on port ${PORT} | Servers: ${config.servers.map(s => s.name).join(', ')}`);
    }
  });
  // Disable Node's default 5-minute requestTimeout so long image/LLM jobs never get cut off mid-run
  server.requestTimeout = 0;
  server.setTimeout(0);
} catch (err) {
  console.error('Failed to initialize database:', err);
  process.exit(1);
}
