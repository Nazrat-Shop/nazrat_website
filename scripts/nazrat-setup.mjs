#!/usr/bin/env node
/**
 * NAZRAT Single-File Auto-Setup Engine
 * Pure Node 22+ | Zero external dependencies | Never prints secret values.
 *
 * Flags:
 *   --check       Print colorized SET vs EMPTY status dashboard
 *   --local       Generate frontend/.dev.vars, nazrat.generated.ts & wrangler.jsonc public vars (default)
 *   --cloudflare  Push non-empty private secrets via `npx wrangler secret bulk`
 *   --supabase    Push Edge Function secrets via `npx supabase secrets set`
 *   --github      Push CI/CD & backup secrets via `gh secret set` (or print checklist)
 *   --all         Run --local, --cloudflare, --supabase, and --github
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = resolve(__dirname, '..');
const CONFIG_PATH = join(ROOT, 'nazrat.config.env');
const EXAMPLE_PATH = join(ROOT, 'nazrat.config.example.env');
const FRONTEND_DIR = join(ROOT, 'frontend');
const DEV_VARS_PATH = join(FRONTEND_DIR, '.dev.vars');
const GENERATED_TS_PATH = join(FRONTEND_DIR, 'src', 'config', 'nazrat.generated.ts');
const WRANGLER_PATH = join(FRONTEND_DIR, 'wrangler.jsonc');
const CLOUDFLARE_CONFIG_PATH = join(FRONTEND_DIR, 'cloudflare.config.ts');

const AUTO_SECRET_KEYS = [
  'INTERNAL_API_SECRET',
  'ERP_API_KEY',
  'BACKUP_ENCRYPTION_PASSPHRASE',
];

const P0_REQUIRED_KEYS = [
  'PUBLIC_SITE_URL',
  'PUBLIC_WHATSAPP_NUMBER',
  'PUBLIC_SUPABASE_URL',
  'PUBLIC_SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_API_TOKEN',
  'INTERNAL_API_SECRET',
  'ERP_API_KEY',
  'BACKUP_ENCRYPTION_PASSPHRASE',
];

// Strictly non-secret keys allowed inside nazrat.generated.ts and wrangler.jsonc vars
export const PUBLIC_CONFIG_KEYS = [
  'PUBLIC_BRAND_NAME',
  'PUBLIC_SITE_URL',
  'PUBLIC_WHATSAPP_NUMBER',
  'PUBLIC_CONTACT_PHONE',
  'PUBLIC_SUPPORT_EMAIL',
  'PUBLIC_ORDERS_EMAIL',
  'PUBLIC_FACEBOOK_URL',
  'PUBLIC_INSTAGRAM_URL',
  'PUBLIC_TIKTOK_URL',
  'PUBLIC_STORE_ADDRESS',
  'PUBLIC_DBID_NUMBER',
  'PUBLIC_TRADE_LICENSE_NUMBER',
  'PUBLIC_COMPLAINT_OFFICER_NAME',
  'PUBLIC_COMPLAINT_OFFICER_PHONE',
  'PUBLIC_COMPLAINT_OFFICER_EMAIL',
  'PUBLIC_SHIPPING_DHAKA_METRO',
  'PUBLIC_SHIPPING_DHAKA_SUB',
  'PUBLIC_SHIPPING_OUTSIDE_DHAKA',
  'PUBLIC_FREE_DELIVERY_THRESHOLD',
  'PUBLIC_PREPAID_INCENTIVE_LABEL',
  'PUBLIC_DEFAULT_ORIGIN_COUNTRY',
  'PUBLIC_BKASH_PRA_NUMBER',
  'PUBLIC_BKASH_DAILY_LIMIT_BDT',
  'PUBLIC_BKASH_MONTHLY_LIMIT_BDT',
  'PUBLIC_ENABLE_CLIENT_ROUTER',
  'PUBLIC_SUPABASE_URL',
  'PUBLIC_SUPABASE_ANON_KEY',
  'PUBLIC_TURNSTILE_SITE_KEY',
  'PUBLIC_R2_PUBLIC_URL',
  'PUBLIC_IMAGEKIT_URL_ENDPOINT',
  'PUBLIC_CLOUDINARY_CLOUD_NAME',
  'PUBLIC_ALGOLIA_APP_ID',
  'PUBLIC_ALGOLIA_SEARCH_KEY',
  'PUBLIC_GTM_ID',
  'PUBLIC_META_PIXEL_ID',
  'PUBLIC_POSTHOG_KEY',
  'PUBLIC_POSTHOG_HOST',
  'PUBLIC_CLARITY_ID',
  'PUBLIC_SENTRY_DSN',
  'BKASH_MODE',
  'NAGAD_MODE',
  'ABANDONED_CART_ENGINE',
  'MARKETING_EMAIL_PROVIDER',
];

const SUPABASE_EDGE_SECRET_KEYS = [
  'PUBLIC_SITE_URL',
  'BKASH_MODE',
  'NAGAD_MODE',
  'ABANDONED_CART_ENGINE',
  'RESEND_API_KEY',
  'RESEND_FROM_EMAIL',
  'META_CAPI_ACCESS_TOKEN',
  'PUBLIC_META_PIXEL_ID',
  'ALGOLIA_ADMIN_KEY',
  'PUBLIC_ALGOLIA_APP_ID',
  'BKASH_BASE_URL',
  'BKASH_APP_KEY',
  'BKASH_APP_SECRET',
  'BKASH_USERNAME',
  'BKASH_PASSWORD',
  'NAGAD_MERCHANT_ID',
  'NAGAD_PUBLIC_KEY',
  'NAGAD_PRIVATE_KEY',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_ADMIN_CHAT_ID',
  'INTERNAL_API_SECRET',
];

const GITHUB_SECRET_KEYS = [
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_ZONE_ID',
  'CLOUDFLARE_CACHE_PURGE_TOKEN',
  'SUPABASE_PROJECT_REF',
  'SUPABASE_ACCESS_TOKEN',
  'SUPABASE_DB_URL',
  'PUBLIC_SUPABASE_URL',
  'PUBLIC_SUPABASE_ANON_KEY',
  'PUBLIC_TURNSTILE_SITE_KEY',
  'PUBLIC_R2_PUBLIC_URL',
  'PUBLIC_IMAGEKIT_URL_ENDPOINT',
  'PUBLIC_CLOUDINARY_CLOUD_NAME',
  'PUBLIC_ALGOLIA_APP_ID',
  'PUBLIC_ALGOLIA_SEARCH_KEY',
  'PUBLIC_POSTHOG_KEY',
  'PUBLIC_SENTRY_DSN',
  'SENTRY_AUTH_TOKEN',
  'R2_BACKUP_BUCKET_NAME',
  'R2_ENDPOINT',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'BACKUP_ENCRYPTION_PASSPHRASE',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_ADMIN_CHAT_ID',
];

const PRIVATE_SECRET_PATTERNS = [
  /SERVICE_ROLE/i,
  /SECRET/i,
  /PASSWORD/i,
  /PRIVATE_KEY/i,
  /ADMIN_KEY/i,
  /API_TOKEN/i,
  /ACCESS_TOKEN/i,
  /API_KEY$/i,
  /DB_URL$/i,
  /PASSPHRASE/i,
  /BOT_TOKEN/i,
];

export function isPrivateKeyName(key) {
  if (key.startsWith('PUBLIC_')) return false;
  return PRIVATE_SECRET_PATTERNS.some((re) => re.test(key));
}

export function parseEnvFile(content) {
  const out = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    // Strip trailing inline comment only when outside quotes
    if (val.startsWith('"')) {
      const endQ = val.indexOf('"', 1);
      val = endQ > 0 ? val.slice(1, endQ) : val.slice(1);
    } else if (val.startsWith("'")) {
      const endQ = val.indexOf("'", 1);
      val = endQ > 0 ? val.slice(1, endQ) : val.slice(1);
    } else {
      const hashIdx = val.indexOf('#');
      if (hashIdx >= 0) val = val.slice(0, hashIdx).trim();
    }
    out[key] = val;
  }
  return out;
}

export function generateGeneratedTsContent(config) {
  const safe = {};
  for (const key of PUBLIC_CONFIG_KEYS) {
    if (isPrivateKeyName(key)) {
      throw new Error(`Security violation: refused to write private key "${key}" into nazrat.generated.ts`);
    }
    safe[key] = config[key] ?? '';
  }

  const num = (k, fallback) => {
    const n = Number(safe[k]);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  const bool = (k, fallback = true) => {
    const v = String(safe[k] ?? '').toLowerCase();
    if (v === 'false' || v === '0') return false;
    if (v === 'true' || v === '1') return true;
    return fallback;
  };

  return `// AUTO-GENERATED BY scripts/nazrat-setup.mjs — DO NOT EDIT MANUALLY.
// Contains STRICTLY non-secret PUBLIC_* configuration & feature toggles.
// NEVER place private API keys or service-role secrets in this file.

export const NAZRAT_CONFIG = {
  brand: {
    name: ${JSON.stringify(safe.PUBLIC_BRAND_NAME || 'NAZRAT')},
    siteUrl: ${JSON.stringify(safe.PUBLIC_SITE_URL || 'https://shopnazrat.com')},
    whatsappNumber: ${JSON.stringify(safe.PUBLIC_WHATSAPP_NUMBER || '')},
    contactPhone: ${JSON.stringify(safe.PUBLIC_CONTACT_PHONE || '')},
    supportEmail: ${JSON.stringify(safe.PUBLIC_SUPPORT_EMAIL || 'care@shopnazrat.com')},
    ordersEmail: ${JSON.stringify(safe.PUBLIC_ORDERS_EMAIL || 'orders@shopnazrat.com')},
    facebookUrl: ${JSON.stringify(safe.PUBLIC_FACEBOOK_URL || '')},
    instagramUrl: ${JSON.stringify(safe.PUBLIC_INSTAGRAM_URL || '')},
    tiktokUrl: ${JSON.stringify(safe.PUBLIC_TIKTOK_URL || '')},
    storeAddress: ${JSON.stringify(safe.PUBLIC_STORE_ADDRESS || 'Narayanganj & Dhaka, Bangladesh')},
  },
  legal: {
    dbidNumber: ${JSON.stringify(safe.PUBLIC_DBID_NUMBER || '')},
    tradeLicenseNumber: ${JSON.stringify(safe.PUBLIC_TRADE_LICENSE_NUMBER || '')},
    complaintOfficerName: ${JSON.stringify(safe.PUBLIC_COMPLAINT_OFFICER_NAME || 'Nazmul Hasan Nihal')},
    complaintOfficerPhone: ${JSON.stringify(safe.PUBLIC_COMPLAINT_OFFICER_PHONE || '')},
    complaintOfficerEmail: ${JSON.stringify(safe.PUBLIC_COMPLAINT_OFFICER_EMAIL || 'care@shopnazrat.com')},
  },
  shipping: {
    dhakaMetro: ${num('PUBLIC_SHIPPING_DHAKA_METRO', 80)},
    dhakaSub: ${num('PUBLIC_SHIPPING_DHAKA_SUB', 120)},
    outsideDhaka: ${num('PUBLIC_SHIPPING_OUTSIDE_DHAKA', 150)},
    freeDeliveryThreshold: ${num('PUBLIC_FREE_DELIVERY_THRESHOLD', 3000)},
    prepaidIncentiveLabel: ${JSON.stringify(safe.PUBLIC_PREPAID_INCENTIVE_LABEL || 'Free Satin Scrunchie on bKash Prepayment')},
    defaultOriginCountry: ${JSON.stringify(safe.PUBLIC_DEFAULT_ORIGIN_COUNTRY || 'Bangladesh')},
  },
  payments: {
    bkashMode: ${JSON.stringify(safe.BKASH_MODE || 'manual_trx')},
    nagadMode: ${JSON.stringify(safe.NAGAD_MODE || 'disabled')},
    bkashPraNumber: ${JSON.stringify(safe.PUBLIC_BKASH_PRA_NUMBER || '')},
    bkashDailyLimitBdt: ${num('PUBLIC_BKASH_DAILY_LIMIT_BDT', 30000)},
    bkashMonthlyLimitBdt: ${num('PUBLIC_BKASH_MONTHLY_LIMIT_BDT', 500000)},
  },
  features: {
    enableClientRouter: ${bool('PUBLIC_ENABLE_CLIENT_ROUTER', true)},
    abandonedCartEngine: ${JSON.stringify(safe.ABANDONED_CART_ENGINE || 'resend')},
    marketingEmailProvider: ${JSON.stringify(safe.MARKETING_EMAIL_PROVIDER || 'none')},
  },
  publicKeys: {
    supabaseUrl: ${JSON.stringify(safe.PUBLIC_SUPABASE_URL || '')},
    supabaseAnonKey: ${JSON.stringify(safe.PUBLIC_SUPABASE_ANON_KEY || '')},
    turnstileSiteKey: ${JSON.stringify(safe.PUBLIC_TURNSTILE_SITE_KEY || '')},
    r2PublicUrl: ${JSON.stringify(safe.PUBLIC_R2_PUBLIC_URL || '')},
    imagekitUrlEndpoint: ${JSON.stringify(safe.PUBLIC_IMAGEKIT_URL_ENDPOINT || '')},
    cloudinaryCloudName: ${JSON.stringify(safe.PUBLIC_CLOUDINARY_CLOUD_NAME || '')},
    algoliaAppId: ${JSON.stringify(safe.PUBLIC_ALGOLIA_APP_ID || '')},
    algoliaSearchKey: ${JSON.stringify(safe.PUBLIC_ALGOLIA_SEARCH_KEY || '')},
    gtmId: ${JSON.stringify(safe.PUBLIC_GTM_ID || '')},
    metaPixelId: ${JSON.stringify(safe.PUBLIC_META_PIXEL_ID || '')},
    posthogKey: ${JSON.stringify(safe.PUBLIC_POSTHOG_KEY || '')},
    posthogHost: ${JSON.stringify(safe.PUBLIC_POSTHOG_HOST || 'https://us.i.posthog.com')},
    clarityId: ${JSON.stringify(safe.PUBLIC_CLARITY_ID || '')},
    sentryDsn: ${JSON.stringify(safe.PUBLIC_SENTRY_DSN || '')},
  },
} as const;

export type NazratPublicConfig = typeof NAZRAT_CONFIG;
`;
}

function setEnvValueInText(text, key, value) {
  const re = new RegExp(`^(${key}=).*$`, 'm');
  const replacement = `$1"${value}"`;
  if (re.test(text)) {
    return text.replace(re, replacement);
  }
  return `${text.trimEnd()}\n${key}="${value}"\n`;
}

function getWorkerHostname(config) {
  const siteUrl = config.PUBLIC_SITE_URL || 'https://shopnazrat.com';
  try {
    return new URL(siteUrl).hostname.replace(/^www\./, '');
  } catch {
    return 'shopnazrat.com';
  }
}

function getPublicVars(config) {
  const publicVars = {};
  for (const key of PUBLIC_CONFIG_KEYS) {
    if (isPrivateKeyName(key)) continue;
    if (key === 'PUBLIC_SUPABASE_ANON_KEY') continue; // keep anon key out of static wrangler vars if preferred, or set only non-secret strings
    if (config[key] !== undefined && config[key] !== '') {
      publicVars[key] = String(config[key]);
    }
  }
  return publicVars;
}

function updateWranglerJsonc(config) {
  const hostname = getWorkerHostname(config);
  const publicVars = getPublicVars(config);

  const wranglerObj = `{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "nazrat-storefront",
  "main": "@astrojs/cloudflare/entrypoints/server",
  "compatibility_date": "2026-12-28",
  "compatibility_flags": ["nodejs_compat"],
  "assets": {
    "binding": "ASSETS",
    "directory": "./dist",
    "not_found_handling": "404-page"
  },
  "placement": {
    "mode": "smart"
  },
  "observability": {
    "enabled": true
  },
  "routes": [
    { "pattern": ${JSON.stringify(hostname)}, "custom_domain": true },
    { "pattern": ${JSON.stringify(`www.${hostname}`)}, "custom_domain": true }
  ],
  "vars": ${JSON.stringify(publicVars, null, 4).replace(/\n/g, '\n  ')}
}
`;
  writeFileSync(WRANGLER_PATH, wranglerObj, 'utf8');
}

function updateCloudflareConfig(config) {
  const hostname = getWorkerHostname(config);
  const publicVars = getPublicVars(config);
  const envEntries = Object.entries(publicVars)
    .map(([key, value]) => `      ${JSON.stringify(key)}: bindings.text(${JSON.stringify(value)}),`)
    .join('\n');

  const cloudflareConfig = `import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "nazrat-storefront",
    compatibilityDate: "2026-12-28",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "@astrojs/cloudflare/entrypoints/server",
    placement: { mode: "smart" },
    observability: { enabled: true },
    assets: { notFoundHandling: "404-page" },
    domains: [${JSON.stringify(hostname)}, ${JSON.stringify(`www.${hostname}`)}],
    env: {
${envEntries}
      ASSETS: bindings.assets(),
    },
  },
});
`;
  writeFileSync(CLOUDFLARE_CONFIG_PATH, cloudflareConfig, 'utf8');
}

function printCheckDashboard(config) {
  const green = (s) => `\x1b[32m${s}\x1b[0m`;
  const red = (s) => `\x1b[31m${s}\x1b[0m`;
  const yellow = (s) => `\x1b[33m${s}\x1b[0m`;
  const bold = (s) => `\x1b[1m${s}\x1b[0m`;

  console.log(`\n${bold('=== NAZRAT Master Config Status (values are NEVER printed) ===')}\n`);
  console.log(bold('P0 Required Keys:'));
  let missingP0 = 0;
  for (const key of P0_REQUIRED_KEYS) {
    const isSet = Boolean(config[key] && String(config[key]).trim() !== '');
    if (!isSet) missingP0++;
    console.log(`  ${isSet ? green('SET  ') : red('EMPTY')}  ${key}`);
  }

  console.log(`\n${bold('Optional / Integration Keys:')}`);
  const allKeys = Object.keys(config).filter((k) => !P0_REQUIRED_KEYS.includes(k));
  for (const key of allKeys) {
    const isSet = Boolean(config[key] && String(config[key]).trim() !== '');
    console.log(`  ${isSet ? green('SET  ') : yellow('EMPTY')}  ${key}`);
  }

  console.log(`\nSummary: ${missingP0 === 0 ? green('All P0 keys SET!') : red(`${missingP0} P0 key(s) EMPTY`)}\n`);
}

function writeDevVars(config) {
  const lines = [
    '# AUTO-GENERATED BY scripts/nazrat-setup.mjs FROM nazrat.config.env',
    '# DO NOT EDIT DIRECTLY — UPDATE nazrat.config.env AND RE-RUN npm run nazrat:setup',
    '',
  ];
  for (const [k, v] of Object.entries(config)) {
    const escaped = String(v ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    lines.push(`${k}="${escaped}"`);
  }
  lines.push('');
  writeFileSync(DEV_VARS_PATH, lines.join('\n'), 'utf8');
}

function pushCloudflareSecrets(config) {
  const secretsPayload = {};
  for (const [k, v] of Object.entries(config)) {
    if (!v || String(v).trim() === '') continue;
    if (k === 'CLOUDFLARE_API_TOKEN' || k === 'CLOUDFLARE_ACCOUNT_ID') continue;
    if (isPrivateKeyName(k) || k === 'PUBLIC_SUPABASE_ANON_KEY') {
      secretsPayload[k] = String(v);
    }
  }
  const count = Object.keys(secretsPayload).length;
  if (count === 0) {
    console.log('No non-empty Cloudflare secrets to push.');
    return;
  }
  console.log(`Pushing ${count} secret(s) to Cloudflare Workers via wrangler secret bulk...`);
  const res = spawnSync('npx', ['wrangler', 'secret', 'bulk'], {
    cwd: FRONTEND_DIR,
    input: JSON.stringify(secretsPayload),
    stdio: ['pipe', 'inherit', 'inherit'],
    shell: process.platform === 'win32',
  });
  if (res.status !== 0) {
    console.warn('Warning: `wrangler secret bulk` exited non-zero. Run `npx wrangler login` inside frontend/ first.');
  }
}

function pushSupabaseSecrets(config) {
  const pairs = [];
  for (const key of SUPABASE_EDGE_SECRET_KEYS) {
    const val = config[key];
    if (val && String(val).trim() !== '') {
      pairs.push(`${key}=${val}`);
    }
  }
  if (pairs.length === 0) {
    console.log('No non-empty Supabase Edge Function secrets to push.');
    return;
  }
  const args = ['supabase', 'secrets', 'set'];
  if (config.SUPABASE_PROJECT_REF) {
    args.push('--project-ref', config.SUPABASE_PROJECT_REF);
  }
  args.push(...pairs);
  console.log(`Pushing ${pairs.length} secret(s) to Supabase Edge Functions...`);
  const res = spawnSync('npx', args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (res.status !== 0) {
    console.warn('Warning: `supabase secrets set` exited non-zero. Authenticate with `npx supabase login` first.');
  }
}

function pushGithubSecrets(config) {
  const authCheck = spawnSync('gh', ['auth', 'status'], { stdio: 'ignore', shell: process.platform === 'win32' });
  const toPush = GITHUB_SECRET_KEYS.filter((k) => config[k] && String(config[k]).trim() !== '');
  if (authCheck.status !== 0) {
    console.log('\nGitHub CLI (`gh`) is not authenticated. Copy these secret names into GitHub → Settings → Secrets → Actions:');
    for (const k of GITHUB_SECRET_KEYS) {
      console.log(`  - ${k} (${config[k] ? 'SET locally' : 'EMPTY locally'})`);
    }
    return;
  }
  for (const key of toPush) {
    execFileSync('gh', ['secret', 'set', key, '--body', String(config[key])], {
      cwd: ROOT,
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    console.log(`  Synced GitHub secret: ${key}`);
  }
}

function main() {
  const args = new Set(process.argv.slice(2));
  const doAll = args.has('--all');
  const doCheck = args.has('--check');
  const doCloudflare = doAll || args.has('--cloudflare');
  const doSupabase = doAll || args.has('--supabase');
  const doGithub = doAll || args.has('--github');
  const doLocal = doAll || args.has('--local') || (!doCheck && !doCloudflare && !doSupabase && !doGithub);

  if (!existsSync(CONFIG_PATH)) {
    if (!existsSync(EXAMPLE_PATH)) {
      throw new Error('Missing nazrat.config.example.env at repository root.');
    }
    let template = readFileSync(EXAMPLE_PATH, 'utf8');
    // Pre-populate any non-empty keys already inside frontend/.dev.vars without printing values
    if (existsSync(DEV_VARS_PATH)) {
      const existing = parseEnvFile(readFileSync(DEV_VARS_PATH, 'utf8'));
      for (const [k, v] of Object.entries(existing)) {
        if (v && v.trim() !== '') {
          template = setEnvValueInText(template, k, v);
        }
      }
    }
    writeFileSync(CONFIG_PATH, template, 'utf8');
    console.log('Created nazrat.config.env from template (preserving existing frontend/.dev.vars values).');
  }

  let rawText = readFileSync(CONFIG_PATH, 'utf8');
  let config = parseEnvFile(rawText);

  if (doLocal) {
    let generatedAny = false;
    for (const key of AUTO_SECRET_KEYS) {
      if (!config[key] || config[key].trim() === '') {
        const val = randomBytes(32).toString('hex');
        config[key] = val;
        rawText = setEnvValueInText(rawText, key, val);
        generatedAny = true;
        console.log(`Auto-generated strong 32-byte secret for ${key} (saved in nazrat.config.env).`);
      }
    }
    if (generatedAny) {
      writeFileSync(CONFIG_PATH, rawText, 'utf8');
    }

    writeDevVars(config);
    mkdirSync(dirname(GENERATED_TS_PATH), { recursive: true });
    writeFileSync(GENERATED_TS_PATH, generateGeneratedTsContent(config), 'utf8');
    updateWranglerJsonc(config);
    updateCloudflareConfig(config);
    console.log('Generated: frontend/.dev.vars, frontend/src/config/nazrat.generated.ts, and Cloudflare/Wrangler public config.');
  }

  if (doCheck) {
    printCheckDashboard(config);
  }
  if (doCloudflare) {
    pushCloudflareSecrets(config);
  }
  if (doSupabase) {
    pushSupabaseSecrets(config);
  }
  if (doGithub) {
    pushGithubSecrets(config);
  }
}

// Run only when invoked directly as a CLI script
if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  main();
}
