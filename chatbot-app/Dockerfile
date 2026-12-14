FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json* tsconfig.base.json ./
COPY chatbot-app/package.json chatbot-app/tsconfig.json ./chatbot-app/
COPY shared/package.json ./shared/
COPY mcp-server/package.json ./mcp-server/
COPY config-portal/package.json ./config-portal/

RUN npm install --workspace=@mcp-plug/chatbot-app

COPY chatbot-app/src ./chatbot-app/src

RUN npm run build --workspace=@mcp-plug/chatbot-app

FROM node:22-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json* ./
COPY chatbot-app/package.json ./chatbot-app/
COPY shared/package.json ./shared/
COPY mcp-server/package.json ./mcp-server/
COPY config-portal/package.json ./config-portal/

RUN npm install --omit=dev --workspace=@mcp-plug/chatbot-app

COPY --from=builder /app/chatbot-app/dist ./chatbot-app/dist
COPY chatbot-app/public ./chatbot-app/public

RUN chown -R node:node /app
USER node

EXPOSE 3002
CMD ["node", "chatbot-app/dist/index.js"]
