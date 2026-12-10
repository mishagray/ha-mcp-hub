// Maps the Home Assistant App options (/data/options.json) to mcp-hub's environment.

export const HUB_MANAGED = [
  'EXTERNAL_URL',
  'PASSWORD_HASH',
  'TRUSTED_PROXIES',
  'TWO_FACTOR',
  'TOTP_SECRET',
  'PORT',
  'CONFIG_PATH',
  'DATA_PATH',
];

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

function normalizeExternalUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? ''));
  } catch {
    throw new Error(`external_url "${raw}" is not a valid URL (e.g. https://mcp.example.com)`);
  }
  if (url.protocol !== 'https:') {
    throw new Error(`external_url must start with https:// (got "${raw}")`);
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`external_url must not contain a path, query or fragment (got "${raw}"); mcp-hub must be served at the root of its own (sub)domain`);
  }
  return url.origin;
}

export function buildHubEnv(options, hashPassword) {
  const out = {};
  out.EXTERNAL_URL = normalizeExternalUrl(options.external_url);

  if (!options.password) {
    throw new Error('password is required (the hub login password)');
  }
  out.PASSWORD_HASH = hashPassword(options.password);

  out.TRUSTED_PROXIES = String(options.trusted_proxies ?? '');

  if (options.two_factor) {
    if (!options.totp_secret) {
      throw new Error('totp_secret is required when two_factor is enabled');
    }
    out.TWO_FACTOR = 'totp';
    out.TOTP_SECRET = options.totp_secret;
  } else {
    out.TWO_FACTOR = 'off';
  }

  const seen = new Set();
  for (const entry of options.env ?? []) {
    const name = entry?.name;
    if (!ENV_NAME.test(name ?? '')) {
      throw new Error(`env entry "${name}" is not a valid variable name (use A-Z, 0-9 and _)`);
    }
    if (HUB_MANAGED.includes(name)) {
      throw new Error(`env entry "${name}" is managed by the App; set it through its own option instead`);
    }
    if (seen.has(name)) {
      throw new Error(`env entry "${name}" is defined more than once`);
    }
    seen.add(name);
    out[name] = String(entry.value ?? '');
  }
  return out;
}

export function missingVars(mcpJsonText, env) {
  const names = new Set();
  for (const m of mcpJsonText.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
    if (!(m[1] in env)) names.add(m[1]);
  }
  return [...names].sort();
}
