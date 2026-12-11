import { Router } from 'express';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  activities,
  commissions,
  customFields,
  entityShares,
  leads,
  notifications,
  opportunities,
  opportunityParticipants,
  organizations,
  pipelineStages,
  properties,
  transactions,
  visits,
} from '../../db/schema.ts';
import {
  hasOrgWideScope,
  requireAuth,
  requireOrgContext,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import {
  assertNoPrototypePollution,
  customFieldPatchSchema,
  customFieldWriteSchema,
  organizationSettingsPatchSchema,
} from '../../contracts/index.ts';
import { recordAuditLog } from '../services/audit.ts';
import { sendError } from '../errors.ts';

const router = Router();
router.use(requireAuth, requireOrgContext);

async function getMemberScopedFilters(orgId: string, memberId: string) {
  const now = new Date();
  const [shares, participantOpps] = await Promise.all([
    db
      .select({
        leadId: entityShares.leadId,
        propertyId: entityShares.propertyId,
        opportunityId: entityShares.opportunityId,
        expiresAt: entityShares.expiresAt,
      })
      .from(entityShares)
      .where(and(eq(entityShares.organizationId, orgId), eq(entityShares.memberId, memberId))),
    db
      .select({ opportunityId: opportunityParticipants.opportunityId })
      .from(opportunityParticipants)
      .where(and(eq(opportunityParticipants.organizationId, orgId), eq(opportunityParticipants.memberId, memberId))),
  ]);

  const activeShares = shares.filter((s) => !s.expiresAt || s.expiresAt > now);
  return {
    sharedLeadIds: activeShares.map((s) => s.leadId).filter((v): v is string => Boolean(v)),
    sharedPropertyIds: activeShares.map((s) => s.propertyId).filter((v): v is string => Boolean(v)),
    sharedOppIds: Array.from(
      new Set([
        ...activeShares.map((s) => s.opportunityId).filter((v): v is string => Boolean(v)),
        ...participantOpps.map((p) => p.opportunityId),
      ])
    ),
  };
}

router.get('/dashboard/overview', requirePermission('dashboard.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const orgId = ctx.organizationId;
    const orgWide = hasOrgWideScope(ctx);
    const scoped = orgWide ? null : await getMemberScopedFilters(orgId, ctx.memberId);

    const leadWhere = [eq(leads.organizationId, orgId), isNull(leads.deletedAt)];
    const propWhere = [eq(properties.organizationId, orgId), isNull(properties.deletedAt)];
    const oppWhere = [eq(opportunities.organizationId, orgId), isNull(opportunities.deletedAt)];
    const actWhere = [eq(activities.organizationId, orgId), eq(activities.status, 'pending')];
    const visitWhere = [eq(visits.organizationId, orgId), eq(visits.status, 'scheduled')];

    if (!orgWide && scoped) {
      const lCond = [eq(leads.responsibleMemberId, ctx.memberId), eq(leads.createdBy, ctx.memberId)];
      if (scoped.sharedLeadIds.length > 0) lCond.push(inArray(leads.id, scoped.sharedLeadIds));
      leadWhere.push(or(...lCond)!);

      const pCond = [
        eq(properties.visibility, 'organization'),
        eq(properties.responsibleMemberId, ctx.memberId),
        eq(properties.createdBy, ctx.memberId),
      ];
      if (scoped.sharedPropertyIds.length > 0) pCond.push(inArray(properties.id, scoped.sharedPropertyIds));
      propWhere.push(or(...pCond)!);

      const oCond = [eq(opportunities.responsibleMemberId, ctx.memberId), eq(opportunities.createdBy, ctx.memberId)];
      if (scoped.sharedOppIds.length > 0) oCond.push(inArray(opportunities.id, scoped.sharedOppIds));
      oppWhere.push(or(...oCond)!);

      actWhere.push(or(eq(activities.responsibleMemberId, ctx.memberId), eq(activities.createdBy, ctx.memberId))!);
      visitWhere.push(or(eq(visits.responsibleMemberId, ctx.memberId), eq(visits.createdBy, ctx.memberId))!);
    }

    const canViewTx = ctx.permissions.has('transactions.view');
    const txPromise = canViewTx
      ? (async () => {
          const txCond = [eq(transactions.organizationId, orgId)];
          if (!orgWide && scoped) {
            if (scoped.sharedOppIds.length > 0) {
              const memberOppRows = await db
                .select({ id: opportunities.id })
                .from(opportunities)
                .where(and(...oppWhere));
              const memberOppIds = memberOppRows.map((o) => o.id);
              if (memberOppIds.length === 0) {
                return [{ confirmedCount: 0, grossVolume: '0', commissionVolume: '0' }];
              }
              txCond.push(inArray(transactions.opportunityId, memberOppIds));
            } else {
              const memberOppRows = await db
                .select({ id: opportunities.id })
                .from(opportunities)
                .where(and(...oppWhere));
              const memberOppIds = memberOppRows.map((o) => o.id);
              if (memberOppIds.length === 0) {
                return [{ confirmedCount: 0, grossVolume: '0', commissionVolume: '0' }];
              }
              txCond.push(inArray(transactions.opportunityId, memberOppIds));
            }
          }
          return db
            .select({
              confirmedCount: sql<number>`count(*) filter (where status = 'confirmed')::int`,
              grossVolume: sql<string>`coalesce(sum(gross_amount) filter (where status = 'confirmed'), 0)::text`,
              commissionVolume: sql<string>`coalesce(sum(commission_total_amount) filter (where status = 'confirmed'), 0)::text`,
            })
            .from(transactions)
            .where(and(...txCond));
        })()
      : Promise.resolve([{ confirmedCount: 0, grossVolume: '0', commissionVolume: '0' }]);

    const [leadStats, propStats, oppStats, txStats, pendingActivities, upcomingVisits] = await Promise.all([
      db
        .select({
          total: sql<number>`count(*)::int`,
          newCount: sql<number>`count(*) filter (where status = 'new')::int`,
          qualifiedCount: sql<number>`count(*) filter (where status = 'qualified')::int`,
          convertedCount: sql<number>`count(*) filter (where status = 'converted')::int`,
        })
        .from(leads)
        .where(and(...leadWhere)),
      db
        .select({
          total: sql<number>`count(*)::int`,
          available: sql<number>`count(*) filter (where status = 'available')::int`,
          negotiating: sql<number>`count(*) filter (where status = 'negotiating')::int`,
        })
        .from(properties)
        .where(and(...propWhere)),
      db
        .select({
          openCount: sql<number>`count(*) filter (where status = 'open')::int`,
          wonCount: sql<number>`count(*) filter (where status = 'won')::int`,
          openVolume: sql<string>`coalesce(sum(estimated_value) filter (where status = 'open'), 0)::text`,
        })
        .from(opportunities)
        .where(and(...oppWhere)),
      txPromise,
      db
        .select()
        .from(activities)
        .where(and(...actWhere))
        .orderBy(asc(activities.dueAt))
        .limit(6),
      db
        .select()
        .from(visits)
        .where(and(...visitWhere))
        .orderBy(asc(visits.scheduledAt))
        .limit(6),
    ]);

    res.json({
      data: {
        leads: leadStats[0],
        properties: propStats[0],
        opportunities: oppStats[0],
        transactions: txStats[0],
        pendingActivities,
        upcomingVisits,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/dashboard/pipeline', requirePermission('dashboard.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const orgId = ctx.organizationId;
    const orgWide = hasOrgWideScope(ctx);

    const oppJoinConds = [
      eq(opportunities.stageId, pipelineStages.id),
      eq(opportunities.organizationId, orgId),
      isNull(opportunities.deletedAt),
    ];

    if (!orgWide) {
      const scoped = await getMemberScopedFilters(orgId, ctx.memberId);
      const oCond = [eq(opportunities.responsibleMemberId, ctx.memberId), eq(opportunities.createdBy, ctx.memberId)];
      if (scoped.sharedOppIds.length > 0) oCond.push(inArray(opportunities.id, scoped.sharedOppIds));
      oppJoinConds.push(or(...oCond)!);
    }

    const rows = await db
      .select({
        stageId: pipelineStages.id,
        stageName: pipelineStages.name,
        stageType: pipelineStages.stageType,
        pipelineId: pipelineStages.pipelineId,
        count: sql<number>`count(${opportunities.id})::int`,
        volume: sql<string>`coalesce(sum(${opportunities.estimatedValue}), 0)::text`,
      })
      .from(pipelineStages)
      .leftJoin(opportunities, and(...oppJoinConds))
      .where(eq(pipelineStages.organizationId, orgId))
      .groupBy(pipelineStages.id)
      .orderBy(asc(pipelineStages.position));

    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.get('/dashboard/activities', requirePermission('dashboard.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const orgId = ctx.organizationId;
    const conditions = [eq(activities.organizationId, orgId), eq(activities.status, 'pending')];
    if (!hasOrgWideScope(ctx)) {
      conditions.push(or(eq(activities.responsibleMemberId, ctx.memberId), eq(activities.createdBy, ctx.memberId))!);
    }

    const rows = await db
      .select()
      .from(activities)
      .where(and(...conditions))
      .orderBy(asc(activities.dueAt))
      .limit(15);
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

// Reports
router.get('/reports/leads', requirePermission('reports.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const rows = await db
      .select({
        status: leads.status,
        total: sql<number>`count(*)::int`,
      })
      .from(leads)
      .where(and(eq(leads.organizationId, req.ctx!.organizationId), isNull(leads.deletedAt)))
      .groupBy(leads.status);
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.get('/reports/properties', requirePermission('reports.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const rows = await db
      .select({
        status: properties.status,
        purpose: properties.purpose,
        total: sql<number>`count(*)::int`,
      })
      .from(properties)
      .where(and(eq(properties.organizationId, req.ctx!.organizationId), isNull(properties.deletedAt)))
      .groupBy(properties.status, properties.purpose);
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.get('/reports/opportunities', requirePermission('reports.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const rows = await db
      .select({
        status: opportunities.status,
        operationType: opportunities.operationType,
        total: sql<number>`count(*)::int`,
        volume: sql<string>`coalesce(sum(estimated_value), 0)::text`,
      })
      .from(opportunities)
      .where(and(eq(opportunities.organizationId, req.ctx!.organizationId), isNull(opportunities.deletedAt)))
      .groupBy(opportunities.status, opportunities.operationType);
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.get('/reports/sales', requirePermission('reports.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const rows = await db
      .select({
        transactionType: transactions.transactionType,
        status: transactions.status,
        total: sql<number>`count(*)::int`,
        grossVolume: sql<string>`coalesce(sum(gross_amount), 0)::text`,
      })
      .from(transactions)
      .where(eq(transactions.organizationId, req.ctx!.organizationId))
      .groupBy(transactions.transactionType, transactions.status);
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.get('/reports/commissions', requirePermission('reports.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const rows = await db
      .select({
        status: commissions.status,
        total: sql<number>`count(*)::int`,
        amountVolume: sql<string>`coalesce(sum(amount), 0)::text`,
      })
      .from(commissions)
      .where(eq(commissions.organizationId, req.ctx!.organizationId))
      .groupBy(commissions.status);
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

// Notifications
router.get('/notifications', async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const rows = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.organizationId, ctx.organizationId), eq(notifications.memberId, ctx.memberId)))
      .orderBy(desc(notifications.createdAt))
      .limit(30);
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/notifications/:id/read', async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(notifications.id, String(req.params.id)),
          eq(notifications.organizationId, ctx.organizationId),
          eq(notifications.memberId, ctx.memberId)
        )
      );
    res.json({ data: { read: true } });
  } catch (err) {
    next(err);
  }
});

router.post('/notifications/read-all', async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(notifications.organizationId, ctx.organizationId),
          eq(notifications.memberId, ctx.memberId),
          isNull(notifications.readAt)
        )
      );
    res.json({ data: { readAll: true } });
  } catch (err) {
    next(err);
  }
});

// Settings
router.get('/settings', requirePermission('settings.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const [org] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, req.ctx!.organizationId));
    res.json({ data: org?.settings ?? {} });
  } catch (err) {
    next(err);
  }
});

router.patch('/settings', requirePermission('settings.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      sendError(req, res, 400, 'VALIDATION_ERROR', 'Corpo JSON de configurações inválido.');
      return;
    }
    assertNoPrototypePollution(req.body);
    const body = organizationSettingsPatchSchema.parse(req.body);

    const updated = await db.transaction(async (tx) => {
      const [org] = await tx
        .select()
        .from(organizations)
        .where(eq(organizations.id, req.ctx!.organizationId))
        .for('update');

      const merged: Record<string, unknown> = { ...(org?.settings ?? {}) };
      for (const [k, v] of Object.entries(body)) {
        if (v !== undefined) {
          merged[k] = v;
        }
      }

      const [row] = await tx
        .update(organizations)
        .set({ settings: merged, updatedAt: new Date() })
        .where(eq(organizations.id, req.ctx!.organizationId))
        .returning();

      await recordAuditLog(tx, {
        organizationId: req.ctx!.organizationId,
        memberId: req.ctx!.memberId,
        action: 'organization.settings_updated',
        entityType: 'organization',
        entityId: req.ctx!.organizationId,
        oldValues: (org?.settings ?? {}) as Record<string, unknown>,
        newValues: body as Record<string, unknown>,
      });

      return row;
    });

    res.json({ data: updated.settings });
  } catch (err) {
    next(err);
  }
});

// Custom Fields
router.get('/custom-fields', async (req: AuthenticatedRequest, res, next) => {
  try {
    const conditions = [eq(customFields.organizationId, req.ctx!.organizationId)];
    if (typeof req.query.entity_type === 'string') {
      conditions.push(eq(customFields.entityType, req.query.entity_type));
    }
    const rows = await db
      .select()
      .from(customFields)
      .where(and(...conditions))
      .orderBy(asc(customFields.position), asc(customFields.createdAt));
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/custom-fields', requirePermission('settings.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const body = customFieldWriteSchema.parse(req.body);
    const [created] = await db
      .insert(customFields)
      .values({
        organizationId: req.ctx!.organizationId,
        entityType: body.entity_type,
        name: body.name,
        fieldKey: body.field_key,
        fieldType: body.field_type,
        options: body.options ?? null,
        isRequired: body.is_required ?? false,
        position: body.position ?? 0,
      })
      .returning();
    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

router.patch('/custom-fields/:id', requirePermission('settings.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const body = customFieldPatchSchema.parse(req.body);
    const [updated] = await db
      .update(customFields)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.options !== undefined ? { options: body.options } : {}),
        ...(body.is_required !== undefined ? { isRequired: body.is_required } : {}),
        ...(body.position !== undefined ? { position: body.position } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(customFields.id, String(req.params.id)), eq(customFields.organizationId, req.ctx!.organizationId)))
      .returning();
    if (!updated) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Campo personalizado não encontrado.');
      return;
    }
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

router.delete('/custom-fields/:id', requirePermission('settings.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const [updated] = await db
      .update(customFields)
      .set({ isActive: false, updatedAt: new Date() })
      .where(and(eq(customFields.id, String(req.params.id)), eq(customFields.organizationId, req.ctx!.organizationId)))
      .returning();
    if (!updated) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Campo personalizado não encontrado.');
      return;
    }
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

export default router;
