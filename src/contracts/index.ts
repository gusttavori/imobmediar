import { z } from 'zod';

export const uuidSchema = z.string().uuid();
export const dateStringSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data deve usar formato YYYY-MM-DD');
export const isoDateTimeSchema = z.string().datetime({ offset: true }).or(z.string().datetime());
export const moneySchema = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,2})?$/, 'Valor monetário deve ser string decimal positiva (ex: 350000.00)');

export const customFieldValueInputSchema = z
  .object({
    fieldId: uuidSchema,
    value: z.unknown(),
  })
  .strict();

const nonEmptyPatch = <T extends z.ZodRawShape>(schema: z.ZodObject<T>) =>
  schema.partial().strict().refine((obj) => Object.keys(obj).length >= 1, {
    message: 'Ao menos um campo editável deve ser enviado.',
  });

const PROTOTYPE_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function assertNoPrototypePollution(value: unknown, depth = 0): void {
  if (depth > 10 || value === null || typeof value !== 'object') {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoPrototypePollution(item, depth + 1);
    }
    return;
  }
  const obj = value as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (PROTOTYPE_POLLUTION_KEYS.has(key)) {
      throw new z.ZodError([
        {
          code: 'custom',
          path: [key],
          message: `Chave de propriedade não permitida: ${key}.`,
        },
      ]);
    }
    assertNoPrototypePollution(obj[key], depth + 1);
  }
}

export const organizationSettingsPatchSchema = nonEmptyPatch(
  z.object({
    currency: z.enum(['BRL']),
    timezone: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .regex(/^[A-Za-z_/+0-9-]+$/, 'Fuso horário inválido'),
    requirePropertyAuthorizationToPublish: z.boolean(),
    dateFormat: z.enum(['dd/MM/yyyy', 'yyyy-MM-dd']),
    defaultCommissionPercentage: z.number().min(0).max(100),
    leadExpirationDays: z.number().int().min(1).max(365),
  })
);

// Organizations
export const organizationWriteSchema = z
  .object({
    name: z.string().trim().min(1).max(150),
    slug: z.string().trim().min(2).max(100).regex(/^[a-z0-9-]+$/).optional(),
    document: z.string().trim().max(30).nullable().optional(),
    email: z.string().email().nullable().optional(),
    phone: z.string().trim().max(30).nullable().optional(),
  })
  .strict();
export const organizationPatchSchema = nonEmptyPatch(organizationWriteSchema);

export const invitationCreateSchema = z
  .object({
    email: z.string().trim().email(),
    role_id: uuidSchema,
    expires_in_days: z.number().int().min(1).max(30).optional(),
  })
  .strict();

export const memberUpdatePatchSchema = nonEmptyPatch(
  z.object({
    role_id: uuidSchema,
    status: z.enum(['active', 'inactive']),
  })
);

export const myProfilePatchSchema = nonEmptyPatch(
  z.object({
    name: z.string().trim().min(1).max(150),
    phone: z.string().trim().max(30).nullable(),
    avatar_url: z.string().url().max(2048).nullable(),
  })
);

// Contacts
export const contactRoleEnum = z.enum([
  'client',
  'buyer',
  'seller',
  'tenant',
  'landlord',
  'owner',
  'partner',
  'supplier',
  'broker',
  'other',
]);

const contactBaseShape = {
  name: z.string().trim().min(1).max(180),
  contact_type: z.enum(['person', 'company']),
  document: z.string().trim().max(30).nullable().optional(),
  email: z.string().trim().email().nullable().optional(),
  phone: z.string().trim().max(30).nullable().optional(),
  secondary_phone: z.string().trim().max(30).nullable().optional(),
  birth_date: dateStringSchema.nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
  address: z.record(z.string(), z.unknown()).nullable().optional(),
  roles: z.array(contactRoleEnum).optional(),
  visibility: z.enum(['private', 'shared', 'organization']),
  responsible_member_id: uuidSchema.nullable().optional(),
  customFieldValues: z.array(customFieldValueInputSchema).optional(),
};

export const contactWriteSchema = z
  .object({
    ...contactBaseShape,
    contact_type: contactBaseShape.contact_type.default('person'),
    visibility: contactBaseShape.visibility.default('private'),
  })
  .strict();
export const contactPatchSchema = nonEmptyPatch(z.object(contactBaseShape));

// Lead Sources & Leads
export const leadSourceWriteSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    source_type: z.enum([
      'whatsapp',
      'instagram',
      'referral',
      'portal',
      'website',
      'phone',
      'walk_in',
      'internal_crm',
      'other',
    ]),
    is_active: z.boolean().optional(),
  })
  .strict();
export const leadSourcePatchSchema = nonEmptyPatch(leadSourceWriteSchema);

const leadBaseShape = {
  title: z.string().trim().min(1).max(180),
  description: z.string().max(4000).nullable().optional(),
  contact_id: uuidSchema.nullable().optional(),
  source_id: uuidSchema.nullable().optional(),
  operation_type: z.enum(['buy', 'sell', 'rent', 'other']).nullable().optional(),
  property_type: z.string().trim().max(80).nullable().optional(),
  desired_location: z.record(z.string(), z.unknown()).nullable().optional(),
  min_price: moneySchema.nullable().optional(),
  max_price: moneySchema.nullable().optional(),
  status: z.enum(['new', 'contacted', 'qualified']).optional(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']),
  responsible_member_id: uuidSchema.nullable().optional(),
  customFieldValues: z.array(customFieldValueInputSchema).optional(),
};

export const leadWriteSchema = z
  .object({
    ...leadBaseShape,
    priority: leadBaseShape.priority.default('normal'),
  })
  .strict();
export const leadPatchSchema = nonEmptyPatch(z.object(leadBaseShape));

export const leadConvertSchema = z
  .object({
    pipeline_id: uuidSchema,
    stage_id: uuidSchema,
    title: z.string().trim().min(1).max(180),
    operation_type: z.enum(['buy', 'sell', 'rent']),
    estimated_value: moneySchema.nullable().optional(),
    responsible_member_id: uuidSchema,
    contact_ids: z.array(uuidSchema).optional(),
    property_ids: z.array(uuidSchema).optional(),
  })
  .strict();

export const leadImportInlineSchema = z
  .object({
    file_name: z.string().trim().min(1).max(255),
    csv_content: z.string().min(1).max(2_000_000),
    mapping: z.record(z.string(), z.string()),
    source_id: uuidSchema.nullable().optional(),
  })
  .strict();

// Properties
const propertyBaseShape = {
  code: z.string().trim().min(1).max(50),
  title: z.string().trim().min(1).max(180),
  description: z.string().max(6000).nullable().optional(),
  property_type: z.string().trim().min(1).max(60),
  purpose: z.enum(['sale', 'rent', 'sale_and_rent']),
  status: z
    .enum(['draft', 'available', 'reserved', 'negotiating', 'sold', 'rented', 'inactive', 'archived'])
    .optional(),
  sale_price: moneySchema.nullable().optional(),
  rent_price: moneySchema.nullable().optional(),
  condominium_fee: moneySchema.nullable().optional(),
  iptu_amount: moneySchema.nullable().optional(),
  built_area: z.number().min(0).nullable().optional(),
  land_area: z.number().min(0).nullable().optional(),
  bedrooms: z.number().int().min(0).nullable().optional(),
  bathrooms: z.number().int().min(0).nullable().optional(),
  suites: z.number().int().min(0).nullable().optional(),
  parking_spaces: z.number().int().min(0).nullable().optional(),
  address: z.record(z.string(), z.unknown()).optional(),
  city: z.string().trim().max(100).nullable().optional(),
  neighborhood: z.string().trim().max(120).nullable().optional(),
  state: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, 'UF deve conter 2 letras maiúsculas')
    .nullable()
    .optional(),
  postal_code: z.string().trim().max(9).nullable().optional(),
  latitude: z.number().nullable().optional(),
  longitude: z.number().nullable().optional(),
  features: z.record(z.string(), z.unknown()).optional(),
  notes: z.string().max(4000).nullable().optional(),
  visibility: z.enum(['private', 'shared', 'organization']),
  responsible_member_id: uuidSchema.nullable().optional(),
  customFieldValues: z.array(customFieldValueInputSchema).optional(),
};

export const propertyWriteSchema = z
  .object({
    ...propertyBaseShape,
    purpose: propertyBaseShape.purpose.default('sale'),
    visibility: propertyBaseShape.visibility.default('private'),
  })
  .strict();
export const propertyPatchSchema = nonEmptyPatch(z.object(propertyBaseShape));

export const ownerSetSchema = z
  .object({
    owners: z.array(
      z
        .object({
          contact_id: uuidSchema,
          ownership_percentage: z
            .string()
            .regex(/^\d{1,3}(\.\d{1,2})?$/)
            .nullable()
            .optional(),
          is_primary: z.boolean().optional(),
        })
        .strict()
    ),
  })
  .strict();

export const propertyAuthorizationWriteSchema = z
  .object({
    authorization_type: z.enum(['sale', 'rent', 'sale_and_rent', 'publication', 'other']),
    status: z.enum(['pending', 'authorized', 'denied', 'expired', 'revoked', 'not_required']),
    document_file_id: uuidSchema.nullable().optional(),
    authorized_by_contact_id: uuidSchema.nullable().optional(),
    valid_from: dateStringSchema.nullable().optional(),
    expires_at: dateStringSchema.nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();
export const propertyAuthorizationPatchSchema = nonEmptyPatch(propertyAuthorizationWriteSchema);

export const propertySourceWriteSchema = z
  .object({
    source_type: z.enum(['direct_capture', 'agency_catalog', 'partner', 'third_party', 'other']),
    source_name: z.string().trim().max(180).nullable().optional(),
    partner_contact_id: uuidSchema.nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();

// Pipelines & Opportunities
export const pipelineWriteSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    operation_type: z.enum(['buy', 'sell', 'rent', 'general']),
    is_default: z.boolean().optional(),
  })
  .strict();
export const pipelinePatchSchema = nonEmptyPatch(pipelineWriteSchema);

export const stageWriteSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    position: z.number().int().min(0),
    stage_type: z.enum(['open', 'won', 'lost']),
    is_active: z.boolean().optional(),
    color: z.string().trim().max(20).nullable().optional(),
  })
  .strict();
export const stagePatchSchema = nonEmptyPatch(stageWriteSchema);

const opportunityPatchShape = {
  lead_id: uuidSchema.nullable().optional(),
  title: z.string().trim().min(1).max(180),
  operation_type: z.enum(['buy', 'sell', 'rent']),
  estimated_value: moneySchema.nullable().optional(),
  probability: z.number().int().min(0).max(100),
  expected_close_date: dateStringSchema.nullable().optional(),
  responsible_member_id: uuidSchema,
  contact_ids: z.array(uuidSchema).optional(),
  property_ids: z.array(uuidSchema).optional(),
  customFieldValues: z.array(customFieldValueInputSchema).optional(),
};

const opportunityBaseShape = {
  pipeline_id: uuidSchema,
  stage_id: uuidSchema,
  ...opportunityPatchShape,
};

export const opportunityWriteSchema = z
  .object({
    ...opportunityBaseShape,
    probability: opportunityBaseShape.probability.default(20),
  })
  .strict();
export const opportunityPatchSchema = nonEmptyPatch(z.object(opportunityPatchShape));

export const moveStageSchema = z
  .object({
    stage_id: uuidSchema,
    notes: z.string().max(2000).optional(),
  })
  .strict();

export const loseOpportunitySchema = z
  .object({
    stage_id: uuidSchema,
    lost_reason: z.string().trim().min(1).max(1000),
    notes: z.string().max(2000).optional(),
  })
  .strict();

export const winOpportunitySchema = z
  .object({
    stage_id: uuidSchema.optional(),
    transaction: z
      .object({
        transaction_type: z.enum(['sale', 'rent']),
        gross_amount: moneySchema,
        commission_total_amount: moneySchema,
        transaction_date: dateStringSchema,
        contract_start_date: dateStringSchema.nullable().optional(),
        contract_end_date: dateStringSchema.nullable().optional(),
        proposal_id: uuidSchema.nullable().optional(),
        property_id: uuidSchema.nullable().optional(),
      })
      .strict(),
  })
  .strict();

// Activities, Visits, Interactions
const activityBaseShape = {
  title: z.string().trim().min(1).max(180),
  description: z.string().max(4000).nullable().optional(),
  activity_type: z.enum(['call', 'meeting', 'task', 'follow_up', 'document', 'other']),
  priority: z.enum(['low', 'normal', 'high']),
  due_at: isoDateTimeSchema.nullable().optional(),
  responsible_member_id: uuidSchema,
  contact_id: uuidSchema.nullable().optional(),
  opportunity_id: uuidSchema.nullable().optional(),
  property_id: uuidSchema.nullable().optional(),
};

export const activityWriteSchema = z
  .object({
    ...activityBaseShape,
    priority: activityBaseShape.priority.default('normal'),
  })
  .strict();
export const activityPatchSchema = nonEmptyPatch(z.object(activityBaseShape));

export const visitWriteSchema = z
  .object({
    property_id: uuidSchema,
    opportunity_id: uuidSchema.nullable().optional(),
    contact_id: uuidSchema,
    responsible_member_id: uuidSchema,
    scheduled_at: isoDateTimeSchema,
    duration_minutes: z.number().int().min(1).max(480).nullable().optional(),
    feedback: z.string().max(4000).nullable().optional(),
    next_steps: z.string().max(2000).nullable().optional(),
  })
  .strict();
export const visitPatchSchema = nonEmptyPatch(visitWriteSchema);

export const interactionWriteSchema = z
  .object({
    contact_id: uuidSchema.nullable().optional(),
    lead_id: uuidSchema.nullable().optional(),
    opportunity_id: uuidSchema.nullable().optional(),
    interaction_type: z.enum(['whatsapp', 'phone', 'email', 'meeting', 'in_person', 'note', 'other']),
    description: z.string().trim().min(1).max(4000),
    occurred_at: isoDateTimeSchema.optional(),
  })
  .strict()
  .refine((d) => Boolean(d.contact_id || d.lead_id || d.opportunity_id), {
    message: 'Interação deve estar vinculada a pelo menos um contato, lead ou oportunidade.',
  });

// Proposals, Transactions, Commissions
export const proposalWriteSchema = z
  .object({
    opportunity_id: uuidSchema,
    property_id: uuidSchema.nullable().optional(),
    contact_id: uuidSchema.nullable().optional(),
    proposal_type: z.enum(['buy', 'sell', 'rent']),
    amount: moneySchema,
    conditions: z.string().max(4000).nullable().optional(),
    valid_until: dateStringSchema.nullable().optional(),
  })
  .strict();
export const proposalPatchSchema = nonEmptyPatch(proposalWriteSchema);

export const renewTransactionSchema = z
  .object({
    contract_start_date: dateStringSchema,
    contract_end_date: dateStringSchema.nullable().optional(),
    gross_amount: moneySchema,
    commission_total_amount: moneySchema,
    transaction_date: dateStringSchema,
  })
  .strict();

export const commissionWriteSchema = z
  .object({
    member_id: uuidSchema,
    calculation_type: z.enum(['percentage', 'fixed']),
    percentage: z
      .string()
      .regex(/^\d{1,3}(\.\d{1,4})?$/)
      .nullable()
      .optional(),
    amount: moneySchema,
    notes: z.string().max(1000).nullable().optional(),
  })
  .strict();
export const commissionPatchSchema = nonEmptyPatch(commissionWriteSchema);

export const commissionPaymentSchema = z
  .object({
    paidAt: isoDateTimeSchema.optional(),
    paymentReference: z.string().trim().max(160).optional(),
    notes: z.string().max(1000).optional(),
  })
  .strict();

// Shares, Action Reason, Custom Fields
export const shareWriteSchema = z
  .object({
    member_id: uuidSchema,
    permission_level: z.enum(['view', 'edit', 'manage']),
    expires_at: isoDateTimeSchema.nullable().optional(),
  })
  .strict();

export const actionReasonSchema = z
  .object({
    reason: z.string().trim().max(1000).optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .strict();

export const customFieldWriteSchema = z
  .object({
    entity_type: z.enum(['contact', 'property', 'lead', 'opportunity']),
    name: z.string().trim().min(1).max(100),
    field_key: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[a-z0-9_]+$/),
    field_type: z.enum(['text', 'number', 'date', 'boolean', 'select', 'multiselect']),
    options: z.array(z.string()).nullable().optional(),
    is_required: z.boolean().optional(),
    position: z.number().int().min(0).optional(),
  })
  .strict();
export const customFieldPatchSchema = nonEmptyPatch(customFieldWriteSchema);
