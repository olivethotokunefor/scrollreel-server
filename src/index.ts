import { createApp } from './app.js';
import { env } from './config/env.js';
import { closeActiveBrowser } from './services/captureService.js';

const app = createApp();

const server = app.listen(env.port, env.host, () => {
  console.log(
    `Scrollreel server listening on http://${env.host}:${env.port} (${env.nodeEnv})`,
  );
});

function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down gracefully...`);
  void closeActiveBrowser().finally(() => {
    server.close(() => {
      process.exit(0);
    });
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
