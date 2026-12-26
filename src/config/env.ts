export interface ServerEnv {
  port: number;
  host: string;
  nodeEnv: string;
  allowedOrigins: string[];
}

function parsePort(raw: string | undefined): number {
  if (!raw) return 3001;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid PORT environment variable: "${raw}"`);
  }
  return parsed;
}

function parseAllowedOrigins(
  raw: string | undefined,
  nodeEnv: string,
): string[] {
  if (raw && raw.trim().length > 0) {
    return raw
      .split(',')
      .map((entry) => entry.trim().replace(/\/$/, ''))
      .filter((entry) => entry.length > 0);
  }

  // Allow local Vite dev server by default outside production.
  if (nodeEnv !== 'production') {
    return ['http://localhost:5173', 'http://127.0.0.1:5173'];
  }

  return [];
}

const nodeEnv = process.env.NODE_ENV ?? 'development';

export const env: ServerEnv = {
  port: parsePort(process.env.PORT),
  // Bind to all interfaces so Render/Docker port routing reaches the process.
  host: '0.0.0.0',
  nodeEnv,
  allowedOrigins: parseAllowedOrigins(process.env.ALLOWED_ORIGIN, nodeEnv),
};
