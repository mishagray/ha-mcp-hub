// Pure logic for parcel-mcp: no MCP SDK import, so it is unit-tested on its own.
//
// Parcel's external API (https://parcelapp.net/help/api-view-deliveries.html and
// api-add-delivery.html) has two keyed endpoints and a public carrier list. Its
// limits are 20 listings an hour and 20 additions a day, failed ones included,
// and it sends no rate-limit headers: the budgets here are counted locally, so
// they are an upper bound, not the truth (the app or another client may share
// the key). Design follows obeone/parcelapp-mcp (MIT).
//
// Every result is { ok: true, ... } or { ok: false, error }: nothing here throws,
// and no result or error ever contains the API key.

export const API_BASE = 'https://api.parcel.app/external';
export const CARRIERS_URL = `${API_BASE}/supported_carriers.json`;

export const STATUS_LABELS = {
  0: 'completed',
  1: 'frozen (no updates for a long time)',
  2: 'in transit',
  3: 'waiting for pickup',
  4: 'out for delivery',
  5: 'not found',
  6: 'failed delivery attempt',
  7: 'exception, needs attention',
  8: 'carrier has the information but not the package yet',
};

// extra_required values in the carrier list. 3, 4 and 5 are undocumented.
const EXTRA_REQUIRED = { 1: 'postcode', 2: 'email' };

const DELIVERIES_TTL_MS = 180_000;
const CARRIERS_TTL_MS = 86_400_000;
const TIMEOUT_MS = 20_000;
const DEFAULT_LIMITS = { deliveries: 20, add: 20 };
const FILTER_MODES = ['active', 'recent'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function loadConfig(env = process.env) {
  const apiKey = String(env.PARCEL_API_KEY ?? '').trim();
  return { apiKey, missing: apiKey ? [] : ['PARCEL_API_KEY'] };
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

const notConfigured = { ok: false, error: 'Not configured: set PARCEL_API_KEY (a Parcel premium API key from web.parcelapp.net) in mcp.json.' };
const trimmed = (v) => (typeof v === 'string' ? v.trim() : '');

export function createParcel({ config, fetchImpl = fetch, now = Date.now, limits = {} }) {
  const max = { ...DEFAULT_LIMITS, ...limits };
  const budgets = {
    deliveries: { limiter: createRateLimiter(max.deliveries, 3_600_000, now), limit: max.deliveries, per: 'hour' },
    add: { limiter: createRateLimiter(max.add, 86_400_000, now), limit: max.add, per: 'day' },
  };
  const budget = (name) => {
    const b = budgets[name];
    return {
      limit: b.limit,
      per: b.per,
      remaining_at_most: b.limiter.remaining(),
      note: 'Counted by this server only; the Parcel app or another client using the same key spends from the same budget.',
    };
  };
  const listings = new Map(); // filter_mode -> { at, deliveries }
  let carriers = null; // { at, list }

  // The only place that talks to Parcel. `keyed` adds the api-key header; the
  // carrier list is public and never gets it. Redirects are refused so the key
  // cannot be carried to another host.
  async function call(url, { keyed, method = 'GET', body } = {}) {
    const headers = { accept: 'application/json' };
    if (keyed) headers['api-key'] = config.apiKey;
    if (body) headers['content-type'] = 'application/json';
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch (err) {
      return { ok: false, error: `Could not reach Parcel: ${err?.message ?? String(err)}` };
    }
    if (res.status === 401) return { ok: false, error: 'Parcel rejected the API key (HTTP 401).' };
    if (res.status === 429) {
      return { ok: false, error: 'Parcel rate limit hit (HTTP 429): 20 listings an hour, 20 additions a day.' };
    }
    let data;
    try {
      data = await res.json();
    } catch {
      return { ok: false, error: `Parcel's reply was not JSON (HTTP ${res.status}).` };
    }
    if (!res.ok) return { ok: false, error: `Parcel returned HTTP ${res.status}.` };
    return { ok: true, data };
  }

  async function loadCarriers() {
    if (carriers && now() - carriers.at < CARRIERS_TTL_MS) return { ok: true, list: carriers.list };
    const r = await call(CARRIERS_URL, { keyed: false });
    if (!r.ok) return { ok: false, error: `Could not load Parcel's carrier list: ${r.error}` };
    if (!r.data || typeof r.data !== 'object' || Array.isArray(r.data)) {
      return { ok: false, error: "Could not load Parcel's carrier list: unexpected format." };
    }
    carriers = { at: now(), list: r.data };
    return { ok: true, list: r.data };
  }

  const carrierName = (list, code) => {
    const name = list?.[code]?.name;
    return typeof name === 'string' && name ? name : code;
  };

  function shapeDelivery(d, list, maxEvents) {
    const events = Array.isArray(d.events) ? d.events : [];
    const out = {
      description: d.description,
      tracking_number: d.tracking_number,
      carrier: carrierName(list, d.carrier_code),
      carrier_code: d.carrier_code,
      status: STATUS_LABELS[d.status_code] ?? `unknown (${d.status_code})`,
      status_code: d.status_code,
    };
    for (const k of ['date_expected', 'date_expected_end', 'extra_information']) if (d[k]) out[k] = d[k];
    if (Number.isFinite(d.timestamp_expected)) out.expected_at = new Date(d.timestamp_expected * 1000).toISOString();
    if (Number.isFinite(d.timestamp_expected_end)) {
      out.expected_end_at = new Date(d.timestamp_expected_end * 1000).toISOString();
    }
    out.event_count = events.length;
    out.events = events.slice(0, maxEvents);
    return out;
  }

  async function listDeliveries({ filter_mode = 'recent', max_events = 3 } = {}) {
    if (config.missing.length) return notConfigured;
    if (!FILTER_MODES.includes(filter_mode)) {
      return { ok: false, error: 'filter_mode must be "active" (in progress) or "recent" (in progress and recently completed).' };
    }
    const maxEvents = Number.isInteger(max_events) && max_events >= 0 ? max_events : 3;

    let entry = listings.get(filter_mode);
    let cached = true;
    if (!entry || now() - entry.at >= DELIVERIES_TTL_MS) {
      if (!budgets.deliveries.limiter.take()) {
        return { ok: false, error: `This server has used Parcel's limit of ${max.deliveries} listings an hour. Try again later.` };
      }
      const r = await call(`${API_BASE}/deliveries/?filter_mode=${filter_mode}`, { keyed: true });
      if (!r.ok) return r;
      if (!r.data?.success) return { ok: false, error: `Parcel refused the listing: ${r.data?.error_message || 'no reason given'}` };
      entry = { at: now(), deliveries: Array.isArray(r.data.deliveries) ? r.data.deliveries : [] };
      listings.set(filter_mode, entry);
      cached = false;
    }
    const c = await loadCarriers(); // names only; codes are shown if this fails
    return {
      ok: true,
      filter_mode,
      count: entry.deliveries.length,
      deliveries: entry.deliveries.map((d) => shapeDelivery(d, c.ok ? c.list : null, maxEvents)),
      cached,
      cache_age_seconds: Math.round((now() - entry.at) / 1000),
      note: 'Parcel serves its own cached view; a listing never asks a carrier for fresh data.',
      rate_limit: budget('deliveries'),
    };
  }

  async function addDelivery(args = {}) {
    if (config.missing.length) return notConfigured;
    const body = {
      tracking_number: trimmed(args.tracking_number),
      carrier_code: trimmed(args.carrier_code).toLowerCase(),
      description: trimmed(args.description),
      language: (trimmed(args.language) || 'en').toLowerCase(),
      send_push_confirmation: args.send_push_confirmation === true,
    };
    const postcode = trimmed(args.postcode);
    const email = trimmed(args.email);
    if (!body.tracking_number) return { ok: false, error: 'tracking_number is empty.' };
    if (!body.description) return { ok: false, error: 'description is empty.' };
    if (!/^[a-z]{2}$/.test(body.language)) return { ok: false, error: 'language must be a two-letter ISO 639-1 code, such as "en".' };
    if (email && !EMAIL.test(email)) return { ok: false, error: `"${email}" is not an email address.` };

    const c = await loadCarriers();
    if (!c.ok) return { ok: false, error: `${c.error} The carrier could not be checked, so nothing was added.` };
    const carrier = c.list[body.carrier_code];
    if (!carrier) {
      return { ok: false, error: `"${body.carrier_code}" is not a Parcel carrier code. Use search_carriers to find it, or "pholder" for a placeholder.` };
    }
    const name = carrierName(c.list, body.carrier_code);
    const needs = EXTRA_REQUIRED[carrier.extra_required];
    if (needs === 'postcode' && !postcode) return { ok: false, error: `${name} requires a postcode; pass postcode.` };
    if (needs === 'email' && !email) return { ok: false, error: `${name} requires an email; pass email.` };
    if (postcode) body.postcode = postcode;
    if (email) body.email = email;

    if (!budgets.add.limiter.take()) {
      return { ok: false, error: `This server has used Parcel's limit of ${max.add} additions a day. Try again tomorrow.` };
    }
    const r = await call(`${API_BASE}/add-delivery/`, { keyed: true, method: 'POST', body });
    if (!r.ok) return { ...r, rate_limit: budget('add') };
    if (!r.data?.success) {
      return { ok: false, error: `Parcel did not add it: ${r.data?.error_message || 'no reason given'}`, rate_limit: budget('add') };
    }
    listings.clear();
    return {
      ok: true,
      added: {
        tracking_number: body.tracking_number,
        carrier: name,
        carrier_code: body.carrier_code,
        description: body.description,
      },
      note: 'Parcel shows "No data available" for it until its next update cycle reaches it.',
      rate_limit: budget('add'),
    };
  }

  async function searchCarriers({ query = '', limit = 25 } = {}) {
    const c = await loadCarriers();
    if (!c.ok) return c;
    const needle = trimmed(query).toLowerCase();
    const all = Object.entries(c.list)
      .map(([code, info]) => ({ code, info, name: carrierName(c.list, code) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const matches = all.filter(({ code, info, name }) => !needle || [code, name, ...Object.values(info?.name_variations ?? {})]
      .some((h) => typeof h === 'string' && h.toLowerCase().includes(needle)));
    const n = Number.isInteger(limit) && limit > 0 ? limit : 25;
    const carriersOut = matches.slice(0, n).map(({ code, info, name }) => {
      const out = { code, name };
      if (info?.extra_required) out.requires = EXTRA_REQUIRED[info.extra_required] ?? 'extra information (unspecified)';
      return out;
    });
    return { ok: true, query: needle, total: matches.length, count: carriersOut.length, carriers: carriersOut };
  }

  return { listDeliveries, addDelivery, searchCarriers, budget };
}
