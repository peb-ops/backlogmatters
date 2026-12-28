FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production BM_HOST=0.0.0.0 BM_DATA_DIR=/data
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# A new volume takes over this folder's owner, so the non-root user can write to it.
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 4780
CMD ["node", "dist/server.cjs"]
