import * as tlcModule from 'tiktok-live-connector';

const tlc = (tlcModule as any).default || tlcModule;
const TikTokLiveConnectionCtor =
  tlc.TikTokLiveConnection || tlc.WebcastPushConnection || null;
const SignConfig = tlc.SignConfig || null;
const WebcastEvent = tlc.WebcastEvent || {
  CHAT: 'chat',
  GIFT: 'gift',
  LIKE: 'like',
  ROOM_USER: 'roomUser',
  MEMBER: 'member',
};
const ControlEvent = tlc.ControlEvent || {
  CONNECTED: 'connected',
  DISCONNECTED: 'disconnected',
  STREAM_END: 'streamEnd',
  ERROR: 'error',
};

export interface TikTokLiveEventRecord {
  seq: number;
  type: 'chat' | 'gift' | 'like' | 'member';
  id: string;
  uniqueId: string;
  nickname: string;
  comment?: string;
  giftName?: string;
  giftId?: number;
  repeatCount?: number;
  diamondCount?: number;
  repeatEnd?: boolean;
  likeCount?: number;
  totalLikeCount?: number;
  timestamp: number;
}

export interface TikTokSessionStatus {
  sessionId: string;
  connected: boolean;
  reconnecting: boolean;
  connectionMode: 'direct' | 'relay' | 'test' | 'idle';
  username: string;
  roomId: string;
  viewerCount: number;
  error: string | null;
  notice: string | null;
  signConfigured: boolean;
  rateLimited: boolean;
  retryAfterSec: number;
  seq: number;
}

export type TikTokSubscriberPayload = {
  type: 'event' | 'status';
  status: TikTokSessionStatus;
  event?: TikTokLiveEventRecord;
};

type TikTokSubscriber = (payload: TikTokSubscriberPayload) => void;

interface ActiveSession {
  sessionId: string;
  connected: boolean;
  reconnecting: boolean;
  connectionMode: 'direct' | 'relay' | 'test' | 'idle';
  username: string;
  roomId: string;
  viewerCount: number;
  error: string | null;
  notice: string | null;
  rateLimited: boolean;
  retryAfterUntil: number;
  eventSeq: number;
  recentEvents: TikTokLiveEventRecord[];
  conn: any | null;
  testTimer: ReturnType<typeof setInterval> | null;
  lastPollAt: number;
  connectInFlight: boolean;
  lastConnectAttemptAt: number;
  subscribers: Set<TikTokSubscriber>;
}

const sessions = new Map<string, ActiveSession>();
const roomIdCache = new Map<string, { roomId: string; expiresAt: number }>();
const MAX_RECENT_EVENTS = 160;
const ROOM_ID_CACHE_TTL_MS = 10 * 60 * 1000;
const MIN_CONNECT_INTERVAL_MS = 3000;
const USERNAME_RE = /^[a-zA-Z0-9_.]{1,32}$/;
const NUMERIC_ROOM_RE = /^\d{10,24}$/;

// Shared cooldown across sessions when EulerStream's shared-IP free sign tier rate-limits us
let globalSignRateLimitUntil = 0;

const TEST_PERSONAS = [
  { uniqueId: 'wordmaster_uk', nickname: 'WordMaster UK' },
  { uniqueId: 'sarah_stacks', nickname: 'SarahStacks' },
  { uniqueId: 'leo_lightning', nickname: 'LeoLightning' },
  { uniqueId: 'pixel_queen', nickname: 'PixelQueen' },
  { uniqueId: 'jax_turbo', nickname: 'JaxTurbo' },
  { uniqueId: 'chloe_solves', nickname: 'ChloeSolves' },
  { uniqueId: 'nova_knight', nickname: 'NovaKnight' },
  { uniqueId: 'luna_wave', nickname: 'LunaWave' },
  { uniqueId: 'kai_drifts', nickname: 'KaiDrifts' },
  { uniqueId: 'milo_run', nickname: 'MiloRun' },
  { uniqueId: 'aria_sky', nickname: 'AriaSky' },
  { uniqueId: 'iris_gem', nickname: 'IrisGem' },
];

const TEST_MESSAGES = [
  'Hey everyone! Ready to race!',
  'A',
  'B',
  'C',
  'D',
  '!boost',
  '!shield',
  '!chaos',
  'Let’s go!! Drop my marble!',
  'Cheering for #1!',
  'Put me on the track!',
];

const TEST_GIFTS = [
  { giftName: 'Rose', giftId: 5655, diamondCount: 1 },
  { giftName: 'Ice Cream Cone', giftId: 5827, diamondCount: 1 },
  { giftName: 'Doughnut', giftId: 5879, diamondCount: 30 },
  { giftName: 'Crown', giftId: 6267, diamondCount: 199 },
  { giftName: 'Galaxy', giftId: 7934, diamondCount: 1000 },
];

export function sanitizeSessionId(raw: unknown): string {
  const clean = String(raw || 'default')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 64);
  return clean || 'default';
}

export function sanitizeCreatorHandle(raw: unknown): string {
  return String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/\s+/g, '')
    .slice(0, 32);
}

export function sanitizeNickname(raw: unknown, fallback = 'Viewer'): string {
  const cleaned = String(raw || '')
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 28);
  return cleaned || fallback;
}

export function extractNicknameAndUniqueId(raw: any): {
  uniqueId: string;
  nickname: string;
} {
  const inner = raw?.data && typeof raw.data === 'object' ? raw.data : null;
  const src = inner ? { ...raw, ...inner } : raw || {};
  const userObj =
    (src?.user && typeof src.user === 'object' ? src.user : null) ||
    (src?.userDetails && typeof src.userDetails === 'object' ? src.userDetails : null) ||
    (src?.author && typeof src.author === 'object' ? src.author : null) ||
    (src?.sender && typeof src.sender === 'object' ? src.sender : null) ||
    {};
  const userStr = typeof src?.user === 'string' ? src.user : '';

  const rawUnique = String(
    src?.uniqueId ||
      src?.displayId ||
      src?.username ||
      userObj?.displayId ||
      userObj?.uniqueId ||
      userObj?.username ||
      userStr ||
      src?.userId ||
      userObj?.id ||
      userObj?.userId ||
      '',
  )
    .trim()
    .replace(/^@+/, '')
    .slice(0, 36);

  const rawNick = String(
    userObj?.nickname ||
      userObj?.displayName ||
      userObj?.name ||
      src?.nickname ||
      src?.displayName ||
      rawUnique ||
      'Viewer',
  ).trim();

  const nickname = sanitizeNickname(rawNick.replace(/^@+/, ''), rawUnique || 'Viewer');
  const uniqueId = rawUnique || nickname.toLowerCase().replace(/[^a-z0-9_.-]/g, '_').slice(0, 32);
  return { uniqueId, nickname };
}

function resolveSignConfig() {
  const apiKey =
    (
      process.env.SIGN_API_KEY ||
      process.env.EULER_API_KEY ||
      process.env.EULERSTREAM_API_KEY ||
      process.env.TIKTOK_SIGN_API_KEY ||
      ''
    ).trim() || undefined;
  const signServerUrl = (
    process.env.SIGN_API_URL ||
    process.env.EULER_API_URL ||
    process.env.TIKTOK_SIGN_SERVER_URL ||
    SignConfig?.basePath ||
    'https://api.eulerstream.com'
  ).trim();

  if (SignConfig && apiKey && SignConfig.apiKey !== apiKey) {
    SignConfig.apiKey = apiKey;
    SignConfig.cachedInstance = undefined;
  }
  if (SignConfig && signServerUrl && SignConfig.basePath !== signServerUrl) {
    SignConfig.basePath = signServerUrl;
    SignConfig.cachedInstance = undefined;
  }

  const sessionId = (process.env.TIKTOK_SESSION_ID || '').trim();
  const ttTargetIdc = (process.env.TIKTOK_TT_TARGET_IDC || '').trim();

  return {
    apiKey,
    signServerUrl,
    signConfigured: Boolean(apiKey),
    sessionId,
    ttTargetIdc,
  };
}

function parseRetryAfterSeconds(err: any): number {
  const candidates = [
    err?.retryAfter,
    err?.response?.headers?.['retry-after'],
    err?.response?.headers?.['x-ratelimit-reset-after'],
    err?.headers?.['retry-after'],
  ];
  for (const val of candidates) {
    const num = Number(val);
    if (Number.isFinite(num) && num > 0) {
      return Math.min(300, Math.max(10, Math.ceil(num)));
    }
  }
  const resetAt = Number(err?.response?.headers?.['x-ratelimit-reset'] || err?.headers?.['x-ratelimit-reset']);
  if (Number.isFinite(resetAt) && resetAt > 1_000_000_000) {
    const delta = Math.ceil(resetAt - Date.now() / 1000);
    if (delta > 0) return Math.min(300, Math.max(10, delta));
  }
  return 60;
}

function classifyTikTokError(
  err: any,
  cleanCreator: string,
  signConfigured: boolean,
): { friendly: string; isRateLimit: boolean; retryAfterSec: number } {
  const actual = err?.exception || err?.error || err;
  const errName = String(actual?.name || err?.name || '');
  const rawMsg = String(actual?.message || err?.info || err?.message || actual || 'Unable to connect to TikTok LIVE.');
  const statusCode = Number(
    actual?.statusCode ||
      actual?.status ||
      actual?.response?.statusCode ||
      actual?.response?.status ||
      err?.statusCode ||
      err?.status ||
      0,
  );

  const isRateLimit =
    statusCode === 429 ||
    /RateLimit/i.test(errName) ||
    /rate.{0,24}(limit|exceeded)|too many requests|429|quota.{0,16}exceeded|sign.?server/i.test(rawMsg);

  if (isRateLimit) {
    const retryAfterSec = parseRetryAfterSeconds(err);
    const keyHint = signConfigured
      ? 'Your EulerStream SIGN_API_KEY hit its rate limit.'
      : 'TikTok’s shared EulerStream sign server hit its rate limit on this host IP.';
    return {
      isRateLimit: true,
      retryAfterSec,
      friendly: `${keyHint} Switch to Webhook Relay (zero rate limits) or Test Room, or add a free SIGN_API_KEY from eulerstream.com in Secrets.`,
    };
  }

  if (/offline|not currently live|LIVE has ended|UserOfflineError|room.?id.*not found/i.test(rawMsg) || /UserOfflineError/i.test(errName)) {
    return {
      isRateLimit: false,
      retryAfterSec: 0,
      friendly: `@${cleanCreator} does not appear to be LIVE right now. Start Webhook Relay or Test Room, or try again once live.`,
    };
  }

  return {
    isRateLimit: false,
    retryAfterSec: 0,
    friendly: rawMsg.slice(0, 220),
  };
}

function getOrCreateSession(rawSessionId: unknown): ActiveSession {
  const sessionId = sanitizeSessionId(rawSessionId);
  let sess = sessions.get(sessionId);
  if (!sess) {
    sess = {
      sessionId,
      connected: false,
      reconnecting: false,
      connectionMode: 'idle',
      username: '',
      roomId: '',
      viewerCount: 0,
      error: null,
      notice: null,
      rateLimited: false,
      retryAfterUntil: 0,
      eventSeq: 0,
      recentEvents: [],
      conn: null,
      testTimer: null,
      lastPollAt: Date.now(),
      connectInFlight: false,
      lastConnectAttemptAt: 0,
      subscribers: new Set(),
    };
    sessions.set(sessionId, sess);
  }
  sess.lastPollAt = Date.now();
  return sess;
}

function notifySubscribers(
  sess: ActiveSession,
  type: 'event' | 'status',
  event?: TikTokLiveEventRecord,
) {
  if (!sess.subscribers.size) return;
  const payload: TikTokSubscriberPayload = {
    type,
    status: buildStatus(sess),
    ...(event ? { event } : {}),
  };
  for (const fn of sess.subscribers) {
    try {
      fn(payload);
    } catch {
      // ignore subscriber write errors
    }
  }
}

export function subscribeTikTokSession(
  rawSessionId: unknown,
  listener: TikTokSubscriber,
): () => void {
  const sess = getOrCreateSession(rawSessionId);
  sess.subscribers.add(listener);
  return () => {
    sess.subscribers.delete(listener);
  };
}

function pushEvent(
  sess: ActiveSession,
  ev: Omit<TikTokLiveEventRecord, 'seq' | 'id' | 'timestamp'> & { id?: string; timestamp?: number },
): TikTokLiveEventRecord {
  sess.eventSeq += 1;
  const record: TikTokLiveEventRecord = {
    seq: sess.eventSeq,
    id: ev.id || `${ev.type}_${Date.now()}_${sess.eventSeq}`,
    timestamp: ev.timestamp || Date.now(),
    type: ev.type,
    uniqueId: ev.uniqueId,
    nickname: ev.nickname,
    comment: ev.comment,
    giftName: ev.giftName,
    giftId: ev.giftId,
    repeatCount: ev.repeatCount,
    diamondCount: ev.diamondCount,
    repeatEnd: ev.repeatEnd,
    likeCount: ev.likeCount,
    totalLikeCount: ev.totalLikeCount,
  };
  sess.recentEvents.push(record);
  if (sess.recentEvents.length > MAX_RECENT_EVENTS) {
    sess.recentEvents.splice(0, sess.recentEvents.length - MAX_RECENT_EVENTS);
  }
  notifySubscribers(sess, 'event', record);
  return record;
}

function cleanupSessionHandles(sess: ActiveSession) {
  if (sess.testTimer) {
    clearInterval(sess.testTimer);
    sess.testTimer = null;
  }
  if (sess.conn) {
    try {
      sess.conn.removeAllListeners?.();
      sess.conn.disconnect?.();
    } catch {
      // ignore disconnect errors
    }
    sess.conn = null;
  }
}

export function buildStatus(sess: ActiveSession): TikTokSessionStatus {
  const cfg = resolveSignConfig();
  const now = Date.now();
  const effectiveUntil = Math.max(sess.retryAfterUntil, globalSignRateLimitUntil);
  const retryAfterSec = effectiveUntil > now ? Math.ceil((effectiveUntil - now) / 1000) : 0;
  return {
    sessionId: sess.sessionId,
    connected: sess.connected,
    reconnecting: sess.reconnecting,
    connectionMode: sess.connectionMode,
    username: sess.username,
    roomId: sess.roomId,
    viewerCount: sess.viewerCount,
    error: sess.error,
    notice: sess.notice,
    signConfigured: cfg.signConfigured,
    rateLimited: sess.rateLimited || retryAfterSec > 0,
    retryAfterSec,
    seq: sess.eventSeq,
  };
}

export function getTikTokStatus(rawSessionId: unknown): TikTokSessionStatus {
  const sess = getOrCreateSession(rawSessionId);
  return buildStatus(sess);
}

export function getTikTokEventsSince(
  rawSessionId: unknown,
  sinceSeq: number,
): { status: TikTokSessionStatus; events: TikTokLiveEventRecord[] } {
  const sess = getOrCreateSession(rawSessionId);
  const safeSince = Number.isFinite(sinceSeq) && sinceSeq >= 0 ? sinceSeq : 0;
  const events = sess.recentEvents.filter((e) => e.seq > safeSince);
  return { status: buildStatus(sess), events };
}

export async function connectTikTokSession(params: {
  sessionId?: unknown;
  username?: unknown;
  isTestMode?: boolean;
  isRelayMode?: boolean;
  mode?: unknown;
}): Promise<{ ok: boolean; status: TikTokSessionStatus; error?: string; rateLimited?: boolean; retryAfterSec?: number }> {
  const sess = getOrCreateSession(params.sessionId);

  const requestedMode = String(params.mode || '').toLowerCase();
  const isTestMode = Boolean(params.isTestMode) || requestedMode === 'test';
  const isRelayMode = Boolean(params.isRelayMode) || requestedMode === 'relay';

  // Webhook Relay Mode (zero EulerStream sign requests — accepts TikFinity / EulerStream / local bridge webhooks)
  if (isRelayMode) {
    cleanupSessionHandles(sess);
    const labelHandle = sanitizeCreatorHandle(params.username) || 'relay_stream';
    sess.username = labelHandle;
    sess.connected = true;
    sess.reconnecting = false;
    sess.connectionMode = 'relay';
    sess.roomId = 'WEBHOOK_RELAY';
    sess.viewerCount = Math.max(0, sess.viewerCount);
    sess.error = null;
    sess.rateLimited = false;
    sess.retryAfterUntil = 0;
    sess.notice = 'Webhook Relay listening — zero sign-server rate limits.';
    notifySubscribers(sess, 'status');
    return { ok: true, status: buildStatus(sess) };
  }

  // Test Simulation Room (matching MP-WebApp's TEST_SIMULATION_ROOM)
  if (isTestMode) {
    cleanupSessionHandles(sess);
    sess.username = sanitizeCreatorHandle(params.username) || 'test_streamer';
    sess.connected = true;
    sess.reconnecting = false;
    sess.connectionMode = 'test';
    sess.roomId = 'TEST_SIMULATION_ROOM';
    sess.viewerCount = 48;
    sess.error = null;
    sess.rateLimited = false;
    sess.retryAfterUntil = 0;
    sess.notice = 'Connected to Test Room — simulated TikTok nicknames streaming live.';

    const starter = TEST_PERSONAS[Math.floor(Math.random() * TEST_PERSONAS.length)];
    pushEvent(sess, {
      type: 'chat',
      uniqueId: starter.uniqueId,
      nickname: starter.nickname,
      comment: 'Hey everyone! Ready to race!',
    });

    sess.testTimer = setInterval(() => {
      if (!sess.connected || sess.connectionMode !== 'test') return;
      if (sess.subscribers.size === 0 && Date.now() - sess.lastPollAt > 60_000) {
        cleanupSessionHandles(sess);
        sess.connected = false;
        sess.connectionMode = 'idle';
        notifySubscribers(sess, 'status');
        return;
      }
      sess.viewerCount = Math.max(24, sess.viewerCount + Math.floor(Math.random() * 5) - 2);
      const persona = TEST_PERSONAS[Math.floor(Math.random() * TEST_PERSONAS.length)];
      const roll = Math.random();
      if (roll < 0.65) {
        const comment = TEST_MESSAGES[Math.floor(Math.random() * TEST_MESSAGES.length)];
        pushEvent(sess, {
          type: 'chat',
          uniqueId: persona.uniqueId,
          nickname: persona.nickname,
          comment,
        });
      } else if (roll < 0.88) {
        const gift = TEST_GIFTS[Math.floor(Math.random() * TEST_GIFTS.length)];
        pushEvent(sess, {
          type: 'gift',
          uniqueId: persona.uniqueId,
          nickname: persona.nickname,
          giftName: gift.giftName,
          giftId: gift.giftId,
          repeatCount: 1,
          diamondCount: gift.diamondCount,
          repeatEnd: true,
        });
      } else {
        pushEvent(sess, {
          type: 'like',
          uniqueId: persona.uniqueId,
          nickname: persona.nickname,
          likeCount: 15,
          totalLikeCount: 150 + sess.eventSeq * 15,
        });
      }
    }, 3800);

    return { ok: true, status: buildStatus(sess) };
  }

  // Direct TikTok LIVE Connection via tiktok-live-connector
  const cleanCreator = sanitizeCreatorHandle(params.username);
  const isDirectRoomId = NUMERIC_ROOM_RE.test(cleanCreator);

  if (!cleanCreator || (!isDirectRoomId && !USERNAME_RE.test(cleanCreator))) {
    sess.connected = false;
    sess.connectionMode = 'idle';
    sess.error = 'Enter a valid TikTok creator handle (or numeric Room ID).';
    return { ok: false, status: buildStatus(sess), error: sess.error };
  }

  // Prevent overlapping connect calls or rapid spam retries that worsen rate limits
  const now = Date.now();
  if (sess.connectInFlight) {
    sess.error = 'Connection attempt already in progress. Please wait a moment.';
    return { ok: false, status: buildStatus(sess), error: sess.error };
  }

  const activeCooldownUntil = Math.max(sess.retryAfterUntil, globalSignRateLimitUntil);
  if (activeCooldownUntil > now) {
    const waitSec = Math.ceil((activeCooldownUntil - now) / 1000);
    const cfg = resolveSignConfig();
    sess.connected = false;
    sess.connectionMode = 'idle';
    sess.rateLimited = true;
    sess.error = cfg.signConfigured
      ? `EulerStream sign limit cooling down (${waitSec}s left). Use Webhook Relay or Test Room right now.`
      : `TikTok sign server cooling down (${waitSec}s left). Use Webhook Relay (no rate limit), Test Room, or add a free SIGN_API_KEY in Secrets.`;
    return { ok: false, status: buildStatus(sess), error: sess.error, rateLimited: true, retryAfterSec: waitSec };
  }

  if (now - sess.lastConnectAttemptAt < MIN_CONNECT_INTERVAL_MS) {
    const waitSec = Math.ceil((MIN_CONNECT_INTERVAL_MS - (now - sess.lastConnectAttemptAt)) / 1000);
    sess.error = `Please wait ${waitSec}s before reconnecting to avoid TikTok sign rate limits.`;
    return { ok: false, status: buildStatus(sess), error: sess.error };
  }

  if (!TikTokLiveConnectionCtor) {
    sess.connected = false;
    sess.connectionMode = 'idle';
    sess.error = 'TikTok Live connector library unavailable on server.';
    return { ok: false, status: buildStatus(sess), error: sess.error };
  }

  cleanupSessionHandles(sess);
  sess.connectInFlight = true;
  sess.lastConnectAttemptAt = now;
  sess.username = cleanCreator;
  sess.error = null;
  sess.notice = null;
  sess.rateLimited = false;

  const cfg = resolveSignConfig();
  const options: Record<string, unknown> = {
    processInitialData: false,
    enableExtendedGiftInfo: false,
    // Disabled to cut down sign/web API requests per connect and reduce rate-limit pressure
    fetchRoomInfoOnConnect: false,
  };
  if (cfg.apiKey) {
    options.apiKey = cfg.apiKey;
    options.signApiKey = cfg.apiKey;
  }
  if (cfg.sessionId && cfg.ttTargetIdc) {
    options.session = {
      cookie: { value: { sessionId: cfg.sessionId, ttTargetIdc: cfg.ttTargetIdc } },
    };
  }

  // Reuse cached roomId if valid (avoids extra roomId lookup request)
  let explicitRoomId: string | undefined;
  if (isDirectRoomId) {
    explicitRoomId = cleanCreator;
  } else {
    const cached = roomIdCache.get(cleanCreator.toLowerCase());
    if (cached && cached.expiresAt > now) {
      explicitRoomId = cached.roomId;
    }
  }

  const conn = new TikTokLiveConnectionCtor(cleanCreator, options);
  sess.conn = conn;
  sess.reconnecting = true;

  let lastViewerPushAt = 0;

  conn.on(WebcastEvent.CHAT || 'chat', (data: any) => {
    const { uniqueId, nickname } = extractNicknameAndUniqueId(data);
    // tiktok-live-connector v2.6.0 (proto v3) sends chat text on `data.content` (legacy used `data.comment`)
    const comment = String(data?.content || data?.comment || data?.text || data?.message || '')
      .trim()
      .slice(0, 240);
    if (!comment) return;
    const msgId = data?.common?.msgId || data?.event?.msgId || data?.msgId;
    pushEvent(sess, {
      type: 'chat',
      id: msgId ? String(msgId) : undefined,
      uniqueId,
      nickname,
      comment,
    });
  });

  conn.on(WebcastEvent.EMOTE || 'emote', (data: any) => {
    const { uniqueId, nickname } = extractNicknameAndUniqueId(data);
    const emoteLabel =
      (Array.isArray(data?.emoteList) && data.emoteList.length > 0) || data?.emote
        ? '[Emote]'
        : '';
    if (!emoteLabel) return;
    const msgId = data?.common?.msgId || data?.event?.msgId;
    pushEvent(sess, {
      type: 'chat',
      id: msgId ? String(msgId) : undefined,
      uniqueId,
      nickname,
      comment: emoteLabel,
    });
  });

  conn.on(WebcastEvent.GIFT || 'gift', (data: any) => {
    const { uniqueId, nickname } = extractNicknameAndUniqueId(data);
    const giftType = Number(data?.gift?.type ?? data?.giftType ?? data?.giftDetails?.giftType ?? 0);
    const isCombo = giftType === 1 || Boolean(data?.gift?.combo);
    const repeatEnd = Boolean(data?.repeatEnd);
    if (isCombo && !repeatEnd) return;
    const giftName = sanitizeNickname(
      data?.gift?.name || data?.giftName || data?.giftDetails?.giftName || data?.extendedGiftInfo?.name || 'Gift',
      'Gift',
    );
    const repeatCount = Math.max(1, Number(data?.repeatCount || data?.comboCount || 1));
    const diamondCount = Math.max(
      0,
      Number(
        data?.gift?.diamondCount ??
          data?.diamondCount ??
          data?.giftDetails?.diamondCount ??
          data?.extendedGiftInfo?.diamond_count ??
          1,
      ),
    );
    const msgId = data?.common?.msgId || data?.event?.msgId;
    pushEvent(sess, {
      type: 'gift',
      id: msgId ? String(msgId) : undefined,
      uniqueId,
      nickname,
      giftName,
      giftId: Number(data?.giftId ?? data?.gift?.id ?? 0),
      repeatCount,
      diamondCount: diamondCount * repeatCount,
      repeatEnd: true,
    });
  });

  conn.on(WebcastEvent.LIKE || 'like', (data: any) => {
    const { uniqueId, nickname } = extractNicknameAndUniqueId(data);
    pushEvent(sess, {
      type: 'like',
      uniqueId,
      nickname,
      likeCount: Math.max(1, Number(data?.count ?? data?.likeCount ?? 1)),
      totalLikeCount: Math.max(0, Number(data?.total ?? data?.totalLikeCount ?? 0)),
    });
  });

  conn.on(WebcastEvent.ROOM_USER || 'roomUser', (data: any) => {
    const count = Number(data?.total ?? data?.viewerCount ?? data?.viewer_count ?? 0);
    if (Number.isFinite(count) && count >= 0 && count !== sess.viewerCount) {
      sess.viewerCount = count;
      const nowMs = Date.now();
      if (nowMs - lastViewerPushAt > 2000) {
        lastViewerPushAt = nowMs;
        notifySubscribers(sess, 'status');
      }
    }
  });

  conn.on(ControlEvent.STREAM_END || 'streamEnd', () => {
    roomIdCache.delete(cleanCreator.toLowerCase());
    sess.connected = false;
    sess.reconnecting = false;
    sess.connectionMode = 'idle';
    sess.notice = 'TikTok LIVE stream ended.';
    cleanupSessionHandles(sess);
    notifySubscribers(sess, 'status');
  });

  conn.on(ControlEvent.DISCONNECTED || 'disconnected', () => {
    if (sess.conn === conn) {
      sess.connected = false;
      sess.reconnecting = false;
      sess.connectionMode = 'idle';
      notifySubscribers(sess, 'status');
    }
  });

  conn.on(ControlEvent.ERROR || 'error', (err: any) => {
    const info = classifyTikTokError(err, cleanCreator, cfg.signConfigured);
    sess.error = info.friendly;
    if (info.isRateLimit) {
      // Immediately halt connection so the SDK cannot spam reconnect/sign calls
      sess.rateLimited = true;
      const until = Date.now() + info.retryAfterSec * 1000;
      sess.retryAfterUntil = until;
      globalSignRateLimitUntil = Math.max(globalSignRateLimitUntil, until);
      sess.connected = false;
      sess.reconnecting = false;
      sess.connectionMode = 'idle';
      cleanupSessionHandles(sess);
    }
    notifySubscribers(sess, 'status');
  });

  try {
    const state = explicitRoomId ? await conn.connect(explicitRoomId) : await conn.connect();
    sess.connectInFlight = false;
    sess.connected = true;
    sess.reconnecting = false;
    sess.connectionMode = 'direct';
    sess.rateLimited = false;
    sess.retryAfterUntil = 0;
    const resolvedRoomId = String(state?.roomId || explicitRoomId || '');
    sess.roomId = resolvedRoomId;
    if (resolvedRoomId && !isDirectRoomId) {
      roomIdCache.set(cleanCreator.toLowerCase(), {
        roomId: resolvedRoomId,
        expiresAt: Date.now() + ROOM_ID_CACHE_TTL_MS,
      });
    }
    sess.viewerCount = Number(
      state?.roomInfo?.user_count ?? state?.roomInfo?.data?.user_count ?? state?.roomInfo?.viewerCount ?? 0,
    );
    sess.notice = `Connected live to @${cleanCreator}`;
    notifySubscribers(sess, 'status');
    return { ok: true, status: buildStatus(sess) };
  } catch (err: any) {
    sess.connectInFlight = false;
    // If a cached roomId went stale, clear it so the next attempt resolves fresh
    if (explicitRoomId && !isDirectRoomId) {
      roomIdCache.delete(cleanCreator.toLowerCase());
    }
    cleanupSessionHandles(sess);
    sess.connected = false;
    sess.reconnecting = false;
    sess.connectionMode = 'idle';
    const info = classifyTikTokError(err, cleanCreator, cfg.signConfigured);
    sess.error = info.friendly;
    if (info.isRateLimit) {
      sess.rateLimited = true;
      const until = Date.now() + info.retryAfterSec * 1000;
      sess.retryAfterUntil = until;
      globalSignRateLimitUntil = Math.max(globalSignRateLimitUntil, until);
    }
    return {
      ok: false,
      status: buildStatus(sess),
      error: sess.error,
      rateLimited: info.isRateLimit,
      retryAfterSec: info.retryAfterSec,
    };
  }
}

export function disconnectTikTokSession(rawSessionId: unknown): TikTokSessionStatus {
  const sess = getOrCreateSession(rawSessionId);
  cleanupSessionHandles(sess);
  sess.connectInFlight = false;
  sess.connected = false;
  sess.reconnecting = false;
  sess.connectionMode = 'idle';
  sess.roomId = '';
  sess.viewerCount = 0;
  sess.error = null;
  sess.rateLimited = false;
  sess.notice = 'Disconnected.';
  notifySubscribers(sess, 'status');
  return buildStatus(sess);
}

export function ingestTikTokExternalEvent(
  rawSessionId: unknown,
  payload: Record<string, unknown>,
): TikTokLiveEventRecord | null {
  const sess = getOrCreateSession(rawSessionId);
  if (sess.connectionMode === 'idle') {
    sess.connected = true;
    sess.connectionMode = 'relay';
    sess.roomId = 'WEBHOOK_RELAY';
    sess.error = null;
    sess.rateLimited = false;
    sess.notice = 'Receiving live events via Webhook Relay.';
  }
  const inner =
    payload.data && typeof payload.data === 'object'
      ? (payload.data as Record<string, unknown>)
      : null;
  const merged: Record<string, unknown> = inner ? { ...payload, ...inner } : payload;
  const { uniqueId, nickname } = extractNicknameAndUniqueId(merged);
  const rawType = String(merged.type || payload.type || payload.event || merged.event || '').toLowerCase();
  const giftObj = merged.gift && typeof merged.gift === 'object' ? (merged.gift as Record<string, unknown>) : null;

  if (rawType.includes('gift') || merged.giftName || giftObj?.name || merged.diamondCount || giftObj?.diamondCount) {
    const giftName = sanitizeNickname(
      giftObj?.name || merged.giftName || (typeof merged.gift === 'string' ? merged.gift : '') || 'Gift',
      'Gift',
    );
    return pushEvent(sess, {
      type: 'gift',
      uniqueId,
      nickname,
      giftName,
      giftId: Number(merged.giftId ?? giftObj?.id ?? 0),
      repeatCount: Math.max(1, Number(merged.repeatCount || merged.comboCount || 1)),
      diamondCount: Math.max(1, Number(giftObj?.diamondCount ?? merged.diamondCount ?? 1)),
      repeatEnd: true,
    });
  }

  if (rawType.includes('like') || merged.likeCount || (rawType.includes('like') && merged.count)) {
    return pushEvent(sess, {
      type: 'like',
      uniqueId,
      nickname,
      likeCount: Math.max(1, Number(merged.likeCount ?? merged.count ?? 1)),
      totalLikeCount: Math.max(0, Number(merged.totalLikeCount ?? merged.total ?? 0)),
    });
  }

  const comment = String(
    merged.content ||
      merged.comment ||
      merged.message ||
      merged.text ||
      payload.content ||
      payload.comment ||
      payload.message ||
      payload.text ||
      '',
  )
    .trim()
    .slice(0, 240);
  if (!comment) return null;
  return pushEvent(sess, {
    type: 'chat',
    uniqueId,
    nickname,
    comment,
  });
}

export function disconnectAllTikTokSessions() {
  for (const sess of sessions.values()) {
    cleanupSessionHandles(sess);
  }
  sessions.clear();
}
