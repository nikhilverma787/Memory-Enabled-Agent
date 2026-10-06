FROM node:20-alpine

WORKDIR /app

# Install dependencies cleanly from lockfile
COPY package.json package-lock.json ./
RUN npm ci

# Copy application source & configs
COPY . .

# Build backend and frontend Next.js apps
RUN npm run build

EXPOSE 3000 3001

CMD ["npm", "run", "start"]
