FROM node:20-alpine
WORKDIR /app
COPY server/package*.json ./
RUN npm ci --omit=dev
COPY server/ ./
COPY public ./public
RUN mkdir -p /data/uploads && chown -R node:node /data
ENV NODE_ENV=production PORT=3000 UPLOAD_DIR=/data/uploads
USER node
CMD ["node", "index.js"]
