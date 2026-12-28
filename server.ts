import crypto from 'crypto';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  MARBLE_STORE_CATALOG,
  awardRaceResults,
  claimViewerLiveCoins,
  equipStoreItem,
  getHostingerDbStatus,
  getMainAppUrl,
  getMarbleLeaderboard,
  getPlayerProfileById,
  loginPlayerAccount,
  purchaseStoreItem,
  registerPlayerAccount,
  resolveLoadoutsByHandles,
  updatePlayerProfile,
} from './server/hostinger-db.ts';
import {
  connectTikTokSession,
  disconnectAllTikTokSessions,
  disconnectTikTokSession,
  getTikTokEventsSince,
  getTikTokStatus,
  ingestTikTokExternalEvent,
  subscribeTikTokSession,
} from './server/tiktok-live.ts';
import { NORMALIZED_QUIZ_BANK, generateQuizPack } from './server/quiz-bank.ts';
import {
  getThemeSyncSnapshot,
  runSiteThemeCheck,
  startDailyUkThemeSyncScheduler,
  stopDailyUkThemeSyncScheduler,
} from './server/site-theme-sync.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

// Ephemeral HMAC session signing key fallback when SESSION_SECRET isn't configured
const SESSION_SIGNING_KEY =
  (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim()) ||
  crypto.randomBytes(32).toString('hex');

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

function createSessionToken(userId: string): string {
  const payload = Buffer.from(
    JSON.stringify({ uid: userId, exp: Date.now() + SESSION_TTL_MS }),
    'utf8',
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SIGNING_KEY)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token: string): string | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto
    .createHmac('sha256', SESSION_SIGNING_KEY)
    .update(payload)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      uid?: string;
      exp?: number;
    };
    if (!parsed.uid || typeof parsed.uid !== 'string') return null;
    if (typeof parsed.exp !== 'number' || parsed.exp < Date.now()) return null;
    return parsed.uid;
  } catch {
    return null;
  }
}

function extractBearerUserId(req: Request): string | null {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return verifySessionToken(token);
}

function requireUserId(req: Request, res: Response): string | null {
  const uid = extractBearerUserId(req);
  if (!uid) {
    res.status(401).json({ ok: false, error: 'Sign in to access your profile and Avatar Store.' });
    return null;
  }
  return uid;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '256kb' }));

  // Prevent stale preview caching on HTML and API routes
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/') || req.path === '/' || req.path.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
    next();
  });

  // =========================================================================
  // HOSTINGER DB STATUS & CONFIG
  // =========================================================================
  app.get('/api/db/status', async (_req, res) => {
    const status = await getHostingerDbStatus();
    res.json({ ok: true, ...status });
  });

  app.get('/api/config', async (_req, res) => {
    const dbStatus = await getHostingerDbStatus();
    res.json({
      ok: true,
      brandName: 'The Missing Piece',
      mainAppUrl: getMainAppUrl(),
      storageMode: dbStatus.mode,
    });
  });

  // Combined initial bootstrap endpoint (replaces 4 separate startup calls with 1 HTTP request)
  app.get('/api/bootstrap', async (req, res) => {
    const dbStatus = await getHostingerDbStatus();
    const tiktok = getTikTokStatus(req.query.sessionId);
    const riddle = NORMALIZED_QUIZ_BANK.filter((q) => q.category === 'riddle').length;
    const cryptic = NORMALIZED_QUIZ_BANK.filter((q) => q.category === 'cryptic').length;
    const general = NORMALIZED_QUIZ_BANK.filter((q) => q.category === 'general').length;
    res.json({
      ok: true,
      config: {
        brandName: 'The Missing Piece',
        mainAppUrl: getMainAppUrl(),
        storageMode: dbStatus.mode,
      },
      tiktok,
      quizInfo: {
        totalBankSize: NORMALIZED_QUIZ_BANK.length,
        categoryCounts: { riddle, cryptic, general },
      },
      themeSync: getThemeSyncSnapshot(),
    });
  });

  // =========================================================================
  // PLAYER AUTHENTICATION (Bearer Session Token — Server-Hashed scrypt)
  // =========================================================================
  app.post('/api/auth/register', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await registerPlayerAccount({
      username: String(body.username || ''),
      password: String(body.password || ''),
      displayName: typeof body.displayName === 'string' ? body.displayName : undefined,
      linkedTikTokHandle: typeof body.linkedTikTokHandle === 'string' ? body.linkedTikTokHandle : undefined,
    });
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    const token = createSessionToken(result.profile.userId);
    res.status(201).json({ ok: true, token, profile: result.profile });
  });

  app.post('/api/auth/login', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await loginPlayerAccount({
      username: String(body.username || ''),
      password: String(body.password || ''),
    });
    if (!result.ok) {
      res.status(401).json(result);
      return;
    }
    const token = createSessionToken(result.profile.userId);
    res.json({ ok: true, token, profile: result.profile });
  });

  app.get('/api/auth/me', async (req, res) => {
    const uid = requireUserId(req, res);
    if (!uid) return;
    const profile = await getPlayerProfileById(uid);
    if (!profile) {
      res.status(404).json({ ok: false, error: 'Profile not found.' });
      return;
    }
    res.json({ ok: true, profile });
  });

  // =========================================================================
  // PLAYER PROFILE & LIVE FUSE COINS WALLET
  // =========================================================================
  app.get('/api/db/me/profile', async (req, res) => {
    const uid = requireUserId(req, res);
    if (!uid) return;
    const profile = await getPlayerProfileById(uid);
    if (!profile) {
      res.status(404).json({ ok: false, error: 'Profile not found.' });
      return;
    }
    res.json({ ok: true, profile });
  });

  app.put('/api/db/me/profile', async (req, res) => {
    const uid = requireUserId(req, res);
    if (!uid) return;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const profile = await updatePlayerProfile(uid, {
      displayName: typeof body.displayName === 'string' ? body.displayName : undefined,
      linkedTikTokHandle: typeof body.linkedTikTokHandle === 'string' ? body.linkedTikTokHandle : undefined,
      avatarUrl: typeof body.avatarUrl === 'string' ? body.avatarUrl : undefined,
      darkMode: typeof body.darkMode === 'boolean' ? body.darkMode : undefined,
    });
    if (!profile) {
      res.status(404).json({ ok: false, error: 'Profile not found.' });
      return;
    }
    res.json({ ok: true, profile });
  });

  app.post('/api/db/me/wallet/claim', async (req, res) => {
    const uid = requireUserId(req, res);
    if (!uid) return;
    const result = await claimViewerLiveCoins(uid);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  // =========================================================================
  // MARBLE AVATAR STORE (Catalog, Server-Verified Purchase & Equip)
  // =========================================================================
  app.get('/api/store/catalog', async (req, res) => {
    const uid = extractBearerUserId(req);
    const profile = uid ? await getPlayerProfileById(uid) : null;
    res.json({
      ok: true,
      catalog: MARBLE_STORE_CATALOG,
      profile,
    });
  });

  app.post('/api/store/purchase', async (req, res) => {
    const uid = requireUserId(req, res);
    if (!uid) return;
    const itemKey = req.body && typeof req.body.itemKey === 'string' ? req.body.itemKey.trim() : '';
    const result = await purchaseStoreItem(uid, itemKey);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  app.post('/api/store/equip', async (req, res) => {
    const uid = requireUserId(req, res);
    if (!uid) return;
    const itemKey = req.body && typeof req.body.itemKey === 'string' ? req.body.itemKey.trim() : '';
    const result = await equipStoreItem(uid, itemKey);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  // =========================================================================
  // LIVE RACER LOADOUT SYNC, RACE REWARDS & LEADERBOARD
  // =========================================================================
  app.post('/api/players/loadouts', async (req, res) => {
    const handles = Array.isArray(req.body?.handles)
      ? req.body.handles.filter((h: unknown): h is string => typeof h === 'string').slice(0, 100)
      : [];
    const loadouts = await resolveLoadoutsByHandles(handles);
    res.json({ ok: true, loadouts });
  });

  app.post('/api/race/award', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const raceNumber = Math.max(1, Math.min(100000, Math.floor(Number(body.raceNumber) || 1)));
    const podium = Array.isArray(body.podium)
      ? body.podium
          .slice(0, 10)
          .map((item: unknown) => {
            const rec = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
            return {
              name: String(rec.name || '').slice(0, 40),
              rank: Math.max(1, Math.min(100, Math.floor(Number(rec.rank) || 1))),
              finishTime: Math.max(0, Number(rec.finishTime) || 0),
            };
          })
          .filter((entry: { name: string }) => entry.name.length > 0)
      : [];
    const activeUserId = extractBearerUserId(req);
    const result = await awardRaceResults({ raceNumber, podium, activeUserId });
    res.json(result);
  });

  app.get('/api/db/leaderboard', async (req, res) => {
    const limit = Math.max(1, Math.min(50, Math.floor(Number(req.query.limit) || 20)));
    const rows = await getMarbleLeaderboard(limit);
    res.json({ ok: true, rows });
  });

  // =========================================================================
  // TIKTOK LIVE CONNECTION BRIDGE (MP-WebApp Compatible)
  // =========================================================================
  app.get('/api/tiktok/status', (req, res) => {
    const status = getTikTokStatus(req.query.sessionId);
    res.json({ ok: true, ...status });
  });

  app.get('/api/tiktok/events', (req, res) => {
    const since = Math.max(0, Math.floor(Number(req.query.since) || 0));
    const { status, events } = getTikTokEventsSince(req.query.sessionId, since);
    res.json({ ok: true, ...status, events });
  });

  // Single persistent SSE stream for TikTok LIVE / Relay / Test Room (replaces repetitive polling)
  app.get('/api/tiktok/stream', (req, res) => {
    const since = Math.max(0, Math.floor(Number(req.query.since) || 0));
    const sessionId = req.query.sessionId;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeFrame = (eventName: string, data: unknown) => {
      try {
        res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        // client disconnected
      }
    };

    const initial = getTikTokEventsSince(sessionId, since);
    writeFrame('status', initial.status);
    for (const ev of initial.events) {
      writeFrame('tiktok', { status: initial.status, event: ev });
    }

    const unsubscribe = subscribeTikTokSession(sessionId, (payload) => {
      if (payload.type === 'event' && payload.event) {
        writeFrame('tiktok', { status: payload.status, event: payload.event });
      } else {
        writeFrame('status', payload.status);
      }
    });

    const keepAlive = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        // ignore
      }
    }, 25_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
      try {
        res.end();
      } catch {
        // ignore
      }
    });
  });

  app.post('/api/tiktok/connect', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await connectTikTokSession({
      sessionId: body.sessionId || req.query.sessionId,
      username: body.username,
      isTestMode: Boolean(body.isTestMode),
      isRelayMode: Boolean(body.isRelayMode),
      mode: body.mode,
    });
    if (result.rateLimited && result.retryAfterSec) {
      res.setHeader('Retry-After', String(result.retryAfterSec));
    }
    const statusCode = result.ok ? 200 : result.rateLimited ? 429 : 400;
    res.status(statusCode).json({
      ok: result.ok,
      ...result.status,
      error: result.error || null,
    });
  });

  app.post('/api/tiktok/disconnect', (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const status = disconnectTikTokSession(body.sessionId || req.query.sessionId);
    res.json({ ok: true, ...status });
  });

  app.post('/api/tiktok/simulate', (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const payload = body.payload && typeof body.payload === 'object' ? body.payload : body;
    const ev = ingestTikTokExternalEvent(body.sessionId || req.query.sessionId, {
      ...payload,
      type: body.type || payload.type || 'chat',
    });
    res.json({ ok: Boolean(ev), event: ev });
  });

  const handleWebhook = (req: Request, res: Response) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const ev = ingestTikTokExternalEvent(body.sessionId || req.query.sessionId, {
      ...req.query,
      ...body,
    });
    res.json({ ok: true, received: Boolean(ev), event: ev });
  };
  app.post('/api/tiktok/webhook', handleWebhook);
  app.post('/api/tiktok/event', handleWebhook);
  app.post('/api/tikfinity/webhook', handleWebhook);
  app.post('/api/tikfinity/event', handleWebhook);

  // =========================================================================
  // PRE-RACE 10-QUESTION QUIZ DATABANK (Riddles, Cryptic, General Knowledge)
  // =========================================================================
  app.get('/api/quiz/info', (_req, res) => {
    const riddle = NORMALIZED_QUIZ_BANK.filter((q) => q.category === 'riddle').length;
    const cryptic = NORMALIZED_QUIZ_BANK.filter((q) => q.category === 'cryptic').length;
    const general = NORMALIZED_QUIZ_BANK.filter((q) => q.category === 'general').length;
    res.json({
      ok: true,
      totalBankSize: NORMALIZED_QUIZ_BANK.length,
      categoryCounts: { riddle, cryptic, general },
    });
  });

  app.get('/api/quiz/pack', (req, res) => {
    const count = Math.max(1, Math.min(20, Math.floor(Number(req.query.count) || 10)));
    const pack = generateQuizPack(count);
    res.json({ ok: true, ...pack });
  });

  // =========================================================================
  // DAILY 00:00 UK THEME SYNC (missingpiecepuzzles.com)
  // =========================================================================
  startDailyUkThemeSyncScheduler();

  app.get('/api/theme/sync', (_req, res) => {
    res.json({ ok: true, ...getThemeSyncSnapshot() });
  });

  app.post('/api/theme/sync/check', async (_req, res) => {
    const snapshot = await runSiteThemeCheck(true);
    res.json({ ok: true, ...snapshot });
  });

  process.on('SIGTERM', () => {
    disconnectAllTikTokSessions();
    stopDailyUkThemeSyncScheduler();
  });
  process.on('SIGINT', () => {
    disconnectAllTikTokSessions();
    stopDailyUkThemeSyncScheduler();
  });

  // =========================================================================
  // STATIC / VITE FRONTEND MOUNT
  // =========================================================================
  if (!IS_PROD) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: process.env.DISABLE_HMR === 'true' ? null : undefined,
      },
      appType: 'spa',
    });
    // Prevent Vite 8's /@vite/client from opening an unreachable HMR WebSocket
    // while preserving the module exports Vite's dev transforms import.
    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  }
  style.textContent = content;
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function injectQuery(url) { return url; }
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req, res) => {
      const idxPath = path.join(distDir, 'index.html');
      if (fs.existsSync(idxPath)) {
        res.sendFile(idxPath);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[The Missing Piece — Grand Cascade] listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
