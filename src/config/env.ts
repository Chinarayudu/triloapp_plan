import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
  // How often the real background timers fire — deliberately separate
  // from the fixed 10s billing-tick unit (calls.service.ts's
  // TICK_INTERVAL_MS), which is a business constant, not an ops knob:
  // conflating the two once meant overriding the scheduler cadence for
  // tests silently changed how much a tick actually costs. Tests override
  // these to a value the run will never reach and drive ticks
  // deterministically via direct calls instead — see vitest.config.ts.
  CALL_SCHEDULER_INTERVAL_MS: z.coerce.number().int().positive().default(10_000),
  CALL_RINGING_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  // Phase 11 background sweeps — same "ops knob, real timers overridden to
  // effectively-never in tests" convention as the two above. Both are
  // idempotent and directly callable outside their interval (admin.routes.ts's
  // GET /admin/reconciliation, and tests calling reapStaleCalls directly),
  // so the interval only controls how often the *unattended* sweep runs.
  CALL_REAPER_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  WALLET_RECONCILIATION_INTERVAL_MS: z.coerce.number().int().positive().default(60 * 60_000),
  // How long a host's dropped connection gets before their live broadcast
  // is auto-ended (realtime/socket.ts) — same "ops knob, real timers
  // overridden to effectively-never in tests" convention as the two above.
  // Directly callable outside the timer too (checkAbandonedBroadcast is
  // exported specifically so tests don't wait on a real disconnect timer).
  LIVE_BROADCAST_DISCONNECT_GRACE_MS: z.coerce.number().int().positive().default(15_000),
  // Same idea for a 1:1 call: how long either party's dropped connection
  // gets to come back before the ongoing call is ended (realtime/socket.ts's
  // checkAbandonedCall). Billing keeps running during this window, so keep
  // it short — it only needs to cover a brief network blip or app reload.
  CALL_DISCONNECT_GRACE_MS: z.coerce.number().int().positive().default(20_000),
  // Optional as a group — otpSender.ts falls back to dev-mode logging when
  // any of these is missing. All three or none; there's no valid
  // partially-configured state.
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_PHONE_NUMBER: z.string().optional(),
  // Explicit opt-in, off by default: having Twilio credentials configured
  // does NOT by itself mean every dev-server request should send a real
  // SMS — local/manual smoke testing routinely uses made-up phone numbers,
  // and this Twilio account is a trial (can only reach numbers verified in
  // the Twilio console). Flip this on deliberately when testing against a
  // real, verified number. Always on in production, always off in tests,
  // regardless of this flag.
  //
  // z.coerce.boolean() is NOT used here on purpose — it coerces via
  // Boolean(str), under which the string "false" is truthy, silently
  // inverting anyone's intent to turn this off.
  OTP_REAL_SMS_IN_DEV: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  // Dev-only escape hatch while the frontend apps have no real OTP/SMS
  // delivery wired up yet: when on, POST /auth/otp/verify accepts any
  // phone + any 6-digit code (otp.service.ts's verifyOtp skips the actual
  // check entirely). Off by default so existing wrong-code/attempts tests
  // stay meaningful; hard-disabled in production regardless of this value,
  // same belt-and-suspenders convention as every other dev escape hatch
  // in this file (see OTP_REAL_SMS_IN_DEV above).
  OTP_BYPASS_VERIFICATION: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  // Optional as a group, same convention as the Twilio vars above — object
  // storage (KYC uploads) simply isn't available if these are missing;
  // s3.ts fails loudly on first use rather than pretending to work.
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  AWS_REGION: z.string().optional(),
  AWS_S3_BUCKET_NAME: z.string().optional(),
  // Optional override for an S3-compatible endpoint — local MinIO in CI/dev
  // (see .github/workflows/ci.yml), Cloudflare R2 in production (moved off
  // AWS S3 when the AWS account was blocked, 2026-12). Omit to talk to AWS S3.
  AWS_S3_ENDPOINT: z.string().optional(),
  // Where avatar/gallery files are publicly readable, e.g. the R2 bucket's
  // custom domain. R2's S3 endpoint itself never serves unsigned reads, so
  // a non-local AWS_S3_ENDPOINT requires this (guard below).
  AWS_S3_PUBLIC_URL: z.string().url().optional(),
  // Optional as a group — AWS Rekognition for chat-photo moderation
  // (lib/imageModeration.ts). Separate from the storage keys above because
  // storage can live outside AWS (R2). Required in production (guard below).
  REKOGNITION_ACCESS_KEY_ID: z.string().optional(),
  REKOGNITION_SECRET_ACCESS_KEY: z.string().optional(),
  REKOGNITION_REGION: z.string().optional(),
  // Optional as a group, same convention — agoraToken.ts falls back to a
  // clearly-fake stub token when these are missing rather than failing,
  // since call flows still need to be buildable/testable without a real
  // Agora project configured.
  AGORA_APP_ID: z.string().optional(),
  AGORA_APP_CERTIFICATE: z.string().optional(),
  // Optional as a pair — TURN relay for "p2p" calls (lib/iceServers.ts),
  // from a Cloudflare Realtime TURN key. Missing means STUN only: calls
  // still connect directly for most networks, but the ~15-20% behind strict
  // NAT/carrier firewalls that need a relay will fail to connect media.
  CLOUDFLARE_TURN_KEY_ID: z.string().optional(),
  CLOUDFLARE_TURN_API_TOKEN: z.string().optional(),
  // Optional as a pair — Agora RESTful API credentials (Agora console →
  // RESTful API → Customer ID/Secret; not the App ID/Certificate above).
  // Only needed for the admin "ban the channel when it ends" switch
  // (lib/agoraChannel.ts); without them that switch logs a warning and does nothing.
  AGORA_CUSTOMER_ID: z.string().optional(),
  AGORA_CUSTOMER_SECRET: z.string().optional(),
  // Optional as a pair — Cloudflare Realtime SFU app (lib/cloudflareSfu.ts),
  // used only by live broadcasts switched to the "cloudflare" provider. Missing
  // means that provider fails loudly (503) when a broadcast tries to use it.
  CLOUDFLARE_REALTIME_APP_ID: z.string().optional(),
  CLOUDFLARE_REALTIME_APP_SECRET: z.string().optional(),
  // Cashfree (lib/cashfree.ts). "sandbox" = test keys, fake money; see the
  // production guard below. PG pair = wallet recharge + VIP checkout; if
  // missing, those fall back to the dev-stub flow (dev-resolve endpoints)
  // outside production and fail loudly in production.
  CASHFREE_ENV: z.enum(["sandbox", "production"]).default("sandbox"),
  CASHFREE_PG_APP_ID: z.string().optional(),
  CASHFREE_PG_SECRET_KEY: z.string().optional(),
  // Payouts (host withdrawals, lib/payout.ts) — a separate Cashfree product with
  // its own keys. The public key signs every Payouts call (X-Cf-Signature)
  // instead of IP whitelisting. Give it as a file path (local) or as the PEM
  // text itself (hosts like Render where a file is awkward; "\n" escapes are
  // fine). Missing = dev-stub payouts outside production.
  CASHFREE_PAYOUT_CLIENT_ID: z.string().optional(),
  CASHFREE_PAYOUT_CLIENT_SECRET: z.string().optional(),
  CASHFREE_PAYOUT_PUBLIC_KEY_PATH: z.string().optional(),
  CASHFREE_PAYOUT_PUBLIC_KEY: z.string().optional(),
  // Where Cashfree sends the user back after checkout (the User app).
  USER_APP_URL: z.string().url().optional(),
  // This backend's public https URL — sent to Cashfree as each order's
  // notify_url (webhook). Unset = no webhook; payments are then only
  // confirmed when the app checks the order status (GET /wallet/recharge/:id).
  BACKEND_PUBLIC_URL: z.string().url().optional(),
  // The platform's legal billing identity, shown in the Host app invoice's
  // "Billed to" box (GET /config's invoiceCompany). All three or none.
  INVOICE_COMPANY_NAME: z.string().optional(),
  INVOICE_COMPANY_ADDRESS: z.string().optional(),
  INVOICE_COMPANY_GSTIN: z.string().optional(),
  // Claude API key for the support bot (support/supportBot.service.ts).
  // Unset = the bot never replies, even when switched on in admin; tickets
  // simply wait for a person, as before the bot existed.
  ANTHROPIC_API_KEY: z.string().optional(),
  // Optional as a group — Firebase Phone Auth login (lib/firebaseAuth.ts,
  // POST /auth/firebase/verify): the apps do the OTP with the Firebase SDK
  // (Firebase sends the SMS, so no DLT registration of our own is needed) and
  // the backend verifies the resulting ID token. From the Firebase project's
  // service account key (Project settings → Service accounts). The private key
  // may be pasted with literal "\n" escapes. Missing = that endpoint returns 503.
  FIREBASE_PROJECT_ID: z.string().optional(),
  FIREBASE_CLIENT_EMAIL: z.string().optional(),
  FIREBASE_PRIVATE_KEY: z.string().optional(),
  // Optional (lib/redis.ts). Set it before running more than one backend
  // instance: presence, call timers, rate limits, Socket.IO fan-out and the
  // support bot lock then live in Redis. Unset = all of that stays in memory,
  // which is only correct for a single instance.
  // An empty value (as in .env.example) counts as unset.
  REDIS_URL: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .regex(/^rediss?:\/\//, "REDIS_URL must start with redis:// or rediss://")
      .optional(),
  ),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment variables:", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

// A production server taking sandbox payments would credit real wallets for
// fake test-card payments — real calls and gifts paid for with nothing.
if (parsed.data.NODE_ENV === "production" && parsed.data.CASHFREE_ENV !== "production") {
  console.error("NODE_ENV=production requires CASHFREE_ENV=production (sandbox payments would credit real wallets)");
  process.exit(1);
}

// Uploads store the file's full URL in the database (lib/s3.ts's getPublicUrl).
// With storage on a local MinIO but a shared database (e.g. the live Neon DB),
// every upload saves a localhost URL there that no one else can load — this
// happened to real accounts' profile photos (BUG_HISTORY.md, 2026-10-13).
const isLocalHost = (url: string) => /^[a-z]+:\/\/(?:[^@/]*@)?(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(url);
if (parsed.data.AWS_S3_ENDPOINT && isLocalHost(parsed.data.AWS_S3_ENDPOINT) && !isLocalHost(parsed.data.DATABASE_URL)) {
  console.error(
    "AWS_S3_ENDPOINT is a local MinIO but DATABASE_URL is a shared database — uploads would save localhost URLs into it. " +
      "Use a local database with local MinIO, or real S3 settings (no AWS_S3_ENDPOINT) with the shared database.",
  );
  process.exit(1);
}

if (parsed.data.AWS_S3_ENDPOINT && !isLocalHost(parsed.data.AWS_S3_ENDPOINT) && !parsed.data.AWS_S3_PUBLIC_URL) {
  console.error("AWS_S3_ENDPOINT is a hosted S3-compatible store (e.g. R2) — set AWS_S3_PUBLIC_URL so avatar/gallery URLs are loadable");
  process.exit(1);
}

// Without Rekognition, chat photos would be delivered unchecked — 18+ content
// is prohibited on this platform.
const rekognitionConfigured = Boolean(
  parsed.data.REKOGNITION_ACCESS_KEY_ID && parsed.data.REKOGNITION_SECRET_ACCESS_KEY && parsed.data.REKOGNITION_REGION,
);
if (parsed.data.NODE_ENV === "production" && !rekognitionConfigured) {
  console.error("NODE_ENV=production requires REKOGNITION_ACCESS_KEY_ID/REKOGNITION_SECRET_ACCESS_KEY/REKOGNITION_REGION (chat-photo moderation)");
  process.exit(1);
}

export const env = parsed.data;
