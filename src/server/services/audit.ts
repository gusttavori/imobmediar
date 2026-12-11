import { db } from '../../db/index.ts';
import { auditLogs } from '../../db/schema.ts';

type TxOrDb = Pick<typeof db, 'insert'>;

export async function recordAuditLog(
  executor: TxOrDb,
  params: {
    organizationId: string;
    memberId: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    oldValues?: Record<string, unknown> | null;
    newValues?: Record<string, unknown> | null;
    ipAddress?: string | null;
    userAgent?: string | null;
  }
): Promise<void> {
  await executor.insert(auditLogs).values({
    organizationId: params.organizationId,
    memberId: params.memberId,
    action: params.action,
    entityType: params.entityType,
    entityId: params.entityId ?? null,
    oldValues: params.oldValues ?? null,
    newValues: params.newValues ?? null,
    ipAddress: params.ipAddress ?? null,
    userAgent: params.userAgent ?? null,
  });
}
