// Central configuration for the CureConnect AI Vision service.
// All secrets come from environment variables — never from the frontend build.

const int = (value, fallback) => {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export function loadConfig(env = process.env) {
  const isProduction = env.NODE_ENV === 'production';
  return {
    isProduction,
    port: int(env.PORT, 8787),
    // How many reverse-proxy hops to trust for the client IP (Render = 1).
    trustProxyHops: int(env.TRUST_PROXY_HOPS, 1),

    // AI provider: "groq" or "gemini". Default: Gemini if its key is set, otherwise Groq if its key is set.
    aiProvider: (env.AI_LAB_PROVIDER || '').trim().toLowerCase(),
    groqApiKey: (env.GROQ_API_KEY || '').trim(),
    groqModel: (env.GROQ_MODEL || 'openai/gpt-oss-120b').trim(),
    groqVisionModel: (env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b').trim(),
    geminiApiKey: (env.GEMINI_API_KEY || '').trim(),
    geminiModel: (env.GEMINI_MODEL || 'gemini-3.8-flash').trim(),
    // Thinking level for chat and symptom summaries (LOW = fast first token; HIGH = model default).
    // Report analysis always uses the model default for accuracy. Set to "" to disable the override.
    thinkingLevel: (env.AI_LAB_THINKING_LEVEL ?? 'LOW').trim().toUpperCase(),

    // Access gate. Both must be set for anyone to get in.
    accessCode: env.AI_LAB_ACCESS_CODE || '',
    sessionSecret: env.AI_LAB_SESSION_SECRET || '',
    sessionTtlMs: int(env.AI_LAB_SESSION_HOURS, 8) * 60 * 60 * 1000,
    // Extra origins allowed to call the API (e.g. the static site that proxies to us).
    allowedOrigins: (env.AI_LAB_ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim().replace(/\/$/, ''))
      .filter(Boolean),

    // Usage limits (in-memory, reset on restart).
    chatPerHour: int(env.AI_LAB_CHAT_PER_HOUR, 60),
    reportsPerHour: int(env.AI_LAB_REPORTS_PER_HOUR, 10),
    summariesPerHour: int(env.AI_LAB_SUMMARIES_PER_HOUR, 20),
    dailyGlobalLimit: int(env.AI_LAB_DAILY_LIMIT, 500),

    care: loadCareConfig(env, isProduction),

    maxUploadBytes: int(env.AI_LAB_MAX_UPLOAD_MB, 10) * 1024 * 1024,
    chatTimeoutMs: int(env.AI_LAB_CHAT_TIMEOUT_S, 60) * 1000,
    reportTimeoutMs: int(env.AI_LAB_REPORT_TIMEOUT_S, 120) * 1000,
  };
}

export function gateConfigured(config) {
  return config.accessCode.length >= 8 && config.sessionSecret.length >= 32;
}

/** Configuration for the Care workspace (SOS, radar, missions, family, shortage insights, trust passport). */
function loadCareConfig(env, isProduction) {
  const storeKind = (env.CARE_STORE || (env.FIREBASE_SERVICE_ACCOUNT_JSON ? 'firestore' : isProduction ? 'unconfigured' : 'file')).trim().toLowerCase();
  const authKind = (env.CARE_AUTH || (env.FIREBASE_WEB_API_KEY ? 'firebase' : isProduction ? 'unconfigured' : 'local')).trim().toLowerCase();
  return {
    storeKind, // firestore | file | memory | unconfigured
    authKind, // firebase | local (development and tests only) | unconfigured
    dataDir: (env.CARE_DATA_DIR || '.data').trim(),
    myupcharApiKey: (env.MYUPCHAR_API_KEY || '').trim(),
    firebaseWebApiKey: (env.FIREBASE_WEB_API_KEY || '').trim(),
    firebaseProjectId: (env.FIREBASE_PROJECT_ID || '').trim(),
    serviceAccountJson: env.FIREBASE_SERVICE_ACCOUNT_JSON || '',
    storageBucket: (env.FIREBASE_STORAGE_BUCKET || '').trim(),
    dataKey: (env.AI_LAB_DATA_KEY || '').trim(), // 64 hex chars, encrypts uploaded documents
    freshStockHours: int(env.CARE_FRESH_STOCK_HOURS, 24),
    sosDefaultExpiryHours: int(env.CARE_SOS_EXPIRY_HOURS, 24),
    sosMaxOpenPerUser: int(env.CARE_SOS_MAX_OPEN, 3),
    maxDocBytes: int(env.CARE_MAX_DOC_MB, 8) * 1024 * 1024,
    geocoderUrl: (env.CARE_GEOCODER_URL || 'https://nominatim.openstreetmap.org/search').trim(),
    geocoderUserAgent: (env.CARE_GEOCODER_USER_AGENT || 'CureConnect-AI-Vision/1.0').trim(),
    tileUrl: (env.CARE_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png').trim(),
    isProduction,
  };
}
