import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import { importEsm } from './utils/esm-import';
import { AppModule } from './app.module';
import { AUTH_INSTANCE } from './modules/auth/auth.module';
import { AuthInstance } from './modules/auth/better-auth.instance';
import { createSocialOAuthStartHandler } from './modules/auth/social-start.handler';
import { APP_CONFIG } from './config/app-config.token';
import { AppConfig } from './config/configuration';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';

/**
 * Builds the fully-wired Nest application WITHOUT starting an HTTP listener.
 *
 * Used by both entrypoints:
 * - `main.ts` (local / long-running Node) → createApp().listen()
 * - `api/index.js` (Vercel serverless)    → createApp().init() + Express handler
 *
 * Ordering is deliberate: BetterAuth's handler and the social OAuth bridge are
 * mounted onto the Express instance BEFORE `app.init()` finalizes Nest's router
 * stack, so they win the `/api/auth/**` match ahead of Nest's 404 handler.
 */
export async function createApp(): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  app.use(
    helmet({
      crossOriginOpenerPolicy: false,
      crossOriginResourcePolicy: false,
    }),
  );

  // All browser traffic arrives through the frontend's proxy (server.mjs /
  // Vercel rewrite, xfwd) and/or the hosting edge — trust the forwarded chain
  // so req.ip (Nest throttler buckets) resolves to the real client.
  app.getHttpAdapter().getInstance().set('trust proxy', true);

  app.enableCors({
    origin: (process.env.CORS_ORIGIN_URLS ?? 'http://localhost:5173')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    credentials: true,
  });

  // Mount social OAuth start bridge BEFORE the BetterAuth mount so it wins
  // the /api/auth path match (see social-start.handler.ts for WHY a GET
  // navigation bridge exists at all — Cloudflare challenge on the XHR start).
  const expressInstance = app.getHttpAdapter().getInstance();
  const auth = app.get<AuthInstance>(AUTH_INSTANCE);
  const appConfig = app.get<AppConfig>(APP_CONFIG);
  expressInstance.get(
    '/api/auth/sign-in/social/start',
    createSocialOAuthStartHandler({ auth, config: appConfig }),
  );

  // better-auth/node is ESM-only — load it with a real dynamic import() so the
  // compiled CommonJS bundle doesn't require() an .mjs file on Vercel.
  const { toNodeHandler } = await importEsm<typeof import('better-auth/node')>(
    'better-auth/node',
  );

  // Mount BetterAuth BEFORE app.init()/listen finalizes middleware ordering.
  expressInstance.use('/api/auth', toNodeHandler(auth));

  app.useGlobalFilters(new HttpExceptionFilter());

  return app;
}
