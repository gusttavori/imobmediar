-- 0001_security_integrity_and_rbac_backfill.sql
-- Non-destructive, idempotent migration for security integrity constraints and RBAC backfill.

-- 1. Clean up any orphaned active_organization_id before adding composite FK to organization_members
UPDATE "users" u
SET "active_organization_id" = NULL
WHERE u."active_organization_id" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "organization_members" m
    WHERE m."organization_id" = u."active_organization_id"
      AND m."user_id" = u."id"
  );
--> statement-breakpoint

-- 2. Replace single-column renewal FK with composite tenant-safe FK on transactions
ALTER TABLE "transactions"
  DROP CONSTRAINT IF EXISTS "transactions_renewal_of_transaction_id_transactions_id_fk";
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_transactions_renewal_org'
  ) THEN
    ALTER TABLE "transactions"
      ADD CONSTRAINT "fk_transactions_renewal_org"
      FOREIGN KEY ("renewal_of_transaction_id", "organization_id")
      REFERENCES "public"."transactions"("id", "organization_id")
      ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

-- 3. Enforce users.active_organization_id membership integrity via composite FK
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_users_active_org_member'
  ) THEN
    ALTER TABLE "users"
      ADD CONSTRAINT "fk_users_active_org_member"
      FOREIGN KEY ("active_organization_id", "id")
      REFERENCES "public"."organization_members"("organization_id", "user_id")
      ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

-- 4. Enforce single target entity on entity_shares
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_entity_shares_single_target'
  ) THEN
    ALTER TABLE "entity_shares"
      ADD CONSTRAINT "chk_entity_shares_single_target"
      CHECK (
        ((contact_id IS NOT NULL)::int + (lead_id IS NOT NULL)::int + (property_id IS NOT NULL)::int + (opportunity_id IS NOT NULL)::int) = 1
      );
  END IF;
END $$;
--> statement-breakpoint

-- 5. Enforce entity_type <-> target column coherence on custom_field_values
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_custom_field_values_entity_target'
  ) THEN
    ALTER TABLE "custom_field_values"
      ADD CONSTRAINT "chk_custom_field_values_entity_target"
      CHECK (
        (entity_type = 'contact' AND contact_id IS NOT NULL AND property_id IS NULL AND lead_id IS NULL AND opportunity_id IS NULL) OR
        (entity_type = 'property' AND property_id IS NOT NULL AND contact_id IS NULL AND lead_id IS NULL AND opportunity_id IS NULL) OR
        (entity_type = 'lead' AND lead_id IS NOT NULL AND contact_id IS NULL AND property_id IS NULL AND opportunity_id IS NULL) OR
        (entity_type = 'opportunity' AND opportunity_id IS NOT NULL AND contact_id IS NULL AND property_id IS NULL AND lead_id IS NULL)
      );
  END IF;
END $$;
--> statement-breakpoint

-- 6. Idempotent catalog insert for all 37 RBAC permission codes
INSERT INTO "permissions" ("code", "description")
VALUES
  ('dashboard.view', 'dashboard.view'),
  ('contacts.view', 'contacts.view'),
  ('contacts.create', 'contacts.create'),
  ('contacts.edit', 'contacts.edit'),
  ('contacts.delete', 'contacts.delete'),
  ('leads.view', 'leads.view'),
  ('leads.create', 'leads.create'),
  ('leads.edit', 'leads.edit'),
  ('leads.delete', 'leads.delete'),
  ('leads.convert', 'leads.convert'),
  ('leads.import', 'leads.import'),
  ('properties.view', 'properties.view'),
  ('properties.create', 'properties.create'),
  ('properties.edit', 'properties.edit'),
  ('properties.delete', 'properties.delete'),
  ('files.manage', 'files.manage'),
  ('pipelines.manage', 'pipelines.manage'),
  ('opportunities.view', 'opportunities.view'),
  ('opportunities.create', 'opportunities.create'),
  ('opportunities.edit', 'opportunities.edit'),
  ('opportunities.move_stage', 'opportunities.move_stage'),
  ('opportunities.win', 'opportunities.win'),
  ('opportunities.lose', 'opportunities.lose'),
  ('activities.view', 'activities.view'),
  ('activities.manage', 'activities.manage'),
  ('visits.view', 'visits.view'),
  ('visits.manage', 'visits.manage'),
  ('interactions.create', 'interactions.create'),
  ('proposals.view', 'proposals.view'),
  ('proposals.manage', 'proposals.manage'),
  ('transactions.view', 'transactions.view'),
  ('transactions.manage', 'transactions.manage'),
  ('commissions.view', 'commissions.view'),
  ('commissions.manage', 'commissions.manage'),
  ('reports.view', 'reports.view'),
  ('members.manage', 'members.manage'),
  ('settings.manage', 'settings.manage')
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint

-- 7. Idempotent backfill for existing system roles (never alters custom roles where is_system = false)
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r
CROSS JOIN "permissions" p
WHERE r."is_system" = true
  AND (
    (r."name" = 'Administrador' AND p."code" IN (
      'dashboard.view',
      'contacts.view', 'contacts.create', 'contacts.edit', 'contacts.delete',
      'leads.view', 'leads.create', 'leads.edit', 'leads.delete', 'leads.convert', 'leads.import',
      'properties.view', 'properties.create', 'properties.edit', 'properties.delete',
      'files.manage', 'pipelines.manage',
      'opportunities.view', 'opportunities.create', 'opportunities.edit', 'opportunities.move_stage', 'opportunities.win', 'opportunities.lose',
      'activities.view', 'activities.manage', 'visits.view', 'visits.manage', 'interactions.create',
      'proposals.view', 'proposals.manage', 'transactions.view', 'transactions.manage', 'commissions.view', 'commissions.manage',
      'reports.view', 'members.manage', 'settings.manage'
    ))
    OR
    (r."name" = 'Gestor' AND p."code" IN (
      'dashboard.view',
      'contacts.view', 'contacts.create', 'contacts.edit', 'contacts.delete',
      'leads.view', 'leads.create', 'leads.edit', 'leads.delete', 'leads.convert', 'leads.import',
      'properties.view', 'properties.create', 'properties.edit', 'properties.delete',
      'files.manage', 'pipelines.manage',
      'opportunities.view', 'opportunities.create', 'opportunities.edit', 'opportunities.move_stage', 'opportunities.win', 'opportunities.lose',
      'activities.view', 'activities.manage', 'visits.view', 'visits.manage', 'interactions.create',
      'proposals.view', 'proposals.manage', 'transactions.view', 'transactions.manage', 'commissions.view', 'commissions.manage',
      'reports.view', 'members.manage'
    ))
    OR
    (r."name" = 'Corretor' AND p."code" IN (
      'dashboard.view',
      'contacts.view', 'contacts.create', 'contacts.edit',
      'leads.view', 'leads.create', 'leads.edit', 'leads.convert',
      'properties.view', 'properties.create', 'properties.edit',
      'files.manage',
      'opportunities.view', 'opportunities.create', 'opportunities.edit', 'opportunities.move_stage', 'opportunities.win', 'opportunities.lose',
      'activities.view', 'activities.manage', 'visits.view', 'visits.manage', 'interactions.create',
      'proposals.view', 'proposals.manage', 'transactions.view', 'commissions.view'
    ))
    OR
    (r."name" = 'Assistente' AND p."code" IN (
      'dashboard.view',
      'contacts.view', 'contacts.create',
      'leads.view', 'leads.create',
      'properties.view',
      'opportunities.view',
      'activities.view', 'activities.manage', 'visits.view', 'visits.manage', 'interactions.create'
    ))
  )
ON CONFLICT DO NOTHING;