import { Router } from 'express';
import crypto from 'node:crypto';
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  contacts,
  files,
  interactions,
  leadConversions,
  leadImportRows,
  leadImports,
  leads,
  leadSources,
  leadStatusHistory,
  opportunities,
  opportunityContacts,
  opportunityProperties,
  opportunityStageHistory,
  organizationMembers,
  pipelineStages,
  pipelines,
  properties,
  auditLogs,
  entityShares,
} from '../../db/schema.ts';
import {
  canAccessScopedRecord,
  hasOrgWideScope,
  requireAuth,
  requireOrgContext,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import {
  actionReasonSchema,
  leadConvertSchema,
  leadImportInlineSchema,
  leadPatchSchema,
  leadSourcePatchSchema,
  leadSourceWriteSchema,
  leadWriteSchema,
} from '../../contracts/index.ts';
import { parsePagination, sendError, sendPaginated } from '../errors.ts';
import { executeIdempotent } from '../services/idempotency.ts';
import { recordAuditLog } from '../services/audit.ts';
import { getCustomFieldValuesMap, syncCustomFieldValues } from '../services/custom-fields.ts';
import { parseCsvContent } from '../../lib/csv.ts';
import { DomainRuleError } from '../../lib/domain-rules.ts';
import { MAX_CSV_IMPORT_BYTES, validateUploadedFile } from '../../lib/file-security.ts';
import { getStorageBackend } from '../services/storage.ts';
import { getRouteLimiter } from '../middleware/rate-limit.ts';

const router = Router();
router.use(requireAuth, requireOrgContext);

async function ensureActiveMemberInOrg(
  executor: Pick<typeof db, 'select'>,
  orgId: string,
  memberId: string
): Promise<void> {
  const [m] = await executor
    .select({ id: organizationMembers.id })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.id, memberId),
        eq(organizationMembers.organizationId, orgId),
        eq(organizationMembers.status, 'active')
      )
    );
  if (!m) {
    throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Membro informado não está ativo nesta organização.');
  }
}

// Lead Sources
router.get('/lead-sources', requirePermission('leads.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const rows = await db
      .select()
      .from(leadSources)
      .where(eq(leadSources.organizationId, req.ctx!.organizationId))
      .orderBy(asc(leadSources.name));
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/lead-sources', requirePermission('settings.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const body = leadSourceWriteSchema.parse(req.body);
    const [created] = await db
      .insert(leadSources)
      .values({
        organizationId: req.ctx!.organizationId,
        name: body.name,
        sourceType: body.source_type,
        isActive: body.is_active ?? true,
      })
      .returning();
    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

router.patch('/lead-sources/:id', requirePermission('settings.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const body = leadSourcePatchSchema.parse(req.body);
    const [updated] = await db
      .update(leadSources)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.source_type !== undefined ? { sourceType: body.source_type } : {}),
        ...(body.is_active !== undefined ? { isActive: body.is_active } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(leadSources.id, String(req.params.id)), eq(leadSources.organizationId, req.ctx!.organizationId)))
      .returning();
    if (!updated) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Origem de lead não encontrada.');
      return;
    }
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

router.delete('/lead-sources/:id', requirePermission('settings.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const [updated] = await db
      .update(leadSources)
      .set({ isActive: false, updatedAt: new Date() })
      .where(and(eq(leadSources.id, String(req.params.id)), eq(leadSources.organizationId, req.ctx!.organizationId)))
      .returning();
    if (!updated) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Origem de lead não encontrada.');
      return;
    }
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

// Leads CRUD
router.get('/leads', requirePermission('leads.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const { page, limit, offset, search, order } = parsePagination(req.query);
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const priority = typeof req.query.priority === 'string' ? req.query.priority : undefined;
    const sourceId = typeof req.query.source_id === 'string' ? req.query.source_id : undefined;

    const conditions = [eq(leads.organizationId, ctx.organizationId), isNull(leads.deletedAt)];
    if (status) conditions.push(eq(leads.status, status));
    if (priority) conditions.push(eq(leads.priority, priority));
    if (sourceId) conditions.push(eq(leads.sourceId, sourceId));
    if (search) {
      const pattern = `%${search}%`;
      conditions.push(or(ilike(leads.title, pattern), ilike(leads.description, pattern))!);
    }

    if (!hasOrgWideScope(ctx)) {
      const sharedRows = await db
        .select({ leadId: entityShares.leadId, expiresAt: entityShares.expiresAt })
        .from(entityShares)
        .where(and(eq(entityShares.organizationId, ctx.organizationId), eq(entityShares.memberId, ctx.memberId)));
      const now = new Date();
      const sharedIds = sharedRows.filter((s) => s.leadId && (!s.expiresAt || s.expiresAt > now)).map((s) => s.leadId!);
      const accessCond = [eq(leads.responsibleMemberId, ctx.memberId), eq(leads.createdBy, ctx.memberId)];
      if (sharedIds.length > 0) accessCond.push(inArray(leads.id, sharedIds));
      conditions.push(or(...accessCond)!);
    }

    const whereClause = and(...conditions);
    const [countRow] = await db.select({ total: sql<number>`count(*)::int` }).from(leads).where(whereClause);
    const rows = await db
      .select()
      .from(leads)
      .where(whereClause)
      .orderBy(order === 'asc' ? asc(leads.createdAt) : desc(leads.createdAt))
      .limit(limit)
      .offset(offset);

    const leadIds = rows.map((r) => r.id);
    const cfMap = await getCustomFieldValuesMap(ctx.organizationId, 'lead', leadIds);
    const enriched = rows.map((r) => ({ ...r, customFieldValues: cfMap.get(r.id) ?? [] }));

    sendPaginated(res, enriched, countRow?.total ?? 0, page, limit);
  } catch (err) {
    next(err);
  }
});

router.post('/leads', requirePermission('leads.create'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const body = leadWriteSchema.parse(req.body);

    const created = await db.transaction(async (tx) => {
      if (body.responsible_member_id) {
        await ensureActiveMemberInOrg(tx, ctx.organizationId, body.responsible_member_id);
      }
      if (body.contact_id) {
        const [contact] = await tx
          .select()
          .from(contacts)
          .where(
            and(
              eq(contacts.id, body.contact_id),
              eq(contacts.organizationId, ctx.organizationId),
              isNull(contacts.deletedAt)
            )
          );
        if (!contact) {
          throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Contato vinculado não encontrado.');
        }
        const canSeeContact = await canAccessScopedRecord(ctx, 'contact', contact, 'view', 'contacts.view', tx);
        if (!canSeeContact) {
          throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem acesso ao contato vinculado.');
        }
      }

      const [lead] = await tx
        .insert(leads)
        .values({
          organizationId: ctx.organizationId,
          title: body.title,
          description: body.description ?? null,
          contactId: body.contact_id ?? null,
          sourceId: body.source_id ?? null,
          operationType: body.operation_type ?? null,
          propertyType: body.property_type ?? null,
          desiredLocation: body.desired_location ?? null,
          minPrice: body.min_price ?? null,
          maxPrice: body.max_price ?? null,
          status: body.status ?? 'new',
          priority: body.priority,
          responsibleMemberId: body.responsible_member_id ?? ctx.memberId,
          createdBy: ctx.memberId,
        })
        .returning();

      await tx.insert(leadStatusHistory).values({
        organizationId: ctx.organizationId,
        leadId: lead.id,
        previousStatus: null,
        newStatus: lead.status,
        changedBy: ctx.memberId,
        reason: 'Lead criado',
      });

      await syncCustomFieldValues(
        tx as unknown as typeof db,
        ctx.organizationId,
        'lead',
        lead.id,
        body.customFieldValues,
        { isCreate: true }
      );

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'lead.created',
        entityType: 'lead',
        entityId: lead.id,
        newValues: { title: lead.title, status: lead.status },
      });

      return lead;
    });

    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

router.get('/leads/:id', requirePermission('leads.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [lead] = await db
      .select()
      .from(leads)
      .where(and(eq(leads.id, id), eq(leads.organizationId, ctx.organizationId), isNull(leads.deletedAt)));
    if (!lead) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Lead não encontrado.');
      return;
    }
    const allowed = await canAccessScopedRecord(ctx, 'lead', lead, 'view', 'leads.view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Sem acesso a este lead.');
      return;
    }
    const cfMap = await getCustomFieldValuesMap(ctx.organizationId, 'lead', [id]);
    const [conversion] = await db
      .select()
      .from(leadConversions)
      .where(and(eq(leadConversions.organizationId, ctx.organizationId), eq(leadConversions.leadId, id)));

    res.json({
      data: {
        ...lead,
        customFieldValues: cfMap.get(id) ?? [],
        conversion: conversion ?? null,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/leads/:id', requirePermission('leads.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = leadPatchSchema.parse(req.body);

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(leads)
        .where(and(eq(leads.id, id), eq(leads.organizationId, ctx.organizationId), isNull(leads.deletedAt)))
        .for('update');
      if (!existing) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Lead não encontrado.');
      }
      const allowed = await canAccessScopedRecord(ctx, 'lead', existing, 'edit', 'leads.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para editar este lead.');
      }
      if (existing.status === 'converted') {
        throw new DomainRuleError(409, 'LEAD_ALREADY_CONVERTED', 'Lead já convertido não pode voltar a estados anteriores.');
      }

      if (body.responsible_member_id) {
        await ensureActiveMemberInOrg(tx, ctx.organizationId, body.responsible_member_id);
      }
      if (body.contact_id) {
        const [contact] = await tx
          .select()
          .from(contacts)
          .where(
            and(
              eq(contacts.id, body.contact_id),
              eq(contacts.organizationId, ctx.organizationId),
              isNull(contacts.deletedAt)
            )
          );
        if (!contact) {
          throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Contato vinculado não encontrado.');
        }
        const canSeeContact = await canAccessScopedRecord(ctx, 'contact', contact, 'view', 'contacts.view', tx);
        if (!canSeeContact) {
          throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem acesso ao contato vinculado.');
        }
      }

      const [row] = await tx
        .update(leads)
        .set({
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.contact_id !== undefined ? { contactId: body.contact_id } : {}),
          ...(body.source_id !== undefined ? { sourceId: body.source_id } : {}),
          ...(body.operation_type !== undefined ? { operationType: body.operation_type } : {}),
          ...(body.property_type !== undefined ? { propertyType: body.property_type } : {}),
          ...(body.desired_location !== undefined ? { desiredLocation: body.desired_location } : {}),
          ...(body.min_price !== undefined ? { minPrice: body.min_price } : {}),
          ...(body.max_price !== undefined ? { maxPrice: body.max_price } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.priority !== undefined ? { priority: body.priority } : {}),
          ...(body.responsible_member_id !== undefined ? { responsibleMemberId: body.responsible_member_id } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(leads.id, id), eq(leads.organizationId, ctx.organizationId)))
        .returning();

      if (body.status && body.status !== existing.status) {
        await tx.insert(leadStatusHistory).values({
          organizationId: ctx.organizationId,
          leadId: id,
          previousStatus: existing.status,
          newStatus: body.status,
          changedBy: ctx.memberId,
        });
      }

      if (body.customFieldValues !== undefined) {
        await syncCustomFieldValues(tx as unknown as typeof db, ctx.organizationId, 'lead', id, body.customFieldValues);
      }

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'lead.updated',
        entityType: 'lead',
        entityId: id,
        oldValues: { status: existing.status },
        newValues: body as Record<string, unknown>,
      });

      return row;
    });

    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

router.delete('/leads/:id', requirePermission('leads.delete'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);

    const [existing] = await db
      .select()
      .from(leads)
      .where(and(eq(leads.id, id), eq(leads.organizationId, ctx.organizationId), isNull(leads.deletedAt)));
    if (!existing) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Lead não encontrado.');
      return;
    }

    const allowed = await canAccessScopedRecord(ctx, 'lead', existing, 'manage', 'leads.delete');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Sem permissão para arquivar este lead.');
      return;
    }

    await db.transaction(async (tx) => {
      await tx
        .update(leads)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(leads.id, id), eq(leads.organizationId, ctx.organizationId)));

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'lead.deleted',
        entityType: 'lead',
        entityId: id,
        oldValues: { title: existing.title, status: existing.status },
      });
    });

    res.json({ data: { id, deleted: true } });
  } catch (err) {
    next(err);
  }
});

router.post('/leads/:id/discard', requirePermission('leads.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = actionReasonSchema.parse(req.body ?? {});

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(leads)
        .where(and(eq(leads.id, id), eq(leads.organizationId, ctx.organizationId), isNull(leads.deletedAt)))
        .for('update');
      if (!existing) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Lead não encontrado.');
      }
      const allowed = await canAccessScopedRecord(ctx, 'lead', existing, 'edit', 'leads.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para descartar este lead.');
      }
      if (existing.status === 'converted') {
        throw new DomainRuleError(409, 'LEAD_ALREADY_CONVERTED', 'Lead convertido não pode ser descartado.');
      }
      if (existing.status === 'discarded') {
        throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Este lead já foi descartado.');
      }

      const [row] = await tx
        .update(leads)
        .set({
          status: 'discarded',
          discardedReason: body.reason ?? 'Descartado pelo corretor',
          updatedAt: new Date(),
        })
        .where(and(eq(leads.id, id), eq(leads.organizationId, ctx.organizationId)))
        .returning();

      await tx.insert(leadStatusHistory).values({
        organizationId: ctx.organizationId,
        leadId: id,
        previousStatus: existing.status,
        newStatus: 'discarded',
        changedBy: ctx.memberId,
        reason: body.reason ?? null,
      });

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'lead.discarded',
        entityType: 'lead',
        entityId: id,
        newValues: { reason: body.reason },
      });

      return row;
    });

    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

router.post('/leads/:id/convert', requirePermission('leads.convert'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = leadConvertSchema.parse(req.body);

    await executeIdempotent(req, res, 201, async (tx) => {
      const [lead] = await tx
        .select()
        .from(leads)
        .where(and(eq(leads.id, id), eq(leads.organizationId, ctx.organizationId), isNull(leads.deletedAt)))
        .for('update');

      if (!lead) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Lead não encontrado.');
      }

      const allowed = await canAccessScopedRecord(ctx, 'lead', lead, 'edit', 'leads.convert', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para converter este lead.');
      }

      if (lead.status === 'converted') {
        throw new DomainRuleError(409, 'LEAD_ALREADY_CONVERTED', 'Este lead já foi convertido em oportunidade.');
      }
      if (lead.status === 'discarded') {
        throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Leads descartados não podem ser convertidos.');
      }

      await ensureActiveMemberInOrg(tx, ctx.organizationId, body.responsible_member_id);

      const [stage] = await tx
        .select()
        .from(pipelineStages)
        .innerJoin(pipelines, eq(pipelineStages.pipelineId, pipelines.id))
        .where(
          and(
            eq(pipelineStages.id, body.stage_id),
            eq(pipelineStages.pipelineId, body.pipeline_id),
            eq(pipelineStages.organizationId, ctx.organizationId)
          )
        );

      if (!stage || stage.pipeline_stages.stageType !== 'open') {
        throw new DomainRuleError(422, 'INVALID_PIPELINE_STAGE', 'Etapa inicial inválida para conversão de lead.');
      }

      const contactIds = new Set<string>(body.contact_ids ?? []);
      if (lead.contactId) contactIds.add(lead.contactId);
      if (contactIds.size > 0) {
        const contactRows = await tx
          .select({ id: contacts.id })
          .from(contacts)
          .where(
            and(
              eq(contacts.organizationId, ctx.organizationId),
              inArray(contacts.id, Array.from(contactIds)),
              isNull(contacts.deletedAt)
            )
          );
        if (contactRows.length !== contactIds.size) {
          throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Um ou mais contatos informados são inválidos.');
        }
      }

      if (body.property_ids && body.property_ids.length > 0) {
        const propRows = await tx
          .select({ id: properties.id })
          .from(properties)
          .where(
            and(
              eq(properties.organizationId, ctx.organizationId),
              inArray(properties.id, body.property_ids),
              isNull(properties.deletedAt)
            )
          );
        if (propRows.length !== body.property_ids.length) {
          throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Um ou mais imóveis informados são inválidos.');
        }
      }

      const [opportunity] = await tx
        .insert(opportunities)
        .values({
          organizationId: ctx.organizationId,
          pipelineId: body.pipeline_id,
          stageId: body.stage_id,
          leadId: lead.id,
          title: body.title,
          operationType: body.operation_type,
          estimatedValue: body.estimated_value ?? lead.maxPrice ?? lead.minPrice ?? null,
          probability: 25,
          status: 'open',
          responsibleMemberId: body.responsible_member_id,
          createdBy: ctx.memberId,
        })
        .returning();

      const [conversion] = await tx
        .insert(leadConversions)
        .values({
          organizationId: ctx.organizationId,
          leadId: lead.id,
          opportunityId: opportunity.id,
          convertedBy: ctx.memberId,
        })
        .returning();

      if (contactIds.size > 0) {
        await tx.insert(opportunityContacts).values(
          Array.from(contactIds).map((contactId) => ({
            opportunityId: opportunity.id,
            organizationId: ctx.organizationId,
            contactId,
            participationType: 'client',
          }))
        );
      }

      if (body.property_ids && body.property_ids.length > 0) {
        await tx.insert(opportunityProperties).values(
          body.property_ids.map((propertyId) => ({
            opportunityId: opportunity.id,
            organizationId: ctx.organizationId,
            propertyId,
          }))
        );
      }

      await tx.insert(opportunityStageHistory).values({
        organizationId: ctx.organizationId,
        opportunityId: opportunity.id,
        pipelineId: body.pipeline_id,
        previousStageId: null,
        newStageId: body.stage_id,
        changedBy: ctx.memberId,
        notes: 'Conversão de lead',
      });

      await tx
        .update(leads)
        .set({ status: 'converted', convertedAt: new Date(), updatedAt: new Date() })
        .where(eq(leads.id, lead.id));

      await tx.insert(leadStatusHistory).values({
        organizationId: ctx.organizationId,
        leadId: lead.id,
        previousStatus: lead.status,
        newStatus: 'converted',
        changedBy: ctx.memberId,
        reason: `Convertido na oportunidade ${opportunity.title}`,
      });

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'lead.converted',
        entityType: 'lead',
        entityId: lead.id,
        newValues: { opportunityId: opportunity.id },
      });

      return { leadId: lead.id, opportunity, conversion };
    });
  } catch (err) {
    next(err);
  }
});

router.get('/leads/:id/history', requirePermission('leads.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [existing] = await db
      .select()
      .from(leads)
      .where(and(eq(leads.id, id), eq(leads.organizationId, ctx.organizationId), isNull(leads.deletedAt)));
    if (!existing) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Lead não encontrado.');
      return;
    }
    const allowed = await canAccessScopedRecord(ctx, 'lead', existing, 'view', 'leads.view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Sem acesso a este lead.');
      return;
    }

    const [statusHist, logs] = await Promise.all([
      db
        .select()
        .from(leadStatusHistory)
        .where(and(eq(leadStatusHistory.organizationId, ctx.organizationId), eq(leadStatusHistory.leadId, id)))
        .orderBy(desc(leadStatusHistory.changedAt)),
      db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.organizationId, ctx.organizationId), eq(auditLogs.entityType, 'lead'), eq(auditLogs.entityId, id)))
        .orderBy(desc(auditLogs.createdAt)),
    ]);
    res.json({ data: { statusHistory: statusHist, auditLogs: logs } });
  } catch (err) {
    next(err);
  }
});

router.get('/leads/:id/interactions', requirePermission('leads.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [existing] = await db
      .select()
      .from(leads)
      .where(and(eq(leads.id, id), eq(leads.organizationId, ctx.organizationId), isNull(leads.deletedAt)));
    if (!existing) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Lead não encontrado.');
      return;
    }
    const allowed = await canAccessScopedRecord(ctx, 'lead', existing, 'view', 'leads.view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Sem acesso a este lead.');
      return;
    }

    const rows = await db
      .select()
      .from(interactions)
      .where(and(eq(interactions.organizationId, ctx.organizationId), eq(interactions.leadId, id)))
      .orderBy(desc(interactions.occurredAt));
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

// Lead CSV Imports
router.get('/lead-imports', requirePermission('leads.import'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const rows = await db
      .select()
      .from(leadImports)
      .where(eq(leadImports.organizationId, req.ctx!.organizationId))
      .orderBy(desc(leadImports.createdAt))
      .limit(50);
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

async function processImportRows(
  organizationId: string,
  memberId: string,
  importId: string,
  sourceId: string | null,
  mapping: Record<string, string>,
  rowsToProcess: Array<{ id: string; rowNumber: number; rawData: Record<string, unknown> }>
): Promise<{ imported: number; failed: number; skipped: number }> {
  let imported = 0;
  let failed = 0;
  let skipped = 0;

  for (const row of rowsToProcess) {
    const titleCol = mapping.title || 'titulo';
    const nameCol = mapping.contact_name || 'nome';
    const emailCol = mapping.contact_email || 'email';
    const phoneCol = mapping.contact_phone || 'telefone';
    const opCol = mapping.operation_type || 'operacao';
    const maxPriceCol = mapping.max_price || 'orcamento';

    const raw = row.rawData as Record<string, string>;
    const rawTitle = (raw[titleCol] ?? raw[nameCol] ?? '').trim();
    const rawName = (raw[nameCol] ?? '').trim();
    const rawEmail = (raw[emailCol] ?? '').trim();
    const rawPhone = (raw[phoneCol] ?? '').trim();
    const rawOp = (raw[opCol] ?? '').trim().toLowerCase();
    const rawPrice = (raw[maxPriceCol] ?? '').trim().replace(',', '.');

    const errors: Array<{ field: string; issue: string }> = [];
    if (!rawTitle) errors.push({ field: titleCol, issue: 'Título ou nome obrigatório ausente.' });
    if (rawEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      errors.push({ field: emailCol, issue: 'E-mail inválido.' });
    }
    if (rawPrice && !/^\d{1,12}(\.\d{1,2})?$/.test(rawPrice)) {
      errors.push({ field: maxPriceCol, issue: 'Valor monetário inválido.' });
    }

    if (errors.length > 0) {
      failed += 1;
      await db
        .update(leadImportRows)
        .set({ status: 'failed', errors, processedAt: new Date(), updatedAt: new Date() })
        .where(eq(leadImportRows.id, row.id));
      continue;
    }

    try {
      const leadId = await db.transaction(async (tx) => {
        let contactId: string | null = null;
        if (rawName || rawEmail || rawPhone) {
          const [c] = await tx
            .insert(contacts)
            .values({
              organizationId,
              name: rawName || rawTitle,
              contactType: 'person',
              email: rawEmail || null,
              phone: rawPhone || null,
              visibility: 'private',
              responsibleMemberId: memberId,
              createdBy: memberId,
            })
            .returning();
          contactId = c.id;
        }

        const operationType =
          rawOp === 'buy' || rawOp === 'compra'
            ? 'buy'
            : rawOp === 'rent' || rawOp === 'locacao' || rawOp === 'aluguel'
              ? 'rent'
              : rawOp === 'sell' || rawOp === 'venda'
                ? 'sell'
                : 'buy';

        const [lead] = await tx
          .insert(leads)
          .values({
            organizationId,
            contactId,
            sourceId,
            importId,
            title: rawTitle.slice(0, 180),
            operationType,
            maxPrice: rawPrice || null,
            status: 'new',
            priority: 'normal',
            responsibleMemberId: memberId,
            createdBy: memberId,
          })
          .returning();

        await tx.insert(leadStatusHistory).values({
          organizationId,
          leadId: lead.id,
          previousStatus: null,
          newStatus: 'new',
          changedBy: memberId,
          reason: 'Importado via CSV',
        });

        return lead.id;
      });

      imported += 1;
      await db
        .update(leadImportRows)
        .set({
          status: 'imported',
          leadId,
          errors: null,
          normalizedData: { title: rawTitle, email: rawEmail || null, phone: rawPhone || null },
          processedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(leadImportRows.id, row.id));
    } catch {
      failed += 1;
      await db
        .update(leadImportRows)
        .set({
          status: 'failed',
          errors: [{ field: 'row', issue: 'Erro ao gravar lead importado.' }],
          processedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(leadImportRows.id, row.id));
    }
  }

  return { imported, failed, skipped };
}

router.post(
  '/lead-imports',
  requirePermission('leads.import'),
  (req, res, next) => getRouteLimiter(req, 'leadImport', { windowMs: 5 * 60 * 1000, max: 20 })(req, res, next),
  async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const body = leadImportInlineSchema.parse(req.body);
    const buffer = Buffer.from(body.csv_content, 'utf8');
    const validated = validateUploadedFile({
      originalName: body.file_name,
      mimeType: 'text/csv',
      buffer,
      maxBytes: MAX_CSV_IMPORT_BYTES,
    });

    const { rows: parsedRows } = parseCsvContent(body.csv_content);
    if (parsedRows.length === 0) {
      sendError(req, res, 422, 'VALIDATION_ERROR', 'O arquivo CSV não possui linhas de dados válidas.');
      return;
    }

    const storage = getStorageBackend(req);
    const storageKey = `${ctx.organizationId}/${crypto.randomUUID()}-${validated.safeName}`;
    const stored = await storage.putObject({
      storageKey,
      buffer,
      contentType: validated.mimeType,
      metadata: {
        organizationId: ctx.organizationId,
        uploadedBy: ctx.memberId,
        purpose: 'lead_import',
      },
    });

    let fileRow: typeof files.$inferSelect;
    try {
      [fileRow] = await db
        .insert(files)
        .values({
          organizationId: ctx.organizationId,
          uploadedBy: ctx.memberId,
          storageProvider: stored.provider,
          storageKey: stored.storageKey,
          originalName: validated.safeName,
          mimeType: validated.mimeType,
          fileSize: stored.size,
          checksumSha256: stored.checksumSha256,
          visibility: 'private',
        })
        .returning();
    } catch (dbErr) {
      await storage.deleteObject?.({ storageKey: stored.storageKey }).catch(() => undefined);
      throw dbErr;
    }

    const [importBatch] = await db
      .insert(leadImports)
      .values({
        organizationId: ctx.organizationId,
        importedBy: ctx.memberId,
        fileId: fileRow.id,
        fileName: validated.safeName,
        totalRows: parsedRows.length,
        status: 'processing',
        mapping: body.mapping,
        startedAt: new Date(),
      })
      .returning();

    const insertedRows = await db
      .insert(leadImportRows)
      .values(
        parsedRows.map((row, index) => ({
          organizationId: ctx.organizationId,
          importId: importBatch.id,
          rowNumber: index + 1,
          rawData: row,
          status: 'pending',
        }))
      )
      .returning();

    const summary = await processImportRows(
      ctx.organizationId,
      ctx.memberId,
      importBatch.id,
      body.source_id ?? null,
      body.mapping,
      insertedRows
    );

    const finalStatus =
      summary.failed === parsedRows.length
        ? 'failed'
        : summary.failed > 0
          ? 'completed_with_errors'
          : 'completed';

    const [updatedBatch] = await db
      .update(leadImports)
      .set({
        importedRows: summary.imported,
        failedRows: summary.failed,
        skippedRows: summary.skipped,
        status: finalStatus,
        finishedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(leadImports.id, importBatch.id))
      .returning();

    res.status(201).json({ data: updatedBatch });
  } catch (err) {
    next(err);
  }
});

router.get('/lead-imports/:id/rows', requirePermission('leads.import'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const rows = await db
      .select()
      .from(leadImportRows)
      .where(
        and(eq(leadImportRows.organizationId, req.ctx!.organizationId), eq(leadImportRows.importId, String(req.params.id)))
      )
      .orderBy(asc(leadImportRows.rowNumber));
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/lead-imports/:id/retry',
  requirePermission('leads.import'),
  (req, res, next) => getRouteLimiter(req, 'leadImport', { windowMs: 5 * 60 * 1000, max: 20 })(req, res, next),
  async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const importId = String(req.params.id);
    const [batch] = await db
      .select()
      .from(leadImports)
      .where(and(eq(leadImports.id, importId), eq(leadImports.organizationId, ctx.organizationId)));
    if (!batch) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Importação não encontrada.');
      return;
    }

    const failedRows = await db
      .select()
      .from(leadImportRows)
      .where(
        and(
          eq(leadImportRows.organizationId, ctx.organizationId),
          eq(leadImportRows.importId, importId),
          eq(leadImportRows.status, 'failed')
        )
      );

    const summary = await processImportRows(ctx.organizationId, ctx.memberId, importId, null, batch.mapping, failedRows);
    const allRows = await db
      .select({ status: leadImportRows.status })
      .from(leadImportRows)
      .where(and(eq(leadImportRows.organizationId, ctx.organizationId), eq(leadImportRows.importId, importId)));

    const totalImported = allRows.filter((r) => r.status === 'imported').length;
    const totalFailed = allRows.filter((r) => r.status === 'failed').length;
    const finalStatus = totalFailed > 0 ? 'completed_with_errors' : 'completed';

    const [updated] = await db
      .update(leadImports)
      .set({
        importedRows: totalImported,
        failedRows: totalFailed,
        status: finalStatus,
        finishedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(leadImports.id, importId))
      .returning();

    res.json({ data: { batch: updated, retried: summary } });
  } catch (err) {
    next(err);
  }
});

export default router;
