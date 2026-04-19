import "dotenv/config";

import { z } from "zod";

const isVitest = process.env.VITEST === "true";
const inferredNodeEnv =
  process.env.NODE_ENV ?? (isVitest ? "test" : "development");
const isProduction = inferredNodeEnv === "production";

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default(isVitest ? "test" : "development"),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1).optional(),
  JWT_SECRET: z.string().min(16),
  CORS_ALLOWED_ORIGINS: z.string().min(1),
  DOMAIN: z.string().min(1).optional(),
  TURN_REALM: z.string().min(1).optional(),
  TURN_PORT: z.coerce.number().default(3478),
  TURN_SECRET: z.string().min(1).optional(),
  TURN_USERNAME: z.string().min(1).optional(),
  TURN_PASSWORD: z.string().min(1).optional(),
  TURN_CREDENTIAL_TTL_SECONDS: z.coerce.number().int().positive().default(3600),
  SOCKET_PATH: z.string().min(1).default("/ws")
});

const parsed = envSchema.safeParse({
  ...process.env,
  NODE_ENV: inferredNodeEnv,
  DATABASE_URL:
    process.env.DATABASE_URL ??
    (isVitest
      ? "postgresql://test:test@localhost:5432/voxa_test?schema=public"
      : undefined),
  JWT_SECRET:
    process.env.JWT_SECRET ??
    (isVitest ? "test-secret-should-be-long-enough" : undefined),
  CORS_ALLOWED_ORIGINS:
    process.env.CORS_ALLOWED_ORIGINS ??
    (isProduction ? undefined : "http://localhost:3000"),
  TURN_REALM: process.env.TURN_REALM ?? process.env.DOMAIN
});

if (!parsed.success) {
  console.error("Invalid backend environment", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = {
  ...parsed.data,
  corsAllowedOrigins: parsed.data.CORS_ALLOWED_ORIGINS.split(",")
    .map((value) => value.trim())
    .filter(Boolean),
  turnServerHost:
    parsed.data.DOMAIN?.trim() || parsed.data.TURN_REALM?.trim() || null,
  turnRealm: parsed.data.TURN_REALM?.trim() || null
};

export type AppConfig = typeof config;
