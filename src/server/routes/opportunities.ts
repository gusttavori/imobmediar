import { Router } from 'express';
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  contacts,
  entityShares,
  leads,
  opportunities,
  opportunityContacts,
  opportunityParticipants,
  opportunityProperties,
  opportunityStageHistory,
  pipelineStages,
  properties,
  propertyAuthorizations,
  proposals,
  transactions,
  auditLogs,
  organizationMembers,
  users,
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
  loseOpportunitySchema,
  moveStageSchema,
  opportunityPatchSchema,
  opportunityWriteSchema,
  shareWriteSchema,
  uuidSchema,
  winOpportunitySchema,
} from '../../contracts/index.ts';
import { parsePagination, sendError, sendPaginated } from '../errors.ts';
import { executeIdempotent } from '../services/idempotency.ts';
import { recordAuditLog } from '../services/audit.ts';
import { getCustomFieldValuesMap, syncCustomFieldValues } from '../services/custom-fields.ts';
import {
  DomainRuleError,
  isAuthorizationValidForModality,
  validateOpportunityStageCoherence,
  validatePurposeOperationCompatibility,
} from '../../lib/domain-rules.ts';

const router = Router();
router.use(requireAuth, requireOrgContext);

async function ensureActiveMembersInOrg(
  executor: Pick<typeof db, 'select'>,
  orgId: string,
  memberIds: string[]
): Promise<void> {
  const unique = Array.from(new Set(memberIds));
  if (unique.length === 0) return;
  const rows = await executor
    .select({ id: organizationMembers.id })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.organizationId, orgId),
        inArray(organizationMembers.id, unique),
        eq(organizationMembers.status, 'active')
      )
    );
  if (rows.length !== unique.length) {
    throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Um ou mais membros informados não estão ativos na organização.');
  }
}

router.get('/opportunities', requirePermission('opportunities.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const { page, limit, offset, search, order } = parsePagination(req.query);
    const pipelineId = typeof req.query.pipeline_id === 'string' ? req.query.pipeline_id : undefined;
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;

    const conditions = [eq(opportunities.organizationId, ctx.organizationId), isNull(opportunities.deletedAt)];
    if (pipelineId) conditions.push(eq(opportunities.pipelineId, pipelineId));
    if (status) conditions.push(eq(opportunities.status, status));
    if (search) {
      conditions.push(ilike(opportunities.title, `%${search}%`));
    }

    if (!hasOrgWideScope(ctx)) {
      const sharedRows = await db
        .select({ opportunityId: entityShares.opportunityId, expiresAt: entityShares.expiresAt })
        .from(entityShares)
        .where(and(eq(entityShares.organizationId, ctx.organizationId), eq(entityShares.memberId, ctx.memberId)));
      const now = new Date();
      const sharedIds = sharedRows
        .filter((s) => s.opportunityId && (!s.expiresAt || s.expiresAt > now))
        .map((s) => s.opportunityId!);

      const participantRows = await db
        .select({ opportunityId: opportunityParticipants.opportunityId })
        .from(opportunityParticipants)
        .where(
          and(
            eq(opportunityParticipants.organizationId, ctx.organizationId),
            eq(opportunityParticipants.memberId, ctx.memberId)
          )
        );
      const participantIds = participantRows.map((p) => p.opportunityId);

      const accessCond = [
        eq(opportunities.responsibleMemberId, ctx.memberId),
        eq(opportunities.createdBy, ctx.memberId),
      ];
      if (sharedIds.length > 0) accessCond.push(inArray(opportunities.id, sharedIds));
      if (participantIds.length > 0) accessCond.push(inArray(opportunities.id, participantIds));
      conditions.push(or(...accessCond)!);
    }

    const whereClause = and(...conditions);
    const [countRow] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(opportunities)
      .where(whereClause);

    const rows = await db
      .select()
      .from(opportunities)
      .where(whereClause)
      .orderBy(order === 'asc' ? asc(opportunities.createdAt) : desc(opportunities.createdAt))
      .limit(limit)
      .offset(offset);

    const oppIds = rows.map((r) => r.id);
    const [oppContacts, oppProps, cfMap] = await Promise.all([
      oppIds.length > 0
        ? db
            .select({
              opportunityId: opportunityContacts.opportunityId,
              contactId: opportunityContacts.contactId,
              participationType: opportunityContacts.participationType,
              contactName: contacts.name,
            })
            .from(opportunityContacts)
            .innerJoin(contacts, eq(opportunityContacts.contactId, contacts.id))
            .where(and(eq(opportunityContacts.organizationId, ctx.organizationId), inArray(opportunityContacts.opportunityId, oppIds)))
        : Promise.resolve([]),
      oppIds.length > 0
        ? db
            .select({
              opportunityId: opportunityProperties.opportunityId,
              propertyId: opportunityProperties.propertyId,
              propertyTitle: properties.title,
              propertyCode: properties.code,
            })
            .from(opportunityProperties)
            .innerJoin(properties, eq(opportunityProperties.propertyId, properties.id))
            .where(
              and(eq(opportunityProperties.organizationId, ctx.organizationId), inArray(opportunityProperties.opportunityId, oppIds))
            )
        : Promise.resolve([]),
      getCustomFieldValuesMap(ctx.organizationId, 'opportunity', oppIds),
    ]);

    const cMap = new Map<string, typeof oppContacts>();
    for (const oc of oppContacts) {
      const arr = cMap.get(oc.opportunityId) ?? [];
      arr.push(oc);
      cMap.set(oc.opportunityId, arr);
    }
    const pMap = new Map<string, typeof oppProps>();
    for (const op of oppProps) {
      const arr = pMap.get(op.opportunityId) ?? [];
      arr.push(op);
      pMap.set(op.opportunityId, arr);
    }

    const enriched = rows.map((r) => ({
      ...r,
      contacts: cMap.get(r.id) ?? [],
      properties: pMap.get(r.id) ?? [],
      customFieldValues: cfMap.get(r.id) ?? [],
    }));

    sendPaginated(res, enriched, countRow?.total ?? 0, page, limit);
  } catch (err) {
    next(err);
  }
});

router.post('/opportunities', requirePermission('opportunities.create'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const body = opportunityWriteSchema.parse(req.body);

    const created = await db.transaction(async (tx) => {
      await ensureActiveMembersInOrg(tx, ctx.organizationId, [body.responsible_member_id]);

      const [stage] = await tx
        .select()
        .from(pipelineStages)
        .where(
          and(
            eq(pipelineStages.id, body.stage_id),
            eq(pipelineStages.pipelineId, body.pipeline_id),
            eq(pipelineStages.organizationId, ctx.organizationId)
          )
        );
      if (!stage) {
        throw new DomainRuleError(422, 'INVALID_PIPELINE_STAGE', 'Etapa não pertence ao funil informado.');
      }
      validateOpportunityStageCoherence('open', stage.stageType);

      if (body.lead_id) {
        const [lead] = await tx
          .select()
          .from(leads)
          .where(and(eq(leads.id, body.lead_id), eq(leads.organizationId, ctx.organizationId), isNull(leads.deletedAt)));
        if (!lead) {
          throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Lead vinculado inválido.');
        }
      }

      if (body.contact_ids && body.contact_ids.length > 0) {
        const uniqueContacts = Array.from(new Set(body.contact_ids));
        const contactRows = await tx
          .select({ id: contacts.id })
          .from(contacts)
          .where(
            and(
              eq(contacts.organizationId, ctx.organizationId),
              inArray(contacts.id, uniqueContacts),
              isNull(contacts.deletedAt)
            )
          );
        if (contactRows.length !== uniqueContacts.length) {
          throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Um ou mais contatos informados são inválidos.');
        }
      }

      if (body.property_ids && body.property_ids.length > 0) {
        const uniqueProps = Array.from(new Set(body.property_ids));
        const propRows = await tx
          .select()
          .from(properties)
          .where(
            and(
              eq(properties.organizationId, ctx.organizationId),
              inArray(properties.id, uniqueProps),
              isNull(properties.deletedAt)
            )
          );
        if (propRows.length !== uniqueProps.length) {
          throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Um ou mais imóveis informados são inválidos.');
        }
        for (const p of propRows) {
          validatePurposeOperationCompatibility(p.purpose, body.operation_type);
        }
      }

      const [opp] = await tx
        .insert(opportunities)
        .values({
          organizationId: ctx.organizationId,
          pipelineId: body.pipeline_id,
          stageId: body.stage_id,
          leadId: body.lead_id ?? null,
          title: body.title,
          operationType: body.operation_type,
          estimatedValue: body.estimated_value ?? null,
          probability: body.probability,
          expectedCloseDate: body.expected_close_date ?? null,
          status: 'open',
          responsibleMemberId: body.responsible_member_id,
          createdBy: ctx.memberId,
        })
        .returning();

      if (body.contact_ids && body.contact_ids.length > 0) {
        await tx.insert(opportunityContacts).values(
          Array.from(new Set(body.contact_ids)).map((cid) => ({
            opportunityId: opp.id,
            organizationId: ctx.organizationId,
            contactId: cid,
            participationType: 'client',
          }))
        );
      }

      if (body.property_ids && body.property_ids.length > 0) {
        await tx.insert(opportunityProperties).values(
          Array.from(new Set(body.property_ids)).map((pid) => ({
            opportunityId: opp.id,
            organizationId: ctx.organizationId,
            propertyId: pid,
          }))
        );
      }

      await tx.insert(opportunityStageHistory).values({
        organizationId: ctx.organizationId,
        opportunityId: opp.id,
        pipelineId: body.pipeline_id,
        previousStageId: null,
        newStageId: body.stage_id,
        changedBy: ctx.memberId,
        notes: 'Oportunidade criada',
      });

      await syncCustomFieldValues(
        tx as unknown as typeof db,
        ctx.organizationId,
        'opportunity',
        opp.id,
        body.customFieldValues,
        { isCreate: true }
      );

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'opportunity.created',
        entityType: 'opportunity',
        entityId: opp.id,
        newValues: { title: opp.title, stageId: opp.stageId },
      });

      return opp;
    });

    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

router.get('/opportunities/:id', requirePermission('opportunities.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [opp] = await db
      .select()
      .from(opportunities)
      .where(and(eq(opportunities.id, id), eq(opportunities.organizationId, ctx.organizationId), isNull(opportunities.deletedAt)));
    if (!opp) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Oportunidade não encontrada.');
      return;
    }

    const allowed = await canAccessScopedRecord(ctx, 'opportunity', opp, 'view', 'opportunities.view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Sem acesso a esta oportunidade.');
      return;
    }

    const [oppContacts, oppProps, participants, shares, cfMap] = await Promise.all([
      db
        .select({
          contactId: opportunityContacts.contactId,
          participationType: opportunityContacts.participationType,
          contactName: contacts.name,
          email: contacts.email,
          phone: contacts.phone,
        })
        .from(opportunityContacts)
        .innerJoin(contacts, eq(opportunityContacts.contactId, contacts.id))
        .where(and(eq(opportunityContacts.organizationId, ctx.organizationId), eq(opportunityContacts.opportunityId, id))),
      db
        .select({
          propertyId: opportunityProperties.propertyId,
          title: properties.title,
          code: properties.code,
          purpose: properties.purpose,
          salePrice: properties.salePrice,
          rentPrice: properties.rentPrice,
        })
        .from(opportunityProperties)
        .innerJoin(properties, eq(opportunityProperties.propertyId, properties.id))
        .where(and(eq(opportunityProperties.organizationId, ctx.organizationId), eq(opportunityProperties.opportunityId, id))),
      db
        .select({
          memberId: opportunityParticipants.memberId,
          participationType: opportunityParticipants.participationType,
          memberName: users.name,
        })
        .from(opportunityParticipants)
        .innerJoin(organizationMembers, eq(opportunityParticipants.memberId, organizationMembers.id))
        .innerJoin(users, eq(organizationMembers.userId, users.id))
        .where(and(eq(opportunityParticipants.organizationId, ctx.organizationId), eq(opportunityParticipants.opportunityId, id))),
      db
        .select({
          id: entityShares.id,
          memberId: entityShares.memberId,
          permissionLevel: entityShares.permissionLevel,
          memberName: users.name,
        })
        .from(entityShares)
        .innerJoin(organizationMembers, eq(entityShares.memberId, organizationMembers.id))
        .innerJoin(users, eq(organizationMembers.userId, users.id))
        .where(and(eq(entityShares.organizationId, ctx.organizationId), eq(entityShares.opportunityId, id))),
      getCustomFieldValuesMap(ctx.organizationId, 'opportunity', [id]),
    ]);

    res.json({
      data: {
        ...opp,
        contacts: oppContacts,
        properties: oppProps,
        participants,
        shares,
        customFieldValues: cfMap.get(id) ?? [],
      },
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/opportunities/:id', requirePermission('opportunities.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = opportunityPatchSchema.parse(req.body);

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(opportunities)
        .where(and(eq(opportunities.id, id), eq(opportunities.organizationId, ctx.organizationId), isNull(opportunities.deletedAt)))
        .for('update');
      if (!existing) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Oportunidade não encontrada.');
      }

      const allowed = await canAccessScopedRecord(ctx, 'opportunity', existing, 'edit', 'opportunities.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para editar esta oportunidade.');
      }

      if (body.responsible_member_id) {
        await ensureActiveMembersInOrg(tx, ctx.organizationId, [body.responsible_member_id]);
      }

      const [row] = await tx
        .update(opportunities)
        .set({
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.operation_type !== undefined ? { operationType: body.operation_type } : {}),
          ...(body.estimated_value !== undefined ? { estimatedValue: body.estimated_value } : {}),
          ...(body.probability !== undefined ? { probability: body.probability } : {}),
          ...(body.expected_close_date !== undefined ? { expectedCloseDate: body.expected_close_date } : {}),
          ...(body.responsible_member_id !== undefined ? { responsibleMemberId: body.responsible_member_id } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(opportunities.id, id), eq(opportunities.organizationId, ctx.organizationId)))
        .returning();

      if (body.customFieldValues !== undefined) {
        await syncCustomFieldValues(
          tx as unknown as typeof db,
          ctx.organizationId,
          'opportunity',
          id,
          body.customFieldValues
        );
      }

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'opportunity.updated',
        entityType: 'opportunity',
        entityId: id,
        oldValues: { title: existing.title, responsibleMemberId: existing.responsibleMemberId },
        newValues: body as Record<string, unknown>,
      });

      return row;
    });

    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

router.post('/opportunities/:id/move-stage', requirePermission('opportunities.move_stage'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = moveStageSchema.parse(req.body);

    const updated = await db.transaction(async (tx) => {
      const [opp] = await tx
        .select()
        .from(opportunities)
        .where(and(eq(opportunities.id, id), eq(opportunities.organizationId, ctx.organizationId), isNull(opportunities.deletedAt)))
        .for('update');
      if (!opp) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Oportunidade não encontrada.');
      }

      const allowed = await canAccessScopedRecord(ctx, 'opportunity', opp, 'edit', 'opportunities.move_stage', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para mover esta oportunidade.');
      }

      if (opp.status !== 'open') {
        throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Apenas oportunidades em aberto podem mudar de etapa.');
      }

      const [stage] = await tx
        .select()
        .from(pipelineStages)
        .where(
          and(
            eq(pipelineStages.id, body.stage_id),
            eq(pipelineStages.pipelineId, opp.pipelineId),
            eq(pipelineStages.organizationId, ctx.organizationId)
          )
        );
      if (!stage) {
        throw new DomainRuleError(422, 'INVALID_PIPELINE_STAGE', 'Etapa inválida para o funil atual.');
      }
      if (stage.stageType === 'won') {
        throw new DomainRuleError(
          409,
          'INVALID_STATUS_TRANSITION',
          'Use o fluxo de fechamento (ganho) para concluir e registrar a transação.'
        );
      }
      if (stage.stageType === 'lost') {
        throw new DomainRuleError(
          409,
          'INVALID_STATUS_TRANSITION',
          'Use o fluxo de perda informando o motivo obrigatório.'
        );
      }

      const [row] = await tx
        .update(opportunities)
        .set({ stageId: stage.id, updatedAt: new Date() })
        .where(eq(opportunities.id, id))
        .returning();

      await tx.insert(opportunityStageHistory).values({
        organizationId: ctx.organizationId,
        opportunityId: id,
        pipelineId: opp.pipelineId,
        previousStageId: opp.stageId,
        newStageId: stage.id,
        changedBy: ctx.memberId,
        notes: body.notes ?? null,
      });

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'opportunity.stage_moved',
        entityType: 'opportunity',
        entityId: id,
        oldValues: { stageId: opp.stageId },
        newValues: { stageId: stage.id },
      });

      return row;
    });

    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

router.post('/opportunities/:id/win', requirePermission('opportunities.win'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = winOpportunitySchema.parse(req.body);

    await executeIdempotent(req, res, 200, async (tx) => {
      const [opp] = await tx
        .select()
        .from(opportunities)
        .where(and(eq(opportunities.id, id), eq(opportunities.organizationId, ctx.organizationId), isNull(opportunities.deletedAt)))
        .for('update');
      if (!opp) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Oportunidade não encontrada.');
      }

      const allowed = await canAccessScopedRecord(ctx, 'opportunity', opp, 'edit', 'opportunities.win', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para concluir esta oportunidade como ganha.');
      }

      if (opp.status === 'lost') {
        throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Oportunidade já encerrada como perdida.');
      }

      // Resolve won stage in current pipeline
      const stageCond = body.stage_id
        ? and(
            eq(pipelineStages.id, body.stage_id),
            eq(pipelineStages.pipelineId, opp.pipelineId),
            eq(pipelineStages.organizationId, ctx.organizationId)
          )
        : and(
            eq(pipelineStages.pipelineId, opp.pipelineId),
            eq(pipelineStages.organizationId, ctx.organizationId),
            eq(pipelineStages.stageType, 'won')
          );

      const [wonStage] = await tx.select().from(pipelineStages).where(stageCond);
      if (!wonStage || wonStage.stageType !== 'won') {
        throw new DomainRuleError(422, 'INVALID_PIPELINE_STAGE', 'Nenhuma etapa de ganho configurada no funil.');
      }

      if (body.transaction.proposal_id) {
        const [propRow] = await tx
          .select({ id: proposals.id })
          .from(proposals)
          .where(
            and(
              eq(proposals.id, body.transaction.proposal_id),
              eq(proposals.organizationId, ctx.organizationId),
              eq(proposals.opportunityId, id)
            )
          );
        if (!propRow) {
          throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Proposta informada não pertence a esta oportunidade.');
        }
      }

      // Check property authorization if property_id provided
      if (body.transaction.property_id) {
        const [prop] = await tx
          .select()
          .from(properties)
          .where(
            and(
              eq(properties.id, body.transaction.property_id),
              eq(properties.organizationId, ctx.organizationId),
              isNull(properties.deletedAt)
            )
          );
        if (!prop) {
          throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Imóvel da transação não encontrado.');
        }
        validatePurposeOperationCompatibility(prop.purpose, opp.operationType as 'buy' | 'sell' | 'rent');
        const auths = await tx
          .select()
          .from(propertyAuthorizations)
          .where(
            and(
              eq(propertyAuthorizations.organizationId, ctx.organizationId),
              eq(propertyAuthorizations.propertyId, prop.id)
            )
          );
        const modality = body.transaction.transaction_type === 'sale' ? 'sale' : 'rent';
        if (!isAuthorizationValidForModality(auths, modality, body.transaction.transaction_date)) {
          throw new DomainRuleError(
            409,
            'PROPERTY_AUTHORIZATION_REQUIRED',
            'O imóvel selecionado não possui autorização válida e vigente para esta modalidade.'
          );
        }
      }

      if (body.transaction.transaction_type === 'sale') {
        const existingSale = await tx
          .select({ id: transactions.id })
          .from(transactions)
          .where(
            and(
              eq(transactions.organizationId, ctx.organizationId),
              eq(transactions.opportunityId, id),
              eq(transactions.transactionType, 'sale'),
              eq(transactions.status, 'confirmed')
            )
          );
        if (existingSale.length > 0) {
          throw new DomainRuleError(409, 'RESOURCE_CONFLICT', 'Já existe uma venda confirmada para esta oportunidade.');
        }
      }

      const [updatedOpp] = await tx
        .update(opportunities)
        .set({
          status: 'won',
          stageId: wonStage.id,
          probability: 100,
          wonAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(opportunities.id, id))
        .returning();

      if (opp.stageId !== wonStage.id) {
        await tx.insert(opportunityStageHistory).values({
          organizationId: ctx.organizationId,
          opportunityId: id,
          pipelineId: opp.pipelineId,
          previousStageId: opp.stageId,
          newStageId: wonStage.id,
          changedBy: ctx.memberId,
          notes: 'Oportunidade ganha',
        });
      }

      const [createdTx] = await tx
        .insert(transactions)
        .values({
          organizationId: ctx.organizationId,
          opportunityId: id,
          proposalId: body.transaction.proposal_id ?? null,
          propertyId: body.transaction.property_id ?? null,
          transactionType: body.transaction.transaction_type,
          grossAmount: body.transaction.gross_amount,
          commissionTotalAmount: body.transaction.commission_total_amount,
          transactionDate: body.transaction.transaction_date,
          contractStartDate: body.transaction.contract_start_date ?? null,
          contractEndDate: body.transaction.contract_end_date ?? null,
          status: 'confirmed',
          createdBy: ctx.memberId,
        })
        .returning();

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'opportunity.won',
        entityType: 'opportunity',
        entityId: id,
        newValues: { transactionId: createdTx.id, grossAmount: createdTx.grossAmount },
      });

      return { opportunity: updatedOpp, transaction: createdTx };
    });
  } catch (err) {
    next(err);
  }
});

router.post('/opportunities/:id/lose', requirePermission('opportunities.lose'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = loseOpportunitySchema.parse(req.body);

    const updated = await db.transaction(async (tx) => {
      const [opp] = await tx
        .select()
        .from(opportunities)
        .where(and(eq(opportunities.id, id), eq(opportunities.organizationId, ctx.organizationId), isNull(opportunities.deletedAt)))
        .for('update');
      if (!opp) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Oportunidade não encontrada.');
      }

      const allowed = await canAccessScopedRecord(ctx, 'opportunity', opp, 'edit', 'opportunities.lose', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para encerrar esta oportunidade como perdida.');
      }

      if (opp.status !== 'open') {
        throw new DomainRuleError(409, 'INVALID_STATUS_TRANSITION', 'Apenas oportunidades em aberto podem ser marcadas como perdidas.');
      }

      const [lostStage] = await tx
        .select()
        .from(pipelineStages)
        .where(
          and(
            eq(pipelineStages.id, body.stage_id),
            eq(pipelineStages.pipelineId, opp.pipelineId),
            eq(pipelineStages.organizationId, ctx.organizationId)
          )
        );
      if (!lostStage || lostStage.stageType !== 'lost') {
        throw new DomainRuleError(422, 'INVALID_PIPELINE_STAGE', 'Selecione uma etapa de perda válida.');
      }

      const [row] = await tx
        .update(opportunities)
        .set({
          status: 'lost',
          stageId: lostStage.id,
          lostReason: body.lost_reason,
          lostAt: new Date(),
          probability: 0,
          updatedAt: new Date(),
        })
        .where(eq(opportunities.id, id))
        .returning();

      await tx.insert(opportunityStageHistory).values({
        organizationId: ctx.organizationId,
        opportunityId: id,
        pipelineId: opp.pipelineId,
        previousStageId: opp.stageId,
        newStageId: lostStage.id,
        changedBy: ctx.memberId,
        notes: body.notes ?? body.lost_reason,
      });

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'opportunity.lost',
        entityType: 'opportunity',
        entityId: id,
        newValues: { lostReason: body.lost_reason },
      });

      return row;
    });

    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

router.get('/opportunities/:id/history', requirePermission('opportunities.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [opp] = await db
      .select()
      .from(opportunities)
      .where(and(eq(opportunities.id, id), eq(opportunities.organizationId, ctx.organizationId), isNull(opportunities.deletedAt)));
    if (!opp) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Oportunidade não encontrada.');
      return;
    }
    const allowed = await canAccessScopedRecord(ctx, 'opportunity', opp, 'view', 'opportunities.view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Sem acesso a esta oportunidade.');
      return;
    }

    const [stages, logs] = await Promise.all([
      db
        .select()
        .from(opportunityStageHistory)
        .where(and(eq(opportunityStageHistory.organizationId, ctx.organizationId), eq(opportunityStageHistory.opportunityId, id)))
        .orderBy(desc(opportunityStageHistory.changedAt)),
      db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.organizationId, ctx.organizationId),
            eq(auditLogs.entityType, 'opportunity'),
            eq(auditLogs.entityId, id)
          )
        )
        .orderBy(desc(auditLogs.createdAt)),
    ]);
    res.json({ data: { stageHistory: stages, auditLogs: logs } });
  } catch (err) {
    next(err);
  }
});

router.put('/opportunities/:id/contacts', requirePermission('opportunities.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = z
      .object({
        contacts: z.array(
          z
            .object({
              contact_id: uuidSchema,
              participation_type: z.enum(['client', 'co_buyer', 'owner', 'guarantor', 'spouse', 'other']).default('client'),
            })
            .strict()
        ),
      })
      .strict()
      .parse(req.body);

    await db.transaction(async (tx) => {
      const [opp] = await tx
        .select()
        .from(opportunities)
        .where(and(eq(opportunities.id, id), eq(opportunities.organizationId, ctx.organizationId), isNull(opportunities.deletedAt)))
        .for('update');
      if (!opp) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Oportunidade não encontrada.');
      }
      const allowed = await canAccessScopedRecord(ctx, 'opportunity', opp, 'edit', 'opportunities.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para alterar contatos desta oportunidade.');
      }

      if (body.contacts.length > 0) {
        const contactIds = Array.from(new Set(body.contacts.map((c) => c.contact_id)));
        const validContacts = await tx
          .select({ id: contacts.id })
          .from(contacts)
          .where(
            and(
              eq(contacts.organizationId, ctx.organizationId),
              inArray(contacts.id, contactIds),
              isNull(contacts.deletedAt)
            )
          );
        if (validContacts.length !== contactIds.length) {
          throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Um ou mais contatos informados são inválidos.');
        }
      }

      await tx
        .delete(opportunityContacts)
        .where(and(eq(opportunityContacts.organizationId, ctx.organizationId), eq(opportunityContacts.opportunityId, id)));
      if (body.contacts.length > 0) {
        await tx.insert(opportunityContacts).values(
          body.contacts.map((c) => ({
            opportunityId: id,
            organizationId: ctx.organizationId,
            contactId: c.contact_id,
            participationType: c.participation_type,
          }))
        );
      }

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'opportunity.contacts_updated',
        entityType: 'opportunity',
        entityId: id,
        newValues: { count: body.contacts.length },
      });
    });
    res.json({ data: { updated: true } });
  } catch (err) {
    next(err);
  }
});

router.put('/opportunities/:id/properties', requirePermission('opportunities.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = z.object({ property_ids: z.array(uuidSchema) }).strict().parse(req.body);

    await db.transaction(async (tx) => {
      const [opp] = await tx
        .select()
        .from(opportunities)
        .where(and(eq(opportunities.id, id), eq(opportunities.organizationId, ctx.organizationId), isNull(opportunities.deletedAt)))
        .for('update');
      if (!opp) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Oportunidade não encontrada.');
      }
      const allowed = await canAccessScopedRecord(ctx, 'opportunity', opp, 'edit', 'opportunities.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para alterar imóveis desta oportunidade.');
      }

      const uniqueProps = Array.from(new Set(body.property_ids));
      if (uniqueProps.length > 0) {
        const propRows = await tx
          .select()
          .from(properties)
          .where(
            and(
              eq(properties.organizationId, ctx.organizationId),
              inArray(properties.id, uniqueProps),
              isNull(properties.deletedAt)
            )
          );
        if (propRows.length !== uniqueProps.length) {
          throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Um ou mais imóveis informados são inválidos.');
        }
        for (const p of propRows) {
          validatePurposeOperationCompatibility(p.purpose, opp.operationType as 'buy' | 'sell' | 'rent');
        }
      }

      await tx
        .delete(opportunityProperties)
        .where(and(eq(opportunityProperties.organizationId, ctx.organizationId), eq(opportunityProperties.opportunityId, id)));
      if (uniqueProps.length > 0) {
        await tx.insert(opportunityProperties).values(
          uniqueProps.map((pid) => ({
            opportunityId: id,
            organizationId: ctx.organizationId,
            propertyId: pid,
          }))
        );
      }

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'opportunity.properties_updated',
        entityType: 'opportunity',
        entityId: id,
        newValues: { count: uniqueProps.length },
      });
    });
    res.json({ data: { updated: true } });
  } catch (err) {
    next(err);
  }
});

router.put('/opportunities/:id/participants', requirePermission('opportunities.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = z
      .object({
        participants: z.array(
          z
            .object({
              member_id: uuidSchema,
              participation_type: z.enum(['responsible', 'collaborator', 'capturer', 'closer', 'other']),
            })
            .strict()
        ),
      })
      .strict()
      .parse(req.body);

    await db.transaction(async (tx) => {
      const [opp] = await tx
        .select()
        .from(opportunities)
        .where(and(eq(opportunities.id, id), eq(opportunities.organizationId, ctx.organizationId), isNull(opportunities.deletedAt)))
        .for('update');
      if (!opp) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Oportunidade não encontrada.');
      }
      const allowed = await canAccessScopedRecord(ctx, 'opportunity', opp, 'manage', 'opportunities.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para gerenciar participantes desta oportunidade.');
      }

      await ensureActiveMembersInOrg(
        tx,
        ctx.organizationId,
        body.participants.map((p) => p.member_id)
      );

      await tx
        .delete(opportunityParticipants)
        .where(
          and(eq(opportunityParticipants.organizationId, ctx.organizationId), eq(opportunityParticipants.opportunityId, id))
        );
      if (body.participants.length > 0) {
        await tx.insert(opportunityParticipants).values(
          body.participants.map((p) => ({
            opportunityId: id,
            organizationId: ctx.organizationId,
            memberId: p.member_id,
            participationType: p.participation_type,
          }))
        );
      }

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'opportunity.participants_updated',
        entityType: 'opportunity',
        entityId: id,
        newValues: { count: body.participants.length },
      });
    });
    res.json({ data: { updated: true } });
  } catch (err) {
    next(err);
  }
});

router.post('/opportunities/:id/shares', requirePermission('opportunities.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = shareWriteSchema.parse(req.body);

    const share = await db.transaction(async (tx) => {
      const [opp] = await tx
        .select()
        .from(opportunities)
        .where(and(eq(opportunities.id, id), eq(opportunities.organizationId, ctx.organizationId), isNull(opportunities.deletedAt)))
        .for('update');
      if (!opp) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Oportunidade não encontrada.');
      }
      const allowed = await canAccessScopedRecord(ctx, 'opportunity', opp, 'manage', 'opportunities.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para gerenciar compartilhamentos desta oportunidade.');
      }

      await ensureActiveMembersInOrg(tx, ctx.organizationId, [body.member_id]);

      const [row] = await tx
        .insert(entityShares)
        .values({
          organizationId: ctx.organizationId,
          opportunityId: id,
          memberId: body.member_id,
          permissionLevel: body.permission_level,
          grantedBy: ctx.memberId,
          expiresAt: body.expires_at ? new Date(body.expires_at) : null,
        })
        .onConflictDoUpdate({
          target: [entityShares.opportunityId, entityShares.memberId],
          targetWhere: isNotNull(entityShares.opportunityId),
          set: {
            permissionLevel: body.permission_level,
            grantedBy: ctx.memberId,
            expiresAt: body.expires_at ? new Date(body.expires_at) : null,
          },
        })
        .returning();

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'opportunity.share_granted',
        entityType: 'opportunity',
        entityId: id,
        newValues: { targetMemberId: body.member_id, permissionLevel: body.permission_level },
      });

      return row;
    });

    res.status(201).json({ data: share });
  } catch (err) {
    next(err);
  }
});

router.delete('/opportunities/:id/shares/:memberId', requirePermission('opportunities.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const targetMemberId = String(req.params.memberId);

    await db.transaction(async (tx) => {
      const [opp] = await tx
        .select()
        .from(opportunities)
        .where(and(eq(opportunities.id, id), eq(opportunities.organizationId, ctx.organizationId), isNull(opportunities.deletedAt)));
      if (!opp) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Oportunidade não encontrada.');
      }
      const allowed = await canAccessScopedRecord(ctx, 'opportunity', opp, 'manage', 'opportunities.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para revogar compartilhamentos desta oportunidade.');
      }

      await tx
        .delete(entityShares)
        .where(
          and(
            eq(entityShares.organizationId, ctx.organizationId),
            eq(entityShares.opportunityId, id),
            eq(entityShares.memberId, targetMemberId)
          )
        );

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'opportunity.share_revoked',
        entityType: 'opportunity',
        entityId: id,
        oldValues: { targetMemberId },
      });
    });

    res.json({ data: { removed: true } });
  } catch (err) {
    next(err);
  }
});

export default router;
