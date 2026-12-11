import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { customFields, customFieldValues } from '../../db/schema.ts';
import { validateCustomFieldValues } from '../../lib/domain-rules.ts';

type EntityType = 'contact' | 'property' | 'lead' | 'opportunity';
type DbExecutor = typeof db;

export async function syncCustomFieldValues(
  executor: DbExecutor,
  organizationId: string,
  entityType: EntityType,
  entityId: string,
  incomingValues: Array<{ fieldId: string; value: unknown }> | undefined,
  options: { isCreate?: boolean } = {}
): Promise<void> {
  if (incomingValues === undefined && !options.isCreate) {
    return;
  }

  const definitions = await executor
    .select()
    .from(customFields)
    .where(and(eq(customFields.organizationId, organizationId), eq(customFields.entityType, entityType)));

  const valuesToValidate = incomingValues ?? [];
  const sanitized = validateCustomFieldValues(
    definitions.map((d) => ({
      id: d.id,
      entityType: d.entityType,
      name: d.name,
      fieldType: d.fieldType,
      options: d.options ?? null,
      isRequired: d.isRequired,
      isActive: d.isActive,
    })),
    entityType,
    valuesToValidate
  );

  if (incomingValues === undefined) {
    return;
  }

  const entityCol =
    entityType === 'contact'
      ? customFieldValues.contactId
      : entityType === 'property'
        ? customFieldValues.propertyId
        : entityType === 'lead'
          ? customFieldValues.leadId
          : customFieldValues.opportunityId;

  const activeFieldIds = definitions.filter((d) => d.isActive).map((d) => d.id);
  if (activeFieldIds.length > 0) {
    await executor
      .delete(customFieldValues)
      .where(
        and(
          eq(customFieldValues.organizationId, organizationId),
          eq(entityCol, entityId),
          inArray(customFieldValues.customFieldId, activeFieldIds)
        )
      );
  }

  for (const item of sanitized) {
    if (item.value === null || item.value === undefined) continue;
    await executor.insert(customFieldValues).values({
      organizationId,
      customFieldId: item.fieldId,
      entityType,
      contactId: entityType === 'contact' ? entityId : null,
      propertyId: entityType === 'property' ? entityId : null,
      leadId: entityType === 'lead' ? entityId : null,
      opportunityId: entityType === 'opportunity' ? entityId : null,
      value: item.value,
    });
  }
}

export async function getCustomFieldValuesMap(
  organizationId: string,
  entityType: EntityType,
  entityIds: string[]
): Promise<Map<string, Array<{ fieldId: string; value: unknown }>>> {
  const result = new Map<string, Array<{ fieldId: string; value: unknown }>>();
  if (entityIds.length === 0) return result;

  const entityCol =
    entityType === 'contact'
      ? customFieldValues.contactId
      : entityType === 'property'
        ? customFieldValues.propertyId
        : entityType === 'lead'
          ? customFieldValues.leadId
          : customFieldValues.opportunityId;

  const rows = await db
    .select()
    .from(customFieldValues)
    .where(and(eq(customFieldValues.organizationId, organizationId), inArray(entityCol, entityIds)));

  for (const r of rows) {
    const targetId =
      entityType === 'contact'
        ? r.contactId
        : entityType === 'property'
          ? r.propertyId
          : entityType === 'lead'
            ? r.leadId
            : r.opportunityId;
    if (!targetId) continue;
    const arr = result.get(targetId) ?? [];
    arr.push({ fieldId: r.customFieldId, value: r.value });
    result.set(targetId, arr);
  }

  return result;
}
