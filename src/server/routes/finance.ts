import { Router } from 'express';
import { and, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  commissions,
  contacts,
  entityShares,
  opportunities,
  opportunityParticipants,
  organizationMembers,
  properties,
  proposals,
  transactions,
  users,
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
  commissionPatchSchema,
  commissionPaymentSchema,
  commissionWriteSchema,
  proposalPatchSchema,
  proposalWriteSchema,
  renewTransactionSchema,
} from '../../contracts/index.ts';
import { parsePagination, sendError, sendPaginated } from '../errors.ts';
import { executeIdempotent } from '../services/idempotency.ts';
import { recordAuditLog } from '../services/audit.ts';
import {
  DomainRuleError,
  calculatePercentageCommissionCents,
  formatCentsToMoney,
  parseMoneyToCents,
  validateCommissionAllocation,
  validateCommissionStatusTransition,
  validateRentalRenewal,
} from '../../lib/domain-rules.ts';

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

async function getAccessibleOpportunityIds(ctx: OrgContext): Promise<string[]> {
  const now = new Date();
  const [shares, participants] = await Promise.all([
    db
      .select({ opportunityId: entityShares.opportunityId, expiresAt: entityShares.expiresAt })
      .from(entityShares)
      .where(and(eq(entityShares.organizationId, ctx.organizationId), eq(entityShares.memberId, ctx.memberId))),
    db
      .select({ opportunityId: opportunityParticipants.opportunityId })
      .from(opportunityParticipants)
      .where(
        and(
          eq(opportunityParticipants.organizationId, ctx.organizationId),
          eq(opportunityParticipants.memberId, ctx.memberId)
        )
      ),
  ]);

  const sharedIds = shares
    .filter((s) => s.opportunityId && (!s.expiresAt || s.expiresAt > now))
    .map((s) => s.opportunityId!);
  const participantIds = participants.map((p) => p.opportunityId);

  const oCond = [
    eq(opportunities.responsibleMemberId, ctx.memberId),
    eq(opportunities.createdBy, ctx.memberId),
  ];
  if (sharedIds.length > 0) oCond.push(inArray(opportunities.id, sharedIds));
  if (participantIds.length > 0) oCond.push(inArray(opportunities.id, participantIds));

  const rows = await db
    .select({ id: opportunities.id })
    .from(opportunities)
    .where(and(eq(opportunities.organizationId, ctx.organizationId), isNull(opportunities.deletedAt), or(...oCond)!));

  return rows.map((r) => r.id);
}

// Proposals
router.get('/proposals', requirePermission('proposals.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const { page, limit, offset } = parsePagination(req.query);
    const conditions = [eq(proposals.organizationId, ctx.organizationId), isNull(opportunities.deletedAt)];

    if (typeof req.query.opportunity_id === 'string') {
      const oppId = req.query.opportunity_id;
      const [opp] = await db
        .select()
        .from(opportunities)
        .where(and(eq(opportunities.id, oppId), eq(opportunities.organizationId, ctx.organizationId), isNull(opportunities.deletedAt)));
      if (!opp) {
        sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Oportunidade não encontrada.');
        return;
      }
      const allowed = await canAccessScopedRecord(ctx, 'opportunity', opp, 'view', 'proposals.view');
      if (!allowed) {
        sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Sem acesso às propostas desta oportunidade.');
        return;
      }
      conditions.push(eq(proposals.opportunityId, oppId));
    } else if (!hasOrgWideScope(ctx)) {
      const accessibleOppIds = await getAccessibleOpportunityIds(ctx);
      if (accessibleOppIds.length > 0) {
        conditions.push(or(inArray(proposals.opportunityId, accessibleOppIds), eq(proposals.createdBy, ctx.memberId))!);
      } else {
        conditions.push(eq(proposals.createdBy, ctx.memberId));
      }
    }

    if (typeof req.query.status === 'string') {
      conditions.push(eq(proposals.status, req.query.status));
    }

    const whereClause = and(...conditions);
    const [countRow] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(proposals)
      .innerJoin(opportunities, eq(proposals.opportunityId, opportunities.id))
      .where(whereClause);

    const rows = await db
      .select({
        id: proposals.id,
        organizationId: proposals.organizationId,
        opportunityId: proposals.opportunityId,
        propertyId: proposals.propertyId,
        contactId: proposals.contactId,
        proposalType: proposals.proposalType,
        amount: proposals.amount,
        conditions: proposals.conditions,
        validUntil: proposals.validUntil,
        status: proposals.status,
        sentAt: proposals.sentAt,
        respondedAt: proposals.respondedAt,
        createdBy: proposals.createdBy,
        createdAt: proposals.createdAt,
        updatedAt: proposals.updatedAt,
      })
      .from(proposals)
      .innerJoin(opportunities, eq(proposals.opportunityId, opportunities.id))
      .where(whereClause)
      .orderBy(desc(proposals.createdAt))
      .limit(limit)
      .offset(offset);

    sendPaginated(res, rows, countRow?.total ?? 0, page, limit);
  } catch (err) {
    next(err);
  }
});

router.post('/proposals', requirePermission('proposals.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const body = proposalWriteSchema.parse(req.body);

    const created = await db.transaction(async (tx) => {
      const [opp] = await tx
        .select()
        .from(opportunities)
        .where(
          and(
            eq(opportunities.id, body.opportunity_id),
            eq(opportunities.organizationId, ctx.organizationId),
            isNull(opportunities.deletedAt)
          )
        )
        .for('update');
      if (!opp) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Oportunidade não encontrada.');
      }

      const allowed = await canAccessScopedRecord(ctx, 'opportunity', opp, 'edit', 'proposals.manage', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para criar proposta nesta oportunidade.');
      }

      if (body.property_id) {
        const [prop] = await tx
          .select({ id: properties.id })
          .from(properties)
          .where(and(eq(properties.id, body.property_id), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)));
        if (!prop) throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Imóvel informado inválido.');
      }

      if (body.contact_id) {
        const [contact] = await tx
          .select({ id: contacts.id })
          .from(contacts)
          .where(and(eq(contacts.id, body.contact_id), eq(contacts.organizationId, ctx.organizationId), isNull(contacts.deletedAt)));
        if (!contact) throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Contato informado inválido.');
      }

      const [row] = await tx
        .insert(proposals)
        .values({
          organizationId: ctx.organizationId,
          opportunityId: body.opportunity_id,
          propertyId: body.property_id ?? null,
          contactId: body.contact_id ?? null,
          proposalType: body.proposal_type,
          amount: body.amount,
          conditions: body.conditions ?? null,
          validUntil: body.valid_until ?? null,
          status: 'draft',
          createdBy: ctx.memberId,
        })
        .returning();

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'proposal.created',
        entityType: 'proposal',
        entityId: row.id,
        newValues: { opportunityId: row.opportunityId, amount: row.amount, proposalType: row.proposalType },
      });

      return row;
    });

    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

router.patch('/proposals/:id', requirePermission('proposals.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = proposalPatchSchema.parse(req.body);

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(proposals)
        .where(and(eq(proposals.id, id), eq(proposals.organizationId, ctx.organizationId)))
        .for('update');
      if (!existing) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Proposta não encontrada.');
      }

      const [opp] = await tx
        .select()
        .from(opportunities)
        .where(and(eq(opportunities.id, existing.opportunityId), eq(opportunities.organizationId, ctx.organizationId), isNull(opportunities.deletedAt)));
      if (!opp) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Oportunidade da proposta não encontrada.');
      }

      const allowed = await canAccessScopedRecord(ctx, 'opportunity', opp, 'edit', 'proposals.manage', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para editar esta proposta.');
      }

      if (existing.status === 'accepted' || existing.status === 'cancelled') {
        throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Propostas aceitas ou canceladas não podem ser editadas.');
      }

      if (body.property_id) {
        const [prop] = await tx
          .select({ id: properties.id })
          .from(properties)
          .where(and(eq(properties.id, body.property_id), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)));
        if (!prop) throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Imóvel informado inválido.');
      }
      if (body.contact_id) {
        const [contact] = await tx
          .select({ id: contacts.id })
          .from(contacts)
          .where(and(eq(contacts.id, body.contact_id), eq(contacts.organizationId, ctx.organizationId), isNull(contacts.deletedAt)));
        if (!contact) throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Contato informado inválido.');
      }

      const [row] = await tx
        .update(proposals)
        .set({
          ...(body.property_id !== undefined ? { propertyId: body.property_id } : {}),
          ...(body.contact_id !== undefined ? { contactId: body.contact_id } : {}),
          ...(body.proposal_type !== undefined ? { proposalType: body.proposal_type } : {}),
          ...(body.amount !== undefined ? { amount: body.amount } : {}),
          ...(body.conditions !== undefined ? { conditions: body.conditions } : {}),
          ...(body.valid_until !== undefined ? { validUntil: body.valid_until } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(proposals.id, existing.id), eq(proposals.organizationId, ctx.organizationId), eq(proposals.status, existing.status)))
        .returning();

      if (!row) {
        throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Estado da proposta alterado concorrentemente.');
      }

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'proposal.updated',
        entityType: 'proposal',
        entityId: row.id,
        oldValues: { amount: existing.amount, status: existing.status },
        newValues: body as Record<string, unknown>,
      });

      return row;
    });

    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

async function transitionProposal(
  req: AuthenticatedRequest,
  res: Parameters<Parameters<typeof router.post>[1]>[1],
  allowedFrom: string[],
  nextStatus: string,
  extraSet: Partial<typeof proposals.$inferInsert> = {}
) {
  const ctx = req.ctx!;
  const id = String(req.params.id);

  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(proposals)
      .where(and(eq(proposals.id, id), eq(proposals.organizationId, ctx.organizationId)))
      .for('update');
    if (!existing) {
      throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Proposta não encontrada.');
    }

    const [opp] = await tx
      .select()
      .from(opportunities)
      .where(
        and(
          eq(opportunities.id, existing.opportunityId),
          eq(opportunities.organizationId, ctx.organizationId),
          isNull(opportunities.deletedAt)
        )
      );
    if (!opp) {
      throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Oportunidade da proposta não encontrada.');
    }

    const allowed = await canAccessScopedRecord(ctx, 'opportunity', opp, 'edit', 'proposals.manage', tx);
    if (!allowed) {
      throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para alterar o status desta proposta.');
    }

    if (!allowedFrom.includes(existing.status)) {
      throw new DomainRuleError(
        409,
        'INVALID_STATUS_TRANSITION',
        `Não é possível alterar proposta de ${existing.status} para ${nextStatus}.`
      );
    }

    const [row] = await tx
      .update(proposals)
      .set({ status: nextStatus, ...extraSet, updatedAt: new Date() })
      .where(
        and(
          eq(proposals.id, existing.id),
          eq(proposals.organizationId, ctx.organizationId),
          eq(proposals.status, existing.status)
        )
      )
      .returning();

    if (!row) {
      throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Proposta já transicionada concorrentemente.');
    }

    await recordAuditLog(tx, {
      organizationId: ctx.organizationId,
      memberId: ctx.memberId,
      action: `proposal.${nextStatus}`,
      entityType: 'proposal',
      entityId: row.id,
      oldValues: { status: existing.status },
      newValues: { status: nextStatus },
    });

    return row;
  });

  res.json({ data: updated });
}

router.post('/proposals/:id/send', requirePermission('proposals.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    await transitionProposal(req, res, ['draft', 'countered'], 'sent', { sentAt: new Date() });
  } catch (err) {
    next(err);
  }
});

router.post('/proposals/:id/accept', requirePermission('proposals.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    await transitionProposal(req, res, ['sent', 'countered'], 'accepted', { respondedAt: new Date() });
  } catch (err) {
    next(err);
  }
});

router.post('/proposals/:id/reject', requirePermission('proposals.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    await transitionProposal(req, res, ['sent', 'countered'], 'rejected', { respondedAt: new Date() });
  } catch (err) {
    next(err);
  }
});

router.post('/proposals/:id/cancel', requirePermission('proposals.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    await transitionProposal(req, res, ['draft', 'sent', 'countered'], 'cancelled');
  } catch (err) {
    next(err);
  }
});

// Transactions
router.get('/transactions', requirePermission('transactions.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const { page, limit, offset } = parsePagination(req.query);
    const conditions = [eq(transactions.organizationId, ctx.organizationId)];
    if (typeof req.query.transaction_type === 'string') {
      conditions.push(eq(transactions.transactionType, req.query.transaction_type));
    }
    if (typeof req.query.status === 'string') {
      conditions.push(eq(transactions.status, req.query.status));
    }

    if (!hasOrgWideScope(ctx)) {
      const [accessibleOppIds, ownComms] = await Promise.all([
        getAccessibleOpportunityIds(ctx),
        db
          .select({ transactionId: commissions.transactionId })
          .from(commissions)
          .where(and(eq(commissions.organizationId, ctx.organizationId), eq(commissions.memberId, ctx.memberId))),
      ]);
      const ownTxIds = ownComms.map((c) => c.transactionId);
      const scopeConds = [];
      if (accessibleOppIds.length > 0) scopeConds.push(inArray(transactions.opportunityId, accessibleOppIds));
      if (ownTxIds.length > 0) scopeConds.push(inArray(transactions.id, ownTxIds));

      if (scopeConds.length === 0) {
        sendPaginated(res, [], 0, page, limit);
        return;
      }
      conditions.push(or(...scopeConds)!);
    }

    const whereClause = and(...conditions);
    const [countRow] = await db.select({ total: sql<number>`count(*)::int` }).from(transactions).where(whereClause);
    const rows = await db
      .select({
        id: transactions.id,
        organizationId: transactions.organizationId,
        opportunityId: transactions.opportunityId,
        proposalId: transactions.proposalId,
        propertyId: transactions.propertyId,
        transactionType: transactions.transactionType,
        grossAmount: transactions.grossAmount,
        commissionTotalAmount: transactions.commissionTotalAmount,
        transactionDate: transactions.transactionDate,
        contractStartDate: transactions.contractStartDate,
        contractEndDate: transactions.contractEndDate,
        renewalOfTransactionId: transactions.renewalOfTransactionId,
        status: transactions.status,
        createdAt: transactions.createdAt,
        opportunityTitle: opportunities.title,
        propertyTitle: properties.title,
      })
      .from(transactions)
      .innerJoin(opportunities, eq(transactions.opportunityId, opportunities.id))
      .leftJoin(properties, eq(transactions.propertyId, properties.id))
      .where(whereClause)
      .orderBy(desc(transactions.transactionDate), desc(transactions.createdAt))
      .limit(limit)
      .offset(offset);

    sendPaginated(res, rows, countRow?.total ?? 0, page, limit);
  } catch (err) {
    next(err);
  }
});

router.get('/transactions/:id', requirePermission('transactions.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [txRow] = await db
      .select()
      .from(transactions)
      .where(and(eq(transactions.id, id), eq(transactions.organizationId, ctx.organizationId)));
    if (!txRow) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Transação não encontrada.');
      return;
    }

    let canViewAll = hasOrgWideScope(ctx);
    if (!canViewAll) {
      const [opp] = await db
        .select()
        .from(opportunities)
        .where(and(eq(opportunities.id, txRow.opportunityId), eq(opportunities.organizationId, ctx.organizationId)));
      if (opp) {
        canViewAll = await canAccessScopedRecord(ctx, 'opportunity', opp, 'view', 'transactions.view');
      }
    }

    const commRows = await db
      .select({
        id: commissions.id,
        memberId: commissions.memberId,
        calculationType: commissions.calculationType,
        percentage: commissions.percentage,
        amount: commissions.amount,
        status: commissions.status,
        paidAt: commissions.paidAt,
        paymentReference: commissions.paymentReference,
        notes: commissions.notes,
        memberName: users.name,
      })
      .from(commissions)
      .innerJoin(organizationMembers, eq(commissions.memberId, organizationMembers.id))
      .innerJoin(users, eq(organizationMembers.userId, users.id))
      .where(and(eq(commissions.organizationId, ctx.organizationId), eq(commissions.transactionId, id)));

    const hasOwnCommission = commRows.some((c) => c.memberId === ctx.memberId);
    if (!canViewAll && !hasOwnCommission) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Você não tem acesso a esta transação.');
      return;
    }

    const visibleComms = canViewAll ? commRows : commRows.filter((c) => c.memberId === ctx.memberId);
    res.json({ data: { ...txRow, commissions: visibleComms } });
  } catch (err) {
    next(err);
  }
});

router.post('/transactions/:id/renew', requirePermission('transactions.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = renewTransactionSchema.parse(req.body);

    await executeIdempotent(req, res, 201, async (tx) => {
      const [source] = await tx
        .select()
        .from(transactions)
        .where(and(eq(transactions.id, id), eq(transactions.organizationId, ctx.organizationId)))
        .for('update');
      if (!source) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Transação original não encontrada.');
      }

      if (!hasOrgWideScope(ctx)) {
        const [opp] = await tx
          .select()
          .from(opportunities)
          .where(and(eq(opportunities.id, source.opportunityId), eq(opportunities.organizationId, ctx.organizationId)));
        if (!opp || !(await canAccessScopedRecord(ctx, 'opportunity', opp, 'edit', 'transactions.manage', tx))) {
          throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para renovar esta transação.');
        }
      }

      const existingRenewals = await tx
        .select({ id: transactions.id })
        .from(transactions)
        .where(
          and(
            eq(transactions.organizationId, ctx.organizationId),
            eq(transactions.renewalOfTransactionId, source.id),
            eq(transactions.status, 'confirmed')
          )
        );

      const siblingConditions = [
        eq(transactions.organizationId, ctx.organizationId),
        eq(transactions.transactionType, 'rent'),
        eq(transactions.status, 'confirmed'),
      ];
      if (source.propertyId) {
        siblingConditions.push(or(eq(transactions.propertyId, source.propertyId), eq(transactions.opportunityId, source.opportunityId))!);
      } else {
        siblingConditions.push(eq(transactions.opportunityId, source.opportunityId));
      }

      const siblings = await tx
        .select({
          id: transactions.id,
          contractStartDate: transactions.contractStartDate,
          contractEndDate: transactions.contractEndDate,
        })
        .from(transactions)
        .where(and(...siblingConditions));

      validateRentalRenewal(source, {
        contractStartDate: body.contract_start_date,
        contractEndDate: body.contract_end_date ?? null,
        existingRenewalCount: existingRenewals.length,
        existingSiblingPeriods: siblings
          .filter((s) => Boolean(s.contractStartDate))
          .map((s) => ({
            id: s.id,
            contractStartDate: s.contractStartDate!,
            contractEndDate: s.contractEndDate,
          })),
      });

      const [renewed] = await tx
        .insert(transactions)
        .values({
          organizationId: ctx.organizationId,
          opportunityId: source.opportunityId,
          propertyId: source.propertyId,
          transactionType: 'rent',
          grossAmount: body.gross_amount,
          commissionTotalAmount: body.commission_total_amount,
          transactionDate: body.transaction_date,
          contractStartDate: body.contract_start_date,
          contractEndDate: body.contract_end_date ?? null,
          renewalOfTransactionId: source.id,
          status: 'confirmed',
          createdBy: ctx.memberId,
        })
        .returning();

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'transaction.renewed',
        entityType: 'transaction',
        entityId: renewed.id,
        newValues: { renewalOfTransactionId: source.id, contractStartDate: renewed.contractStartDate },
      });

      return renewed;
    });
  } catch (err) {
    next(err);
  }
});

router.post('/transactions/:id/cancel', requirePermission('transactions.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(transactions)
        .where(and(eq(transactions.id, id), eq(transactions.organizationId, ctx.organizationId)))
        .for('update');
      if (!existing) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Transação não encontrada.');
      }

      if (!hasOrgWideScope(ctx)) {
        const [opp] = await tx
          .select()
          .from(opportunities)
          .where(and(eq(opportunities.id, existing.opportunityId), eq(opportunities.organizationId, ctx.organizationId)));
        if (!opp || !(await canAccessScopedRecord(ctx, 'opportunity', opp, 'manage', 'transactions.manage', tx))) {
          throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para cancelar esta transação.');
        }
      }

      if (existing.status === 'cancelled') {
        throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Esta transação já foi cancelada.');
      }

      const commRows = await tx
        .select()
        .from(commissions)
        .where(and(eq(commissions.organizationId, ctx.organizationId), eq(commissions.transactionId, id)))
        .for('update');

      if (commRows.some((c) => c.status === 'paid')) {
        throw new DomainRuleError(
          409,
          'INVALID_STATUS_TRANSITION',
          'Não é possível cancelar uma transação que já possui comissões pagas.'
        );
      }

      if (commRows.length > 0) {
        await tx
          .update(commissions)
          .set({ status: 'cancelled', updatedAt: new Date() })
          .where(
            and(
              eq(commissions.organizationId, ctx.organizationId),
              eq(commissions.transactionId, id),
              ne(commissions.status, 'cancelled')
            )
          );
      }

      const [row] = await tx
        .update(transactions)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where(
          and(
            eq(transactions.id, id),
            eq(transactions.organizationId, ctx.organizationId),
            eq(transactions.status, existing.status)
          )
        )
        .returning();

      if (!row) {
        throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Estado da transação alterado concorrentemente.');
      }

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'transaction.cancelled',
        entityType: 'transaction',
        entityId: row.id,
        oldValues: { status: existing.status },
        newValues: { status: 'cancelled', cancelledCommissions: commRows.filter((c) => c.status !== 'cancelled').length },
      });

      return row;
    });

    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

// Commissions
router.get('/transactions/:id/commissions', requirePermission('commissions.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const txId = String(req.params.id);

    const [txRow] = await db
      .select()
      .from(transactions)
      .where(and(eq(transactions.id, txId), eq(transactions.organizationId, ctx.organizationId)));
    if (!txRow) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Transação não encontrada.');
      return;
    }

    let canViewAll = hasOrgWideScope(ctx);
    if (!canViewAll) {
      const [opp] = await db
        .select()
        .from(opportunities)
        .where(and(eq(opportunities.id, txRow.opportunityId), eq(opportunities.organizationId, ctx.organizationId)));
      if (opp) {
        canViewAll = await canAccessScopedRecord(ctx, 'opportunity', opp, 'view', 'commissions.view');
      }
    }

    const rows = await db
      .select({
        id: commissions.id,
        transactionId: commissions.transactionId,
        memberId: commissions.memberId,
        calculationType: commissions.calculationType,
        percentage: commissions.percentage,
        amount: commissions.amount,
        status: commissions.status,
        paidAt: commissions.paidAt,
        paymentReference: commissions.paymentReference,
        notes: commissions.notes,
        memberName: users.name,
      })
      .from(commissions)
      .innerJoin(organizationMembers, eq(commissions.memberId, organizationMembers.id))
      .innerJoin(users, eq(organizationMembers.userId, users.id))
      .where(and(eq(commissions.organizationId, ctx.organizationId), eq(commissions.transactionId, txId)));

    const ownRows = rows.filter((r) => r.memberId === ctx.memberId);
    if (!canViewAll && ownRows.length === 0) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Você não tem acesso às comissões desta transação.');
      return;
    }

    res.json({ data: canViewAll ? rows : ownRows });
  } catch (err) {
    next(err);
  }
});

router.post('/transactions/:id/commissions', requirePermission('commissions.manage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const txId = String(req.params.id);
    const body = commissionWriteSchema.parse(req.body);

    const created = await db.transaction(async (tx) => {
      const [parentTx] = await tx
        .select()
        .from(transactions)
        .where(and(eq(transactions.id, txId), eq(transactions.organizationId, ctx.organizationId)))
        .for('update');
      if (!parentTx) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Transação não encontrada.');
      }
      if (parentTx.status !== 'confirmed') {
        throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Comissões só podem ser lançadas em transações confirmadas.');
      }

      await ensureActiveMemberInOrg(tx, ctx.organizationId, body.member_id);

      const existing = await tx
        .select()
        .from(commissions)
        .where(and(eq(commissions.organizationId, ctx.organizationId), eq(commissions.transactionId, txId)));

      let computedAmount = body.amount;
      if (body.calculation_type === 'percentage') {
        if (!body.percentage) {
          throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Informe o percentual da comissão.');
        }
        const totalCents = parseMoneyToCents(parentTx.commissionTotalAmount);
        computedAmount = formatCentsToMoney(calculatePercentageCommissionCents(totalCents, body.percentage));
      }

      validateCommissionAllocation(parentTx.commissionTotalAmount, [
        ...existing.map((e) => ({ id: e.id, status: e.status, amount: e.amount })),
        { status: 'pending', amount: computedAmount },
      ]);

      const [row] = await tx
        .insert(commissions)
        .values({
          organizationId: ctx.organizationId,
          transactionId: txId,
          memberId: body.member_id,
          calculationType: body.calculation_type,
          percentage: body.percentage ?? null,
          amount: computedAmount,
          status: 'pending',
          notes: body.notes ?? null,
        })
        .returning();

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'commission.created',
        entityType: 'commission',
        entityId: row.id,
        newValues: { memberId: row.memberId, amount: row.amount },
      });

      return row;
    });

    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

router.patch(
  '/transactions/:id/commissions/:commissionId',
  requirePermission('commissions.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const ctx = req.ctx!;
      const txId = String(req.params.id);
      const commissionId = String(req.params.commissionId);
      const body = commissionPatchSchema.parse(req.body);

      const updated = await db.transaction(async (tx) => {
        const [parentTx] = await tx
          .select()
          .from(transactions)
          .where(and(eq(transactions.id, txId), eq(transactions.organizationId, ctx.organizationId)))
          .for('update');
        if (!parentTx) throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Transação não encontrada.');

        const existing = await tx
          .select()
          .from(commissions)
          .where(and(eq(commissions.organizationId, ctx.organizationId), eq(commissions.transactionId, txId)))
          .for('update');
        const target = existing.find((e) => e.id === commissionId);
        if (!target) throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Comissão não encontrada.');
        if (target.status === 'paid' || target.status === 'cancelled') {
          throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Comissões já pagas ou canceladas não podem ser alteradas.');
        }

        const nextCalc = body.calculation_type ?? target.calculationType;
        const nextPct = body.percentage !== undefined ? body.percentage : target.percentage;
        let nextAmount = body.amount ?? target.amount;
        if (nextCalc === 'percentage' && nextPct) {
          nextAmount = formatCentsToMoney(
            calculatePercentageCommissionCents(parseMoneyToCents(parentTx.commissionTotalAmount), nextPct)
          );
        }

        validateCommissionAllocation(
          parentTx.commissionTotalAmount,
          existing.map((e) =>
            e.id === commissionId ? { id: e.id, status: e.status, amount: nextAmount } : { id: e.id, status: e.status, amount: e.amount }
          )
        );

        const [row] = await tx
          .update(commissions)
          .set({
            calculationType: nextCalc,
            percentage: nextPct,
            amount: nextAmount,
            ...(body.notes !== undefined ? { notes: body.notes } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(commissions.id, commissionId), eq(commissions.organizationId, ctx.organizationId)))
          .returning();

        await recordAuditLog(tx, {
          organizationId: ctx.organizationId,
          memberId: ctx.memberId,
          action: 'commission.updated',
          entityType: 'commission',
          entityId: row.id,
          oldValues: { amount: target.amount },
          newValues: { amount: row.amount },
        });

        return row;
      });

      res.json({ data: updated });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/transactions/:id/commissions/:commissionId/approve',
  requirePermission('commissions.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const ctx = req.ctx!;
      const txId = String(req.params.id);
      const commissionId = String(req.params.commissionId);

      const updated = await db.transaction(async (tx) => {
        const [parentTx] = await tx
          .select()
          .from(transactions)
          .where(and(eq(transactions.id, txId), eq(transactions.organizationId, ctx.organizationId)))
          .for('update');
        if (!parentTx) {
          throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Transação não encontrada.');
        }
        if (parentTx.status !== 'confirmed') {
          throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Não é possível aprovar comissão de transação cancelada.');
        }

        const [existing] = await tx
          .select()
          .from(commissions)
          .where(
            and(
              eq(commissions.id, commissionId),
              eq(commissions.transactionId, txId),
              eq(commissions.organizationId, ctx.organizationId)
            )
          )
          .for('update');
        if (!existing) {
          throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Comissão não encontrada.');
        }

        validateCommissionStatusTransition(existing.status, 'approved');

        const [row] = await tx
          .update(commissions)
          .set({ status: 'approved', updatedAt: new Date() })
          .where(
            and(
              eq(commissions.id, existing.id),
              eq(commissions.organizationId, ctx.organizationId),
              eq(commissions.status, 'pending')
            )
          )
          .returning();

        if (!row) {
          throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Comissão já foi alterada concorrentemente.');
        }

        await recordAuditLog(tx, {
          organizationId: ctx.organizationId,
          memberId: ctx.memberId,
          action: 'commission.approved',
          entityType: 'commission',
          entityId: row.id,
          oldValues: { status: existing.status },
          newValues: { status: 'approved' },
        });

        return row;
      });

      res.json({ data: updated });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/transactions/:id/commissions/:commissionId/pay',
  requirePermission('commissions.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const ctx = req.ctx!;
      const txId = String(req.params.id);
      const commissionId = String(req.params.commissionId);
      const body = commissionPaymentSchema.parse(req.body ?? {});

      const updated = await db.transaction(async (tx) => {
        const [parentTx] = await tx
          .select()
          .from(transactions)
          .where(and(eq(transactions.id, txId), eq(transactions.organizationId, ctx.organizationId)))
          .for('update');
        if (!parentTx) {
          throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Transação não encontrada.');
        }
        if (parentTx.status !== 'confirmed') {
          throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Não é possível pagar comissão de transação cancelada.');
        }

        const [existing] = await tx
          .select()
          .from(commissions)
          .where(
            and(
              eq(commissions.id, commissionId),
              eq(commissions.transactionId, txId),
              eq(commissions.organizationId, ctx.organizationId)
            )
          )
          .for('update');
        if (!existing) {
          throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Comissão não encontrada.');
        }

        validateCommissionStatusTransition(existing.status, 'paid');

        const [row] = await tx
          .update(commissions)
          .set({
            status: 'paid',
            paidAt: body.paidAt ? new Date(body.paidAt) : new Date(),
            ...(body.paymentReference ? { paymentReference: body.paymentReference } : {}),
            ...(body.notes ? { notes: body.notes } : {}),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(commissions.id, existing.id),
              eq(commissions.organizationId, ctx.organizationId),
              eq(commissions.status, 'approved')
            )
          )
          .returning();

        if (!row) {
          throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Comissão já foi paga ou alterada concorrentemente.');
        }

        await recordAuditLog(tx, {
          organizationId: ctx.organizationId,
          memberId: ctx.memberId,
          action: 'commission.paid',
          entityType: 'commission',
          entityId: row.id,
          oldValues: { status: existing.status },
          newValues: { status: 'paid', amount: row.amount, paymentReference: row.paymentReference },
        });

        return row;
      });

      res.json({ data: updated });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
