# mcp-hub Home Assistant App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A public GitHub App repository (`mishagray/ha-mcp-hub`) that installs mcp-hub with imap-mcp on HA OS, reachable at `https://mcp.voxability.com` through the existing Cloudflare Tunnel.

**Architecture:** The App's Dockerfile extends the pinned mcp-hub image and adds pinned imap-mcp. A small Node entrypoint (as root) turns `/data/options.json` into mcp-hub env vars, seeds `/config/mcp.json`, fixes ownership of `/data` and `/config`, then `process.execve`s `setpriv` to drop to `node` and run the hub under the image's tini. Routing is a Cloudflared App option, not repo code.

**Tech Stack:** HA App manifest (YAML), Docker, Node 26 ESM (tests with `node --test`, Node ≥24 locally), bcryptjs (already in the mcp-hub image at `/app/node_modules/bcryptjs`).

**Spec:** `docs/superpowers/specs/2026-12-10-mcp-hub-ha-app-design.md`

## Global Constraints

- Base image: `ghcr.io/ni-c/mcp-hub:0.13.4@sha256:99d5567db3ccc463611fa5c935c7188ffdb16477f801a0cc50e7803841e0c5c0`
- imap-mcp: `npm install -g @ni-c/imap-mcp@0.9.0` (binary `imap-mcp`); never `npx` at runtime.
- Base image facts: `ENTRYPOINT ["tini","--"]`, `CMD ["node","dist/index.js"]`, `WORKDIR /app`, `USER node` (uid/gid 1000), `PORT=80`, `CONFIG_PATH=/config/mcp.json`, `DATA_PATH=/data`.
- `arch: [aarch64, amd64]`, `init: false`, no `image:` key, `map: [addon_config:rw]`, `ports: {"80/tcp": null}`.
- Defaults: `trusted_proxies: 172.30.32.0/23`; both IMAP servers `IMAP_ALLOW_TOOLS=essential`, `denyTools: ["delete_messages"]`, `IMAP_READ_ONLY` unset (default true).
- Never log secret values (password, TOTP secret, env values).
- Commits end with the session's Co-Authored-By / Claude-Session trailer.

## Review Focus

1. `external_url` with a trailing slash or a path (`https://mcp.voxability.com/` or `/hub`) → slash stripped; a path is a startup error naming the option (hub requires "no trailing path").
2. An `env` entry whose name collides with a hub-managed var (`EXTERNAL_URL`, `PASSWORD_HASH`, `TRUSTED_PROXIES`, `TWO_FACTOR`, `TOTP_SECRET`, `PORT`, `CONFIG_PATH`, `DATA_PATH`) or duplicates another entry → startup error naming the entry.
3. `mcp.json` references `${VAR}` that no `env` entry defines (hub would reject the whole config) → entrypoint logs a warning naming each missing var before starting.
4. Existing `/config/mcp.json` on restart/update → never overwritten by the seed.
5. `two_factor: true` without `totp_secret` → startup error, not a hub that silently can't log in.

---

### Task 1: Options → environment library

**Files:**
- Create: `mcp_hub/rootfs/opt/ha/options.mjs`
- Test: `test/options.test.mjs`

**Interfaces:**
- Produces:
  - `buildHubEnv(options: object, hashPassword: (pw: string) => string) => Record<string,string>` — returns only the vars to add (caller merges with `process.env`). Keys: `EXTERNAL_URL`, `PASSWORD_HASH`, `TRUSTED_PROXIES`, `TWO_FACTOR` (`"totp"` or `"off"`), `TOTP_SECRET` (only when 2FA), plus each `env[].name → env[].value`. Throws `Error` with a message naming the option on invalid input.
  - `missingVars(mcpJsonText: string, env: Record<string,string>) => string[]` — sorted unique `${NAME}` references in the text not present in `env`.
  - `HUB_MANAGED: string[]` — the reserved names from Review Focus 2.

- [ ] **Step 1: Write failing tests** (`node:test` + `node:assert/strict`), with `const hash = pw => 'H:' + pw`:
  - `basic`: `{external_url:'https://mcp.voxability.com', password:'pw', trusted_proxies:'172.30.32.0/23', two_factor:false, env:[{name:'IMAP_GMAIL_PASSWORD', value:'x'}]}` → deepEqual `{EXTERNAL_URL:'https://mcp.voxability.com', PASSWORD_HASH:'H:pw', TRUSTED_PROXIES:'172.30.32.0/23', TWO_FACTOR:'off', IMAP_GMAIL_PASSWORD:'x'}`.
  - `trailing slash stripped`: `external_url:'https://mcp.voxability.com/'` → `EXTERNAL_URL === 'https://mcp.voxability.com'`.
  - `path rejected`: `external_url:'https://x.example/hub'` throws `/external_url/`.
  - `non-https rejected`: `'http://x.example'` throws `/external_url/`.
  - `empty password rejected`: throws `/password/`.
  - `2fa`: `two_factor:true, totp_secret:'S'` → `TWO_FACTOR:'totp', TOTP_SECRET:'S'`; `two_factor:true` without secret throws `/totp_secret/`.
  - `reserved env name`: `env:[{name:'PORT', value:'1'}]` throws `/PORT/`.
  - `bad env name`: `env:[{name:'imap-pw', value:'1'}]` throws `/imap-pw/`.
  - `duplicate env name`: two `IMAP_X` entries throw `/IMAP_X/`.
  - `empty env value allowed` (value `''` kept as `''`, so a not-yet-filled password doesn't crash; `missingVars` won't flag it).
  - `missingVars`: text `'{"a":"${A}","b":"${B}","c":"${A}"}'`, env `{A:'1'}` → `['B']`.
- [ ] **Step 2:** `node --test test/` → FAIL (module not found).
- [ ] **Step 3:** Implement in `mcp_hub/rootfs/opt/ha/options.mjs` (ESM, no dependencies). URL check via `new URL()`: protocol `https:`, pathname `/` only, no search/hash; output `origin`. Env name regex `^[A-Z_][A-Z0-9_]*$`. `missingVars` regex `/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g`.
- [ ] **Step 4:** `node --test test/` → all PASS.
- [ ] **Step 5:** Commit `feat: options-to-env mapping for the mcp-hub App`.

### Task 2: Entrypoint

**Files:**
- Create: `mcp_hub/rootfs/opt/ha/run.mjs`, `mcp_hub/rootfs/opt/ha/seed.mjs`
- Test: `test/seed.test.mjs`

**Interfaces:**
- Consumes: `buildHubEnv`, `missingVars` from Task 1.
- Produces: `seedConfig(configPath: string, examplePath: string) => boolean` (true if it copied; never overwrites). `run.mjs` is the container command; no exports.

- [ ] **Step 1: Failing tests** in a `fs.mkdtempSync` dir: `seedConfig` copies when target missing (returns true, contents equal example); returns false and leaves an existing target byte-identical; creates the parent directory if missing.
- [ ] **Step 2:** `node --test test/` → FAIL.
- [ ] **Step 3:** Implement `seedConfig` (`fs.copyFileSync` with `COPYFILE_EXCL`, catch `EEXIST` → false).
- [ ] **Step 4:** Implement `run.mjs` (runs as root), in order:
  1. Read `/data/options.json`; `buildHubEnv(options, pw => bcrypt.hashSync(pw, 10))` with `bcrypt` = `createRequire('/app/package.json')('bcryptjs')`. On throw: `console.error('[mcp-hub app] config error: ' + msg)`, exit 1.
  2. `seedConfig('/config/mcp.json', '/opt/ha/mcp.json.example')`; if seeded, log that it must be edited (path as seen on host: `/addon_configs/<slug>/mcp.json`).
  3. For each `missingVars(read('/config/mcp.json'), env)` log a warning naming it.
  4. `chown -R 1000:1000 /data /config` (`fs.chownSync` walk, or `execFileSync('chown', ['-R','1000:1000','/data','/config'])`).
  5. Log a one-line summary with no secrets (external URL, trusted proxies, 2FA on/off, env names only).
  6. `process.chdir('/app')`; `process.execve('/usr/bin/setpriv', ['setpriv','--reuid=1000','--regid=1000','--init-groups','--inh-caps=-all','node','dist/index.js'], {...process.env, ...env, HOME:'/home/node'})`.
- [ ] **Step 5:** `node --test test/` → PASS; `node --check mcp_hub/rootfs/opt/ha/run.mjs` → no output.
- [ ] **Step 6:** Commit `feat: App entrypoint (options, seed config, drop privileges)`.

### Task 3: App packaging and repository metadata

**Files:**
- Create: `repository.yaml`, `README.md`, `mcp_hub/config.yaml`, `mcp_hub/Dockerfile`, `mcp_hub/mcp.json.example`, `mcp_hub/translations/en.yaml`, `mcp_hub/DOCS.md`, `mcp_hub/CHANGELOG.md`, `test/package.test.py`, `.gitignore`

**Interfaces:**
- Consumes: `run.mjs` path `/opt/ha/run.mjs`, example path `/opt/ha/mcp.json.example`.

- [ ] **Step 1: Failing test** `test/package.test.py` (python3 + PyYAML, `unittest`): `config.yaml` parses; has `slug: mcp_hub`, `init: false`, `arch` ⊇ `[aarch64, amd64]`, no `image` key, `addon_config:rw` in `map`; every key in `options` appears in `schema`; `mcp.json.example` parses as JSON with servers `imap-icloud`, `imap-gmail`, each `command == 'imap-mcp'`, `env.IMAP_ALLOW_TOOLS == 'essential'`, `denyTools == ['delete_messages']`, no `IMAP_READ_ONLY`; every `${VAR}` in the example is a `name` in `options.env`; `Dockerfile` contains the pinned digest from Global Constraints and `@ni-c/imap-mcp@0.9.0`; `repository.yaml` url is `https://github.com/mishagray/ha-mcp-hub`.
- [ ] **Step 2:** `python3 test/package.test.py` → FAIL.
- [ ] **Step 3:** Write the files:
  - `config.yaml`: `name: MCP Hub`, `version: 0.13.4-1`, `slug: mcp_hub`, `description`, `url`, `startup: application`, `boot: auto`, fields from Global Constraints. `options: {external_url: "", password: "", trusted_proxies: "172.30.32.0/23", two_factor: false, env: [{name: IMAP_ICLOUD_PASSWORD, value: ""}, {name: IMAP_GMAIL_PASSWORD, value: ""}]}`. `schema: {external_url: url, password: password, trusted_proxies: str, two_factor: bool, totp_secret: "password?", env: [{name: "match(^[A-Z_][A-Z0-9_]*$)", value: "password?"}]}`.
  - `Dockerfile`: `FROM <pinned image>`; `USER root`; `RUN npm install -g @ni-c/imap-mcp@0.9.0 && npm cache clean --force`; `COPY rootfs/ /`; `COPY mcp.json.example /opt/ha/mcp.json.example`; `CMD ["node","/opt/ha/run.mjs"]` (ENTRYPOINT tini inherited; stays root until execve).
  - `mcp.json.example`: `{"mcpServers": {...}}` with the two servers per the spec (`IMAP_HOST` `imap.mail.me.com` / `imap.gmail.com`, `IMAP_PORT` `"993"`, `IMAP_USER` placeholders `you@icloud.com` / `you@gmail.com`, `IMAP_PASSWORD` `${IMAP_ICLOUD_PASSWORD}` / `${IMAP_GMAIL_PASSWORD}`).
  - `translations/en.yaml`: name + description for each option.
  - `DOCS.md`: setup (app passwords, options, editing `mcp.json`, Cloudflare Tunnel additional host example, connector URLs `/hub` and `/<name>/mcp`), the `${VAR}` rule, 100 s Cloudflare limit, API tokens not supported in v1.
  - `README.md`: one paragraph + "Add repository" button/link + pointer to DOCS.md. `CHANGELOG.md`: `0.13.4-1` initial. `repository.yaml`: name, url, maintainer `mishagray`. `.gitignore`: `node_modules/`, `__pycache__/`.
- [ ] **Step 4:** `python3 test/package.test.py && node --test test/` → PASS.
- [ ] **Step 5:** Commit `feat: HA App packaging for mcp-hub with imap-mcp`.

### Task 4: Publish

- [ ] **Step 1:** `gh repo create mishagray/ha-mcp-hub --public --source /share/ha-mcp-hub --push --description "Home Assistant App: mcp-hub with imap-mcp"`.
- [ ] **Step 2:** `gh repo view mishagray/ha-mcp-hub --json url,visibility` → public; `git status` clean, `main` tracks `origin/main`.

### Task 5: Install and configure on HA (end-to-end)

- [ ] **Step 1:** Add repository `https://github.com/mishagray/ha-mcp-hub` to the App store (HA API via `ha_manage_app` if it supports repositories; else user: Settings → Apps → App store → ⋮ → Repositories).
- [ ] **Step 2:** Install `mcp_hub` (builds on the Pi; expect several minutes). Read its slug/hostname with `ha_get_app`.
- [ ] **Step 3:** Set `external_url: https://mcp.voxability.com` via API. User enters `password` and the two IMAP app passwords in the App's Configuration tab (secrets never pass through Claude).
- [ ] **Step 4:** Start once to seed `mcp.json`; edit `/addon_configs/<slug>/mcp.json` with the user's real iCloud and Gmail addresses; restart.
- [ ] **Step 5:** Logs show the summary line, no missing-var warnings, hub listening, both servers up. Expected failure mode to check: permission errors on `/data` → Task 2 step 4.4.
- [ ] **Step 6:** With the user's OK, add `{hostname: mcp.voxability.com, service: http://<app-hostname>:80}` to Cloudflared `additional_hosts`, restart Cloudflared.
- [ ] **Step 7:** Verify: `curl -s https://mcp.voxability.com/livez` → `{"status":"ok"}`; `curl -s https://mcp.voxability.com/.well-known/oauth-authorization-server` → `issuer` is `https://mcp.voxability.com`; `curl -sI https://homeassistant.voxability.com` → 200/302 as before.
- [ ] **Step 8:** User adds Claude custom connector `https://mcp.voxability.com/hub`, logs in, runs `list_mailboxes` on both. Check hub logs show a real client IP, not 172.30.33.x; if not, record the fix in DOCS.md and commit.
