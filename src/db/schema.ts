import {
  pgTable,
  uuid,
  varchar,
  text,
  boolean,
  integer,
  smallint,
  numeric,
  date,
  timestamp,
  jsonb,
  bigint,
  char,
  unique,
  uniqueIndex,
  index,
  primaryKey,
  foreignKey,
  check,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

// 1. Organizações, usuários, papéis e permissões

export const organizations = pgTable('organizations', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 150 }).notNull(),
  slug: varchar('slug', { length: 100 }).notNull().unique(),
  document: varchar('document', { length: 30 }),
  email: varchar('email', { length: 255 }),
  phone: varchar('phone', { length: 30 }),
  status: varchar('status', { length: 20 }).notNull().default('active'),
  settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    uid: text('uid').notNull().unique(),
    name: varchar('name', { length: 150 }).notNull(),
    email: varchar('email', { length: 255 }).notNull().unique(),
    phone: varchar('phone', { length: 30 }),
    avatarUrl: text('avatar_url'),
    status: varchar('status', { length: 20 }).notNull().default('active'),
    activeOrganizationId: uuid('active_organization_id').references(() => organizations.id),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: 'fk_users_active_org_member',
      columns: [t.activeOrganizationId, t.id],
      foreignColumns: [organizationMembers.organizationId, organizationMembers.userId],
    }),
  ]
);

export const roles = pgTable(
  'roles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    name: varchar('name', { length: 80 }).notNull(),
    description: text('description'),
    isSystem: boolean('is_system').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_roles_org_name').on(t.organizationId, t.name),
    unique('uq_roles_id_org').on(t.id, t.organizationId),
  ]
);

export const permissions = pgTable('permissions', {
  id: uuid('id').defaultRandom().primaryKey(),
  code: varchar('code', { length: 100 }).notNull().unique(),
  description: text('description').notNull(),
});

export const rolePermissions = pgTable(
  'role_permissions',
  {
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    permissionId: uuid('permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permissionId] })]
);

export const organizationMembers = pgTable(
  'organization_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    userId: uuid('user_id')
      .notNull()
      .references((): AnyPgColumn => users.id),
    roleId: uuid('role_id').notNull(),
    status: varchar('status', { length: 20 }).notNull().default('active'),
    joinedAt: timestamp('joined_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_org_members_org_user').on(t.organizationId, t.userId),
    unique('uq_org_members_id_org').on(t.id, t.organizationId),
    foreignKey({
      columns: [t.roleId, t.organizationId],
      foreignColumns: [roles.id, roles.organizationId],
    }),
  ]
);

export const organizationInvitations = pgTable(
  'organization_invitations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    roleId: uuid('role_id').notNull(),
    invitedEmail: varchar('invited_email', { length: 255 }).notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    invitedBy: uuid('invited_by').notNull(),
    status: varchar('status', { length: 20 }).notNull().default('pending'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_org_invitations_email_status').on(t.invitedEmail, t.status),
    foreignKey({
      columns: [t.roleId, t.organizationId],
      foreignColumns: [roles.id, roles.organizationId],
    }),
    foreignKey({
      columns: [t.invitedBy, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

// 2. Contatos

export const contacts = pgTable(
  'contacts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    name: varchar('name', { length: 180 }).notNull(),
    contactType: varchar('contact_type', { length: 20 }).notNull().default('person'),
    document: varchar('document', { length: 30 }),
    email: varchar('email', { length: 255 }),
    phone: varchar('phone', { length: 30 }),
    secondaryPhone: varchar('secondary_phone', { length: 30 }),
    birthDate: date('birth_date'),
    notes: text('notes'),
    address: jsonb('address').$type<Record<string, unknown> | null>(),
    responsibleMemberId: uuid('responsible_member_id'),
    visibility: varchar('visibility', { length: 20 }).notNull().default('private'),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    unique('uq_contacts_id_org').on(t.id, t.organizationId),
    index('idx_contacts_org_name').on(t.organizationId, t.name),
    index('idx_contacts_org_email').on(t.organizationId, t.email),
    index('idx_contacts_org_phone').on(t.organizationId, t.phone),
    index('idx_contacts_responsible').on(t.organizationId, t.responsibleMemberId),
    foreignKey({
      columns: [t.responsibleMemberId, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
    foreignKey({
      columns: [t.createdBy, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

export const contactRoles = pgTable(
  'contact_roles',
  {
    contactId: uuid('contact_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    role: varchar('role', { length: 40 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.contactId, t.role] }),
    foreignKey({
      columns: [t.contactId, t.organizationId],
      foreignColumns: [contacts.id, contacts.organizationId],
    }).onDelete('cascade'),
  ]
);

// 3. Arquivos privados e importação de leads

export const files = pgTable(
  'files',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    uploadedBy: uuid('uploaded_by').notNull(),
    storageProvider: varchar('storage_provider', { length: 40 }).notNull(),
    storageKey: text('storage_key').notNull(),
    originalName: varchar('original_name', { length: 255 }).notNull(),
    mimeType: varchar('mime_type', { length: 150 }).notNull(),
    fileSize: bigint('file_size', { mode: 'number' }).notNull(),
    checksumSha256: varchar('checksum_sha256', { length: 64 }),
    visibility: varchar('visibility', { length: 20 }).notNull().default('private'),
    status: varchar('status', { length: 20 }).notNull().default('available'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    unique('uq_files_id_org').on(t.id, t.organizationId),
    unique('uq_files_storage').on(t.storageProvider, t.storageKey),
    index('idx_files_org_created').on(t.organizationId, t.createdAt),
    foreignKey({
      columns: [t.uploadedBy, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

export const leadSources = pgTable(
  'lead_sources',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    name: varchar('name', { length: 100 }).notNull(),
    sourceType: varchar('source_type', { length: 40 }).notNull().default('other'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_lead_sources_org_name').on(t.organizationId, t.name),
    unique('uq_lead_sources_id_org').on(t.id, t.organizationId),
  ]
);

export const leadImports = pgTable(
  'lead_imports',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    importedBy: uuid('imported_by').notNull(),
    fileId: uuid('file_id').notNull(),
    fileName: varchar('file_name', { length: 255 }).notNull(),
    totalRows: integer('total_rows').notNull().default(0),
    importedRows: integer('imported_rows').notNull().default(0),
    skippedRows: integer('skipped_rows').notNull().default(0),
    failedRows: integer('failed_rows').notNull().default(0),
    status: varchar('status', { length: 20 }).notNull().default('pending'),
    mapping: jsonb('mapping').$type<Record<string, string>>().notNull().default({}),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_lead_imports_id_org').on(t.id, t.organizationId),
    foreignKey({
      columns: [t.importedBy, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
    foreignKey({
      columns: [t.fileId, t.organizationId],
      foreignColumns: [files.id, files.organizationId],
    }),
  ]
);

export const leads = pgTable(
  'leads',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    contactId: uuid('contact_id'),
    sourceId: uuid('source_id'),
    importId: uuid('import_id'),
    title: varchar('title', { length: 180 }).notNull(),
    description: text('description'),
    operationType: varchar('operation_type', { length: 20 }),
    propertyType: varchar('property_type', { length: 80 }),
    desiredLocation: jsonb('desired_location').$type<Record<string, unknown> | null>(),
    minPrice: numeric('min_price', { precision: 14, scale: 2 }),
    maxPrice: numeric('max_price', { precision: 14, scale: 2 }),
    status: varchar('status', { length: 30 }).notNull().default('new'),
    priority: varchar('priority', { length: 20 }).notNull().default('normal'),
    responsibleMemberId: uuid('responsible_member_id'),
    createdBy: uuid('created_by').notNull(),
    convertedAt: timestamp('converted_at', { withTimezone: true }),
    discardedReason: text('discarded_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    unique('uq_leads_id_org').on(t.id, t.organizationId),
    index('idx_leads_org_status').on(t.organizationId, t.status),
    index('idx_leads_responsible').on(t.organizationId, t.responsibleMemberId),
    index('idx_leads_created').on(t.organizationId, t.createdAt),
    foreignKey({
      columns: [t.contactId, t.organizationId],
      foreignColumns: [contacts.id, contacts.organizationId],
    }),
    foreignKey({
      columns: [t.sourceId, t.organizationId],
      foreignColumns: [leadSources.id, leadSources.organizationId],
    }),
    foreignKey({
      columns: [t.importId, t.organizationId],
      foreignColumns: [leadImports.id, leadImports.organizationId],
    }),
    foreignKey({
      columns: [t.responsibleMemberId, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
    foreignKey({
      columns: [t.createdBy, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

export const leadImportRows = pgTable(
  'lead_import_rows',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id').notNull(),
    importId: uuid('import_id').notNull(),
    rowNumber: integer('row_number').notNull(),
    rawData: jsonb('raw_data').$type<Record<string, unknown>>().notNull(),
    normalizedData: jsonb('normalized_data').$type<Record<string, unknown> | null>(),
    status: varchar('status', { length: 20 }).notNull().default('pending'),
    leadId: uuid('lead_id'),
    errors: jsonb('errors').$type<unknown[] | null>(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_lead_import_rows_num').on(t.importId, t.rowNumber),
    index('idx_lead_import_rows_status').on(t.organizationId, t.importId, t.status),
    foreignKey({
      columns: [t.importId, t.organizationId],
      foreignColumns: [leadImports.id, leadImports.organizationId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.leadId, t.organizationId],
      foreignColumns: [leads.id, leads.organizationId],
    }),
  ]
);

export const leadStatusHistory = pgTable(
  'lead_status_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    leadId: uuid('lead_id').notNull(),
    previousStatus: varchar('previous_status', { length: 30 }),
    newStatus: varchar('new_status', { length: 30 }).notNull(),
    changedBy: uuid('changed_by').notNull(),
    reason: text('reason'),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_lead_status_history_lead').on(t.organizationId, t.leadId, t.changedAt),
    foreignKey({
      columns: [t.leadId, t.organizationId],
      foreignColumns: [leads.id, leads.organizationId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.changedBy, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

// 4. Imóveis, proprietários, origens, autorizações, atribuições e mídia

export const properties = pgTable(
  'properties',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    code: varchar('code', { length: 50 }).notNull(),
    title: varchar('title', { length: 180 }).notNull(),
    description: text('description'),
    propertyType: varchar('property_type', { length: 60 }).notNull(),
    purpose: varchar('purpose', { length: 20 }).notNull().default('sale'),
    status: varchar('status', { length: 30 }).notNull().default('draft'),
    salePrice: numeric('sale_price', { precision: 14, scale: 2 }),
    rentPrice: numeric('rent_price', { precision: 14, scale: 2 }),
    condominiumFee: numeric('condominium_fee', { precision: 14, scale: 2 }),
    iptuAmount: numeric('iptu_amount', { precision: 14, scale: 2 }),
    builtArea: numeric('built_area', { precision: 12, scale: 2 }),
    landArea: numeric('land_area', { precision: 12, scale: 2 }),
    bedrooms: smallint('bedrooms'),
    bathrooms: smallint('bathrooms'),
    suites: smallint('suites'),
    parkingSpaces: smallint('parking_spaces'),
    address: jsonb('address').$type<Record<string, unknown>>().notNull().default({}),
    city: varchar('city', { length: 100 }),
    neighborhood: varchar('neighborhood', { length: 120 }),
    state: char('state', { length: 2 }),
    postalCode: varchar('postal_code', { length: 9 }),
    latitude: numeric('latitude', { precision: 10, scale: 7 }),
    longitude: numeric('longitude', { precision: 10, scale: 7 }),
    features: jsonb('features').$type<Record<string, unknown>>().notNull().default({}),
    notes: text('notes'),
    visibility: varchar('visibility', { length: 20 }).notNull().default('private'),
    responsibleMemberId: uuid('responsible_member_id'),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    unique('uq_properties_org_code').on(t.organizationId, t.code),
    unique('uq_properties_id_org').on(t.id, t.organizationId),
    index('idx_properties_org_status').on(t.organizationId, t.status),
    index('idx_properties_org_type').on(t.organizationId, t.propertyType),
    index('idx_properties_org_city_neighborhood').on(t.organizationId, t.city, t.neighborhood),
    index('idx_properties_responsible').on(t.organizationId, t.responsibleMemberId),
    foreignKey({
      columns: [t.responsibleMemberId, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
    foreignKey({
      columns: [t.createdBy, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

export const propertyOwners = pgTable(
  'property_owners',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid('property_id').notNull(),
    contactId: uuid('contact_id').notNull(),
    ownershipPercentage: numeric('ownership_percentage', { precision: 5, scale: 2 }),
    isPrimary: boolean('is_primary').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_property_owners_prop_contact').on(t.propertyId, t.contactId),
    index('idx_property_owners_contact').on(t.organizationId, t.contactId),
    uniqueIndex('uq_property_primary_owner').on(t.propertyId).where(sql`is_primary = true`),
    foreignKey({
      columns: [t.propertyId, t.organizationId],
      foreignColumns: [properties.id, properties.organizationId],
    }),
    foreignKey({
      columns: [t.contactId, t.organizationId],
      foreignColumns: [contacts.id, contacts.organizationId],
    }),
  ]
);

export const propertySources = pgTable(
  'property_sources',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid('property_id').notNull(),
    sourceType: varchar('source_type', { length: 30 }).notNull(),
    sourceName: varchar('source_name', { length: 180 }),
    partnerContactId: uuid('partner_contact_id'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.propertyId, t.organizationId],
      foreignColumns: [properties.id, properties.organizationId],
    }),
    foreignKey({
      columns: [t.partnerContactId, t.organizationId],
      foreignColumns: [contacts.id, contacts.organizationId],
    }),
  ]
);

export const propertyAuthorizations = pgTable(
  'property_authorizations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid('property_id').notNull(),
    authorizationType: varchar('authorization_type', { length: 30 }).notNull(),
    status: varchar('status', { length: 25 }).notNull().default('pending'),
    documentFileId: uuid('document_file_id'),
    authorizedByContactId: uuid('authorized_by_contact_id'),
    validFrom: date('valid_from'),
    expiresAt: date('expires_at'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.propertyId, t.organizationId],
      foreignColumns: [properties.id, properties.organizationId],
    }),
    foreignKey({
      columns: [t.documentFileId, t.organizationId],
      foreignColumns: [files.id, files.organizationId],
    }),
    foreignKey({
      columns: [t.authorizedByContactId, t.organizationId],
      foreignColumns: [contacts.id, contacts.organizationId],
    }),
  ]
);

export const propertyAssignments = pgTable(
  'property_assignments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid('property_id').notNull(),
    memberId: uuid('member_id').notNull(),
    assignmentType: varchar('assignment_type', { length: 30 }).notNull().default('responsible'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_property_assignments_prop_member').on(t.propertyId, t.memberId),
    foreignKey({
      columns: [t.propertyId, t.organizationId],
      foreignColumns: [properties.id, properties.organizationId],
    }),
    foreignKey({
      columns: [t.memberId, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

export const propertyMedia = pgTable(
  'property_media',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid('property_id').notNull(),
    fileId: uuid('file_id'),
    staticUrl: text('static_url'),
    mediaType: varchar('media_type', { length: 20 }).notNull(),
    position: integer('position').notNull().default(0),
    isCover: boolean('is_cover').notNull().default(false),
    uploadedBy: uuid('uploaded_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_property_media_cover').on(t.propertyId).where(sql`is_cover = true`),
    foreignKey({
      columns: [t.propertyId, t.organizationId],
      foreignColumns: [properties.id, properties.organizationId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.fileId, t.organizationId],
      foreignColumns: [files.id, files.organizationId],
    }),
    foreignKey({
      columns: [t.uploadedBy, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

// 5. Funis e oportunidades

export const pipelines = pgTable(
  'pipelines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    name: varchar('name', { length: 100 }).notNull(),
    operationType: varchar('operation_type', { length: 20 }).notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_pipelines_id_org').on(t.id, t.organizationId),
    uniqueIndex('uq_default_pipeline_per_org_operation')
      .on(t.organizationId, t.operationType)
      .where(sql`is_default = true`),
  ]
);

export const pipelineStages = pgTable(
  'pipeline_stages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    pipelineId: uuid('pipeline_id').notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    position: integer('position').notNull(),
    stageType: varchar('stage_type', { length: 20 }).notNull().default('open'),
    isActive: boolean('is_active').notNull().default(true),
    color: varchar('color', { length: 20 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_pipeline_stages_pos').on(t.pipelineId, t.position),
    unique('uq_pipeline_stages_id_org').on(t.id, t.organizationId),
    unique('uq_pipeline_stages_id_pipe_org').on(t.id, t.pipelineId, t.organizationId),
    foreignKey({
      columns: [t.pipelineId, t.organizationId],
      foreignColumns: [pipelines.id, pipelines.organizationId],
    }).onDelete('cascade'),
  ]
);

export const opportunities = pgTable(
  'opportunities',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    pipelineId: uuid('pipeline_id').notNull(),
    stageId: uuid('stage_id').notNull(),
    leadId: uuid('lead_id'),
    title: varchar('title', { length: 180 }).notNull(),
    operationType: varchar('operation_type', { length: 20 }).notNull(),
    estimatedValue: numeric('estimated_value', { precision: 14, scale: 2 }),
    probability: smallint('probability').notNull().default(0),
    expectedCloseDate: date('expected_close_date'),
    status: varchar('status', { length: 20 }).notNull().default('open'),
    lostReason: text('lost_reason'),
    responsibleMemberId: uuid('responsible_member_id').notNull(),
    createdBy: uuid('created_by').notNull(),
    wonAt: timestamp('won_at', { withTimezone: true }),
    lostAt: timestamp('lost_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    unique('uq_opportunities_id_org').on(t.id, t.organizationId),
    unique('uq_opportunities_id_org_lead').on(t.id, t.organizationId, t.leadId),
    unique('uq_opportunities_id_pipe_org').on(t.id, t.pipelineId, t.organizationId),
    index('idx_opportunities_org_status').on(t.organizationId, t.status),
    index('idx_opportunities_pipeline_stage').on(t.organizationId, t.pipelineId, t.stageId),
    index('idx_opportunities_responsible').on(t.organizationId, t.responsibleMemberId),
    index('idx_opportunities_expected_close').on(t.organizationId, t.expectedCloseDate),
    foreignKey({
      columns: [t.pipelineId, t.organizationId],
      foreignColumns: [pipelines.id, pipelines.organizationId],
    }),
    foreignKey({
      columns: [t.stageId, t.pipelineId, t.organizationId],
      foreignColumns: [pipelineStages.id, pipelineStages.pipelineId, pipelineStages.organizationId],
    }),
    foreignKey({
      columns: [t.leadId, t.organizationId],
      foreignColumns: [leads.id, leads.organizationId],
    }),
    foreignKey({
      columns: [t.responsibleMemberId, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
    foreignKey({
      columns: [t.createdBy, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

export const leadConversions = pgTable(
  'lead_conversions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    leadId: uuid('lead_id').notNull().unique(),
    opportunityId: uuid('opportunity_id').notNull().unique(),
    convertedBy: uuid('converted_by').notNull(),
    convertedAt: timestamp('converted_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_lead_conversions_org_date').on(t.organizationId, t.convertedAt),
    foreignKey({
      columns: [t.leadId, t.organizationId],
      foreignColumns: [leads.id, leads.organizationId],
    }),
    foreignKey({
      columns: [t.opportunityId, t.organizationId, t.leadId],
      foreignColumns: [opportunities.id, opportunities.organizationId, opportunities.leadId],
    }),
    foreignKey({
      columns: [t.convertedBy, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

export const opportunityContacts = pgTable(
  'opportunity_contacts',
  {
    opportunityId: uuid('opportunity_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    contactId: uuid('contact_id').notNull(),
    participationType: varchar('participation_type', { length: 30 }).notNull().default('client'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.opportunityId, t.contactId] }),
    foreignKey({
      columns: [t.opportunityId, t.organizationId],
      foreignColumns: [opportunities.id, opportunities.organizationId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.contactId, t.organizationId],
      foreignColumns: [contacts.id, contacts.organizationId],
    }),
  ]
);

export const opportunityProperties = pgTable(
  'opportunity_properties',
  {
    opportunityId: uuid('opportunity_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    propertyId: uuid('property_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.opportunityId, t.propertyId] }),
    foreignKey({
      columns: [t.opportunityId, t.organizationId],
      foreignColumns: [opportunities.id, opportunities.organizationId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.propertyId, t.organizationId],
      foreignColumns: [properties.id, properties.organizationId],
    }),
  ]
);

export const opportunityParticipants = pgTable(
  'opportunity_participants',
  {
    opportunityId: uuid('opportunity_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    memberId: uuid('member_id').notNull(),
    participationType: varchar('participation_type', { length: 30 }).notNull().default('collaborator'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.opportunityId, t.memberId] }),
    foreignKey({
      columns: [t.opportunityId, t.organizationId],
      foreignColumns: [opportunities.id, opportunities.organizationId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.memberId, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

export const opportunityStageHistory = pgTable(
  'opportunity_stage_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    opportunityId: uuid('opportunity_id').notNull(),
    pipelineId: uuid('pipeline_id').notNull(),
    previousStageId: uuid('previous_stage_id'),
    newStageId: uuid('new_stage_id').notNull(),
    changedBy: uuid('changed_by').notNull(),
    notes: text('notes'),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.opportunityId, t.pipelineId, t.organizationId],
      foreignColumns: [opportunities.id, opportunities.pipelineId, opportunities.organizationId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.previousStageId, t.pipelineId, t.organizationId],
      foreignColumns: [pipelineStages.id, pipelineStages.pipelineId, pipelineStages.organizationId],
    }),
    foreignKey({
      columns: [t.newStageId, t.pipelineId, t.organizationId],
      foreignColumns: [pipelineStages.id, pipelineStages.pipelineId, pipelineStages.organizationId],
    }),
    foreignKey({
      columns: [t.changedBy, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

// 6. Atividades, visitas e interações

export const activities = pgTable(
  'activities',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    title: varchar('title', { length: 180 }).notNull(),
    description: text('description'),
    activityType: varchar('activity_type', { length: 30 }).notNull(),
    status: varchar('status', { length: 20 }).notNull().default('pending'),
    priority: varchar('priority', { length: 20 }).notNull().default('normal'),
    dueAt: timestamp('due_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    responsibleMemberId: uuid('responsible_member_id').notNull(),
    contactId: uuid('contact_id'),
    opportunityId: uuid('opportunity_id'),
    propertyId: uuid('property_id'),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_activities_due').on(t.organizationId, t.responsibleMemberId, t.dueAt),
    foreignKey({
      columns: [t.responsibleMemberId, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
    foreignKey({
      columns: [t.contactId, t.organizationId],
      foreignColumns: [contacts.id, contacts.organizationId],
    }),
    foreignKey({
      columns: [t.opportunityId, t.organizationId],
      foreignColumns: [opportunities.id, opportunities.organizationId],
    }),
    foreignKey({
      columns: [t.propertyId, t.organizationId],
      foreignColumns: [properties.id, properties.organizationId],
    }),
    foreignKey({
      columns: [t.createdBy, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

export const visits = pgTable(
  'visits',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid('property_id').notNull(),
    opportunityId: uuid('opportunity_id'),
    contactId: uuid('contact_id').notNull(),
    responsibleMemberId: uuid('responsible_member_id').notNull(),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
    durationMinutes: integer('duration_minutes'),
    status: varchar('status', { length: 20 }).notNull().default('scheduled'),
    feedback: text('feedback'),
    nextSteps: text('next_steps'),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_visits_schedule').on(t.organizationId, t.scheduledAt),
    foreignKey({
      columns: [t.propertyId, t.organizationId],
      foreignColumns: [properties.id, properties.organizationId],
    }),
    foreignKey({
      columns: [t.opportunityId, t.organizationId],
      foreignColumns: [opportunities.id, opportunities.organizationId],
    }),
    foreignKey({
      columns: [t.contactId, t.organizationId],
      foreignColumns: [contacts.id, contacts.organizationId],
    }),
    foreignKey({
      columns: [t.responsibleMemberId, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
    foreignKey({
      columns: [t.createdBy, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

export const interactions = pgTable(
  'interactions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    contactId: uuid('contact_id'),
    leadId: uuid('lead_id'),
    opportunityId: uuid('opportunity_id'),
    interactionType: varchar('interaction_type', { length: 30 }).notNull(),
    description: text('description').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_interactions_contact').on(t.organizationId, t.contactId, t.occurredAt),
    foreignKey({
      columns: [t.contactId, t.organizationId],
      foreignColumns: [contacts.id, contacts.organizationId],
    }),
    foreignKey({
      columns: [t.leadId, t.organizationId],
      foreignColumns: [leads.id, leads.organizationId],
    }),
    foreignKey({
      columns: [t.opportunityId, t.organizationId],
      foreignColumns: [opportunities.id, opportunities.organizationId],
    }),
    foreignKey({
      columns: [t.createdBy, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

// 7. Propostas, transações e comissões

export const proposals = pgTable(
  'proposals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    opportunityId: uuid('opportunity_id').notNull(),
    propertyId: uuid('property_id'),
    contactId: uuid('contact_id'),
    proposalType: varchar('proposal_type', { length: 20 }).notNull(),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    conditions: text('conditions'),
    status: varchar('status', { length: 20 }).notNull().default('draft'),
    validUntil: date('valid_until'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    respondedAt: timestamp('responded_at', { withTimezone: true }),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_proposals_id_org').on(t.id, t.organizationId),
    foreignKey({
      columns: [t.opportunityId, t.organizationId],
      foreignColumns: [opportunities.id, opportunities.organizationId],
    }),
    foreignKey({
      columns: [t.propertyId, t.organizationId],
      foreignColumns: [properties.id, properties.organizationId],
    }),
    foreignKey({
      columns: [t.contactId, t.organizationId],
      foreignColumns: [contacts.id, contacts.organizationId],
    }),
    foreignKey({
      columns: [t.createdBy, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

export const transactions = pgTable(
  'transactions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    opportunityId: uuid('opportunity_id').notNull(),
    proposalId: uuid('proposal_id'),
    propertyId: uuid('property_id'),
    transactionType: varchar('transaction_type', { length: 20 }).notNull(),
    grossAmount: numeric('gross_amount', { precision: 14, scale: 2 }).notNull(),
    commissionTotalAmount: numeric('commission_total_amount', { precision: 14, scale: 2 })
      .notNull()
      .default('0.00'),
    transactionDate: date('transaction_date').notNull(),
    contractStartDate: date('contract_start_date'),
    contractEndDate: date('contract_end_date'),
    renewalOfTransactionId: uuid('renewal_of_transaction_id'),
    contractReference: varchar('contract_reference', { length: 120 }),
    notes: text('notes'),
    status: varchar('status', { length: 20 }).notNull().default('confirmed'),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_transactions_id_org').on(t.id, t.organizationId),
    uniqueIndex('uq_confirmed_sale_per_opportunity')
      .on(t.organizationId, t.opportunityId)
      .where(sql`transaction_type = 'sale' AND status = 'confirmed'`),
    index('idx_transactions_org_date').on(t.organizationId, t.transactionDate),
    index('idx_transactions_opportunity').on(t.organizationId, t.opportunityId),
    foreignKey({
      columns: [t.opportunityId, t.organizationId],
      foreignColumns: [opportunities.id, opportunities.organizationId],
    }),
    foreignKey({
      columns: [t.proposalId, t.organizationId],
      foreignColumns: [proposals.id, proposals.organizationId],
    }),
    foreignKey({
      columns: [t.propertyId, t.organizationId],
      foreignColumns: [properties.id, properties.organizationId],
    }),
    foreignKey({
      name: 'fk_transactions_renewal_org',
      columns: [t.renewalOfTransactionId, t.organizationId],
      foreignColumns: [t.id, t.organizationId],
    }),
    foreignKey({
      columns: [t.createdBy, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

export const commissions = pgTable(
  'commissions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    transactionId: uuid('transaction_id').notNull(),
    memberId: uuid('member_id').notNull(),
    calculationType: varchar('calculation_type', { length: 20 }).notNull(),
    percentage: numeric('percentage', { precision: 7, scale: 4 }),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    status: varchar('status', { length: 20 }).notNull().default('pending'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    paymentReference: varchar('payment_reference', { length: 160 }),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_commissions_tx_member').on(t.transactionId, t.memberId),
    index('idx_commissions_member_status').on(t.organizationId, t.memberId, t.status),
    foreignKey({
      columns: [t.transactionId, t.organizationId],
      foreignColumns: [transactions.id, transactions.organizationId],
    }),
    foreignKey({
      columns: [t.memberId, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

// 8. Compartilhamentos

export const entityShares = pgTable(
  'entity_shares',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    contactId: uuid('contact_id'),
    leadId: uuid('lead_id'),
    propertyId: uuid('property_id'),
    opportunityId: uuid('opportunity_id'),
    memberId: uuid('member_id').notNull(),
    permissionLevel: varchar('permission_level', { length: 20 }).notNull().default('view'),
    grantedBy: uuid('granted_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_share_contact_member').on(t.contactId, t.memberId).where(sql`contact_id IS NOT NULL`),
    uniqueIndex('uq_share_lead_member').on(t.leadId, t.memberId).where(sql`lead_id IS NOT NULL`),
    uniqueIndex('uq_share_property_member').on(t.propertyId, t.memberId).where(sql`property_id IS NOT NULL`),
    uniqueIndex('uq_share_opportunity_member')
      .on(t.opportunityId, t.memberId)
      .where(sql`opportunity_id IS NOT NULL`),
    index('idx_entity_shares_member').on(t.organizationId, t.memberId),
    foreignKey({
      columns: [t.contactId, t.organizationId],
      foreignColumns: [contacts.id, contacts.organizationId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.leadId, t.organizationId],
      foreignColumns: [leads.id, leads.organizationId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.propertyId, t.organizationId],
      foreignColumns: [properties.id, properties.organizationId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.opportunityId, t.organizationId],
      foreignColumns: [opportunities.id, opportunities.organizationId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.memberId, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
    foreignKey({
      columns: [t.grantedBy, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
    check(
      'chk_entity_shares_single_target',
      sql`((contact_id IS NOT NULL)::int + (lead_id IS NOT NULL)::int + (property_id IS NOT NULL)::int + (opportunity_id IS NOT NULL)::int) = 1`
    ),
  ]
);

// 9. Notificações, campos personalizados e auditoria

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    memberId: uuid('member_id').notNull(),
    title: varchar('title', { length: 180 }).notNull(),
    message: text('message'),
    notificationType: varchar('notification_type', { length: 40 }).notNull().default('system'),
    referenceType: varchar('reference_type', { length: 30 }),
    referenceId: uuid('reference_id'),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_notifications_member_unread')
      .on(t.organizationId, t.memberId, t.createdAt)
      .where(sql`read_at IS NULL`),
    foreignKey({
      columns: [t.memberId, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

export const customFields = pgTable(
  'custom_fields',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    entityType: varchar('entity_type', { length: 30 }).notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    fieldKey: varchar('field_key', { length: 100 }).notNull(),
    fieldType: varchar('field_type', { length: 20 }).notNull(),
    options: jsonb('options').$type<string[] | null>(),
    isRequired: boolean('is_required').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    position: integer('position').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_custom_fields_key').on(t.organizationId, t.entityType, t.fieldKey),
    unique('uq_custom_fields_id_org_entity').on(t.id, t.organizationId, t.entityType),
  ]
);

export const customFieldValues = pgTable(
  'custom_field_values',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    customFieldId: uuid('custom_field_id').notNull(),
    entityType: varchar('entity_type', { length: 30 }).notNull(),
    contactId: uuid('contact_id'),
    propertyId: uuid('property_id'),
    leadId: uuid('lead_id'),
    opportunityId: uuid('opportunity_id'),
    value: jsonb('value'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_custom_value_contact')
      .on(t.customFieldId, t.contactId)
      .where(sql`contact_id IS NOT NULL`),
    uniqueIndex('uq_custom_value_property')
      .on(t.customFieldId, t.propertyId)
      .where(sql`property_id IS NOT NULL`),
    uniqueIndex('uq_custom_value_lead')
      .on(t.customFieldId, t.leadId)
      .where(sql`lead_id IS NOT NULL`),
    uniqueIndex('uq_custom_value_opportunity')
      .on(t.customFieldId, t.opportunityId)
      .where(sql`opportunity_id IS NOT NULL`),
    foreignKey({
      columns: [t.customFieldId, t.organizationId, t.entityType],
      foreignColumns: [customFields.id, customFields.organizationId, customFields.entityType],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.contactId, t.organizationId],
      foreignColumns: [contacts.id, contacts.organizationId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.propertyId, t.organizationId],
      foreignColumns: [properties.id, properties.organizationId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.leadId, t.organizationId],
      foreignColumns: [leads.id, leads.organizationId],
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.opportunityId, t.organizationId],
      foreignColumns: [opportunities.id, opportunities.organizationId],
    }).onDelete('cascade'),
    check(
      'chk_custom_field_values_entity_target',
      sql`(
        (entity_type = 'contact' AND contact_id IS NOT NULL AND property_id IS NULL AND lead_id IS NULL AND opportunity_id IS NULL) OR
        (entity_type = 'property' AND property_id IS NOT NULL AND contact_id IS NULL AND lead_id IS NULL AND opportunity_id IS NULL) OR
        (entity_type = 'lead' AND lead_id IS NOT NULL AND contact_id IS NULL AND property_id IS NULL AND opportunity_id IS NULL) OR
        (entity_type = 'opportunity' AND opportunity_id IS NOT NULL AND contact_id IS NULL AND property_id IS NULL AND lead_id IS NULL)
      )`
    ),
  ]
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    memberId: uuid('member_id'),
    action: varchar('action', { length: 80 }).notNull(),
    entityType: varchar('entity_type', { length: 50 }).notNull(),
    entityId: uuid('entity_id'),
    oldValues: jsonb('old_values').$type<Record<string, unknown> | null>(),
    newValues: jsonb('new_values').$type<Record<string, unknown> | null>(),
    ipAddress: varchar('ip_address', { length: 64 }),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_audit_logs_entity').on(t.organizationId, t.entityType, t.entityId, t.createdAt),
    foreignKey({
      columns: [t.memberId, t.organizationId],
      foreignColumns: [organizationMembers.id, organizationMembers.organizationId],
    }),
  ]
);

// 10. Idempotência de requisições

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id').references(() => organizations.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    scope: varchar('scope', { length: 30 }).notNull().default('org'),
    idempotencyKey: varchar('idempotency_key', { length: 255 }).notNull(),
    requestHash: varchar('request_hash', { length: 128 }).notNull(),
    responseStatus: smallint('response_status'),
    responseBody: jsonb('response_body').$type<Record<string, unknown> | null>(),
    status: varchar('status', { length: 20 }).notNull().default('processing'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    unique('uq_idempotency_org_user_key').on(t.organizationId, t.userId, t.idempotencyKey),
    uniqueIndex('uq_idempotency_user_scope_key')
      .on(t.userId, t.scope, t.idempotencyKey)
      .where(sql`${t.organizationId} IS NULL`),
    index('idx_idempotency_expiration').on(t.expiresAt),
    foreignKey({
      columns: [t.organizationId, t.userId],
      foreignColumns: [organizationMembers.organizationId, organizationMembers.userId],
    }),
    check(
      'chk_idempotency_scope_org',
      sql`((scope = 'user' AND organization_id IS NULL) OR (scope = 'org' AND organization_id IS NOT NULL))`
    ),
  ]
);

// 11. Rate limiting distribuído compartilhado

export const rateLimits = pgTable(
  'rate_limits',
  {
    key: varchar('key', { length: 255 }).primaryKey(),
    hits: integer('hits').notNull().default(1),
    resetAt: timestamp('reset_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_rate_limits_reset_at').on(t.resetAt)]
);
