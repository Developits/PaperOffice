FROM node:26.13.1-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --ignore-scripts

FROM deps AS prod-deps
RUN npm prune --omit=dev --ignore-scripts

FROM deps AS build
COPY . .
RUN npm run build

FROM deps AS dev
COPY . .
ENV NODE_ENV=development
CMD ["npm", "run", "dev"]

FROM node:26.13.1-bookworm-slim AS runtime
ENV NODE_ENV=production
RUN groupadd --system app && useradd --system --gid app --home-dir /app app
WORKDIR /app
COPY --from=prod-deps --chown=app:app /app/node_modules ./node_modules
COPY --from=build --chown=app:app /app/dist ./dist
COPY --chown=app:app migrations ./migrations
COPY --chown=app:app package.json ./
USER app
EXPOSE 3000
CMD ["node", "dist/index.js"]
