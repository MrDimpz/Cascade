import crypto from 'node:crypto';

export interface SyncedSiteTheme {
  sourceUrl: string;
  primary: string;
  primaryHover: string;
  accent: string;
  accentSoft: string;
  darkBg: string;
  darkDockBg: string;
  darkSurface: string;
  lightBg: string;
  lightSurface: string;
  wall: string;
  ramp: string;
  backplate: string;
  backplateAlt: string;
  displayFont: string;
  bodyFont: string;
  detectedColors: string[];
  siteTitle: string;
}

export interface ThemeSyncSnapshot {
  sourceUrl: string;
  schedule: string;
  timeZone: string;
  lastCheckedAt: string | null;
  lastCheckedUk: string | null;
  nextCheckAt: string;
  nextCheckUk: string;
  lastChangedAt: string | null;
  changed: boolean;
  syncOk: boolean;
  error: string | null;
  hash: string;
  theme: SyncedSiteTheme;
}

const TARGET_SITE_URL = 'https://missingpiecepuzzles.com';
const ALLOWED_HOSTS = new Set(['missingpiecepuzzles.com', 'www.missingpiecepuzzles.com']);
const UK_TZ = 'Europe/London';
const MAX_HTML_BYTES = 1_000_000;
const FETCH_TIMEOUT_MS = 6500;
const MANUAL_CHECK_COOLDOWN_MS = 10_000;

const DEFAULT_THEME: SyncedSiteTheme = {
  sourceUrl: TARGET_SITE_URL,
  primary: '#274b3a',
  primaryHover: '#1f6a46',
  accent: '#f6c915',
  accentSoft: '#e6be5a',
  darkBg: '#06150f',
  darkDockBg: '#091f16',
  darkSurface: '#102c20',
  lightBg: '#f8f3e7',
  lightSurface: '#f3f2ef',
  wall: '#0d2e20',
  ramp: '#1a4c36',
  backplate: '#061710',
  backplateAlt: '#0e2c1f',
  displayFont: 'Fraunces',
  bodyFont: 'Plus Jakarta Sans',
  detectedColors: ['#274b3a', '#f8f3e7', '#f3f2ef', '#8e5e01'],
  siteTitle: 'The Missing Piece Puzzle Company',
};

const SAFE_FONT_RE = /^[A-Za-z0-9 ]{2,36}$/;

function normalizeHex(raw: string): string | null {
  const s = String(raw || '').trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  return null;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const n = parseInt(hex.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
  );
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return { h: h * 60, s, l };
}

function hslToHex(h: number, s: number, l: number): string {
  const hn = ((h % 360) + 360) % 360;
  const sn = Math.max(0, Math.min(1, s));
  const ln = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = ln - c / 2;
  let r = 0, g = 0, b = 0;
  if (hn < 60) [r, g, b] = [c, x, 0];
  else if (hn < 120) [r, g, b] = [x, c, 0];
  else if (hn < 180) [r, g, b] = [0, c, x];
  else if (hn < 240) [r, g, b] = [0, x, c];
  else if (hn < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const conv = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * conv(r) + 0.7152 * conv(g) + 0.0722 * conv(b);
}

function mixHex(hexA: string, hexB: string, weightB: number): string {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const w = Math.max(0, Math.min(1, weightB));
  return rgbToHex(
    a.r + (b.r - a.r) * w,
    a.g + (b.g - a.g) * w,
    a.b + (b.b - a.b) * w,
  );
}

/**
 * Formats an epoch/Date in Europe/London (GMT/BST) human-readable format.
 */
export function formatUkDateTime(date: Date): string {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: UK_TZ,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZoneName: 'short',
  });
  return fmt.format(date);
}

/**
 * Computes the exact Date of the next 00:00:00 in Europe/London (handles GMT & BST transitions).
 */
export function getNextUkMidnight(from: Date = new Date()): Date {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: UK_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(from);

  const getNum = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);
  const ukYear = getNum('year');
  const ukMonth = getNum('month');
  const ukDay = getNum('day');

  // Target tomorrow 00:00:00 UK local time.
  // Start with UTC midnight of tomorrow and refine offset using Europe/London formatting.
  const tomorrowUtcGuess = Date.UTC(ukYear, ukMonth - 1, ukDay + 1, 0, 0, 0);
  const probe = new Date(tomorrowUtcGuess);
  const probeParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: UK_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(probe);
  const probeHour = Number(probeParts.find((p) => p.type === 'hour')?.value || 0);
  const probeMin = Number(probeParts.find((p) => p.type === 'minute')?.value || 0);
  // In UK (UTC+0 or UTC+1), probeHour at UTC 00:00 is either 0 (GMT) or 1 (BST)
  let offsetMinutes = probeHour * 60 + probeMin;
  if (offsetMinutes > 12 * 60) offsetMinutes -= 24 * 60;
  let exactMidnightMs = tomorrowUtcGuess - offsetMinutes * 60_000;
  if (exactMidnightMs <= from.getTime() + 1000) {
    exactMidnightMs += 24 * 60 * 60_000;
  }
  return new Date(exactMidnightMs);
}

function extractThemeFromHtml(html: string): SyncedSiteTheme {
  const titleMatch = html.match(/<title[^>]*>([^<]{1,120})<\/title>/i);
  const siteTitle = titleMatch
    ? titleMatch[1].replace(/[\u0000-\u001F\u007F<>]/g, '').replace(/\s+/g, ' ').trim()
    : DEFAULT_THEME.siteTitle;

  // 1. Extract <meta name="theme-color">
  const metaThemeMatch =
    html.match(/<meta[^>]+name=["']theme-color["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']theme-color["']/i);
  const metaColor = metaThemeMatch ? normalizeHex(metaThemeMatch[1]) : null;

  // 2. Extract CSS custom properties if present
  const cssVars: Record<string, string> = {};
  const varRe = /--(primary|accent|brand|bg|background|surface|secondary|gold|highlight)[a-z0-9_-]*\s*:\s*(#[0-9a-fA-F]{3,6})\b/gi;
  let vm: RegExpExecArray | null;
  while ((vm = varRe.exec(html)) !== null) {
    const k = vm[1].toLowerCase();
    const hex = normalizeHex(vm[2]);
    if (hex && !cssVars[k]) cssVars[k] = hex;
  }

  // 3. Collect all distinct valid 6-digit hexes from inline <style> & document markup
  const rawMatches = html.match(/#[0-9a-fA-F]{6}\b/g) || [];
  const freq = new Map<string, number>();
  for (const m of rawMatches) {
    const norm = normalizeHex(m);
    if (!norm) continue;
    freq.set(norm, (freq.get(norm) || 0) + 1);
  }
  const detectedColors = [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([hex]) => hex)
    .slice(0, 16);

  // Classify primary brand colour
  const saturatedColors = detectedColors.filter((hex) => {
    const { r, g, b } = hexToRgb(hex);
    const { s, l } = rgbToHsl(r, g, b);
    return s >= 0.22 && l >= 0.1 && l <= 0.72;
  });

  const primary =
    cssVars.primary ||
    cssVars.brand ||
    metaColor ||
    saturatedColors[0] ||
    DEFAULT_THEME.primary;

  const pRgb = hexToRgb(primary);
  const pHsl = rgbToHsl(pRgb.r, pRgb.g, pRgb.b);

  // Derive accessible hover shade & dark canvas surfaces harmonized with the site's primary hue
  const primaryHover = hslToHex(pHsl.h, Math.min(0.85, pHsl.s + 0.08), Math.min(0.42, pHsl.l + 0.09));
  const darkBg = hslToHex(pHsl.h, Math.min(0.55, Math.max(0.22, pHsl.s * 0.75)), 0.055);
  const darkDockBg = hslToHex(pHsl.h, Math.min(0.55, Math.max(0.22, pHsl.s * 0.8)), 0.085);
  const darkSurface = hslToHex(pHsl.h, Math.min(0.52, Math.max(0.22, pHsl.s * 0.78)), 0.13);
  const wall = hslToHex(pHsl.h, Math.min(0.58, Math.max(0.25, pHsl.s * 0.85)), 0.14);
  const ramp = hslToHex(pHsl.h, Math.min(0.62, Math.max(0.28, pHsl.s * 0.9)), 0.23);
  const backplate = darkBg;
  const backplateAlt = hslToHex(pHsl.h, Math.min(0.52, Math.max(0.22, pHsl.s * 0.8)), 0.11);

  // Find warm/contrasting accent from CSS var or detected site colours
  let accent = cssVars.accent || cssVars.gold || cssVars.highlight || '';
  if (!accent) {
    const secondarySat = saturatedColors.find((hex) => {
      if (hex === primary) return false;
      const { r, g, b } = hexToRgb(hex);
      const { h, s } = rgbToHsl(r, g, b);
      const hueDiff = Math.min(Math.abs(h - pHsl.h), 360 - Math.abs(h - pHsl.h));
      return s >= 0.35 && hueDiff >= 45;
    });
    if (secondarySat) {
      // Lift lightness so accent pops cleanly on dark surfaces (>= 4.5:1 contrast)
      const { r, g, b } = hexToRgb(secondarySat);
      const hsl = rgbToHsl(r, g, b);
      accent = hslToHex(hsl.h, Math.max(0.72, hsl.s), Math.max(0.56, Math.min(0.68, hsl.l + 0.24)));
    } else {
      accent = DEFAULT_THEME.accent;
    }
  }
  // Ensure accent meets readable brightness on dark mode
  if (relativeLuminance(accent) < 0.32) {
    const { r, g, b } = hexToRgb(accent);
    const hsl = rgbToHsl(r, g, b);
    accent = hslToHex(hsl.h, Math.max(0.75, hsl.s), 0.58);
  }
  const accentSoft = mixHex(accent, '#e8dcc0', 0.25);

  // Find light neutral surfaces from detected site colours (e.g. #f8f3e7, #f3f2ef)
  const lightNeutrals = detectedColors.filter((hex) => {
    if (hex === '#ffffff') return false;
    const lum = relativeLuminance(hex);
    return lum >= 0.82 && lum < 0.985;
  });
  const lightBg = lightNeutrals[0] || DEFAULT_THEME.lightBg;
  const lightSurface = lightNeutrals[1] || mixHex(lightBg, '#ffffff', 0.55);

  // 4. Optional Google Fonts detection (strictly validated)
  let displayFont = DEFAULT_THEME.displayFont;
  let bodyFont = DEFAULT_THEME.bodyFont;
  const gfMatch = html.match(/fonts\.googleapis\.com\/css2?\?([^"'<>]+)/i);
  if (gfMatch) {
    const families = [...gfMatch[1].matchAll(/family=([A-Za-z0-9+ ]+)/g)]
      .map((m) => m[1].replace(/\+/g, ' ').trim())
      .filter((f) => SAFE_FONT_RE.test(f));
    if (families[0]) displayFont = families[0];
    if (families[1]) bodyFont = families[1];
  }

  return {
    sourceUrl: TARGET_SITE_URL,
    primary,
    primaryHover,
    accent,
    accentSoft,
    darkBg,
    darkDockBg,
    darkSurface,
    lightBg,
    lightSurface,
    wall,
    ramp,
    backplate,
    backplateAlt,
    displayFont,
    bodyFont,
    detectedColors: detectedColors.slice(0, 8),
    siteTitle,
  };
}

function hashTheme(theme: SyncedSiteTheme): string {
  const payload = JSON.stringify({
    primary: theme.primary,
    accent: theme.accent,
    darkBg: theme.darkBg,
    lightBg: theme.lightBg,
    displayFont: theme.displayFont,
    bodyFont: theme.bodyFont,
  });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

let currentTheme: SyncedSiteTheme = { ...DEFAULT_THEME };
let currentHash = hashTheme(currentTheme);
let lastCheckedAt: Date | null = null;
let lastChangedAt: Date | null = null;
let lastSyncOk = true;
let lastError: string | null = null;
let lastChangedFlag = false;
let lastManualTriggerMs = 0;
let nextScheduledDate: Date = getNextUkMidnight();
let midnightTimer: ReturnType<typeof setTimeout> | null = null;

export async function runSiteThemeCheck(manual = false): Promise<ThemeSyncSnapshot> {
  const now = new Date();
  if (manual && now.getTime() - lastManualTriggerMs < MANUAL_CHECK_COOLDOWN_MS && lastCheckedAt) {
    return getThemeSyncSnapshot();
  }
  if (manual) lastManualTriggerMs = now.getTime();

  const parsed = new URL(TARGET_SITE_URL);
  if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.has(parsed.hostname)) {
    lastSyncOk = false;
    lastError = 'Disallowed source host.';
    return getThemeSyncSnapshot();
  }

  const ac = new AbortController();
  const timeout = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(TARGET_SITE_URL, {
      method: 'GET',
      redirect: 'follow',
      signal: ac.signal,
      headers: {
        'User-Agent': 'TheMissingPiece-GrandCascade-ThemeSync/1.0',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
    clearTimeout(timeout);

    // Ensure final URL after any redirect stayed on the allowlisted domain
    const finalUrl = new URL(res.url || TARGET_SITE_URL);
    if (finalUrl.protocol !== 'https:' || !ALLOWED_HOSTS.has(finalUrl.hostname)) {
      throw new Error('Unexpected redirect outside missingpiecepuzzles.com');
    }

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching missingpiecepuzzles.com`);
    }

    const rawText = await res.text();
    const boundedHtml = rawText.slice(0, MAX_HTML_BYTES);
    const extracted = extractThemeFromHtml(boundedHtml);
    const nextHash = hashTheme(extracted);

    lastCheckedAt = new Date();
    lastSyncOk = true;
    lastError = null;

    if (nextHash !== currentHash) {
      currentTheme = extracted;
      currentHash = nextHash;
      lastChangedAt = lastCheckedAt;
      lastChangedFlag = true;
    } else {
      currentTheme = extracted;
      lastChangedFlag = false;
    }
  } catch (err: any) {
    clearTimeout(timeout);
    lastCheckedAt = new Date();
    lastSyncOk = false;
    lastError = String(err?.message || 'Unable to reach missingpiecepuzzles.com').slice(0, 160);
    lastChangedFlag = false;
  }

  return getThemeSyncSnapshot();
}

export function getThemeSyncSnapshot(): ThemeSyncSnapshot {
  return {
    sourceUrl: TARGET_SITE_URL,
    schedule: 'Daily at 00:00 UK (Europe/London)',
    timeZone: UK_TZ,
    lastCheckedAt: lastCheckedAt ? lastCheckedAt.toISOString() : null,
    lastCheckedUk: lastCheckedAt ? formatUkDateTime(lastCheckedAt) : null,
    nextCheckAt: nextScheduledDate.toISOString(),
    nextCheckUk: formatUkDateTime(nextScheduledDate),
    lastChangedAt: lastChangedAt ? lastChangedAt.toISOString() : null,
    changed: lastChangedFlag,
    syncOk: lastSyncOk,
    error: lastError,
    hash: currentHash,
    theme: currentTheme,
  };
}

function scheduleNextUkMidnightRun() {
  if (midnightTimer) {
    clearTimeout(midnightTimer);
    midnightTimer = null;
  }
  const now = new Date();
  nextScheduledDate = getNextUkMidnight(now);
  // Clamp timer delay safely inside 32-bit signed int (max ~24.8 days; 24h is always safe)
  const delayMs = Math.max(5_000, Math.min(25 * 60 * 60_000, nextScheduledDate.getTime() - now.getTime()));
  midnightTimer = setTimeout(async () => {
    await runSiteThemeCheck(false);
    scheduleNextUkMidnightRun();
  }, delayMs);
  if (typeof midnightTimer.unref === 'function') {
    midnightTimer.unref();
  }
}

export function startDailyUkThemeSyncScheduler() {
  scheduleNextUkMidnightRun();
  // Run a non-blocking initial check on boot so theme matches missingpiecepuzzles.com immediately
  runSiteThemeCheck(false).catch(() => {});
}

export function stopDailyUkThemeSyncScheduler() {
  if (midnightTimer) {
    clearTimeout(midnightTimer);
    midnightTimer = null;
  }
}
