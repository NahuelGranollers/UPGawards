FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
ENV PORT=3000 DB_PATH=/data/upg.sqlite
VOLUME /data
EXPOSE 3000
CMD ["sh", "-c", "node src/seed.js && node src/server.js"]
