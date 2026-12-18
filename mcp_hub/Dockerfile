# mcp-hub, pinned by digest (https://github.com/ni-c/mcp-hub). Dependabot keeps
# the tag and digest current; the App version in config.yaml follows the tag.
FROM ghcr.io/ni-c/mcp-hub:0.13.4@sha256:99d5567db3ccc463611fa5c935c7188ffdb16477f801a0cc50e7803841e0c5c0

# Root for the install and for the entrypoint, which fixes ownership of the
# Supervisor-mounted /data and /config and then drops to `node` (uid 1000).
USER root

# MCP servers, installed at build time from servers/package-lock.json: every
# package, transitive ones included, at the exact version and integrity hash
# in the lockfile. No install scripts run. Owned by root, so the hub and its
# children (uid 1000) can't modify server code at runtime.
WORKDIR /opt/mcp-servers
COPY servers/package.json servers/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force \
    && ln -s /opt/mcp-servers/node_modules/.bin/imap-mcp /usr/local/bin/imap-mcp \
    && ln -s /opt/mcp-servers/node_modules/.bin/smtp-mcp /usr/local/bin/smtp-mcp \
    && ln -s /opt/mcp-servers/node_modules/.bin/caldav-mcp /usr/local/bin/caldav-mcp \
    && ln -s /opt/mcp-servers/node_modules/.bin/carddav-mcp /usr/local/bin/carddav-mcp

# sendblue-mcp and parcel-mcp live in this repo (servers/). They resolve the
# MCP SDK and zod from the node_modules installed above.
COPY servers/sendblue-mcp/ ./sendblue-mcp/
COPY servers/parcel-mcp/ ./parcel-mcp/
RUN chmod 0755 /opt/mcp-servers/sendblue-mcp/server.mjs /opt/mcp-servers/parcel-mcp/server.mjs \
    && ln -s /opt/mcp-servers/sendblue-mcp/server.mjs /usr/local/bin/sendblue-mcp \
    && ln -s /opt/mcp-servers/parcel-mcp/server.mjs /usr/local/bin/parcel-mcp
WORKDIR /app

COPY rootfs/ /
COPY mcp.json.example /opt/ha/mcp.json.example

# ENTRYPOINT ["tini", "--"] is inherited from the base image.
CMD ["node", "/opt/ha/run.mjs"]
