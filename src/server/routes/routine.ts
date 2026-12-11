import { Router } from 'express';
import { and, asc, desc, eq, gte, isNull, lte, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  activities,
  contacts,
  interactions,
  leads,
  opportunities,
  organizationMembers,
  properties,
  visits,
} from '../../db/schema.ts';
import {
  canAccessScopedRecord,
  hasOrgWideScope,
  requireAuth,
  requireOrgContext,
  requirePermission,
  type AuthenticatedRequest,
  type OrgContext,
} from '../middleware/auth.ts';
import {
  actionReasonSchema,
  activityPatchSchema,
  activityWriteSchema,
  interactionWriteSchema,
  visitPatchSchema,
  visitWriteSchema,
} from '../../contracts/index.ts';
import { parsePagination, sendError, sendPaginated } from '../errors.ts';
import { recordAuditLog } from '../services/audit.ts';
import { DomainRuleError } from '../../lib/domain-rules.ts';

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

async function verifyEntityLinkAccess(
  executor: Pick<typeof db, 'select'>,
  ctx: OrgContext,
  links: { contactId?: string | null; leadId?: string | null; opportunityId?: string | null; propertyId?: string | null },
  explicitPerm?: string
): Promise<void> {
  if (links.contactId) {
    const [c] = await executor
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, links.contactId), eq(contacts.organizationId, ctx.organizationId), isNull(contacts.deletedAt)));
    if (!c) throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Contato vinculado não encontrado.');
    const ok = await canAccessScopedRecord(ctx, 'contact', c, 'view', explicitPerm, executor);
    if (!ok) throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem acesso ao contato vinculado.');
  }
  if (links.leadId) {
    const [l] = await executor
      .select()
      .from(leads)
      .where(and(eq(leads.id, links.leadId), eq(leads.organizationId, ctx.organizationId), isNull(leads.deletedAt)));
    if (!l) throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Lead vinculado não encontrado.');
    const ok = await canAccessScopedRecord(ctx, 'lead', l, 'view', explicitPerm, executor);
    if (!ok) throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem acesso ao lead vinculado.');
  }
  if (links.opportunityId) {
    const [o] = await executor
      .select()
      .from(opportunities)
      .where(and(eq(opportunities.id, links.opportunityId), eq(opportunities.organizationId, ctx.organizationId), isNull(opportunities.deletedAt)));
    if (!o) throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Oportunidade vinculada não encontrada.');
    const ok = await canAccessScopedRecord(ctx, 'opportunity', o, 'view', explicitPerm, executor);
    if (!ok) throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem acesso à oportunidade vinculada.');
  }
  if (links.propertyId) {
    const [p] = await executor
      .select()
      .from(properties)
      .where(and(eq(properties.id, links.propertyId), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)));
    if (!p) throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Imóvel vinculado não encontrado.');
    const ok = await canAccessScopedRecord(ctx, 'property', p, 'view', explicitPerm, executor);
    if (!ok) throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem acesso ao imóvel vinculado.');
  }
}

function canMutateRoutineRecord(ctx: OrgContext, record: { responsibleMemberId: string; createdBy: string }): boolean {
  return hasOrgWideScope(ctx) || record.responsibleMemberId === ctx.memberId || record.createdBy === ctx.memberId;
}

// Activities
router.get('/activities', requirePermission('activities.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const { page, limit, offset } = parsePagination(req.query);
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;

    const conditions = [eq(activities.organizationId, ctx.organizationId)];
    if (status) conditions.push(eq(activities.status, status));
    if (!hasOrgWideScope(ctx)) {
      conditions.push(or(eq(activities.responsibleMemberId, ctx.memberId), eq(activities.createdBy, ctx.memberId))!);
    }

    const whereClause = and(...conditions);
    const [countRow] = await db.select({ total: sql<number>`count(*)::int` }).from(activities).where(whereClause);
    const rows = await db
      .select()
      .from(activities)
      .where(whereClause)
      .orderBy(asc(activities.dueAt), desc(activities.createdAt))
      .limit(limit)
      .offset(offset);

    sendPaginated(res, rows, countRow?.total ?? 0, page, limit);
  } catch (err) {
    next(err);
  }
});

router.post('/activities', requirePermission('activities.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const body = activityWriteSchema.parse(req.body);

    const created = await db.transaction(async (tx) => {
      await ensureActiveMemberInOrg(tx, ctx.organizationId, body.responsible_member_id);
      await verifyEntityLinkAccess(
        tx,
        ctx,
        {
          contactId: body.contact_id ?? null,
          opportunityId: body.opportunity_id ?? null,
          propertyId: body.property_id ?? null,
        },
        'activities.manage'
      );

      const [row] = await tx
        .insert(activities)
        .values({
          organizationId: ctx.organizationId,
          title: body.title,
          description: body.description ?? null,
          activityType: body.activity_type,
          priority: body.priority,
          dueAt: body.due_at ? new Date(body.due_at) : null,
          responsibleMemberId: body.responsible_member_id,
          contactId: body.contact_id ?? null,
          opportunityId: body.opportunity_id ?? null,
          propertyId: body.property_id ?? null,
          createdBy: ctx.memberId,
        })
        .returning();

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'activity.created',
        entityType: 'activity',
        entityId: row.id,
        newValues: { title: row.title, responsibleMemberId: row.responsibleMemberId },
      });

      return row;
    });

    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

router.patch('/activities/:id', requirePermission('activities.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = activityPatchSchema.parse(req.body);

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(activities)
        .where(and(eq(activities.id, id), eq(activities.organizationId, ctx.organizationId)))
        .for('update');
      if (!existing) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Atividade não encontrada.');
      }
      if (!canMutateRoutineRecord(ctx, existing)) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para alterar esta atividade.');
      }

      if (body.responsible_member_id) {
        await ensureActiveMemberInOrg(tx, ctx.organizationId, body.responsible_member_id);
      }
      await verifyEntityLinkAccess(
        tx,
        ctx,
        {
          contactId: body.contact_id ?? null,
          opportunityId: body.opportunity_id ?? null,
          propertyId: body.property_id ?? null,
        },
        'activities.manage'
      );

      const [row] = await tx
        .update(activities)
        .set({
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.activity_type !== undefined ? { activityType: body.activity_type } : {}),
          ...(body.priority !== undefined ? { priority: body.priority } : {}),
          ...(body.due_at !== undefined ? { dueAt: body.due_at ? new Date(body.due_at) : null } : {}),
          ...(body.responsible_member_id !== undefined ? { responsibleMemberId: body.responsible_member_id } : {}),
          ...(body.contact_id !== undefined ? { contactId: body.contact_id } : {}),
          ...(body.opportunity_id !== undefined ? { opportunityId: body.opportunity_id } : {}),
          ...(body.property_id !== undefined ? { propertyId: body.property_id } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(activities.id, id), eq(activities.organizationId, ctx.organizationId)))
        .returning();

      return row;
    });

    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

router.post('/activities/:id/complete', requirePermission('activities.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(activities)
        .where(and(eq(activities.id, id), eq(activities.organizationId, ctx.organizationId)))
        .for('update');
      if (!existing) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Atividade não encontrada.');
      }
      if (!canMutateRoutineRecord(ctx, existing)) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para concluir esta atividade.');
      }

      const [row] = await tx
        .update(activities)
        .set({ status: 'completed', completedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(activities.id, id), eq(activities.organizationId, ctx.organizationId)))
        .returning();
      return row;
    });

    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

// Visits
router.get('/visits', requirePermission('visits.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const { page, limit, offset } = parsePagination(req.query);
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;

    const conditions = [eq(visits.organizationId, ctx.organizationId)];
    if (status) conditions.push(eq(visits.status, status));
    if (!hasOrgWideScope(ctx)) {
      conditions.push(or(eq(visits.responsibleMemberId, ctx.memberId), eq(visits.createdBy, ctx.memberId))!);
    }

    const whereClause = and(...conditions);
    const [countRow] = await db.select({ total: sql<number>`count(*)::int` }).from(visits).where(whereClause);
    const rows = await db
      .select({
        id: visits.id,
        propertyId: visits.propertyId,
        opportunityId: visits.opportunityId,
        contactId: visits.contactId,
        responsibleMemberId: visits.responsibleMemberId,
        scheduledAt: visits.scheduledAt,
        durationMinutes: visits.durationMinutes,
        status: visits.status,
        feedback: visits.feedback,
        nextSteps: visits.nextSteps,
        propertyTitle: properties.title,
        contactName: contacts.name,
      })
      .from(visits)
      .innerJoin(properties, eq(visits.propertyId, properties.id))
      .innerJoin(contacts, eq(visits.contactId, contacts.id))
      .where(whereClause)
      .orderBy(asc(visits.scheduledAt))
      .limit(limit)
      .offset(offset);

    sendPaginated(res, rows, countRow?.total ?? 0, page, limit);
  } catch (err) {
    next(err);
  }
});

router.post('/visits', requirePermission('visits.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const body = visitWriteSchema.parse(req.body);

    const created = await db.transaction(async (tx) => {
      await ensureActiveMemberInOrg(tx, ctx.organizationId, body.responsible_member_id);
      await verifyEntityLinkAccess(
        tx,
        ctx,
        {
          propertyId: body.property_id,
          contactId: body.contact_id,
          opportunityId: body.opportunity_id ?? null,
        },
        'visits.manage'
      );

      const [row] = await tx
        .insert(visits)
        .values({
          organizationId: ctx.organizationId,
          propertyId: body.property_id,
          opportunityId: body.opportunity_id ?? null,
          contactId: body.contact_id,
          responsibleMemberId: body.responsible_member_id,
          scheduledAt: new Date(body.scheduled_at),
          durationMinutes: body.duration_minutes ?? 60,
          status: 'scheduled',
          feedback: body.feedback ?? null,
          nextSteps: body.next_steps ?? null,
          createdBy: ctx.memberId,
        })
        .returning();

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'visit.scheduled',
        entityType: 'visit',
        entityId: row.id,
        newValues: { propertyId: row.propertyId, contactId: row.contactId, scheduledAt: row.scheduledAt },
      });

      return row;
    });

    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

router.patch('/visits/:id', requirePermission('visits.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = visitPatchSchema.parse(req.body);

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(visits)
        .where(and(eq(visits.id, id), eq(visits.organizationId, ctx.organizationId)))
        .for('update');
      if (!existing) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Visita não encontrada.');
      }
      if (!canMutateRoutineRecord(ctx, existing)) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para alterar esta visita.');
      }

      if (body.responsible_member_id) {
        await ensureActiveMemberInOrg(tx, ctx.organizationId, body.responsible_member_id);
      }
      await verifyEntityLinkAccess(
        tx,
        ctx,
        {
          propertyId: body.property_id ?? null,
          contactId: body.contact_id ?? null,
          opportunityId: body.opportunity_id ?? null,
        },
        'visits.manage'
      );

      const [row] = await tx
        .update(visits)
        .set({
          ...(body.property_id !== undefined ? { propertyId: body.property_id } : {}),
          ...(body.opportunity_id !== undefined ? { opportunityId: body.opportunity_id } : {}),
          ...(body.contact_id !== undefined ? { contactId: body.contact_id } : {}),
          ...(body.responsible_member_id !== undefined ? { responsibleMemberId: body.responsible_member_id } : {}),
          ...(body.scheduled_at !== undefined ? { scheduledAt: new Date(body.scheduled_at) } : {}),
          ...(body.duration_minutes !== undefined ? { durationMinutes: body.duration_minutes } : {}),
          ...(body.feedback !== undefined ? { feedback: body.feedback } : {}),
          ...(body.next_steps !== undefined ? { nextSteps: body.next_steps } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(visits.id, id), eq(visits.organizationId, ctx.organizationId)))
        .returning();

      return row;
    });

    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

router.post('/visits/:id/complete', requirePermission('visits.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = actionReasonSchema.parse(req.body ?? {});

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(visits)
        .where(and(eq(visits.id, id), eq(visits.organizationId, ctx.organizationId)))
        .for('update');
      if (!existing) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Visita não encontrada.');
      }
      if (!canMutateRoutineRecord(ctx, existing)) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para concluir esta visita.');
      }
      if (existing.status !== 'scheduled') {
        throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Apenas visitas agendadas podem ser concluídas.');
      }

      const [row] = await tx
        .update(visits)
        .set({
          status: 'completed',
          ...(body.notes ? { feedback: body.notes } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(visits.id, id), eq(visits.organizationId, ctx.organizationId)))
        .returning();
      return row;
    });

    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

router.post('/visits/:id/cancel', requirePermission('visits.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = actionReasonSchema.parse(req.body ?? {});

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(visits)
        .where(and(eq(visits.id, id), eq(visits.organizationId, ctx.organizationId)))
        .for('update');
      if (!existing) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Visita não encontrada.');
      }
      if (!canMutateRoutineRecord(ctx, existing)) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para cancelar esta visita.');
      }
      if (existing.status !== 'scheduled') {
        throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Apenas visitas agendadas podem ser canceladas.');
      }

      const [row] = await tx
        .update(visits)
        .set({
          status: 'cancelled',
          ...(body.reason ? { feedback: body.reason } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(visits.id, id), eq(visits.organizationId, ctx.organizationId)))
        .returning();
      return row;
    });

    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

// Unified Calendar (no duplicate entity)
router.get('/calendar', requirePermission('activities.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const from = typeof req.query.from === 'string' ? new Date(req.query.from) : undefined;
    const to = typeof req.query.to === 'string' ? new Date(req.query.to) : undefined;

    const actCond = [eq(activities.organizationId, ctx.organizationId)];
    const visCond = [eq(visits.organizationId, ctx.organizationId)];
    if (!hasOrgWideScope(ctx)) {
      actCond.push(or(eq(activities.responsibleMemberId, ctx.memberId), eq(activities.createdBy, ctx.memberId))!);
      visCond.push(or(eq(visits.responsibleMemberId, ctx.memberId), eq(visits.createdBy, ctx.memberId))!);
    }
    if (from && !Number.isNaN(from.getTime())) {
      actCond.push(gte(activities.dueAt, from));
      visCond.push(gte(visits.scheduledAt, from));
    }
    if (to && !Number.isNaN(to.getTime())) {
      actCond.push(lte(activities.dueAt, to));
      visCond.push(lte(visits.scheduledAt, to));
    }

    const canViewVisits = ctx.permissions.has('visits.view');
    const [actRows, visRows] = await Promise.all([
      db.select().from(activities).where(and(...actCond)),
      canViewVisits
        ? db
            .select({
              id: visits.id,
              scheduledAt: visits.scheduledAt,
              durationMinutes: visits.durationMinutes,
              status: visits.status,
              propertyId: visits.propertyId,
              contactId: visits.contactId,
              propertyTitle: properties.title,
              contactName: contacts.name,
            })
            .from(visits)
            .innerJoin(properties, eq(visits.propertyId, properties.id))
            .innerJoin(contacts, eq(visits.contactId, contacts.id))
            .where(and(...visCond))
        : Promise.resolve([]),
    ]);

    const items = [
      ...actRows
        .filter((a) => a.dueAt)
        .map((a) => ({
          id: a.id,
          item_type: 'activity' as const,
          title: a.title,
          subtype: a.activityType,
          status: a.status,
          priority: a.priority,
          scheduled_at: a.dueAt!.toISOString(),
        })),
      ...visRows.map((v) => ({
        id: v.id,
        item_type: 'visit' as const,
        title: `Visita: ${v.propertyTitle} (${v.contactName})`,
        subtype: 'visit',
        status: v.status,
        duration_minutes: v.durationMinutes,
        scheduled_at: v.scheduledAt.toISOString(),
      })),
    ].sort((a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime());

    res.json({ data: items });
  } catch (err) {
    next(err);
  }
});

// Interactions (append-only)
router.get('/interactions', requirePermission('interactions.create'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const contactId = typeof req.query.contact_id === 'string' ? req.query.contact_id : undefined;
    const leadId = typeof req.query.lead_id === 'string' ? req.query.lead_id : undefined;
    const opportunityId = typeof req.query.opportunity_id === 'string' ? req.query.opportunity_id : undefined;

    if (contactId || leadId || opportunityId) {
      await verifyEntityLinkAccess(
        db,
        ctx,
        {
          contactId: contactId ?? null,
          leadId: leadId ?? null,
          opportunityId: opportunityId ?? null,
        },
        'interactions.create'
      );
    }

    const conditions = [eq(interactions.organizationId, ctx.organizationId)];
    if (contactId) conditions.push(eq(interactions.contactId, contactId));
    if (leadId) conditions.push(eq(interactions.leadId, leadId));
    if (opportunityId) conditions.push(eq(interactions.opportunityId, opportunityId));

    if (!contactId && !leadId && !opportunityId && !hasOrgWideScope(ctx)) {
      conditions.push(eq(interactions.createdBy, ctx.memberId));
    }

    const rows = await db
      .select()
      .from(interactions)
      .where(and(...conditions))
      .orderBy(desc(interactions.occurredAt))
      .limit(100);
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/interactions', requirePermission('interactions.create'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const body = interactionWriteSchema.parse(req.body);

    const created = await db.transaction(async (tx) => {
      await verifyEntityLinkAccess(
        tx,
        ctx,
        {
          contactId: body.contact_id ?? null,
          leadId: body.lead_id ?? null,
          opportunityId: body.opportunity_id ?? null,
        },
        'interactions.create'
      );

      const [row] = await tx
        .insert(interactions)
        .values({
          organizationId: ctx.organizationId,
          contactId: body.contact_id ?? null,
          leadId: body.lead_id ?? null,
          opportunityId: body.opportunity_id ?? null,
          interactionType: body.interaction_type,
          description: body.description,
          occurredAt: body.occurred_at ? new Date(body.occurred_at) : new Date(),
          createdBy: ctx.memberId,
        })
        .returning();

      return row;
    });

    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

export default router;
