/**
 * Vercel serverless entrypoint.
 *
 * Vercel cannot run a long-lived Node server (or WebSockets), so the Nest app
 * is built once per warm function instance and the Express instance is used as
 * the request handler. Realtime chat no longer depends on a persistent socket:
 * the server publishes to Ably over REST and browsers subscribe directly.
 *
 * `vercel.json` includes `dist/**` for this function; `npm run vercel-build`
 * compiles the Nest app before the function is bundled.
 */
const { createApp } = require('../dist/app.factory');

let handlerPromise = null;

async function getHandler() {
  if (!handlerPromise) {
    handlerPromise = createApp()
      .then(async (app) => {
        await app.init();
        return app.getHttpAdapter().getInstance();
      })
      .catch((error) => {
        // Allow the next invocation to retry a failed cold start.
        handlerPromise = null;
        throw error;
      });
  }
  return handlerPromise;
}

module.exports = async function handler(req, res) {
  const expressApp = await getHandler();
  return expressApp(req, res);
};
