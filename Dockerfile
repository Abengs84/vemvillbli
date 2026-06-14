FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
COPY data ./data
EXPOSE 3016
CMD ["node", "server/index.js"]
