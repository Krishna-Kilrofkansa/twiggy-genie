import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG } from './config.js';
import { apiRouter, requireAuth } from './routes/api.js';
import { mcpRouter } from './mcp/router.js';
import { getChatHistory, resetChat, runGenieTurn } from './agent/genie.js';

export function createApp() {
  const app = express();

  app.use(
    cors({
      origin: CONFIG.corsOrigin === '*' ? true : CONFIG.corsOrigin.split(','),
      credentials: true,
      exposedHeaders: ['mcp-session-id'],
    }),
  );
  app.use(express.json({ limit: '2mb' }));

  // Remote Streamable HTTP MCP Server at /mcp
  app.use('/mcp', mcpRouter);

  // Commerce, Auth, Eval Token, Context, Group Order APIs
  app.use('/api', apiRouter);

  // Genie Chat API (SSE streaming + history + reset)
  app.get('/api/chat/history', requireAuth, async (req, res) => {
    try {
      const messages = await getChatHistory(req.user!.id);
      res.json({ messages });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load chat history' });
    }
  });

  app.post('/api/chat/reset', requireAuth, async (req, res) => {
    try {
      await resetChat(req.user!.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to reset chat' });
    }
  });

  app.post('/api/chat', requireAuth, async (req, res) => {
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!message) {
      res.status(400).json({ error: 'message is required' });
      return;
    }

    const wantsStream =
      req.headers.accept?.includes('text/event-stream') || req.body?.stream === true;

    if (!wantsStream) {
      try {
        const result = await runGenieTurn({ user: req.user!, message });
        res.json(result);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Agent error' });
      }
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const writeEvent = (event: unknown) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    try {
      await runGenieTurn({
        user: req.user!,
        message,
        onEvent: (ev) => writeEvent(ev),
      });
    } catch (err) {
      writeEvent({
        type: 'error',
        error: err instanceof Error ? err.message : 'Agent error',
      });
    } finally {
      res.end();
    }
  });

  // Serve built React frontend in production
  const clientDist = path.resolve(process.cwd(), 'dist/client');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/mcp')) {
        next();
        return;
      }
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  return app;
}
