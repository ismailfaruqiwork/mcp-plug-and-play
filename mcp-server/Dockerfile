FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json* tsconfig.base.json ./
COPY shared/package.json shared/tsconfig.json ./shared/
COPY mcp-server/package.json mcp-server/tsconfig.json ./mcp-server/
COPY config-portal/package.json ./config-portal/
COPY chatbot-app/package.json ./chatbot-app/

RUN npm install --workspace=@mcp-plug/shared --workspace=@mcp-plug/mcp-server

COPY shared/src ./shared/src
COPY mcp-server/src ./mcp-server/src

RUN npm run build --workspace=@mcp-plug/shared && npm run build --workspace=@mcp-plug/mcp-server

FROM node:22-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json* ./
COPY shared/package.json ./shared/
COPY mcp-server/package.json ./mcp-server/
COPY config-portal/package.json ./config-portal/
COPY chatbot-app/package.json ./chatbot-app/

RUN npm install --omit=dev --workspace=@mcp-plug/shared --workspace=@mcp-plug/mcp-server

COPY --from=builder /app/shared/dist ./shared/dist
COPY --from=builder /app/mcp-server/dist ./mcp-server/dist

RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 3001
CMD ["node", "mcp-server/dist/index.js"]
