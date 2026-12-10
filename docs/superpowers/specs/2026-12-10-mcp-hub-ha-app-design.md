# mcp-hub as a Home Assistant App — Design

Date: 2026-12-10
Status: approved by user 2026-12-10

## Intent

Run [mcp-hub](https://mcp-hub.ni-c.de) on a Home Assistant OS install (Raspberry Pi, aarch64)
so MCP clients that can't spawn local processes (Claude on the web/phone, ChatGPT connectors)
can reach stdio MCP servers over HTTPS. The first sub-servers are two
[imap-mcp](https://imap-mcp.ni-c.de) instances: one for an iCloud mailbox, one for Gmail.

HA OS gives no direct Docker access, so mcp-hub is packaged as an HA **App** (formerly
"add-on") in a GitHub repository that is added under Settings → Apps → App store → Repositories.

## Goals

- Install mcp-hub from a GitHub App repository, no HA OS protection-mode changes.
- Ship `@ni-c/imap-mcp` inside the image, pinned, so it is not downloaded at runtime.
- Expose the hub at `https://mcp.voxability.com` through the existing Cloudflare Tunnel
  (Cloudflared app), which already carries `homeassistant.voxability.com`.
- Keep all secrets (hub password, IMAP app passwords) out of the repo.
- Two sub-servers: `imap-icloud` and `imap-gmail`, read-only by default.

## Non-goals (for now)

- Making the repo polished for other people (README for strangers, CI-built multi-arch
  images, versioned releases). Desired later; v1 should not block it.
- Other sub-servers beyond imap-mcp.
- mcp-hub's Docker sandbox mode (needs the Docker socket; not available/appropriate on HA OS).
- HA Ingress / sidebar panel.

## Anti-goals

- Hosting under a sub-path of `homeassistant.voxability.com`. mcp-hub documents
  `EXTERNAL_URL` as "no trailing path", has no base-path setting, and serves OAuth discovery
  at `/.well-known/…`, which on that host belongs to Home Assistant. A subdomain is required.
- Secrets committed to git or baked into the image.
- Runtime `npx -y` downloads (mcp-hub docs advise against them).
- Publishing the hub's port on the LAN when the proxy can reach it internally.

## Constraints

- HA OS 2025.11+ on Raspberry Pi, `aarch64`. Apps run on the Supervisor's `hassio` Docker
  network (172.30.32.0/23); Cloudflared and NPM are Apps on that network.
- mcp-hub image `ghcr.io/ni-c/mcp-hub` is published for `linux/amd64` and `linux/arm64`
  and contains Node, npx, uv/uvx, Python 3 and git, but no MCP servers. Runs as uid 1000
  (`node`), listens on port 80 in the image. Defaults: `CONFIG_PATH=/config/mcp.json`,
  `DATA_PATH=/data`.
- mcp-hub requires `EXTERNAL_URL` and `PASSWORD_HASH` (bcrypt). Reverse proxy must pass
  `Host` and `X-Forwarded-Proto`, overwrite `X-Forwarded-For`, disable buffering, and use
  read/send timeouts of ~330 s. `TRUSTED_PROXIES` must cover the proxy's source address.
- imap-mcp is stdio-only, one mailbox per process, configured only by env vars
  (`IMAP_HOST`, `IMAP_USER`, `IMAP_PASSWORD`, `IMAP_READ_ONLY` default `true`, …).
  Auth is password only: Gmail and iCloud both need app passwords.
- Public traffic arrives through the **Cloudflared app** (slug `9074a9fa_cloudflared`,
  hostname `9074a9fa-cloudflared`, currently 172.30.33.3), a locally-managed tunnel
  configured by App options: `external_hostname: homeassistant.voxability.com`,
  `additional_hosts: []`, `nginx_proxy_manager: true` (catch-all → NPM). NPM's
  `homeassistant.voxability.com` host only allows 172.30.33.0/24, i.e. the tunnel.
  TLS for visitors is Cloudflare's edge certificate; NPM's Let's Encrypt cert only
  covers the tunnel→NPM hop. The app creates the DNS record for each additional host.
- Cloudflare's proxy times out requests whose origin doesn't respond within 100 s
  (HTTP 524). A tunnel can't be DNS-only, so this limit is fixed. Most IMAP calls finish
  far sooner; accepted as a known limitation.

## Approaches considered

1. **Local App from a GitHub repo + subdomain (chosen).** Dockerfile `FROM` a pinned
   mcp-hub image, installs pinned imap-mcp; the Cloudflare Tunnel routes
   `mcp.voxability.com` to the App over the internal network. Supported, survives HA
   updates, shareable later.
2. **Sub-path on `homeassistant.voxability.com` with bearer tokens only.** Rejected: not
   supported by mcp-hub, conflicts with HA's own OAuth discovery, and Claude on the web
   needs OAuth.
3. **Portainer or similar to run raw containers.** Rejected: requires disabling HA OS
   protection mode.

The repo approach was picked by the user (2026-12-10), with the note that sharing the repo
with others is a likely later requirement.

## Design

### Repository layout

```
ha-mcp-hub/                     (GitHub repo; local working copy at /share/ha-mcp-hub)
├── repository.yaml             App repository metadata (name, url, maintainer)
├── README.md                   Short: what it is, how to add the repo, setup steps
├── docs/superpowers/specs/     This document
└── mcp_hub/                    The App
    ├── config.yaml             App manifest
    ├── build.yaml              Base image per arch (pinned mcp-hub tag/digest)
    ├── Dockerfile              FROM mcp-hub; npm install -g @ni-c/imap-mcp@<pinned>
    ├── run.sh (or run.mjs)     Entrypoint wrapper: options.json → env → exec mcp-hub
    ├── mcp.json.example        Seed config with imap-icloud / imap-gmail entries
    ├── DOCS.md                 Shown in the App's Documentation tab
    ├── CHANGELOG.md
    └── translations/en.yaml    Labels for options
```

### App manifest (`config.yaml`), key fields

- `arch: [aarch64, amd64]`, `init: false` (mcp-hub image has its own entrypoint; no s6).
- No `image:` key → Supervisor builds the Dockerfile locally on install/update.
- `map: [addon_config:rw]` → the App's own folder
  (`/addon_configs/<repo-hash>_mcp_hub/` on the host) mounts at `/config` in the container,
  which is exactly mcp-hub's default `CONFIG_PATH` directory. `mcp.json` lives there and is
  editable via Samba/SSH/File editor or by Claude Code in `/addon_configs`.
- `/data` (App persistent storage) is mcp-hub's `DATA_PATH` (OAuth clients, tokens, tool cache).
- `ports: {"80/tcp": null}` → not published on the host by default; the tunnel reaches
  it by the App's internal hostname. Users who proxy from elsewhere can set a host port in the UI.
- `options` / `schema`:
  - `external_url` (url, required) — e.g. `https://mcp.voxability.com`
  - `password` (password, required) — hub login password; hashed to bcrypt at startup
    (the image has Node; use bcryptjs or Python `bcrypt`/`crypt` as available) so users
    never deal with `htpasswd`.
  - `trusted_proxies` (str, default `172.30.32.0/23`)
  - `two_factor` (bool, default false) + `totp_secret` (password, optional)
  - `env` (list of `{name: str, value: password}`) — secrets referenced from `mcp.json`
    as `${NAME}`, e.g. `IMAP_ICLOUD_PASSWORD`, `IMAP_GMAIL_PASSWORD`.
  - `log_level`/extra env passthrough: builder's call; keep minimal.

### Entrypoint wrapper

1. Read `/data/options.json`.
2. Export `EXTERNAL_URL`, `TRUSTED_PROXIES`, `PASSWORD_HASH` (computed), `TWO_FACTOR`,
   `TOTP_SECRET`, and each `env[]` pair. Validate env names (`^[A-Z_][A-Z0-9_]*$`).
3. If `/config/mcp.json` does not exist, copy `mcp.json.example` there and log that it was
   seeded and must be edited.
4. `exec` the mcp-hub image's original entrypoint/cmd (builder: inspect the base image with
   `docker inspect` / the mcp-hub Dockerfile and replicate exactly).

Never log secret values.

### Seed `mcp.json`

Two stdio servers using the globally installed `imap-mcp` binary (not npx):

- `imap-icloud`: `IMAP_HOST=imap.mail.me.com`, port 993, implicit TLS,
  `IMAP_USER` = iCloud address, `IMAP_PASSWORD=${IMAP_ICLOUD_PASSWORD}`,
  `IMAP_ALLOW_TOOLS=essential`.
- `imap-gmail`: `IMAP_HOST=imap.gmail.com`, port 993, implicit TLS,
  `IMAP_USER` = Gmail address, `IMAP_PASSWORD=${IMAP_GMAIL_PASSWORD}`,
  `IMAP_ALLOW_TOOLS=essential`.
- `IMAP_READ_ONLY` left at its default (`true`). `denyTools: ["delete_messages"]` on both
  as belt-and-braces.

Note: mcp-hub fails the whole config if a `${VAR}` is undefined, so the seed file and the
default options must agree, and DOCS.md must say so.

### Public routing (Cloudflared App options — not part of the repo)

Route the tunnel **directly to the App**, skipping NPM: NPM would add nothing here
(TLS is at Cloudflare's edge, and cloudflared does not buffer responses), and going
direct avoids a second hop that would overwrite the client IP.

- Add to the Cloudflared App's `additional_hosts`:
  `{hostname: mcp.voxability.com, service: http://<app-hostname>:80}`, where the
  hostname is the App's Supervisor hostname (`<repo-hash>-mcp-hub`, shown by
  `ha_get_app`). Restart Cloudflared; it creates the `mcp` DNS record.
- Claude makes this change via the HA API after the App is running, with the user's OK
  (it restarts the tunnel, briefly dropping remote access to HA).
- Client IP: Cloudflare's edge sets `X-Forwarded-For`/`CF-Connecting-IP` and cloudflared
  passes them through. `TRUSTED_PROXIES` defaults to `172.30.32.0/23` (covers cloudflared,
  whose IP can change across restarts). Builder: verify in mcp-hub's logs that real client
  IPs appear, not 172.30.33.x; if not, document the fix.
- Rollback: remove the `additional_hosts` entry and restart Cloudflared.

### Connecting clients

- Claude (web/desktop/phone): add a custom connector at
  `https://mcp.voxability.com/hub` (all sub-servers via meta-tools) or
  `https://mcp.voxability.com/imap-gmail/mcp` per server; log in with the hub password.
- Non-OAuth clients: `docker exec` is not available on HA OS, so API tokens are minted by
  running `node /app/dist/admin.js tokens create …` inside the App container. Builder:
  find the simplest path (e.g. an App option/one-shot flag, or document using the
  SSH app with protection mode off). Low priority for v1; OAuth covers Claude.

### Secrets setup (user)

- Gmail: 2-Step Verification on, create an app password.
- iCloud: appleid.apple.com → App-Specific Passwords.
- Enter both in the App's `env` option; addresses go in `mcp.json`.

## Verification

- App builds and starts on aarch64; log shows mcp-hub listening and both sub-servers
  connected (ping OK).
- `https://mcp.voxability.com/livez` returns `{"status":"ok"}` via the tunnel.
- `https://homeassistant.voxability.com` still works after the Cloudflared restart.
- `/.well-known/oauth-authorization-server` returns metadata with
  `issuer = https://mcp.voxability.com`.
- Claude custom connector completes OAuth login and `list_mailboxes` works on both accounts.
- Restart and App update preserve `/config/mcp.json` and `/data` (tokens survive).

## Decisions made by Claude (open to correction)

- Repo `github.com/mishagray/ha-mcp-hub` (owner confirmed by user), local working copy `/share/ha-mcp-hub`. Commits use the GitHub noreply address, not a personal email.
- Repo **public** on GitHub: HA's App store adds public repos without credentials, and
  nothing secret lives in the repo. (Private is possible but needs a token in the repo URL.)
- Build on device (no `image:` key) for v1; CI-built GHCR images are the step to take when
  sharing with others.
- Plain password option hashed at startup, instead of asking users for a bcrypt hash.
- Port not published; the tunnel reaches the App over the internal network, bypassing NPM.
- Both mailboxes read-only, `essential` tool preset.

## Left to the builder

- Exact pinned versions/digests of mcp-hub and imap-mcp (current releases at build time;
  mcp-hub docs examples pin 0.10.0 while the site shows 0.13.x — use the latest release).
- How to bcrypt-hash inside the image with what's already there.
- The base image's exact entrypoint/cmd to `exec`.
- Wording of DOCS.md/README.

## Who does what

- **Claude:** writes the repo, commits, pushes (once GitHub access exists), installs the
  App and sets its options via the HA API, seeds/edits `mcp.json`, changes the Cloudflared
  option (with the user's OK), verifies `/livez` and OAuth metadata.
- **User:** sets up GitHub access, creates the Gmail and iCloud app passwords and enters
  them in the App options (so they never pass through Claude), adds the repo in the App
  store if the API can't, completes the Claude connector login.
- The plan ends at a working end-to-end connection.
