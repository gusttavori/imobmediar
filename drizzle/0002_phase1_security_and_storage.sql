-- 0002_phase1_security_and_storage.sql
-- Non-destructive, idempotent migration for Phase 1 (P0-05 user-scoped idempotency & P0-06 distributed rate limiting).

-- 1. Allow user-scoped idempotency keys without organization_id (e.g., POST /api/v1/organizations)
ALTER TABLE "idempotency_keys"
  ALTER COLUMN "organization_id" DROP NOT NULL;
--> statement-breakpoint

ALTER TABLE "idempotency_keys"
  ADD COLUMN IF NOT EXISTS "scope" varchar(30) NOT NULL DEFAULT 'org';
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'idempotency_keys_user_id_users_id_fk'
  ) THEN
    ALTER TABLE "idempotency_keys"
      ADD CONSTRAINT "idempotency_keys_user_id_users_id_fk"
      FOREIGN KEY ("user_id")
      REFERENCES "public"."users"("id")
      ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_idempotency_scope_org'
  ) THEN
    ALTER TABLE "idempotency_keys"
      ADD CONSTRAINT "chk_idempotency_scope_org"
      CHECK (((scope = 'user' AND organization_id IS NULL) OR (scope = 'org' AND organization_id IS NOT NULL)));
  END IF;
END $$;
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "uq_idempotency_user_scope_key"
  ON "idempotency_keys" USING btree ("user_id", "scope", "idempotency_key")
  WHERE ("organization_id" IS NULL);
--> statement-breakpoint

-- 2. Shared distributed rate limit counters table (PostgreSQL backend for multi-instance environments)
CREATE TABLE IF NOT EXISTS "rate_limits" (
  "key" varchar(255) PRIMARY KEY NOT NULL,
  "hits" integer DEFAULT 1 NOT NULL,
  "reset_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "idx_rate_limits_reset_at"
  ON "rate_limits" USING btree ("reset_at");
