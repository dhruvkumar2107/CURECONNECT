// Entry point: `npm run start:ai-lab`
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.mjs';
import { gateConfigured, loadConfig } from './config.mjs';
import { createGroqService } from './groq.mjs';
import { createGeminiService } from './gemini.mjs';
import { createCare } from './care/index.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Local development convenience: load .env if present (Node >= 20.12). Never required in production.
try {
  process.loadEnvFile?.(path.join(root, '.env'));
} catch {
  /* no .env file */
}

const config = loadConfig();
const useGroq = config.aiProvider === 'groq' || (config.aiProvider !== 'gemini' && !config.geminiApiKey && !!config.groqApiKey);
const gemini = useGroq
  ? createGroqService({ apiKey: config.groqApiKey, model: config.groqModel, visionModel: config.groqVisionModel })
  : createGeminiService({ apiKey: config.geminiApiKey, model: config.geminiModel, thinkingLevel: config.thinkingLevel });
const care = await createCare({ config }).catch((err) => {
  console.error(`[care] failed to start: ${err.message}`);
  return { configured: false, reason: 'The Care workspace could not connect to its database. Check the server logs and FIREBASE_SERVICE_ACCOUNT_JSON.' };
});
const app = createApp({ config, gemini, distDir: path.join(root, 'dist-ai-lab'), care });

if (!gemini.configured) console.warn('[ai-lab] No AI key set (GROQ_API_KEY or GEMINI_API_KEY) — AI endpoints will return "not_configured".');
else console.log(`[ai-lab] AI provider: ${gemini.providerName ?? 'Google Gemini'} (${gemini.model})`);
if (!gateConfigured(config)) {
  console.warn('[ai-lab] AI_LAB_ACCESS_CODE (>= 8 chars) and AI_LAB_SESSION_SECRET (>= 32 chars) are required — nobody can sign in until both are set.');
}

if (care.configured) {
  care.start();
  console.log(`[care] workspace ready (store: ${care.store.kind}, accounts: ${care.identity.providerKind}, documents: ${care.documentsEnabled ? 'on' : 'off'})`);
} else {
  console.warn(`[care] ${care.reason}`);
}

const server = app.listen(config.port, () => {
  console.log(`[ai-lab] listening on port ${config.port} (model: ${config.geminiModel})`);
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    server.close();
    await care.stop?.();
    process.exit(0);
  });
}
