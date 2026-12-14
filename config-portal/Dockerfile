FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json* tsconfig.base.json ./
COPY shared/package.json shared/tsconfig.json ./shared/
COPY config-portal/package.json config-portal/tsconfig.json ./config-portal/
COPY mcp-server/package.json ./mcp-server/
COPY chatbot-app/package.json ./chatbot-app/

RUN npm install --workspace=@mcp-plug/shared --workspace=@mcp-plug/config-portal

COPY shared/src ./shared/src
COPY config-portal/src ./config-portal/src

RUN npm run build --workspace=@mcp-plug/shared && npm run build --workspace=@mcp-plug/config-portal

FROM node:22-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json* ./
COPY shared/package.json ./shared/
COPY config-portal/package.json ./config-portal/
COPY mcp-server/package.json ./mcp-server/
COPY chatbot-app/package.json ./chatbot-app/

RUN npm install --omit=dev --workspace=@mcp-plug/shared --workspace=@mcp-plug/config-portal

COPY --from=builder /app/shared/dist ./shared/dist
COPY --from=builder /app/config-portal/dist ./config-portal/dist
COPY config-portal/public ./config-portal/public

RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 3000
CMD ["node", "config-portal/dist/index.js"]
