CREATE TABLE "activities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"title" varchar(180) NOT NULL,
	"description" text,
	"activity_type" varchar(30) NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"priority" varchar(20) DEFAULT 'normal' NOT NULL,
	"due_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"responsible_member_id" uuid NOT NULL,
	"contact_id" uuid,
	"opportunity_id" uuid,
	"property_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"member_id" uuid,
	"action" varchar(80) NOT NULL,
	"entity_type" varchar(50) NOT NULL,
	"entity_id" uuid,
	"old_values" jsonb,
	"new_values" jsonb,
	"ip_address" varchar(64),
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"calculation_type" varchar(20) NOT NULL,
	"percentage" numeric(7, 4),
	"amount" numeric(14, 2) NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"paid_at" timestamp with time zone,
	"payment_reference" varchar(160),
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_commissions_tx_member" UNIQUE("transaction_id","member_id")
);
--> statement-breakpoint
CREATE TABLE "contact_roles" (
	"contact_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"role" varchar(40) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contact_roles_contact_id_role_pk" PRIMARY KEY("contact_id","role")
);
--> statement-breakpoint
CREATE TABLE "contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" varchar(180) NOT NULL,
	"contact_type" varchar(20) DEFAULT 'person' NOT NULL,
	"document" varchar(30),
	"email" varchar(255),
	"phone" varchar(30),
	"secondary_phone" varchar(30),
	"birth_date" date,
	"notes" text,
	"address" jsonb,
	"responsible_member_id" uuid,
	"visibility" varchar(20) DEFAULT 'private' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "uq_contacts_id_org" UNIQUE("id","organization_id")
);
--> statement-breakpoint
CREATE TABLE "custom_field_values" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"custom_field_id" uuid NOT NULL,
	"entity_type" varchar(30) NOT NULL,
	"contact_id" uuid,
	"property_id" uuid,
	"lead_id" uuid,
	"opportunity_id" uuid,
	"value" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_custom_field_values_entity_target" CHECK ((
        (entity_type = 'contact' AND contact_id IS NOT NULL AND property_id IS NULL AND lead_id IS NULL AND opportunity_id IS NULL) OR
        (entity_type = 'property' AND property_id IS NOT NULL AND contact_id IS NULL AND lead_id IS NULL AND opportunity_id IS NULL) OR
        (entity_type = 'lead' AND lead_id IS NOT NULL AND contact_id IS NULL AND property_id IS NULL AND opportunity_id IS NULL) OR
        (entity_type = 'opportunity' AND opportunity_id IS NOT NULL AND contact_id IS NULL AND property_id IS NULL AND lead_id IS NULL)
      ))
);
--> statement-breakpoint
CREATE TABLE "custom_fields" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"entity_type" varchar(30) NOT NULL,
	"name" varchar(100) NOT NULL,
	"field_key" varchar(100) NOT NULL,
	"field_type" varchar(20) NOT NULL,
	"options" jsonb,
	"is_required" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_custom_fields_key" UNIQUE("organization_id","entity_type","field_key"),
	CONSTRAINT "uq_custom_fields_id_org_entity" UNIQUE("id","organization_id","entity_type")
);
--> statement-breakpoint
CREATE TABLE "entity_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"contact_id" uuid,
	"lead_id" uuid,
	"property_id" uuid,
	"opportunity_id" uuid,
	"member_id" uuid NOT NULL,
	"permission_level" varchar(20) DEFAULT 'view' NOT NULL,
	"granted_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	CONSTRAINT "chk_entity_shares_single_target" CHECK (((contact_id IS NOT NULL)::int + (lead_id IS NOT NULL)::int + (property_id IS NOT NULL)::int + (opportunity_id IS NOT NULL)::int) = 1)
);
--> statement-breakpoint
CREATE TABLE "files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"uploaded_by" uuid NOT NULL,
	"storage_provider" varchar(40) NOT NULL,
	"storage_key" text NOT NULL,
	"original_name" varchar(255) NOT NULL,
	"mime_type" varchar(150) NOT NULL,
	"file_size" bigint NOT NULL,
	"checksum_sha256" varchar(64),
	"visibility" varchar(20) DEFAULT 'private' NOT NULL,
	"status" varchar(20) DEFAULT 'available' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "uq_files_id_org" UNIQUE("id","organization_id"),
	CONSTRAINT "uq_files_storage" UNIQUE("storage_provider","storage_key")
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"idempotency_key" varchar(255) NOT NULL,
	"request_hash" varchar(128) NOT NULL,
	"response_status" smallint,
	"response_body" jsonb,
	"status" varchar(20) DEFAULT 'processing' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "uq_idempotency_org_user_key" UNIQUE("organization_id","user_id","idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "interactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"contact_id" uuid,
	"lead_id" uuid,
	"opportunity_id" uuid,
	"interaction_type" varchar(30) NOT NULL,
	"description" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lead_conversions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"opportunity_id" uuid NOT NULL,
	"converted_by" uuid NOT NULL,
	"converted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_conversions_lead_id_unique" UNIQUE("lead_id"),
	CONSTRAINT "lead_conversions_opportunity_id_unique" UNIQUE("opportunity_id")
);
--> statement-breakpoint
CREATE TABLE "lead_import_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"import_id" uuid NOT NULL,
	"row_number" integer NOT NULL,
	"raw_data" jsonb NOT NULL,
	"normalized_data" jsonb,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"lead_id" uuid,
	"errors" jsonb,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_lead_import_rows_num" UNIQUE("import_id","row_number")
);
--> statement-breakpoint
CREATE TABLE "lead_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"imported_by" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"file_name" varchar(255) NOT NULL,
	"total_rows" integer DEFAULT 0 NOT NULL,
	"imported_rows" integer DEFAULT 0 NOT NULL,
	"skipped_rows" integer DEFAULT 0 NOT NULL,
	"failed_rows" integer DEFAULT 0 NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"mapping" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_lead_imports_id_org" UNIQUE("id","organization_id")
);
--> statement-breakpoint
CREATE TABLE "lead_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" varchar(100) NOT NULL,
	"source_type" varchar(40) DEFAULT 'other' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_lead_sources_org_name" UNIQUE("organization_id","name"),
	CONSTRAINT "uq_lead_sources_id_org" UNIQUE("id","organization_id")
);
--> statement-breakpoint
CREATE TABLE "lead_status_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"previous_status" varchar(30),
	"new_status" varchar(30) NOT NULL,
	"changed_by" uuid NOT NULL,
	"reason" text,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"contact_id" uuid,
	"source_id" uuid,
	"import_id" uuid,
	"title" varchar(180) NOT NULL,
	"description" text,
	"operation_type" varchar(20),
	"property_type" varchar(80),
	"desired_location" jsonb,
	"min_price" numeric(14, 2),
	"max_price" numeric(14, 2),
	"status" varchar(30) DEFAULT 'new' NOT NULL,
	"priority" varchar(20) DEFAULT 'normal' NOT NULL,
	"responsible_member_id" uuid,
	"created_by" uuid NOT NULL,
	"converted_at" timestamp with time zone,
	"discarded_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "uq_leads_id_org" UNIQUE("id","organization_id")
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"title" varchar(180) NOT NULL,
	"message" text,
	"notification_type" varchar(40) DEFAULT 'system' NOT NULL,
	"reference_type" varchar(30),
	"reference_id" uuid,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "opportunities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"pipeline_id" uuid NOT NULL,
	"stage_id" uuid NOT NULL,
	"lead_id" uuid,
	"title" varchar(180) NOT NULL,
	"operation_type" varchar(20) NOT NULL,
	"estimated_value" numeric(14, 2),
	"probability" smallint DEFAULT 0 NOT NULL,
	"expected_close_date" date,
	"status" varchar(20) DEFAULT 'open' NOT NULL,
	"lost_reason" text,
	"responsible_member_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"won_at" timestamp with time zone,
	"lost_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "uq_opportunities_id_org" UNIQUE("id","organization_id"),
	CONSTRAINT "uq_opportunities_id_org_lead" UNIQUE("id","organization_id","lead_id"),
	CONSTRAINT "uq_opportunities_id_pipe_org" UNIQUE("id","pipeline_id","organization_id")
);
--> statement-breakpoint
CREATE TABLE "opportunity_contacts" (
	"opportunity_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"participation_type" varchar(30) DEFAULT 'client' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opportunity_contacts_opportunity_id_contact_id_pk" PRIMARY KEY("opportunity_id","contact_id")
);
--> statement-breakpoint
CREATE TABLE "opportunity_participants" (
	"opportunity_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"participation_type" varchar(30) DEFAULT 'collaborator' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opportunity_participants_opportunity_id_member_id_pk" PRIMARY KEY("opportunity_id","member_id")
);
--> statement-breakpoint
CREATE TABLE "opportunity_properties" (
	"opportunity_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opportunity_properties_opportunity_id_property_id_pk" PRIMARY KEY("opportunity_id","property_id")
);
--> statement-breakpoint
CREATE TABLE "opportunity_stage_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"opportunity_id" uuid NOT NULL,
	"pipeline_id" uuid NOT NULL,
	"previous_stage_id" uuid,
	"new_stage_id" uuid NOT NULL,
	"changed_by" uuid NOT NULL,
	"notes" text,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"invited_email" varchar(255) NOT NULL,
	"token_hash" text NOT NULL,
	"invited_by" uuid NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_invitations_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "organization_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"joined_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_org_members_org_user" UNIQUE("organization_id","user_id"),
	CONSTRAINT "uq_org_members_id_org" UNIQUE("id","organization_id")
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(150) NOT NULL,
	"slug" varchar(100) NOT NULL,
	"document" varchar(30),
	"email" varchar(255),
	"phone" varchar(30),
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "organizations_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "permissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" varchar(100) NOT NULL,
	"description" text NOT NULL,
	CONSTRAINT "permissions_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "pipeline_stages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"pipeline_id" uuid NOT NULL,
	"name" varchar(100) NOT NULL,
	"position" integer NOT NULL,
	"stage_type" varchar(20) DEFAULT 'open' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"color" varchar(20),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_pipeline_stages_pos" UNIQUE("pipeline_id","position"),
	CONSTRAINT "uq_pipeline_stages_id_org" UNIQUE("id","organization_id"),
	CONSTRAINT "uq_pipeline_stages_id_pipe_org" UNIQUE("id","pipeline_id","organization_id")
);
--> statement-breakpoint
CREATE TABLE "pipelines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" varchar(100) NOT NULL,
	"operation_type" varchar(20) NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_pipelines_id_org" UNIQUE("id","organization_id")
);
--> statement-breakpoint
CREATE TABLE "properties" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"code" varchar(50) NOT NULL,
	"title" varchar(180) NOT NULL,
	"description" text,
	"property_type" varchar(60) NOT NULL,
	"purpose" varchar(20) DEFAULT 'sale' NOT NULL,
	"status" varchar(30) DEFAULT 'draft' NOT NULL,
	"sale_price" numeric(14, 2),
	"rent_price" numeric(14, 2),
	"condominium_fee" numeric(14, 2),
	"iptu_amount" numeric(14, 2),
	"built_area" numeric(12, 2),
	"land_area" numeric(12, 2),
	"bedrooms" smallint,
	"bathrooms" smallint,
	"suites" smallint,
	"parking_spaces" smallint,
	"address" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"city" varchar(100),
	"neighborhood" varchar(120),
	"state" char(2),
	"postal_code" varchar(9),
	"latitude" numeric(10, 7),
	"longitude" numeric(10, 7),
	"features" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"notes" text,
	"visibility" varchar(20) DEFAULT 'private' NOT NULL,
	"responsible_member_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "uq_properties_org_code" UNIQUE("organization_id","code"),
	CONSTRAINT "uq_properties_id_org" UNIQUE("id","organization_id")
);
--> statement-breakpoint
CREATE TABLE "property_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"assignment_type" varchar(30) DEFAULT 'responsible' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_property_assignments_prop_member" UNIQUE("property_id","member_id")
);
--> statement-breakpoint
CREATE TABLE "property_authorizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"authorization_type" varchar(30) NOT NULL,
	"status" varchar(25) DEFAULT 'pending' NOT NULL,
	"document_file_id" uuid,
	"authorized_by_contact_id" uuid,
	"valid_from" date,
	"expires_at" date,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "property_media" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"file_id" uuid,
	"static_url" text,
	"media_type" varchar(20) NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"is_cover" boolean DEFAULT false NOT NULL,
	"uploaded_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "property_owners" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"ownership_percentage" numeric(5, 2),
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_property_owners_prop_contact" UNIQUE("property_id","contact_id")
);
--> statement-breakpoint
CREATE TABLE "property_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"source_type" varchar(30) NOT NULL,
	"source_name" varchar(180),
	"partner_contact_id" uuid,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"opportunity_id" uuid NOT NULL,
	"property_id" uuid,
	"contact_id" uuid,
	"proposal_type" varchar(20) NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"conditions" text,
	"status" varchar(20) DEFAULT 'draft' NOT NULL,
	"valid_until" date,
	"sent_at" timestamp with time zone,
	"responded_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_proposals_id_org" UNIQUE("id","organization_id")
);
--> statement-breakpoint
CREATE TABLE "role_permissions" (
	"role_id" uuid NOT NULL,
	"permission_id" uuid NOT NULL,
	CONSTRAINT "role_permissions_role_id_permission_id_pk" PRIMARY KEY("role_id","permission_id")
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" varchar(80) NOT NULL,
	"description" text,
	"is_system" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_roles_org_name" UNIQUE("organization_id","name"),
	CONSTRAINT "uq_roles_id_org" UNIQUE("id","organization_id")
);
--> statement-breakpoint
CREATE TABLE "transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"opportunity_id" uuid NOT NULL,
	"proposal_id" uuid,
	"property_id" uuid,
	"transaction_type" varchar(20) NOT NULL,
	"gross_amount" numeric(14, 2) NOT NULL,
	"commission_total_amount" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"transaction_date" date NOT NULL,
	"contract_start_date" date,
	"contract_end_date" date,
	"renewal_of_transaction_id" uuid,
	"contract_reference" varchar(120),
	"notes" text,
	"status" varchar(20) DEFAULT 'confirmed' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_transactions_id_org" UNIQUE("id","organization_id")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"uid" text NOT NULL,
	"name" varchar(150) NOT NULL,
	"email" varchar(255) NOT NULL,
	"phone" varchar(30),
	"avatar_url" text,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"active_organization_id" uuid,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "users_uid_unique" UNIQUE("uid"),
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "visits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"opportunity_id" uuid,
	"contact_id" uuid NOT NULL,
	"responsible_member_id" uuid NOT NULL,
	"scheduled_at" timestamp with time zone NOT NULL,
	"duration_minutes" integer,
	"status" varchar(20) DEFAULT 'scheduled' NOT NULL,
	"feedback" text,
	"next_steps" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_responsible_member_id_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("responsible_member_id","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_contact_id_organization_id_contacts_id_organization_id_fk" FOREIGN KEY ("contact_id","organization_id") REFERENCES "public"."contacts"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_opportunity_id_organization_id_opportunities_id_organization_id_fk" FOREIGN KEY ("opportunity_id","organization_id") REFERENCES "public"."opportunities"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_property_id_organization_id_properties_id_organization_id_fk" FOREIGN KEY ("property_id","organization_id") REFERENCES "public"."properties"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_created_by_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("created_by","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_member_id_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("member_id","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_transaction_id_organization_id_transactions_id_organization_id_fk" FOREIGN KEY ("transaction_id","organization_id") REFERENCES "public"."transactions"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_member_id_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("member_id","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_roles" ADD CONSTRAINT "contact_roles_contact_id_organization_id_contacts_id_organization_id_fk" FOREIGN KEY ("contact_id","organization_id") REFERENCES "public"."contacts"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_responsible_member_id_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("responsible_member_id","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_created_by_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("created_by","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_custom_field_id_organization_id_entity_type_custom_fields_id_organization_id_entity_type_fk" FOREIGN KEY ("custom_field_id","organization_id","entity_type") REFERENCES "public"."custom_fields"("id","organization_id","entity_type") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_contact_id_organization_id_contacts_id_organization_id_fk" FOREIGN KEY ("contact_id","organization_id") REFERENCES "public"."contacts"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_property_id_organization_id_properties_id_organization_id_fk" FOREIGN KEY ("property_id","organization_id") REFERENCES "public"."properties"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_lead_id_organization_id_leads_id_organization_id_fk" FOREIGN KEY ("lead_id","organization_id") REFERENCES "public"."leads"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_opportunity_id_organization_id_opportunities_id_organization_id_fk" FOREIGN KEY ("opportunity_id","organization_id") REFERENCES "public"."opportunities"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entity_shares" ADD CONSTRAINT "entity_shares_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entity_shares" ADD CONSTRAINT "entity_shares_contact_id_organization_id_contacts_id_organization_id_fk" FOREIGN KEY ("contact_id","organization_id") REFERENCES "public"."contacts"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entity_shares" ADD CONSTRAINT "entity_shares_lead_id_organization_id_leads_id_organization_id_fk" FOREIGN KEY ("lead_id","organization_id") REFERENCES "public"."leads"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entity_shares" ADD CONSTRAINT "entity_shares_property_id_organization_id_properties_id_organization_id_fk" FOREIGN KEY ("property_id","organization_id") REFERENCES "public"."properties"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entity_shares" ADD CONSTRAINT "entity_shares_opportunity_id_organization_id_opportunities_id_organization_id_fk" FOREIGN KEY ("opportunity_id","organization_id") REFERENCES "public"."opportunities"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entity_shares" ADD CONSTRAINT "entity_shares_member_id_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("member_id","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entity_shares" ADD CONSTRAINT "entity_shares_granted_by_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("granted_by","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_uploaded_by_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("uploaded_by","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_organization_id_user_id_organization_members_organization_id_user_id_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."organization_members"("organization_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interactions" ADD CONSTRAINT "interactions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interactions" ADD CONSTRAINT "interactions_contact_id_organization_id_contacts_id_organization_id_fk" FOREIGN KEY ("contact_id","organization_id") REFERENCES "public"."contacts"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interactions" ADD CONSTRAINT "interactions_lead_id_organization_id_leads_id_organization_id_fk" FOREIGN KEY ("lead_id","organization_id") REFERENCES "public"."leads"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interactions" ADD CONSTRAINT "interactions_opportunity_id_organization_id_opportunities_id_organization_id_fk" FOREIGN KEY ("opportunity_id","organization_id") REFERENCES "public"."opportunities"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interactions" ADD CONSTRAINT "interactions_created_by_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("created_by","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_conversions" ADD CONSTRAINT "lead_conversions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_conversions" ADD CONSTRAINT "lead_conversions_lead_id_organization_id_leads_id_organization_id_fk" FOREIGN KEY ("lead_id","organization_id") REFERENCES "public"."leads"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_conversions" ADD CONSTRAINT "lead_conversions_opportunity_id_organization_id_lead_id_opportunities_id_organization_id_lead_id_fk" FOREIGN KEY ("opportunity_id","organization_id","lead_id") REFERENCES "public"."opportunities"("id","organization_id","lead_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_conversions" ADD CONSTRAINT "lead_conversions_converted_by_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("converted_by","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_import_rows" ADD CONSTRAINT "lead_import_rows_import_id_organization_id_lead_imports_id_organization_id_fk" FOREIGN KEY ("import_id","organization_id") REFERENCES "public"."lead_imports"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_import_rows" ADD CONSTRAINT "lead_import_rows_lead_id_organization_id_leads_id_organization_id_fk" FOREIGN KEY ("lead_id","organization_id") REFERENCES "public"."leads"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_imports" ADD CONSTRAINT "lead_imports_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_imports" ADD CONSTRAINT "lead_imports_imported_by_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("imported_by","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_imports" ADD CONSTRAINT "lead_imports_file_id_organization_id_files_id_organization_id_fk" FOREIGN KEY ("file_id","organization_id") REFERENCES "public"."files"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_sources" ADD CONSTRAINT "lead_sources_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_status_history" ADD CONSTRAINT "lead_status_history_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_status_history" ADD CONSTRAINT "lead_status_history_lead_id_organization_id_leads_id_organization_id_fk" FOREIGN KEY ("lead_id","organization_id") REFERENCES "public"."leads"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_status_history" ADD CONSTRAINT "lead_status_history_changed_by_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("changed_by","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_contact_id_organization_id_contacts_id_organization_id_fk" FOREIGN KEY ("contact_id","organization_id") REFERENCES "public"."contacts"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_source_id_organization_id_lead_sources_id_organization_id_fk" FOREIGN KEY ("source_id","organization_id") REFERENCES "public"."lead_sources"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_import_id_organization_id_lead_imports_id_organization_id_fk" FOREIGN KEY ("import_id","organization_id") REFERENCES "public"."lead_imports"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_responsible_member_id_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("responsible_member_id","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_created_by_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("created_by","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_member_id_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("member_id","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunities" ADD CONSTRAINT "opportunities_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunities" ADD CONSTRAINT "opportunities_pipeline_id_organization_id_pipelines_id_organization_id_fk" FOREIGN KEY ("pipeline_id","organization_id") REFERENCES "public"."pipelines"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunities" ADD CONSTRAINT "opportunities_stage_id_pipeline_id_organization_id_pipeline_stages_id_pipeline_id_organization_id_fk" FOREIGN KEY ("stage_id","pipeline_id","organization_id") REFERENCES "public"."pipeline_stages"("id","pipeline_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunities" ADD CONSTRAINT "opportunities_lead_id_organization_id_leads_id_organization_id_fk" FOREIGN KEY ("lead_id","organization_id") REFERENCES "public"."leads"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunities" ADD CONSTRAINT "opportunities_responsible_member_id_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("responsible_member_id","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunities" ADD CONSTRAINT "opportunities_created_by_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("created_by","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_contacts" ADD CONSTRAINT "opportunity_contacts_opportunity_id_organization_id_opportunities_id_organization_id_fk" FOREIGN KEY ("opportunity_id","organization_id") REFERENCES "public"."opportunities"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_contacts" ADD CONSTRAINT "opportunity_contacts_contact_id_organization_id_contacts_id_organization_id_fk" FOREIGN KEY ("contact_id","organization_id") REFERENCES "public"."contacts"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_participants" ADD CONSTRAINT "opportunity_participants_opportunity_id_organization_id_opportunities_id_organization_id_fk" FOREIGN KEY ("opportunity_id","organization_id") REFERENCES "public"."opportunities"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_participants" ADD CONSTRAINT "opportunity_participants_member_id_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("member_id","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_properties" ADD CONSTRAINT "opportunity_properties_opportunity_id_organization_id_opportunities_id_organization_id_fk" FOREIGN KEY ("opportunity_id","organization_id") REFERENCES "public"."opportunities"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_properties" ADD CONSTRAINT "opportunity_properties_property_id_organization_id_properties_id_organization_id_fk" FOREIGN KEY ("property_id","organization_id") REFERENCES "public"."properties"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_stage_history" ADD CONSTRAINT "opportunity_stage_history_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_stage_history" ADD CONSTRAINT "opportunity_stage_history_opportunity_id_pipeline_id_organization_id_opportunities_id_pipeline_id_organization_id_fk" FOREIGN KEY ("opportunity_id","pipeline_id","organization_id") REFERENCES "public"."opportunities"("id","pipeline_id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_stage_history" ADD CONSTRAINT "opportunity_stage_history_previous_stage_id_pipeline_id_organization_id_pipeline_stages_id_pipeline_id_organization_id_fk" FOREIGN KEY ("previous_stage_id","pipeline_id","organization_id") REFERENCES "public"."pipeline_stages"("id","pipeline_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_stage_history" ADD CONSTRAINT "opportunity_stage_history_new_stage_id_pipeline_id_organization_id_pipeline_stages_id_pipeline_id_organization_id_fk" FOREIGN KEY ("new_stage_id","pipeline_id","organization_id") REFERENCES "public"."pipeline_stages"("id","pipeline_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_stage_history" ADD CONSTRAINT "opportunity_stage_history_changed_by_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("changed_by","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_role_id_organization_id_roles_id_organization_id_fk" FOREIGN KEY ("role_id","organization_id") REFERENCES "public"."roles"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_invited_by_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("invited_by","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_role_id_organization_id_roles_id_organization_id_fk" FOREIGN KEY ("role_id","organization_id") REFERENCES "public"."roles"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_stages" ADD CONSTRAINT "pipeline_stages_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_stages" ADD CONSTRAINT "pipeline_stages_pipeline_id_organization_id_pipelines_id_organization_id_fk" FOREIGN KEY ("pipeline_id","organization_id") REFERENCES "public"."pipelines"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipelines" ADD CONSTRAINT "pipelines_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_responsible_member_id_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("responsible_member_id","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_created_by_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("created_by","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_assignments" ADD CONSTRAINT "property_assignments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_assignments" ADD CONSTRAINT "property_assignments_property_id_organization_id_properties_id_organization_id_fk" FOREIGN KEY ("property_id","organization_id") REFERENCES "public"."properties"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_assignments" ADD CONSTRAINT "property_assignments_member_id_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("member_id","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_authorizations" ADD CONSTRAINT "property_authorizations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_authorizations" ADD CONSTRAINT "property_authorizations_property_id_organization_id_properties_id_organization_id_fk" FOREIGN KEY ("property_id","organization_id") REFERENCES "public"."properties"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_authorizations" ADD CONSTRAINT "property_authorizations_document_file_id_organization_id_files_id_organization_id_fk" FOREIGN KEY ("document_file_id","organization_id") REFERENCES "public"."files"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_authorizations" ADD CONSTRAINT "property_authorizations_authorized_by_contact_id_organization_id_contacts_id_organization_id_fk" FOREIGN KEY ("authorized_by_contact_id","organization_id") REFERENCES "public"."contacts"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_media" ADD CONSTRAINT "property_media_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_media" ADD CONSTRAINT "property_media_property_id_organization_id_properties_id_organization_id_fk" FOREIGN KEY ("property_id","organization_id") REFERENCES "public"."properties"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_media" ADD CONSTRAINT "property_media_file_id_organization_id_files_id_organization_id_fk" FOREIGN KEY ("file_id","organization_id") REFERENCES "public"."files"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_media" ADD CONSTRAINT "property_media_uploaded_by_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("uploaded_by","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_owners" ADD CONSTRAINT "property_owners_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_owners" ADD CONSTRAINT "property_owners_property_id_organization_id_properties_id_organization_id_fk" FOREIGN KEY ("property_id","organization_id") REFERENCES "public"."properties"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_owners" ADD CONSTRAINT "property_owners_contact_id_organization_id_contacts_id_organization_id_fk" FOREIGN KEY ("contact_id","organization_id") REFERENCES "public"."contacts"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_sources" ADD CONSTRAINT "property_sources_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_sources" ADD CONSTRAINT "property_sources_property_id_organization_id_properties_id_organization_id_fk" FOREIGN KEY ("property_id","organization_id") REFERENCES "public"."properties"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_sources" ADD CONSTRAINT "property_sources_partner_contact_id_organization_id_contacts_id_organization_id_fk" FOREIGN KEY ("partner_contact_id","organization_id") REFERENCES "public"."contacts"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_opportunity_id_organization_id_opportunities_id_organization_id_fk" FOREIGN KEY ("opportunity_id","organization_id") REFERENCES "public"."opportunities"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_property_id_organization_id_properties_id_organization_id_fk" FOREIGN KEY ("property_id","organization_id") REFERENCES "public"."properties"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_contact_id_organization_id_contacts_id_organization_id_fk" FOREIGN KEY ("contact_id","organization_id") REFERENCES "public"."contacts"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_created_by_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("created_by","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_id_permissions_id_fk" FOREIGN KEY ("permission_id") REFERENCES "public"."permissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_opportunity_id_organization_id_opportunities_id_organization_id_fk" FOREIGN KEY ("opportunity_id","organization_id") REFERENCES "public"."opportunities"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_proposal_id_organization_id_proposals_id_organization_id_fk" FOREIGN KEY ("proposal_id","organization_id") REFERENCES "public"."proposals"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_property_id_organization_id_properties_id_organization_id_fk" FOREIGN KEY ("property_id","organization_id") REFERENCES "public"."properties"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "fk_transactions_renewal_org" FOREIGN KEY ("renewal_of_transaction_id","organization_id") REFERENCES "public"."transactions"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_created_by_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("created_by","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_active_organization_id_organizations_id_fk" FOREIGN KEY ("active_organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "fk_users_active_org_member" FOREIGN KEY ("active_organization_id","id") REFERENCES "public"."organization_members"("organization_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_property_id_organization_id_properties_id_organization_id_fk" FOREIGN KEY ("property_id","organization_id") REFERENCES "public"."properties"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_opportunity_id_organization_id_opportunities_id_organization_id_fk" FOREIGN KEY ("opportunity_id","organization_id") REFERENCES "public"."opportunities"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_contact_id_organization_id_contacts_id_organization_id_fk" FOREIGN KEY ("contact_id","organization_id") REFERENCES "public"."contacts"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_responsible_member_id_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("responsible_member_id","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_created_by_organization_id_organization_members_id_organization_id_fk" FOREIGN KEY ("created_by","organization_id") REFERENCES "public"."organization_members"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_activities_due" ON "activities" USING btree ("organization_id","responsible_member_id","due_at");--> statement-breakpoint
CREATE INDEX "idx_audit_logs_entity" ON "audit_logs" USING btree ("organization_id","entity_type","entity_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_commissions_member_status" ON "commissions" USING btree ("organization_id","member_id","status");--> statement-breakpoint
CREATE INDEX "idx_contacts_org_name" ON "contacts" USING btree ("organization_id","name");--> statement-breakpoint
CREATE INDEX "idx_contacts_org_email" ON "contacts" USING btree ("organization_id","email");--> statement-breakpoint
CREATE INDEX "idx_contacts_org_phone" ON "contacts" USING btree ("organization_id","phone");--> statement-breakpoint
CREATE INDEX "idx_contacts_responsible" ON "contacts" USING btree ("organization_id","responsible_member_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_custom_value_contact" ON "custom_field_values" USING btree ("custom_field_id","contact_id") WHERE contact_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_custom_value_property" ON "custom_field_values" USING btree ("custom_field_id","property_id") WHERE property_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_custom_value_lead" ON "custom_field_values" USING btree ("custom_field_id","lead_id") WHERE lead_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_custom_value_opportunity" ON "custom_field_values" USING btree ("custom_field_id","opportunity_id") WHERE opportunity_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_share_contact_member" ON "entity_shares" USING btree ("contact_id","member_id") WHERE contact_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_share_lead_member" ON "entity_shares" USING btree ("lead_id","member_id") WHERE lead_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_share_property_member" ON "entity_shares" USING btree ("property_id","member_id") WHERE property_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_share_opportunity_member" ON "entity_shares" USING btree ("opportunity_id","member_id") WHERE opportunity_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_entity_shares_member" ON "entity_shares" USING btree ("organization_id","member_id");--> statement-breakpoint
CREATE INDEX "idx_files_org_created" ON "files" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_idempotency_expiration" ON "idempotency_keys" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "idx_interactions_contact" ON "interactions" USING btree ("organization_id","contact_id","occurred_at");--> statement-breakpoint
CREATE INDEX "idx_lead_conversions_org_date" ON "lead_conversions" USING btree ("organization_id","converted_at");--> statement-breakpoint
CREATE INDEX "idx_lead_import_rows_status" ON "lead_import_rows" USING btree ("organization_id","import_id","status");--> statement-breakpoint
CREATE INDEX "idx_lead_status_history_lead" ON "lead_status_history" USING btree ("organization_id","lead_id","changed_at");--> statement-breakpoint
CREATE INDEX "idx_leads_org_status" ON "leads" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "idx_leads_responsible" ON "leads" USING btree ("organization_id","responsible_member_id");--> statement-breakpoint
CREATE INDEX "idx_leads_created" ON "leads" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_notifications_member_unread" ON "notifications" USING btree ("organization_id","member_id","created_at") WHERE read_at IS NULL;--> statement-breakpoint
CREATE INDEX "idx_opportunities_org_status" ON "opportunities" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "idx_opportunities_pipeline_stage" ON "opportunities" USING btree ("organization_id","pipeline_id","stage_id");--> statement-breakpoint
CREATE INDEX "idx_opportunities_responsible" ON "opportunities" USING btree ("organization_id","responsible_member_id");--> statement-breakpoint
CREATE INDEX "idx_opportunities_expected_close" ON "opportunities" USING btree ("organization_id","expected_close_date");--> statement-breakpoint
CREATE INDEX "idx_org_invitations_email_status" ON "organization_invitations" USING btree ("invited_email","status");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_default_pipeline_per_org_operation" ON "pipelines" USING btree ("organization_id","operation_type") WHERE is_default = true;--> statement-breakpoint
CREATE INDEX "idx_properties_org_status" ON "properties" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "idx_properties_org_type" ON "properties" USING btree ("organization_id","property_type");--> statement-breakpoint
CREATE INDEX "idx_properties_org_city_neighborhood" ON "properties" USING btree ("organization_id","city","neighborhood");--> statement-breakpoint
CREATE INDEX "idx_properties_responsible" ON "properties" USING btree ("organization_id","responsible_member_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_property_media_cover" ON "property_media" USING btree ("property_id") WHERE is_cover = true;--> statement-breakpoint
CREATE INDEX "idx_property_owners_contact" ON "property_owners" USING btree ("organization_id","contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_property_primary_owner" ON "property_owners" USING btree ("property_id") WHERE is_primary = true;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_confirmed_sale_per_opportunity" ON "transactions" USING btree ("organization_id","opportunity_id") WHERE transaction_type = 'sale' AND status = 'confirmed';--> statement-breakpoint
CREATE INDEX "idx_transactions_org_date" ON "transactions" USING btree ("organization_id","transaction_date");--> statement-breakpoint
CREATE INDEX "idx_transactions_opportunity" ON "transactions" USING btree ("organization_id","opportunity_id");--> statement-breakpoint
CREATE INDEX "idx_visits_schedule" ON "visits" USING btree ("organization_id","scheduled_at");