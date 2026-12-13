FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY --chown=node:node tsconfig.json access-policy.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
RUN mkdir -p /workspace && chown node:node /workspace

USER node

EXPOSE 3333
CMD ["npm", "start"]
