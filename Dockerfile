FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    APP_ENV=production \
    PORT=8000 \
    JSON_DATA_PATH=/data/tinytools.json \
    ALLOWED_HOSTS=localhost,127.0.0.1

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --chown=node:node . .
RUN mkdir -p /data && chown node:node /data

USER node
EXPOSE 8000

CMD ["node", "server.js"]
