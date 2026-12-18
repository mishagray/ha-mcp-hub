# MCP Hub

Runs [mcp-hub](https://mcp-hub.ni-c.de) inside Home Assistant OS. mcp-hub serves
stdio MCP servers over HTTPS with OAuth sign-in, so clients that can't start local
processes (Claude on the web and phone, ChatGPT connectors) can use them.

The image includes [imap-mcp](https://imap-mcp.ni-c.de) (read mail) and
[smtp-mcp](https://smtp-mcp.ni-c.de) (send mail, off unless you enable it) and
[caldav-mcp](https://caldav-mcp.ni-c.de) (CalDAV calendars) and
[carddav-mcp](https://carddav-mcp.ni-c.de) (CardDAV address books), plus two
small servers in this repo: `sendblue-mcp`, which sends text messages through
[Sendblue](https://sendblue.com) to an allowlist of numbers, and `parcel-mcp`,
which lists and adds deliveries in the [Parcel](https://parcelapp.net) app.

iCloud calendars and contacts redirect to a per-account host
(`pNN-caldav.icloud.com` / `pNN-contacts.icloud.com`), and neither server follows
redirects. Use that host as the URL; the error message names it. Exact
versions are in [`servers/package.json`](https://github.com/mishagray/ha-mcp-hub/blob/main/mcp_hub/servers/package.json).
The starter config defines two mailboxes: `imap-icloud` and `imap-gmail`.

## Requirements

- Its **own** hostname, e.g. `mcp.example.com`. mcp-hub can't run under a sub-path
  of another site, because its OAuth endpoints live at the root of the domain.
- A way to reach the App from the internet over HTTPS. The Cloudflared App and the
  Nginx Proxy Manager App both work.

## Setup

1. **App passwords.** imap-mcp signs in with a password, not OAuth.
   - Gmail: turn on 2-Step Verification, then create an app password at
     <https://myaccount.google.com/apppasswords>.
   - iCloud: <https://account.apple.com> → Sign-In and Security →
     App-Specific Passwords.
2. **App options** (Configuration tab):
   - `external_url`: e.g. `https://mcp.example.com`.
   - `password`: the password you'll sign in to the hub with.
   - `env`: fill `IMAP_ICLOUD_PASSWORD` and `IMAP_GMAIL_PASSWORD` with the app
     passwords.
3. **Start the App once.** It creates `mcp.json` in this App's folder under
   `/addon_configs/` (reachable with the Samba, SSH or File editor Apps).
4. **Edit `mcp.json`:** set `IMAP_USER` for each mailbox to your address. Remove a
   server you don't use. Restart the App.

### `${NAME}` references

`mcp.json` reads secrets from the `env` option as `${NAME}`. mcp-hub **rejects the
whole config** if any `${NAME}` has no `env` entry. The App's log prints a warning
for each missing one at startup.

To add another server, its package has to be in the image: add it to
`mcp_hub/servers/package.json` in the repository (exact version) and regenerate the
lockfile. Servers are never downloaded at runtime (no `npx`).

### Mail access

Both mailboxes start read-only, with imap-mcp's `essential` tool set and
`delete_messages` blocked. To allow moving and flagging messages, set
`"IMAP_READ_ONLY": "false"` in that server's `env` in `mcp.json`. Saving drafts also
needs `save_draft` added to `IMAP_ALLOW_TOOLS`. imap-mcp never
sends mail.

### Text messages (Sendblue)

`sendblue-mcp` has two tools: `list_allowed_numbers` and `send_text`. It sends
plain text only, with no media, callbacks or group messages, and only to numbers
on `SENDBLUE_ALLOWED_NUMBERS`. There is no wildcard and the model can't add
numbers. It sends at most `SENDBLUE_MAX_PER_HOUR` texts an hour (default 20).
Add your Sendblue API key and secret as `SENDBLUE_API_KEY_ID` and
`SENDBLUE_API_SECRET_KEY` under **Secrets** on the Configuration tab, then:

```json
"sendblue": {
  "command": "sendblue-mcp",
  "env": {
    "SENDBLUE_API_KEY_ID": "${SENDBLUE_API_KEY_ID}",
    "SENDBLUE_API_SECRET_KEY": "${SENDBLUE_API_SECRET_KEY}",
    "SENDBLUE_ALLOWED_NUMBERS": "+14155550123",
    "SENDBLUE_FROM_NUMBER": "+14155550100"
  }
}
```

`SENDBLUE_FROM_NUMBER` is required. It is your Sendblue line, shown in the Sendblue
dashboard or by `sendblue lines`. Sendblue doesn't answer a send without it.

### Deliveries (Parcel)

`parcel-mcp` has three tools: `list_deliveries`, `add_delivery` and
`search_carriers`. It needs Parcel premium and an API key from
web.parcelapp.net; add it as `PARCEL_API_KEY` under **Secrets** on the
Configuration tab, then:

```json
"parcel": {
  "command": "parcel-mcp",
  "env": { "PARCEL_API_KEY": "${PARCEL_API_KEY}" }
}
```

Parcel allows 20 listings an hour and 20 additions a day, failed ones included,
and sends no counter, so the server counts its own use and refuses before
Parcel would. Listings are cached for 3 minutes. `add_delivery` checks the
carrier code, and any postcode or email the carrier needs, before it spends a
request. `search_carriers` uses Parcel's public carrier list and works without
a key. To require an unlock before adding, put `add_delivery` in the server's
`unlock` tools.

## Reaching it from the internet

### Cloudflared App (Cloudflare Tunnel)

Add an entry under **Additional Hosts** in the Cloudflared App's options:

```yaml
- hostname: mcp.example.com
  service: http://<this-app-hostname>:80
```

`<this-app-hostname>` is shown on this App's Info page, as the hostname, e.g.
`abcd1234-mcp-hub`. Restart Cloudflared, which creates the DNS record.

Cloudflare's proxy ends any request whose response takes longer than **100
seconds**. Most mail calls finish far sooner.

### Nginx Proxy Manager

Forward to `<this-app-hostname>` port `80`. In the Advanced tab, add:

```
proxy_buffering off;
proxy_cache off;
proxy_read_timeout 330s;
proxy_send_timeout 330s;
client_max_body_size 1m;
```

## Connecting clients

- Every server through one endpoint: `https://mcp.example.com/hub`
- One server: `https://mcp.example.com/imap-gmail/mcp`

In Claude, add a custom connector with one of these URLs and sign in with the hub
password.

Long-lived API tokens (`admin.js tokens create`) aren't exposed in this version.
Use OAuth sign-in instead.

## Options

| Option | Default | Meaning |
|---|---|---|
| `external_url` | — | Public base URL, with no path |
| `password` | — | Hub sign-in password, hashed with bcrypt at startup |
| `trusted_proxies` | `172.30.32.0/23` | IPs/CIDRs allowed to set `X-Forwarded-*`. The default covers other Apps. |
| `two_factor` / `totp_secret` | off | Require a TOTP code at sign-in |
| `env` | two IMAP entries | Secrets available to `mcp.json` as `${NAME}` |

## Updates

Everything in the image is pinned: the mcp-hub base image by digest, and every MCP
server package (including its dependencies) in `servers/package-lock.json`.
Dependabot opens a pull request when a new version is released, and a workflow adds
an App version bump to it. Once that is merged, Home Assistant offers the update.
Updating rebuilds the image on your device and keeps `mcp.json` and the hub's data.
