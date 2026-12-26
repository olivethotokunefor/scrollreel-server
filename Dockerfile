# Official Playwright image matching the exact pinned version in package.json.
FROM mcr.microsoft.com/playwright:v1.66.1-noble

WORKDIR /app

# Browsers are already installed in the base image at /ms-playwright.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

# Install dependencies first for better Docker layer caching.
COPY package.json package-lock.json ./
RUN npm ci

# Copy TypeScript config and source, build dist/, then drop devDependencies.
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev && chown -R pwuser:pwuser /app

# Production defaults tuned for Render's free 512MB RAM instance.
ENV NODE_ENV=production
ENV PORT=10000
ENV NODE_OPTIONS=--max-old-space-size=192

USER pwuser

EXPOSE 10000

# Run Node directly so SIGTERM reaches our graceful shutdown handler.
CMD ["node", "dist/index.js"]
