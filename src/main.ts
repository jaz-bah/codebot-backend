import 'reflect-metadata';
import { createApp } from './app.factory';

/**
 * Long-running Node entrypoint (local dev, Docker, Render, etc.).
 * Vercel uses `api/index.js` instead, which shares the same `createApp()`.
 */
async function bootstrap(): Promise<void> {
  const app = await createApp();
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  console.log(`backend-app listening on :${port} (env: ${process.env.NODE_ENV ?? 'development'})`);
}

void bootstrap();
