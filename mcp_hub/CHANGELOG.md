# Changelog

## 0.13.4-8

- build(deps): Bump @modelcontextprotocol/server from 2.5.0 to 2.6.0 in /mcp_hub/servers

## 0.13.4-7

- Add parcel-mcp 0.1.0 (this repo): list deliveries, add a tracking number and search carriers in the Parcel app, through Parcel's API (premium). Checks the carrier and required postcode or email before adding, caches listings for 3 minutes, and counts Parcel's limits locally.

## 0.13.4-6

- sendblue-mcp 0.1.1: `SENDBLUE_FROM_NUMBER` is now required. Sendblue requires it, and a send without it timed out instead of failing.

## 0.13.4-5

- Add sendblue-mcp 0.1.0 (this repo): send plain-text messages through Sendblue to an allowlist of numbers, with an hourly cap.

## 0.13.4-4

- Add carddav-mcp 0.2.0.

## 0.13.4-3

- Add caldav-mcp 0.2.2.

## 0.13.4-2

- Add smtp-mcp 0.3.0. MCP servers are now installed from a lockfile (servers/package-lock.json); Dependabot keeps them and the mcp-hub image up to date.

## 0.13.4-1

- Initial release: mcp-hub 0.13.4 with imap-mcp 0.9.0.
