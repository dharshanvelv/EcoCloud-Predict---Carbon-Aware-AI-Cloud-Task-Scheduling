FROM node:22-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
RUN npm ci
COPY prisma ./prisma
COPY scripts ./scripts
COPY src ./src
EXPOSE 3000
CMD ["sh","-c","npm run setup && npm start"]
