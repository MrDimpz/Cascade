import crypto from 'crypto';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mysql, { type Pool, type PoolOptions, type RowDataPacket } from 'mysql2/promise';
import {
  DEFAULT_LOADOUT,
  MARBLE_STORE_CATALOG,
  STARTER_KEYS,
  STARTING_FUSE_COINS,
  STORE_ITEM_BY_KEY,
  sanitizeLoadout,
  type PlayerMarbleLoadout,
} from './catalog.ts';

// Load .env from workspace or parent directory on Hostinger deployments
try {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  for (const envPath of [
    path.resolve(process.cwd(), '.env'),
    path.resolve(currentDir, '.env'),
    path.resolve(currentDir, '..', '.env'),
  ]) {
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath, override: false });
    }
  }
} catch {
  // Ignore on restricted runtimes
}

export interface HostingerDbStatus {
  configured: boolean;
  connected: boolean;
  mode: 'mysql' | 'preview-memory';
  error: string | null;
  mainAppUrl: string;
  missingEnvVars: string[];
  tables: {
    users: number;
    user_progress: number;
    registered_users: number;
    interactive_viewer_credits: number;
    leaderboard: number;
  } | null;
}

export interface PlayerProfileDTO {
  userId: string;
  username: string;
  displayName: string;
  linkedTikTokHandle: string;
  avatarUrl: string;
  darkMode: boolean;
  coins: number;
  ownedKeys: string[];
  loadout: PlayerMarbleLoadout;
  wins: number;
  podiums: number;
  racesPlayed: number;
  unclaimedLiveCoins: number;
  updatedAt: number;
}

export interface LeaderboardEntryDTO {
  entryId: string;
  userId: string;
  displayName: string;
  linkedTikTokHandle: string;
  score: number;
  metricLabel: string;
  subMetricLabel: string;
  updatedAt: number;
}

export interface ResolvedRacerLoadout {
  handle: string;
  displayName: string;
  marble: string;
  trail: string;
  finish: string;
  wins: number;
}

interface StoredAccount {
  userId: string;
  username: string; // normalized lowercase login identifier (username or email)
  passwordHash: string;
  displayName: string;
  linkedTikTokHandle: string;
  avatarUrl: string;
  darkMode: boolean;
  coins: number;
  ownedKeys: string[];
  loadout: PlayerMarbleLoadout;
  wins: number;
  podiums: number;
  racesPlayed: number;
  createdAt: number;
  updatedAt: number;
}

interface ViewerCreditRecord {
  tiktokHandle: string;
  totalPoints: number;
  earnedFuseCoins: number;
  claimedFuseCoins: number;
  claimedByUid: string | null;
  recentEvents: Array<{ type: string; coins: number; points: number; at: number }>;
  updatedAt: number;
}

const TIKTOK_HANDLE_REGEX = /^@[a-z0-9_.-]{1,39}$/i;

export function normalizeTikTokHandle(raw: unknown): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase();
  if (!cleaned) return '';
  const formatted = `@${cleaned}`;
  if (formatted.length > 40 || !TIKTOK_HANDLE_REGEX.test(formatted)) return '';
  return formatted;
}

export function sanitizeDisplayName(raw: unknown): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return 'Player';
  const clean = trimmed.includes('@') ? trimmed.split('@')[0] || 'Player' : trimmed;
  return clean.replace(/[<>]/g, '').slice(0, 48) || 'Player';
}

export function sanitizeLoginId(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.@-]/g, '')
    .slice(0, 80);
}

export function sanitizeAvatarUrl(raw: unknown): string {
  const val = String(raw || '').trim();
  if (!val) return '';
  try {
    const parsed = new URL(val);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().slice(0, 512);
    }
  } catch {
    // Allow relative safe paths only
    if (val.startsWith('/') && !val.startsWith('//') && !val.includes('..')) {
      return val.slice(0, 256);
    }
  }
  return '';
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function readFirstEnv(keys: string[]): string {
  for (const k of keys) {
    const v = process.env[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function readFirstRawEnv(keys: string[]): string {
  for (const k of keys) {
    const v = process.env[k];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return '';
}

export function getMainAppUrl(): string {
  const configured = readFirstEnv(['MP_MAIN_APP_URL']);
  if (configured) {
    try {
      const u = new URL(configured);
      if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString().replace(/\/$/, '');
    } catch {
      // Fallback
    }
  }
  return 'https://missingpiecepuzzles.fun';
}

function getMysqlConfig(): { options: PoolOptions; missingEnvVars: string[] } | null {
  const mysqlUrl = readFirstEnv(['MYSQL_URL', 'DATABASE_URL']);
  const useSsl = readFirstEnv(['MYSQL_SSL', 'DB_SSL']).toLowerCase() === 'true';

  if (mysqlUrl && /^mysql2?:\/\//i.test(mysqlUrl)) {
    return {
      missingEnvVars: [],
      options: {
        uri: mysqlUrl,
        waitForConnections: true,
        connectionLimit: 10,
        queueLimit: 0,
        connectTimeout: 8000,
        enableKeepAlive: true,
        keepAliveInitialDelay: 10000,
        ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
      },
    };
  }

  let host = readFirstEnv(['MYSQL_HOST', 'DB_HOST', 'HOSTINGER_MYSQL_HOST']);
  const user = readFirstEnv(['MYSQL_USER', 'MYSQL_USERNAME', 'DB_USER', 'DB_USERNAME']);
  const database = readFirstEnv(['MYSQL_DATABASE', 'MYSQL_DB', 'MYSQL_NAME', 'DB_DATABASE', 'DB_NAME']);
  const password = readFirstRawEnv(['MYSQL_PASSWORD', 'MYSQL_PASS', 'DB_PASSWORD', 'DB_PASS']);
  const portEnv = readFirstEnv(['MYSQL_PORT', 'DB_PORT']);
  let port = Number(portEnv || 3306);

  if (!host && user && database) host = 'localhost';
  if (host && host.includes(':') && !host.startsWith('[')) {
    const idx = host.lastIndexOf(':');
    const maybePort = Number(host.slice(idx + 1));
    if (Number.isFinite(maybePort) && maybePort > 0 && maybePort <= 65535) {
      host = host.slice(0, idx).trim();
      if (!portEnv) port = maybePort;
    }
  }

  const missing: string[] = [];
  if (!host) missing.push('MYSQL_HOST');
  if (!user) missing.push('MYSQL_USER');
  if (!database) missing.push('MYSQL_DATABASE');
  if (missing.length > 0) return null;

  return {
    missingEnvVars: [],
    options: {
      host,
      port: Number.isFinite(port) && port > 0 ? port : 3306,
      user,
      password,
      database,
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
      connectTimeout: 8000,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10000,
      ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    },
  };
}

// Compatible with MP-WebApp's existing Hostinger schema — non-destructive CREATE TABLE IF NOT EXISTS
const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    user_id VARCHAR(128) NOT NULL,
    display_name VARCHAR(60) NOT NULL DEFAULT 'Player',
    linked_tiktok_handle VARCHAR(40) NOT NULL DEFAULT '',
    avatar_url VARCHAR(512) NOT NULL DEFAULT '',
    preferred_language VARCHAR(8) NOT NULL DEFAULT 'en',
    dark_mode TINYINT(1) NOT NULL DEFAULT 1,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (user_id),
    KEY idx_users_updated_at (updated_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS registered_users (
    user_id VARCHAR(128) NOT NULL,
    display_name VARCHAR(60) NOT NULL DEFAULT 'Player',
    tiktok_connected TINYINT(1) NOT NULL DEFAULT 0,
    linked_tiktok_handle VARCHAR(40) NOT NULL DEFAULT '',
    avatar_url VARCHAR(512) NOT NULL DEFAULT '',
    auth_provider VARCHAR(16) NOT NULL DEFAULT 'email',
    short_fuse_loadout_json TEXT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (user_id),
    KEY idx_registered_users_updated_at (updated_at),
    KEY idx_registered_users_tiktok (linked_tiktok_handle)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS user_progress (
    user_id VARCHAR(128) NOT NULL,
    bucket_id VARCHAR(40) NOT NULL,
    payload_json LONGTEXT NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (user_id, bucket_id),
    KEY idx_user_progress_updated_at (updated_at),
    CONSTRAINT fk_user_progress_user
      FOREIGN KEY (user_id) REFERENCES users (user_id)
      ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS interactive_viewer_credits (
    tiktok_handle VARCHAR(40) NOT NULL,
    total_points INT NOT NULL DEFAULT 0,
    games_json LONGTEXT NOT NULL,
    earned_fuse_coins INT NOT NULL DEFAULT 0,
    claimed_fuse_coins INT NOT NULL DEFAULT 0,
    claimed_by_uid VARCHAR(128) NULL,
    recent_events_json LONGTEXT NOT NULL,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (tiktok_handle),
    KEY idx_viewer_credits_updated (updated_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS leaderboard (
    entry_id VARCHAR(128) NOT NULL,
    user_id VARCHAR(128) NOT NULL,
    display_name VARCHAR(60) NOT NULL DEFAULT 'Player',
    game_id VARCHAR(32) NOT NULL,
    puzzle_id VARCHAR(64) NOT NULL,
    puzzle_title VARCHAR(100) NOT NULL,
    score INT NOT NULL DEFAULT 0,
    metric_label VARCHAR(60) NOT NULL,
    sub_metric_label VARCHAR(80) NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (entry_id),
    KEY idx_leaderboard_game_score (game_id, score DESC),
    KEY idx_leaderboard_score (score DESC),
    KEY idx_leaderboard_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS marble_auth_accounts (
    user_id VARCHAR(128) NOT NULL,
    username VARCHAR(80) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (user_id),
    UNIQUE KEY uq_marble_auth_username (username)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

let pool: Pool | null = null;
let schemaInitialized = false;
let lastConnectionError: string | null = null;

async function getMysqlPool(): Promise<Pool | null> {
  const cfg = getMysqlConfig();
  if (!cfg) {
    lastConnectionError = null;
    return null;
  }
  if (!pool) {
    try {
      pool = mysql.createPool(cfg.options);
      await pool.query('SELECT 1');
      if (!schemaInitialized) {
        for (const stmt of SCHEMA_STATEMENTS) {
          await pool.query(stmt);
        }
        schemaInitialized = true;
      }
      lastConnectionError = null;
    } catch (err) {
      lastConnectionError = err instanceof Error ? err.message : 'Hostinger MySQL connection failed';
      try {
        await pool?.end();
      } catch {
        // Ignore
      }
      pool = null;
      return null;
    }
  }
  return pool;
}

// =========================================================================
// PREVIEW IN-MEMORY FALLBACK STORE (Active only when Hostinger MYSQL_* unset)
// =========================================================================
const memAccountsById = new Map<string, StoredAccount>();
const memAccountsByUsername = new Map<string, string>();
const memCreditsByHandle = new Map<string, ViewerCreditRecord>();
const memLeaderboard = new Map<string, LeaderboardEntryDTO>();

function seedPreviewStore() {
  if (memAccountsById.size > 0) return;
  const now = Date.now();
  const seeds: Array<{
    userId: string;
    username: string;
    displayName: string;
    handle: string;
    coins: number;
    owned: string[];
    loadout: PlayerMarbleLoadout;
    wins: number;
    podiums: number;
    races: number;
  }> = [
    {
      userId: 'mp_seed_nova',
      username: 'nova_99',
      displayName: 'Nova',
      handle: '@nova_99',
      coins: 1450,
      owned: [...STARTER_KEYS, 'marble:galaxy', 'trail:cosmic_stardust', 'finish:supernova'],
      loadout: { marble: 'galaxy', trail: 'cosmic_stardust', finish: 'supernova' },
      wins: 9,
      podiums: 19,
      races: 34,
    },
    {
      userId: 'mp_seed_kai',
      username: 'kai_drifts',
      displayName: 'Kai Drifts',
      handle: '@kai_drifts',
      coins: 920,
      owned: [...STARTER_KEYS, 'marble:gold', 'trail:gold_dust', 'finish:gold_fountain'],
      loadout: { marble: 'gold', trail: 'gold_dust', finish: 'gold_fountain' },
      wins: 7,
      podiums: 15,
      races: 28,
    },
    {
      userId: 'mp_seed_luna',
      username: 'luna_wave',
      displayName: 'Luna Wave',
      handle: '@luna_wave',
      coins: 780,
      owned: [...STARTER_KEYS, 'marble:mp_emerald', 'trail:emerald_sparks', 'finish:emerald_burst'],
      loadout: { marble: 'mp_emerald', trail: 'emerald_sparks', finish: 'emerald_burst' },
      wins: 6,
      podiums: 14,
      races: 25,
    },
    {
      userId: 'mp_seed_zara',
      username: 'zara_k',
      displayName: 'Zara',
      handle: '@zara_k',
      coins: 640,
      owned: [...STARTER_KEYS, 'marble:lava', 'trail:magma_embers', 'finish:magma_eruption'],
      loadout: { marble: 'lava', trail: 'magma_embers', finish: 'magma_eruption' },
      wins: 4,
      podiums: 11,
      races: 21,
    },
    {
      userId: 'mp_seed_milo',
      username: 'milo_run',
      displayName: 'Milo',
      handle: '@milo_run',
      coins: 510,
      owned: [...STARTER_KEYS, 'marble:frost', 'trail:frost_shards'],
      loadout: { marble: 'frost', trail: 'frost_shards', finish: 'classic' },
      wins: 3,
      podiums: 8,
      races: 18,
    },
  ];

  for (const s of seeds) {
    memAccountsById.set(s.userId, {
      userId: s.userId,
      username: s.username,
      passwordHash: '', // Seed profiles can only be viewed via leaderboard/loadout, not logged in without password
      displayName: s.displayName,
      linkedTikTokHandle: s.handle,
      avatarUrl: '',
      darkMode: true,
      coins: s.coins,
      ownedKeys: s.owned,
      loadout: s.loadout,
      wins: s.wins,
      podiums: s.podiums,
      racesPlayed: s.races,
      createdAt: now - 86400000 * 7,
      updatedAt: now - 3600000,
    });
    memAccountsByUsername.set(s.username, s.userId);
    memLeaderboard.set(`marble_${s.userId}`, {
      entryId: `marble_${s.userId}`,
      userId: s.userId,
      displayName: s.displayName,
      linkedTikTokHandle: s.handle,
      score: s.wins * 150 + s.podiums * 45,
      metricLabel: `${s.wins} Wins`,
      subMetricLabel: `${s.podiums} Podiums · ${s.races} Races`,
      updatedAt: now - 3600000,
    });
  }
}

seedPreviewStore();

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (!raw) return fallback;
  if (typeof raw === 'object') return raw as T;
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    return fallback;
  }
}

function mergeOwnedKeys(raw: unknown): string[] {
  const arr = Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string' && STORE_ITEM_BY_KEY.has(k)) : [];
  return Array.from(new Set([...STARTER_KEYS, ...arr]));
}

// =========================================================================
// PUBLIC DATABASE OPERATIONS (Hostinger MySQL + Seamless Preview Fallback)
// =========================================================================

export async function getHostingerDbStatus(): Promise<HostingerDbStatus> {
  const cfg = getMysqlConfig();
  const mainAppUrl = getMainAppUrl();
  if (!cfg) {
    return {
      configured: false,
      connected: false,
      mode: 'preview-memory',
      error: null,
      mainAppUrl,
      missingEnvVars: ['MYSQL_HOST', 'MYSQL_USER', 'MYSQL_PASSWORD', 'MYSQL_DATABASE'],
      tables: {
        users: memAccountsById.size,
        user_progress: memAccountsById.size,
        registered_users: memAccountsById.size,
        interactive_viewer_credits: memCreditsByHandle.size,
        leaderboard: memLeaderboard.size,
      },
    };
  }

  const db = await getMysqlPool();
  if (!db) {
    return {
      configured: true,
      connected: false,
      mode: 'preview-memory',
      error: lastConnectionError || 'Unable to reach Hostinger MySQL server',
      mainAppUrl,
      missingEnvVars: [],
      tables: null,
    };
  }

  try {
    const countTable = async (tableName: string): Promise<number> => {
      const [rows] = await db.query<RowDataPacket[]>(`SELECT COUNT(*) AS cnt FROM ${tableName}`);
      return Number(rows[0]?.cnt) || 0;
    };
    const [users, user_progress, registered_users, interactive_viewer_credits, leaderboard] = await Promise.all([
      countTable('users'),
      countTable('user_progress'),
      countTable('registered_users'),
      countTable('interactive_viewer_credits'),
      countTable('leaderboard'),
    ]);
    return {
      configured: true,
      connected: true,
      mode: 'mysql',
      error: null,
      mainAppUrl,
      missingEnvVars: [],
      tables: { users, user_progress, registered_users, interactive_viewer_credits, leaderboard },
    };
  } catch (err) {
    return {
      configured: true,
      connected: false,
      mode: 'preview-memory',
      error: err instanceof Error ? err.message : 'Query failed',
      mainAppUrl,
      missingEnvVars: [],
      tables: null,
    };
  }
}

async function readMysqlProfile(db: Pool, userId: string): Promise<PlayerProfileDTO | null> {
  const [uRows] = await db.query<RowDataPacket[]>(
    `SELECT u.user_id, u.display_name, u.linked_tiktok_handle, u.avatar_url, u.dark_mode, u.updated_at,
            a.username
       FROM users u
       LEFT JOIN marble_auth_accounts a ON a.user_id = u.user_id
      WHERE u.user_id = ?
      LIMIT 1`,
    [userId],
  );
  if (uRows.length === 0) return null;
  const u = uRows[0];

  // Read shared Fuse Coins wallet from `wbr_cosmetics` (MP-WebApp shared bucket) + marble gear from `marble_cosmetics`
  const [pRows] = await db.query<RowDataPacket[]>(
    `SELECT bucket_id, payload_json
       FROM user_progress
      WHERE user_id = ? AND bucket_id IN ('wbr_cosmetics', 'marble_cosmetics')`,
    [userId],
  );

  let wbrPayload: Record<string, unknown> = {};
  let marblePayload: Record<string, unknown> = {};
  for (const r of pRows) {
    if (r.bucket_id === 'wbr_cosmetics') wbrPayload = safeJsonParse(r.payload_json, {});
    if (r.bucket_id === 'marble_cosmetics') marblePayload = safeJsonParse(r.payload_json, {});
  }

  const coinsRaw = typeof wbrPayload.coins === 'number'
    ? wbrPayload.coins
    : typeof marblePayload.coins === 'number'
      ? marblePayload.coins
      : STARTING_FUSE_COINS;

  const ownedKeys = mergeOwnedKeys(marblePayload.ownedKeys);
  const loadout = sanitizeLoadout(marblePayload.loadout);
  const handle = normalizeTikTokHandle(u.linked_tiktok_handle);

  let unclaimedLiveCoins = 0;
  if (handle) {
    const [cRows] = await db.query<RowDataPacket[]>(
      `SELECT earned_fuse_coins, claimed_fuse_coins FROM interactive_viewer_credits WHERE tiktok_handle = ? LIMIT 1`,
      [handle],
    );
    if (cRows.length > 0) {
      unclaimedLiveCoins = Math.max(
        0,
        (Number(cRows[0].earned_fuse_coins) || 0) - (Number(cRows[0].claimed_fuse_coins) || 0),
      );
    }
  }

  return {
    userId: String(u.user_id),
    username: String(u.username || u.display_name || 'player'),
    displayName: sanitizeDisplayName(u.display_name),
    linkedTikTokHandle: handle,
    avatarUrl: sanitizeAvatarUrl(u.avatar_url),
    darkMode: Number(u.dark_mode) !== 0,
    coins: Math.max(0, Math.floor(coinsRaw)),
    ownedKeys,
    loadout,
    wins: Math.max(0, Number(marblePayload.wins) || 0),
    podiums: Math.max(0, Number(marblePayload.podiums) || 0),
    racesPlayed: Math.max(0, Number(marblePayload.racesPlayed) || 0),
    unclaimedLiveCoins,
    updatedAt: Number(u.updated_at) || Date.now(),
  };
}

function toMemoryProfileDTO(acc: StoredAccount): PlayerProfileDTO {
  const cred = acc.linkedTikTokHandle ? memCreditsByHandle.get(acc.linkedTikTokHandle) : undefined;
  const unclaimed = cred ? Math.max(0, cred.earnedFuseCoins - cred.claimedFuseCoins) : 0;
  return {
    userId: acc.userId,
    username: acc.username,
    displayName: acc.displayName,
    linkedTikTokHandle: acc.linkedTikTokHandle,
    avatarUrl: acc.avatarUrl,
    darkMode: acc.darkMode,
    coins: acc.coins,
    ownedKeys: mergeOwnedKeys(acc.ownedKeys),
    loadout: sanitizeLoadout(acc.loadout),
    wins: acc.wins,
    podiums: acc.podiums,
    racesPlayed: acc.racesPlayed,
    unclaimedLiveCoins: unclaimed,
    updatedAt: acc.updatedAt,
  };
}

export async function registerPlayerAccount(params: {
  username: string;
  password: string;
  displayName?: string;
  linkedTikTokHandle?: string;
}): Promise<{ ok: true; profile: PlayerProfileDTO } | { ok: false; error: string }> {
  const username = sanitizeLoginId(params.username);
  if (username.length < 3) {
    return { ok: false, error: 'Username must be at least 3 characters (letters, numbers, _ . -).' };
  }
  if (typeof params.password !== 'string' || params.password.length < 6 || params.password.length > 128) {
    return { ok: false, error: 'Password must be between 6 and 128 characters.' };
  }
  const displayName = sanitizeDisplayName(params.displayName || username);
  const handle = normalizeTikTokHandle(params.linkedTikTokHandle || '');
  const now = Date.now();
  const passwordHash = hashPassword(params.password);
  const db = await getMysqlPool();

  if (db) {
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const [existing] = await conn.query<RowDataPacket[]>(
        `SELECT user_id FROM marble_auth_accounts WHERE username = ? LIMIT 1`,
        [username],
      );
      if (existing.length > 0) {
        await conn.rollback();
        return { ok: false, error: 'That username is already registered. Try signing in.' };
      }

      // If linking a TikTok handle already present in MP-WebApp `registered_users`, attach to that user_id!
      let userId = `mp_${crypto.randomBytes(10).toString('hex')}`;
      if (handle) {
        const [rRows] = await conn.query<RowDataPacket[]>(
          `SELECT user_id FROM registered_users WHERE linked_tiktok_handle = ? LIMIT 1`,
          [handle],
        );
        if (rRows.length > 0) {
          const existingUid = String(rRows[0].user_id);
          const [bound] = await conn.query<RowDataPacket[]>(
            `SELECT user_id FROM marble_auth_accounts WHERE user_id = ? LIMIT 1`,
            [existingUid],
          );
          if (bound.length === 0) {
            userId = existingUid;
          }
        }
      }

      await conn.query(
        `INSERT INTO users (user_id, display_name, linked_tiktok_handle, avatar_url, preferred_language, dark_mode, created_at, updated_at)
         VALUES (?, ?, ?, '', 'en', 1, ?, ?)
         ON DUPLICATE KEY UPDATE
           display_name = COALESCE(NULLIF(display_name, ''), VALUES(display_name)),
           linked_tiktok_handle = COALESCE(NULLIF(linked_tiktok_handle, ''), VALUES(linked_tiktok_handle)),
           updated_at = VALUES(updated_at)`,
        [userId, displayName, handle, now, now],
      );

      await conn.query(
        `INSERT INTO registered_users (user_id, display_name, tiktok_connected, linked_tiktok_handle, avatar_url, auth_provider, created_at, updated_at)
         VALUES (?, ?, ?, ?, '', 'marble', ?, ?)
         ON DUPLICATE KEY UPDATE
           tiktok_connected = IF(VALUES(linked_tiktok_handle) <> '', 1, tiktok_connected),
           linked_tiktok_handle = IF(VALUES(linked_tiktok_handle) <> '', VALUES(linked_tiktok_handle), linked_tiktok_handle),
           updated_at = VALUES(updated_at)`,
        [userId, displayName, handle ? 1 : 0, handle, now, now],
      );

      await conn.query(
        `INSERT INTO marble_auth_accounts (user_id, username, password_hash, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        [userId, username, passwordHash, now, now],
      );

      // Initialize marble_cosmetics bucket if absent (preserve existing wbr_cosmetics coins if user came from MP-WebApp)
      const defaultMarblePayload = JSON.stringify({
        coins: STARTING_FUSE_COINS,
        ownedKeys: [...STARTER_KEYS],
        loadout: DEFAULT_LOADOUT,
        wins: 0,
        podiums: 0,
        racesPlayed: 0,
      });
      await conn.query(
        `INSERT IGNORE INTO user_progress (user_id, bucket_id, payload_json, created_at, updated_at)
         VALUES (?, 'marble_cosmetics', ?, ?, ?)`,
        [userId, defaultMarblePayload, now, now],
      );
      await conn.query(
        `INSERT IGNORE INTO user_progress (user_id, bucket_id, payload_json, created_at, updated_at)
         VALUES (?, 'wbr_cosmetics', ?, ?, ?)`,
        [userId, JSON.stringify({ coins: STARTING_FUSE_COINS, ownedKeys: [] }), now, now],
      );

      await conn.commit();
      const profile = await readMysqlProfile(db, userId);
      if (!profile) return { ok: false, error: 'Failed to load profile after registration.' };
      return { ok: true, profile };
    } catch (err) {
      await conn.rollback();
      console.error('[Hostinger DB] register error:', err);
      return { ok: false, error: 'Registration failed. Please try again.' };
    } finally {
      conn.release();
    }
  }

  // Preview memory store
  if (memAccountsByUsername.has(username)) {
    return { ok: false, error: 'That username is already registered. Try signing in.' };
  }
  const userId = `mp_${crypto.randomBytes(10).toString('hex')}`;
  const acc: StoredAccount = {
    userId,
    username,
    passwordHash,
    displayName,
    linkedTikTokHandle: handle,
    avatarUrl: '',
    darkMode: true,
    coins: STARTING_FUSE_COINS,
    ownedKeys: [...STARTER_KEYS],
    loadout: { ...DEFAULT_LOADOUT },
    wins: 0,
    podiums: 0,
    racesPlayed: 0,
    createdAt: now,
    updatedAt: now,
  };
  memAccountsById.set(userId, acc);
  memAccountsByUsername.set(username, userId);
  return { ok: true, profile: toMemoryProfileDTO(acc) };
}

export async function loginPlayerAccount(params: {
  username: string;
  password: string;
}): Promise<{ ok: true; profile: PlayerProfileDTO } | { ok: false; error: string }> {
  const username = sanitizeLoginId(params.username);
  if (!username || typeof params.password !== 'string' || !params.password) {
    return { ok: false, error: 'Enter your username and password.' };
  }

  const db = await getMysqlPool();
  if (db) {
    try {
      const [rows] = await db.query<RowDataPacket[]>(
        `SELECT user_id, password_hash FROM marble_auth_accounts WHERE username = ? LIMIT 1`,
        [username],
      );
      if (rows.length === 0 || !verifyPassword(params.password, String(rows[0].password_hash || ''))) {
        return { ok: false, error: 'Invalid username or password.' };
      }
      const profile = await readMysqlProfile(db, String(rows[0].user_id));
      if (!profile) return { ok: false, error: 'Profile record not found.' };
      return { ok: true, profile };
    } catch (err) {
      console.error('[Hostinger DB] login error:', err);
      return { ok: false, error: 'Login failed.' };
    }
  }

  const uid = memAccountsByUsername.get(username);
  const acc = uid ? memAccountsById.get(uid) : undefined;
  if (!acc || !acc.passwordHash || !verifyPassword(params.password, acc.passwordHash)) {
    return { ok: false, error: 'Invalid username or password.' };
  }
  return { ok: true, profile: toMemoryProfileDTO(acc) };
}

export async function getPlayerProfileById(userId: string): Promise<PlayerProfileDTO | null> {
  const db = await getMysqlPool();
  if (db) {
    return readMysqlProfile(db, userId);
  }
  const acc = memAccountsById.get(userId);
  return acc ? toMemoryProfileDTO(acc) : null;
}

export async function updatePlayerProfile(
  userId: string,
  payload: { displayName?: string; linkedTikTokHandle?: string; avatarUrl?: string; darkMode?: boolean },
): Promise<PlayerProfileDTO | null> {
  const now = Date.now();
  const db = await getMysqlPool();

  if (db) {
    const existing = await readMysqlProfile(db, userId);
    if (!existing) return null;

    const displayName =
      payload.displayName !== undefined ? sanitizeDisplayName(payload.displayName) : existing.displayName;
    const handle =
      payload.linkedTikTokHandle !== undefined
        ? normalizeTikTokHandle(payload.linkedTikTokHandle)
        : existing.linkedTikTokHandle;
    const avatarUrl =
      payload.avatarUrl !== undefined ? sanitizeAvatarUrl(payload.avatarUrl) : existing.avatarUrl;
    const darkMode = typeof payload.darkMode === 'boolean' ? payload.darkMode : existing.darkMode;

    await db.query(
      `UPDATE users
          SET display_name = ?, linked_tiktok_handle = ?, avatar_url = ?, dark_mode = ?, updated_at = ?
        WHERE user_id = ?`,
      [displayName, handle, avatarUrl, darkMode ? 1 : 0, now, userId],
    );
    await db.query(
      `INSERT INTO registered_users (user_id, display_name, tiktok_connected, linked_tiktok_handle, avatar_url, auth_provider, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'marble', ?, ?)
       ON DUPLICATE KEY UPDATE
         display_name = VALUES(display_name),
         tiktok_connected = VALUES(tiktok_connected),
         linked_tiktok_handle = VALUES(linked_tiktok_handle),
         avatar_url = VALUES(avatar_url),
         updated_at = VALUES(updated_at)`,
      [userId, displayName, handle ? 1 : 0, handle, avatarUrl, now, now],
    );
    return readMysqlProfile(db, userId);
  }

  const acc = memAccountsById.get(userId);
  if (!acc) return null;
  if (payload.displayName !== undefined) acc.displayName = sanitizeDisplayName(payload.displayName);
  if (payload.linkedTikTokHandle !== undefined) {
    acc.linkedTikTokHandle = normalizeTikTokHandle(payload.linkedTikTokHandle);
  }
  if (payload.avatarUrl !== undefined) acc.avatarUrl = sanitizeAvatarUrl(payload.avatarUrl);
  if (typeof payload.darkMode === 'boolean') acc.darkMode = payload.darkMode;
  acc.updatedAt = now;
  return toMemoryProfileDTO(acc);
}

export async function purchaseStoreItem(
  userId: string,
  itemKey: string,
): Promise<
  | { ok: true; action: 'purchased' | 'already_owned'; profile: PlayerProfileDTO }
  | { ok: false; error: string; needed?: number }
> {
  const item = STORE_ITEM_BY_KEY.get(itemKey);
  if (!item) {
    return { ok: false, error: 'Unknown store item.' };
  }

  const now = Date.now();
  const db = await getMysqlPool();

  if (db) {
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const [pRows] = await conn.query<RowDataPacket[]>(
        `SELECT bucket_id, payload_json
           FROM user_progress
          WHERE user_id = ? AND bucket_id IN ('wbr_cosmetics', 'marble_cosmetics')
          FOR UPDATE`,
        [userId],
      );

      let wbrPayload: Record<string, unknown> = { coins: STARTING_FUSE_COINS, ownedKeys: [] };
      let marblePayload: Record<string, unknown> = {
        coins: STARTING_FUSE_COINS,
        ownedKeys: [...STARTER_KEYS],
        loadout: { ...DEFAULT_LOADOUT },
        wins: 0,
        podiums: 0,
        racesPlayed: 0,
      };
      for (const r of pRows) {
        if (r.bucket_id === 'wbr_cosmetics') wbrPayload = safeJsonParse(r.payload_json, wbrPayload);
        if (r.bucket_id === 'marble_cosmetics') marblePayload = safeJsonParse(r.payload_json, marblePayload);
      }

      const owned = mergeOwnedKeys(marblePayload.ownedKeys);
      const loadout = sanitizeLoadout(marblePayload.loadout);
      const currentCoins = Math.max(
        0,
        Math.floor(
          typeof wbrPayload.coins === 'number'
            ? wbrPayload.coins
            : typeof marblePayload.coins === 'number'
              ? marblePayload.coins
              : STARTING_FUSE_COINS,
        ),
      );

      if (owned.includes(item.key)) {
        loadout[item.category] = item.id;
        marblePayload.ownedKeys = owned;
        marblePayload.loadout = loadout;
        await conn.query(
          `INSERT INTO user_progress (user_id, bucket_id, payload_json, created_at, updated_at)
           VALUES (?, 'marble_cosmetics', ?, ?, ?)
           ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json), updated_at = VALUES(updated_at)`,
          [userId, JSON.stringify(marblePayload), now, now],
        );
        await conn.commit();
        const profile = await readMysqlProfile(db, userId);
        return profile
          ? { ok: true, action: 'already_owned', profile }
          : { ok: false, error: 'Profile not found.' };
      }

      if (currentCoins < item.price) {
        await conn.rollback();
        return {
          ok: false,
          error: `You need ${(item.price - currentCoins).toLocaleString()} more Fuse Coins.`,
          needed: item.price - currentCoins,
        };
      }

      const nextCoins = currentCoins - item.price;
      owned.push(item.key);
      loadout[item.category] = item.id;
      wbrPayload.coins = nextCoins;
      marblePayload.coins = nextCoins;
      marblePayload.ownedKeys = owned;
      marblePayload.loadout = loadout;

      await conn.query(
        `INSERT INTO user_progress (user_id, bucket_id, payload_json, created_at, updated_at)
         VALUES (?, 'wbr_cosmetics', ?, ?, ?)
         ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json), updated_at = VALUES(updated_at)`,
        [userId, JSON.stringify(wbrPayload), now, now],
      );
      await conn.query(
        `INSERT INTO user_progress (user_id, bucket_id, payload_json, created_at, updated_at)
         VALUES (?, 'marble_cosmetics', ?, ?, ?)
         ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json), updated_at = VALUES(updated_at)`,
        [userId, JSON.stringify(marblePayload), now, now],
      );

      await conn.commit();
      const profile = await readMysqlProfile(db, userId);
      return profile
        ? { ok: true, action: 'purchased', profile }
        : { ok: false, error: 'Profile not found.' };
    } catch (err) {
      await conn.rollback();
      console.error('[Hostinger DB] purchase error:', err);
      return { ok: false, error: 'Purchase failed. Please try again.' };
    } finally {
      conn.release();
    }
  }

  // Memory fallback
  const acc = memAccountsById.get(userId);
  if (!acc) return { ok: false, error: 'Sign in first to purchase marbles.' };
  const owned = mergeOwnedKeys(acc.ownedKeys);
  if (owned.includes(item.key)) {
    acc.loadout[item.category] = item.id;
    acc.updatedAt = now;
    return { ok: true, action: 'already_owned', profile: toMemoryProfileDTO(acc) };
  }
  if (acc.coins < item.price) {
    return {
      ok: false,
      error: `You need ${(item.price - acc.coins).toLocaleString()} more Fuse Coins.`,
      needed: item.price - acc.coins,
    };
  }
  acc.coins -= item.price;
  owned.push(item.key);
  acc.ownedKeys = owned;
  acc.loadout[item.category] = item.id;
  acc.updatedAt = now;
  return { ok: true, action: 'purchased', profile: toMemoryProfileDTO(acc) };
}

export async function equipStoreItem(
  userId: string,
  itemKey: string,
): Promise<{ ok: true; profile: PlayerProfileDTO } | { ok: false; error: string }> {
  const item = STORE_ITEM_BY_KEY.get(itemKey);
  if (!item) return { ok: false, error: 'Unknown store item.' };

  const now = Date.now();
  const db = await getMysqlPool();

  if (db) {
    const profile = await readMysqlProfile(db, userId);
    if (!profile) return { ok: false, error: 'Profile not found.' };
    if (!profile.ownedKeys.includes(item.key)) {
      return { ok: false, error: 'Purchase this item in the Avatar Store before equipping it.' };
    }
    const nextLoadout: PlayerMarbleLoadout = { ...profile.loadout, [item.category]: item.id };
    const nextPayload = {
      coins: profile.coins,
      ownedKeys: profile.ownedKeys,
      loadout: nextLoadout,
      wins: profile.wins,
      podiums: profile.podiums,
      racesPlayed: profile.racesPlayed,
    };
    await db.query(
      `INSERT INTO user_progress (user_id, bucket_id, payload_json, created_at, updated_at)
       VALUES (?, 'marble_cosmetics', ?, ?, ?)
       ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json), updated_at = VALUES(updated_at)`,
      [userId, JSON.stringify(nextPayload), now, now],
    );
    const updated = await readMysqlProfile(db, userId);
    return updated ? { ok: true, profile: updated } : { ok: false, error: 'Failed to update loadout.' };
  }

  const acc = memAccountsById.get(userId);
  if (!acc) return { ok: false, error: 'Profile not found.' };
  const owned = mergeOwnedKeys(acc.ownedKeys);
  if (!owned.includes(item.key)) {
    return { ok: false, error: 'Purchase this item in the Avatar Store before equipping it.' };
  }
  acc.loadout[item.category] = item.id;
  acc.updatedAt = now;
  return { ok: true, profile: toMemoryProfileDTO(acc) };
}

export async function claimViewerLiveCoins(
  userId: string,
): Promise<{ ok: true; claimedCoins: number; profile: PlayerProfileDTO } | { ok: false; error: string }> {
  const now = Date.now();
  const db = await getMysqlPool();

  if (db) {
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const [uRows] = await conn.query<RowDataPacket[]>(
        `SELECT linked_tiktok_handle FROM users WHERE user_id = ? LIMIT 1`,
        [userId],
      );
      const handle = normalizeTikTokHandle(uRows[0]?.linked_tiktok_handle);
      if (!handle) {
        await conn.commit();
        const p = await readMysqlProfile(db, userId);
        return p ? { ok: true, claimedCoins: 0, profile: p } : { ok: false, error: 'Profile not found.' };
      }

      const [cRows] = await conn.query<RowDataPacket[]>(
        `SELECT earned_fuse_coins, claimed_fuse_coins
           FROM interactive_viewer_credits
          WHERE tiktok_handle = ?
          FOR UPDATE`,
        [handle],
      );
      if (cRows.length === 0) {
        await conn.commit();
        const p = await readMysqlProfile(db, userId);
        return p ? { ok: true, claimedCoins: 0, profile: p } : { ok: false, error: 'Profile not found.' };
      }

      const earned = Math.max(0, Number(cRows[0].earned_fuse_coins) || 0);
      const prevClaimed = Math.max(0, Number(cRows[0].claimed_fuse_coins) || 0);
      const delta = Math.max(0, earned - prevClaimed);

      if (delta > 0) {
        const [pRows] = await conn.query<RowDataPacket[]>(
          `SELECT bucket_id, payload_json
             FROM user_progress
            WHERE user_id = ? AND bucket_id IN ('wbr_cosmetics', 'marble_cosmetics')
            FOR UPDATE`,
          [userId],
        );
        let wbrPayload: Record<string, unknown> = { coins: STARTING_FUSE_COINS, ownedKeys: [] };
        let marblePayload: Record<string, unknown> = {
          coins: STARTING_FUSE_COINS,
          ownedKeys: [...STARTER_KEYS],
          loadout: { ...DEFAULT_LOADOUT },
          wins: 0,
          podiums: 0,
          racesPlayed: 0,
        };
        for (const r of pRows) {
          if (r.bucket_id === 'wbr_cosmetics') wbrPayload = safeJsonParse(r.payload_json, wbrPayload);
          if (r.bucket_id === 'marble_cosmetics') marblePayload = safeJsonParse(r.payload_json, marblePayload);
        }

        const baseCoins = Math.max(
          0,
          Math.floor(
            typeof wbrPayload.coins === 'number'
              ? wbrPayload.coins
              : typeof marblePayload.coins === 'number'
                ? marblePayload.coins
                : STARTING_FUSE_COINS,
          ),
        );
        const nextCoins = baseCoins + delta;
        wbrPayload.coins = nextCoins;
        marblePayload.coins = nextCoins;

        await conn.query(
          `UPDATE interactive_viewer_credits
              SET claimed_fuse_coins = ?, claimed_by_uid = ?, updated_at = ?
            WHERE tiktok_handle = ?`,
          [earned, userId, now, handle],
        );
        await conn.query(
          `INSERT INTO user_progress (user_id, bucket_id, payload_json, created_at, updated_at)
           VALUES (?, 'wbr_cosmetics', ?, ?, ?)
           ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json), updated_at = VALUES(updated_at)`,
          [userId, JSON.stringify(wbrPayload), now, now],
        );
        await conn.query(
          `INSERT INTO user_progress (user_id, bucket_id, payload_json, created_at, updated_at)
           VALUES (?, 'marble_cosmetics', ?, ?, ?)
           ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json), updated_at = VALUES(updated_at)`,
          [userId, JSON.stringify(marblePayload), now, now],
        );
      }

      await conn.commit();
      const profile = await readMysqlProfile(db, userId);
      return profile
        ? { ok: true, claimedCoins: delta, profile }
        : { ok: false, error: 'Profile not found.' };
    } catch (err) {
      await conn.rollback();
      console.error('[Hostinger DB] claim wallet error:', err);
      return { ok: false, error: 'Could not sync live coins.' };
    } finally {
      conn.release();
    }
  }

  const acc = memAccountsById.get(userId);
  if (!acc) return { ok: false, error: 'Profile not found.' };
  const cred = acc.linkedTikTokHandle ? memCreditsByHandle.get(acc.linkedTikTokHandle) : undefined;
  const delta = cred ? Math.max(0, cred.earnedFuseCoins - cred.claimedFuseCoins) : 0;
  if (cred && delta > 0) {
    cred.claimedFuseCoins = cred.earnedFuseCoins;
    cred.claimedByUid = userId;
    cred.updatedAt = now;
    acc.coins += delta;
    acc.updatedAt = now;
  }
  return { ok: true, claimedCoins: delta, profile: toMemoryProfileDTO(acc) };
}

export async function resolveLoadoutsByHandles(handles: string[]): Promise<Record<string, ResolvedRacerLoadout>> {
  const cleanHandles = Array.from(
    new Set(handles.map((h) => normalizeTikTokHandle(h)).filter(Boolean)),
  ).slice(0, 100);
  const out: Record<string, ResolvedRacerLoadout> = {};
  if (cleanHandles.length === 0) return out;

  const db = await getMysqlPool();
  if (db) {
    try {
      const placeholders = cleanHandles.map(() => '?').join(',');
      const [rows] = await db.query<RowDataPacket[]>(
        `SELECT u.user_id, u.display_name, u.linked_tiktok_handle, p.payload_json
           FROM users u
           LEFT JOIN user_progress p
             ON p.user_id = u.user_id AND p.bucket_id = 'marble_cosmetics'
          WHERE u.linked_tiktok_handle IN (${placeholders})`,
        cleanHandles,
      );
      for (const r of rows) {
        const handle = normalizeTikTokHandle(r.linked_tiktok_handle);
        if (!handle) continue;
        const payload = safeJsonParse<Record<string, unknown>>(r.payload_json, {});
        const loadout = sanitizeLoadout(payload.loadout);
        out[handle] = {
          handle,
          displayName: sanitizeDisplayName(r.display_name),
          marble: loadout.marble,
          trail: loadout.trail,
          finish: loadout.finish,
          wins: Math.max(0, Number(payload.wins) || 0),
        };
      }
      return out;
    } catch (err) {
      console.error('[Hostinger DB] resolveLoadoutsByHandles error:', err);
      return out;
    }
  }

  for (const acc of memAccountsById.values()) {
    if (acc.linkedTikTokHandle && cleanHandles.includes(acc.linkedTikTokHandle)) {
      out[acc.linkedTikTokHandle] = {
        handle: acc.linkedTikTokHandle,
        displayName: acc.displayName,
        marble: acc.loadout.marble,
        trail: acc.loadout.trail,
        finish: acc.loadout.finish,
        wins: acc.wins,
      };
    }
  }
  return out;
}

export async function awardRaceResults(params: {
  raceNumber: number;
  podium: Array<{ name: string; rank: number; finishTime: number }>;
  activeUserId?: string | null;
}): Promise<{ ok: boolean; awardedCount: number }> {
  const rewardsByRank = [150, 90, 50];
  const entries = (params.podium || []).slice(0, 10);
  const now = Date.now();
  const db = await getMysqlPool();
  let awardedCount = 0;

  for (const entry of entries) {
    const handle = normalizeTikTokHandle(entry.name);
    if (!handle) continue;
    const rank = Math.max(1, Math.min(100, Math.floor(Number(entry.rank) || 1)));
    const coinReward = rank <= 3 ? rewardsByRank[rank - 1] : 20;
    const pointReward = rank === 1 ? 100 : rank === 2 ? 60 : rank === 3 ? 35 : 10;

    if (db) {
      try {
        const [cRows] = await db.query<RowDataPacket[]>(
          `SELECT total_points, games_json, earned_fuse_coins, recent_events_json
             FROM interactive_viewer_credits
            WHERE tiktok_handle = ?
            LIMIT 1`,
          [handle],
        );
        const prevPoints = cRows.length ? Number(cRows[0].total_points) || 0 : 0;
        const prevCoins = cRows.length ? Number(cRows[0].earned_fuse_coins) || 0 : 0;
        const gamesObj = cRows.length ? safeJsonParse<Record<string, number>>(cRows[0].games_json, {}) : {};
        const eventsArr = cRows.length ? safeJsonParse<unknown[]>(cRows[0].recent_events_json, []) : [];
        gamesObj.marble_run = (Number(gamesObj.marble_run) || 0) + pointReward;
        eventsArr.unshift({
          game: 'marble_run',
          rank,
          coins: coinReward,
          points: pointReward,
          at: now,
        });

        await db.query(
          `INSERT INTO interactive_viewer_credits
             (tiktok_handle, total_points, games_json, earned_fuse_coins, claimed_fuse_coins, recent_events_json, updated_at)
           VALUES (?, ?, ?, ?, 0, ?, ?)
           ON DUPLICATE KEY UPDATE
             total_points = VALUES(total_points),
             games_json = VALUES(games_json),
             earned_fuse_coins = VALUES(earned_fuse_coins),
             recent_events_json = VALUES(recent_events_json),
             updated_at = VALUES(updated_at)`,
          [
            handle,
            prevPoints + pointReward,
            JSON.stringify(gamesObj),
            prevCoins + coinReward,
            JSON.stringify(eventsArr.slice(0, 25)),
            now,
          ],
        );

        // Update Hostinger `leaderboard` + user marble stats if linked
        const [uRows] = await db.query<RowDataPacket[]>(
          `SELECT user_id, display_name FROM users WHERE linked_tiktok_handle = ? LIMIT 1`,
          [handle],
        );
        const uid = uRows.length ? String(uRows[0].user_id) : `tiktok_${handle.slice(1)}`;
        const disp = uRows.length ? sanitizeDisplayName(uRows[0].display_name) : sanitizeDisplayName(entry.name);

        if (uRows.length > 0) {
          const [pRows] = await db.query<RowDataPacket[]>(
            `SELECT payload_json FROM user_progress WHERE user_id = ? AND bucket_id = 'marble_cosmetics' LIMIT 1`,
            [uid],
          );
          const mp = pRows.length ? safeJsonParse<Record<string, unknown>>(pRows[0].payload_json, {}) : {};
          mp.wins = (Number(mp.wins) || 0) + (rank === 1 ? 1 : 0);
          mp.podiums = (Number(mp.podiums) || 0) + (rank <= 3 ? 1 : 0);
          mp.racesPlayed = (Number(mp.racesPlayed) || 0) + 1;
          await db.query(
            `INSERT INTO user_progress (user_id, bucket_id, payload_json, created_at, updated_at)
             VALUES (?, 'marble_cosmetics', ?, ?, ?)
             ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json), updated_at = VALUES(updated_at)`,
            [uid, JSON.stringify(mp), now, now],
          );
        }

        const lbId = `marble_${uid}`;
        const [lbRows] = await db.query<RowDataPacket[]>(
          `SELECT score FROM leaderboard WHERE entry_id = ? LIMIT 1`,
          [lbId],
        );
        const prevScore = lbRows.length ? Number(lbRows[0].score) || 0 : 0;
        const newScore = prevScore + pointReward;
        await db.query(
          `INSERT INTO leaderboard
             (entry_id, user_id, display_name, game_id, puzzle_id, puzzle_title, score, metric_label, sub_metric_label, created_at, updated_at)
           VALUES (?, ?, ?, 'marble_run', 'grand_cascade', 'Grand Cascade Marble Run', ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             display_name = VALUES(display_name),
             score = VALUES(score),
             metric_label = VALUES(metric_label),
             sub_metric_label = VALUES(sub_metric_label),
             updated_at = VALUES(updated_at)`,
          [
            lbId,
            uid,
            disp,
            newScore,
            `${newScore.toLocaleString()} pts`,
            `Last #${rank} · ${handle}`,
            now,
            now,
          ],
        );
        awardedCount++;
      } catch (err) {
        console.error('[Hostinger DB] awardRaceResults error:', err);
      }
    } else {
      // Preview memory store
      const prev = memCreditsByHandle.get(handle) || {
        tiktokHandle: handle,
        totalPoints: 0,
        earnedFuseCoins: 0,
        claimedFuseCoins: 0,
        claimedByUid: null,
        recentEvents: [],
        updatedAt: now,
      };
      prev.totalPoints += pointReward;
      prev.earnedFuseCoins += coinReward;
      prev.recentEvents.unshift({ type: `rank_${rank}`, coins: coinReward, points: pointReward, at: now });
      prev.recentEvents = prev.recentEvents.slice(0, 20);
      prev.updatedAt = now;
      memCreditsByHandle.set(handle, prev);

      let matchedAcc: StoredAccount | undefined;
      for (const acc of memAccountsById.values()) {
        if (acc.linkedTikTokHandle === handle) {
          matchedAcc = acc;
          break;
        }
      }
      if (matchedAcc) {
        if (rank === 1) matchedAcc.wins += 1;
        if (rank <= 3) matchedAcc.podiums += 1;
        matchedAcc.racesPlayed += 1;
        matchedAcc.updatedAt = now;
      }

      const uid = matchedAcc ? matchedAcc.userId : `tiktok_${handle.slice(1)}`;
      const lbId = `marble_${uid}`;
      const existingLb = memLeaderboard.get(lbId);
      const nextScore = (existingLb?.score || 0) + pointReward;
      memLeaderboard.set(lbId, {
        entryId: lbId,
        userId: uid,
        displayName: matchedAcc ? matchedAcc.displayName : sanitizeDisplayName(entry.name),
        linkedTikTokHandle: handle,
        score: nextScore,
        metricLabel: matchedAcc ? `${matchedAcc.wins} Wins` : `${nextScore.toLocaleString()} pts`,
        subMetricLabel: matchedAcc
          ? `${matchedAcc.podiums} Podiums · ${matchedAcc.racesPlayed} Races`
          : `Last #${rank} · ${handle}`,
        updatedAt: now,
      });
      awardedCount++;
    }
  }

  return { ok: true, awardedCount };
}

export async function getMarbleLeaderboard(limit = 20): Promise<LeaderboardEntryDTO[]> {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const db = await getMysqlPool();

  if (db) {
    try {
      const [rows] = await db.query<RowDataPacket[]>(
        `SELECT l.entry_id, l.user_id, l.display_name, l.score, l.metric_label, l.sub_metric_label, l.updated_at,
                u.linked_tiktok_handle
           FROM leaderboard l
           LEFT JOIN users u ON u.user_id = l.user_id
          WHERE l.game_id = 'marble_run'
          ORDER BY l.score DESC, l.updated_at DESC
          LIMIT ?`,
        [safeLimit],
      );
      return rows.map((r) => ({
        entryId: String(r.entry_id),
        userId: String(r.user_id),
        displayName: sanitizeDisplayName(r.display_name),
        linkedTikTokHandle: normalizeTikTokHandle(r.linked_tiktok_handle),
        score: Number(r.score) || 0,
        metricLabel: String(r.metric_label || ''),
        subMetricLabel: String(r.sub_metric_label || ''),
        updatedAt: Number(r.updated_at) || Date.now(),
      }));
    } catch (err) {
      console.error('[Hostinger DB] getMarbleLeaderboard error:', err);
      return [];
    }
  }

  return Array.from(memLeaderboard.values())
    .sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt)
    .slice(0, safeLimit);
}

export { MARBLE_STORE_CATALOG };
