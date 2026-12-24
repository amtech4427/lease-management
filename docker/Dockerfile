# syntax=docker/dockerfile:1.7
# One image for the web app, database updates and background jobs.
# Builds for linux/amd64 and linux/arm64. The build steps produce platform-independent
# files, so they run once on the build machine.

FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS ui-tools
WORKDIR /src
ENV NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY ui/package.json ui/
COPY ui/theme/package.json ui/theme/
RUN npm ci --no-audit --ignore-scripts -w ui -w ui/theme

# The OpenUI5 framework and our theme: slow, but cached until the theme or versions change.
FROM ui-tools AS framework
COPY ui/ui5.yaml ui/
COPY ui/theme ui/theme
COPY ui/webapp/manifest.json ui/webapp/
RUN cd ui && npx ui5 build --all --include-task=generateVersionInfo --dest /out \
 && cd /out/resources \
 && find . \( -name '*-dbg*' -o -name '*.map' -o -name '*.less' \) -type f -delete \
 && find . -type f -path '*/themes/sap_*' ! -name 'SAP-icons*' -delete \
 && find . -type d -empty -delete \
 && find . -type f \( -name '72-*' -o -name '72Mono*' \) -delete

FROM ui-tools AS webapp
COPY ui/ui5.yaml ui/
COPY ui/theme ui/theme
COPY ui/webapp ui/webapp
RUN cd ui && npx ui5 build --dest /out && find /out -type f \( -name '*-dbg*' -o -name '*.map' \) -delete

FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS server-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY ui/package.json ui/
COPY ui/theme/package.json ui/theme/
RUN npm ci --omit=dev --no-audit --ignore-scripts -w server && rm -rf node_modules/@lease

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production PORT=8080 UI_DIR=/app/ui/dist FRAMEWORK_DIR=/app/ui/resources
WORKDIR /app/server
COPY --from=server-deps /app/node_modules /app/node_modules
COPY --from=framework /out/resources /app/ui/resources
COPY --from=webapp /out /app/ui/dist
COPY server/package.json ./
COPY server/drizzle drizzle
COPY server/drizzle-directory drizzle-directory
COPY server/scripts scripts
COPY server/src src
# Fonts for PDF files.
COPY server/assets assets
# Uploaded documents. A new volume takes over this owner.
RUN mkdir /files && chown node:node /files
USER node
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=4 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "src/main.js"]
