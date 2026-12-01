FROM node:26.12.1-bookworm-slim
ENV PUPPETEER_SKIP_DOWNLOAD=true
RUN apt-get update && apt-get install -y --no-install-recommends chromium ca-certificates tini && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/openwa
RUN npm init -y && npm pkg set 'overrides.image-size=2.0.3' && npm install --omit=dev --save-exact @open-wa/wa-automate@5.14.1 @open-wa/integration-webhook@5.14.1 @open-wa/decrypt@5.14.1
RUN npm audit --omit=dev --json > /opt/openwa/npm-audit.json
COPY persistent-profile-patch.mjs ./
RUN node persistent-profile-patch.mjs /opt/openwa/node_modules/@open-wa/core/dist/index.cjs && node persistent-profile-patch.mjs /opt/openwa/node_modules/@open-wa/core/dist/index.mjs
COPY browser-args-patch.mjs ./
RUN node browser-args-patch.mjs /opt/openwa/node_modules/@open-wa/core
COPY state-bridge-patch.mjs ./
RUN node state-bridge-patch.mjs /opt/openwa/node_modules/@open-wa/core/dist/transport/assets/wapi.js
COPY decrypt-download-patch.mjs decrypt-download.cjs ./
RUN node decrypt-download-patch.mjs /opt/openwa/node_modules/@open-wa/decrypt
COPY api-lifetime-patch.mjs api-lifetime.cjs ./
RUN node api-lifetime-patch.mjs /opt/openwa/node_modules/@open-wa/api
COPY wa.config.mjs relay.mjs start.sh ./
RUN groupadd --gid 20002 openwa && useradd --uid 20002 --gid 20002 --home-dir /data --no-create-home --shell /usr/sbin/nologin openwa && mkdir -p /data && chown 20002:20002 /data
ENV HOME=/data TMPDIR=/tmp XDG_CACHE_HOME=/tmp/cache XDG_CONFIG_HOME=/tmp/config
USER 20002:20002
ENTRYPOINT ["/usr/bin/tini", "--", "/bin/sh", "/opt/openwa/start.sh"]
