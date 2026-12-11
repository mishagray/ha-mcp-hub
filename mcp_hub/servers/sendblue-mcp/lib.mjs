// Pure logic for sendblue-mcp: no MCP SDK import, so it is unit-tested on its own.
//
// The whole safety argument lives here: a text goes out only to a number on
// SENDBLUE_ALLOWED_NUMBERS, only as plain text, only to Sendblue's fixed API
// host, and never more than SENDBLUE_MAX_PER_HOUR times an hour. None of
// these can be changed by the model.

export const API_BASE = 'https://api.sendblue.com';
export const MAX_MESSAGE_CHARS = 2000;
const DEFAULT_MAX_PER_HOUR = 20;
const E164 = /^\+[1-9]\d{6,14}$/;

/** E.164 form of a phone number, or null. 10-digit and 1+10-digit numbers are taken as US/Canada. */
export function normalizeNumber(input) {
  if (typeof input !== 'string') return null;
  const stripped = input.trim().replace(/[\s\-().]/g, '');
  let n = stripped;
  if (/^\d{10}$/.test(n)) n = `+1${n}`;
  else if (/^1\d{10}$/.test(n)) n = `+${n}`;
  return E164.test(n) ? n : null;
}

/** Comma-separated numbers → { numbers: Set<E.164>, invalid: string[] }. There is no wildcard. */
export function parseAllowlist(raw) {
  const numbers = new Set();
  const invalid = [];
  for (const part of String(raw ?? '').split(',')) {
    const entry = part.trim();
    if (!entry) continue;
    const n = normalizeNumber(entry);
    if (n) numbers.add(n);
    else invalid.push(entry);
  }
  return { numbers, invalid };
}

export function loadConfig(env = process.env) {
  const missing = ['SENDBLUE_API_KEY_ID', 'SENDBLUE_API_SECRET_KEY', 'SENDBLUE_ALLOWED_NUMBERS']
    .filter((k) => !env[k] || !String(env[k]).trim());
  // Sendblue requires from_number; a request without it is never answered.
  const fromNumber = env.SENDBLUE_FROM_NUMBER ? normalizeNumber(env.SENDBLUE_FROM_NUMBER) : null;
  if (!fromNumber) missing.push('SENDBLUE_FROM_NUMBER');
  const allow = parseAllowlist(env.SENDBLUE_ALLOWED_NUMBERS);
  const cap = Number.parseInt(env.SENDBLUE_MAX_PER_HOUR ?? '', 10);
  return {
    apiKeyId: env.SENDBLUE_API_KEY_ID ?? '',
    apiSecret: env.SENDBLUE_API_SECRET_KEY ?? '',
    allowed: allow.numbers,
    invalidAllowed: allow.invalid,
    fromNumber,
    maxPerHour: Number.isInteger(cap) && cap > 0 ? cap : DEFAULT_MAX_PER_HOUR,
    missing,
  };
}

/** Sliding-window counter. `now` is injectable for tests. */
export function createRateLimiter(max, windowMs, now = Date.now) {
  let stamps = [];
  const prune = () => { const t = now(); stamps = stamps.filter((s) => t - s < windowMs); };
  return {
    take() { prune(); if (stamps.length >= max) return false; stamps.push(now()); return true; },
    remaining() { prune(); return max - stamps.length; },
  };
}

/** Send one plain-text message. Never throws: returns { ok: true, ... } or { ok: false, error }. */
export async function sendText({ config, to, message, fetchImpl = fetch, limiter }) {
  if (config.missing.length) {
    return { ok: false, error: `Not configured: ${config.missing.join(', ')} must be set in mcp.json.` };
  }
  const number = normalizeNumber(to);
  if (!number) return { ok: false, error: `"${to}" is not a phone number. Use E.164, e.g. +14155550123.` };
  if (!config.allowed.has(number)) {
    return { ok: false, error: `${number} is not on the allowlist (SENDBLUE_ALLOWED_NUMBERS). Only the operator can add numbers; the model cannot.` };
  }
  const content = typeof message === 'string' ? message : '';
  if (!content.trim()) return { ok: false, error: 'The message is empty.' };
  if (content.length > MAX_MESSAGE_CHARS) return { ok: false, error: `The message is longer than ${MAX_MESSAGE_CHARS} characters.` };
  if (!limiter.take()) {
    return { ok: false, error: `The hourly limit of ${config.maxPerHour} texts is used up. Try again later.` };
  }

  const body = { number, content, from_number: config.fromNumber };
  let res;
  try {
    res = await fetchImpl(`${API_BASE}/api/send-message`, {
      method: 'POST',
      // Credentials travel in custom headers, which fetch would carry across a
      // cross-origin redirect: refuse redirects outright.
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      headers: {
        'Content-Type': 'application/json',
        'sb-api-key-id': config.apiKeyId,
        'sb-api-secret-key': config.apiSecret,
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    return { ok: false, error: `Could not reach Sendblue: ${err?.message ?? String(err)}` };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data.error_message || data.error || data.message || '';
    return { ok: false, error: `Sendblue refused the message (HTTP ${res.status})${detail ? `: ${detail}` : ''}` };
  }
  return {
    ok: true,
    to: number,
    status: data.status ?? null,
    message_handle: data.message_handle ?? null,
    sends_remaining_this_hour: limiter.remaining(),
  };
}
