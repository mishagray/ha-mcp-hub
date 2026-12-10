# mcp-hub, pinned by digest (https://github.com/ni-c/mcp-hub)
FROM ghcr.io/ni-c/mcp-hub:0.13.4@sha256:99d5567db3ccc463611fa5c935c7188ffdb16477f801a0cc50e7803841e0c5c0

# Root for the install and for the entrypoint, which fixes ownership of the
# Supervisor-mounted /data and /config and then drops to `node` (uid 1000).
USER root

# MCP servers are installed at build time, pinned; never fetched at runtime.
RUN npm install -g @ni-c/imap-mcp@0.9.0 && npm cache clean --force

COPY rootfs/ /
COPY mcp.json.example /opt/ha/mcp.json.example

# ENTRYPOINT ["tini", "--"] is inherited from the base image.
CMD ["node", "/opt/ha/run.mjs"]
