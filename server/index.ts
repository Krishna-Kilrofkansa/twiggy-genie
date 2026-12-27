import { CONFIG, detectLlmConfig } from './config.js';
import { initDb } from './db/index.js';
import { ensureDemoUser } from './services/auth.js';
import { createApp } from './app.js';

async function main() {
  const db = await initDb({ autoSeed: true });
  await ensureDemoUser();

  const app = createApp();
  const llm = detectLlmConfig();

  app.listen(CONFIG.port, '0.0.0.0', () => {
    console.log(`\n🍛 Twiggy Genie server listening on http://localhost:${CONFIG.port}`);
    console.log(`   DB dialect   : ${db.dialect}`);
    console.log(`   MCP endpoint : http://localhost:${CONFIG.port}/mcp`);
    console.log(`   Eval token   : POST http://localhost:${CONFIG.port}/api/eval/token`);
    console.log(`   LLM mode     : ${llm.provider} (${llm.model})`);
    console.log(`   Demo account : demo@twiggy.in / twiggy123\n`);
  });
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
