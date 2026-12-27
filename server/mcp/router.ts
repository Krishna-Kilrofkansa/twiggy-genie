import { Router, type Request, type Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { getUserByToken } from '../services/auth.js';
import { createTwiggyMcpServer } from './server.js';

export const mcpRouter = Router();

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  const altHeader = req.headers['x-api-key'];
  if (typeof altHeader === 'string' && altHeader.trim()) {
    return altHeader.trim();
  }
  return null;
}

async function handleMcpPost(req: Request, res: Response) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({
        jsonrpc: '2.0',
        error: {
          code: -32001,
          message:
            'Unauthorized: missing Bearer token. Call POST /api/eval/token or log in to obtain a token.',
        },
        id: null,
      });
      return;
    }

    const user = await getUserByToken(token);
    if (!user) {
      res.status(401).json({
        jsonrpc: '2.0',
        error: {
          code: -32001,
          message: 'Unauthorized: invalid or expired Bearer token.',
        },
        id: null,
      });
      return;
    }

    // Stateless Streamable HTTP transport: fresh McpServer scoped strictly to `user`
    const server = createTwiggyMcpServer(user);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    res.on('close', () => {
      void transport.close();
      void server.close();
    });

    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error('[MCP] Error handling request:', err);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: {
          code: -32603,
          message: 'Internal MCP server error',
        },
        id: null,
      });
    }
  }
}

mcpRouter.post('/', handleMcpPost);

mcpRouter.get('/', (_req: Request, res: Response) => {
  res.status(405).json({
    jsonrpc: '2.0',
    error: {
      code: -32000,
      message:
        'Method not allowed in stateless Streamable HTTP mode. Use POST /mcp with Authorization: Bearer <token>.',
    },
    id: null,
  });
});

mcpRouter.delete('/', (_req: Request, res: Response) => {
  res.status(405).json({
    jsonrpc: '2.0',
    error: {
      code: -32000,
      message: 'Method not allowed in stateless Streamable HTTP mode.',
    },
    id: null,
  });
});
