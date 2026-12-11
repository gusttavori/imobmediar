import { Router } from 'express';
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  contacts,
  contactRoles,
  entityShares,
  leads,
  opportunities,
  opportunityContacts,
  opportunityParticipants,
  properties,
  propertyOwners,
  auditLogs,
  interactions,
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
import { contactWriteSchema, contactPatchSchema, shareWriteSchema } from '../../contracts/index.ts';
import { parsePagination, sendError, sendPaginated } from '../errors.ts';
import { recordAuditLog } from '../services/audit.ts';
import { getCustomFieldValuesMap, syncCustomFieldValues } from '../services/custom-fields.ts';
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

router.get('/contacts', requirePermission('contacts.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const { page, limit, offset, search, order } = parsePagination(req.query);
    const contactType = typeof req.query.contact_type === 'string' ? req.query.contact_type : undefined;
    const roleFilter = typeof req.query.role === 'string' ? req.query.role : undefined;

    const conditions = [eq(contacts.organizationId, ctx.organizationId), isNull(contacts.deletedAt)];
    if (contactType) {
      conditions.push(eq(contacts.contactType, contactType));
    }
    if (search) {
      const pattern = `%${search}%`;
      conditions.push(
        or(ilike(contacts.name, pattern), ilike(contacts.email, pattern), ilike(contacts.phone, pattern))!
      );
    }

    if (roleFilter) {
      const roleRows = await db
        .select({ contactId: contactRoles.contactId })
        .from(contactRoles)
        .where(and(eq(contactRoles.organizationId, ctx.organizationId), eq(contactRoles.role, roleFilter)));
      const ids = roleRows.map((r) => r.contactId);
      if (ids.length === 0) {
        sendPaginated(res, [], 0, page, limit);
        return;
      }
      conditions.push(inArray(contacts.id, ids));
    }

    if (!hasOrgWideScope(ctx)) {
      const sharedRows = await db
        .select({ contactId: entityShares.contactId, expiresAt: entityShares.expiresAt })
        .from(entityShares)
        .where(and(eq(entityShares.organizationId, ctx.organizationId), eq(entityShares.memberId, ctx.memberId)));
      const now = new Date();
      const sharedIds = sharedRows
        .filter((s) => s.contactId && (!s.expiresAt || s.expiresAt > now))
        .map((s) => s.contactId!);

      const accessCond = [
        eq(contacts.visibility, 'organization'),
        eq(contacts.responsibleMemberId, ctx.memberId),
        eq(contacts.createdBy, ctx.memberId),
      ];
      if (sharedIds.length > 0) {
        accessCond.push(inArray(contacts.id, sharedIds));
      }
      conditions.push(or(...accessCond)!);
    }

    const whereClause = and(...conditions);
    const orderByCol = order === 'asc' ? asc(contacts.createdAt) : desc(contacts.createdAt);

    const [countRow] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(contacts)
      .where(whereClause);

    const rows = await db
      .select()
      .from(contacts)
      .where(whereClause)
      .orderBy(orderByCol)
      .limit(limit)
      .offset(offset);

    const contactIds = rows.map((r) => r.id);
    const rolesRows =
      contactIds.length > 0
        ? await db
            .select()
            .from(contactRoles)
            .where(and(eq(contactRoles.organizationId, ctx.organizationId), inArray(contactRoles.contactId, contactIds)))
        : [];
    const rolesMap = new Map<string, string[]>();
    for (const r of rolesRows) {
      const arr = rolesMap.get(r.contactId) ?? [];
      arr.push(r.role);
      rolesMap.set(r.contactId, arr);
    }

    const cfMap = await getCustomFieldValuesMap(ctx.organizationId, 'contact', contactIds);

    const enriched = rows.map((row) => ({
      ...row,
      roles: rolesMap.get(row.id) ?? [],
      customFieldValues: cfMap.get(row.id) ?? [],
    }));

    sendPaginated(res, enriched, countRow?.total ?? 0, page, limit);
  } catch (err) {
    next(err);
  }
});

router.post('/contacts', requirePermission('contacts.create'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const body = contactWriteSchema.parse(req.body);

    const created = await db.transaction(async (tx) => {
      if (body.responsible_member_id) {
        await ensureActiveMemberInOrg(tx, ctx.organizationId, body.responsible_member_id);
      }

      const [contact] = await tx
        .insert(contacts)
        .values({
          organizationId: ctx.organizationId,
          name: body.name,
          contactType: body.contact_type,
          document: body.document ?? null,
          email: body.email ?? null,
          phone: body.phone ?? null,
          secondaryPhone: body.secondary_phone ?? null,
          birthDate: body.birth_date ?? null,
          notes: body.notes ?? null,
          address: body.address ?? null,
          responsibleMemberId: body.responsible_member_id ?? ctx.memberId,
          visibility: body.visibility,
          createdBy: ctx.memberId,
        })
        .returning();

      const rolesList = body.roles ?? [];
      if (rolesList.length > 0) {
        await tx.insert(contactRoles).values(
          rolesList.map((role) => ({
            contactId: contact.id,
            organizationId: ctx.organizationId,
            role,
          }))
        );
      }

      await syncCustomFieldValues(
        tx as unknown as typeof db,
        ctx.organizationId,
        'contact',
        contact.id,
        body.customFieldValues,
        { isCreate: true }
      );

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'contact.created',
        entityType: 'contact',
        entityId: contact.id,
        newValues: { name: contact.name, contactType: contact.contactType },
      });

      return { ...contact, roles: rolesList };
    });

    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

router.get('/contacts/:id', requirePermission('contacts.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [contact] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, id), eq(contacts.organizationId, ctx.organizationId), isNull(contacts.deletedAt)));

    if (!contact) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Contato não encontrado.');
      return;
    }

    const allowed = await canAccessScopedRecord(ctx, 'contact', contact, 'view', 'contacts.view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Você não tem acesso a este contato.');
      return;
    }

    const rolesRows = await db
      .select({ role: contactRoles.role })
      .from(contactRoles)
      .where(and(eq(contactRoles.organizationId, ctx.organizationId), eq(contactRoles.contactId, id)));

    const shares = await db
      .select({
        id: entityShares.id,
        memberId: entityShares.memberId,
        permissionLevel: entityShares.permissionLevel,
        expiresAt: entityShares.expiresAt,
        memberName: users.name,
      })
      .from(entityShares)
      .innerJoin(organizationMembers, eq(entityShares.memberId, organizationMembers.id))
      .innerJoin(users, eq(organizationMembers.userId, users.id))
      .where(and(eq(entityShares.organizationId, ctx.organizationId), eq(entityShares.contactId, id)));

    const cfMap = await getCustomFieldValuesMap(ctx.organizationId, 'contact', [id]);

    res.json({
      data: {
        ...contact,
        roles: rolesRows.map((r) => r.role),
        shares,
        customFieldValues: cfMap.get(id) ?? [],
      },
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/contacts/:id', requirePermission('contacts.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = contactPatchSchema.parse(req.body);

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(contacts)
        .where(and(eq(contacts.id, id), eq(contacts.organizationId, ctx.organizationId), isNull(contacts.deletedAt)))
        .for('update');

      if (!existing) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Contato não encontrado.');
      }

      const allowed = await canAccessScopedRecord(ctx, 'contact', existing, 'edit', 'contacts.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para editar este contato.');
      }

      if (body.responsible_member_id) {
        await ensureActiveMemberInOrg(tx, ctx.organizationId, body.responsible_member_id);
      }

      const [row] = await tx
        .update(contacts)
        .set({
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.contact_type !== undefined ? { contactType: body.contact_type } : {}),
          ...(body.document !== undefined ? { document: body.document } : {}),
          ...(body.email !== undefined ? { email: body.email } : {}),
          ...(body.phone !== undefined ? { phone: body.phone } : {}),
          ...(body.secondary_phone !== undefined ? { secondaryPhone: body.secondary_phone } : {}),
          ...(body.birth_date !== undefined ? { birthDate: body.birth_date } : {}),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
          ...(body.address !== undefined ? { address: body.address } : {}),
          ...(body.visibility !== undefined ? { visibility: body.visibility } : {}),
          ...(body.responsible_member_id !== undefined ? { responsibleMemberId: body.responsible_member_id } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(contacts.id, id), eq(contacts.organizationId, ctx.organizationId)))
        .returning();

      if (body.roles !== undefined) {
        await tx
          .delete(contactRoles)
          .where(and(eq(contactRoles.organizationId, ctx.organizationId), eq(contactRoles.contactId, id)));
        if (body.roles.length > 0) {
          await tx.insert(contactRoles).values(
            body.roles.map((role) => ({
              contactId: id,
              organizationId: ctx.organizationId,
              role,
            }))
          );
        }
      }

      if (body.customFieldValues !== undefined) {
        await syncCustomFieldValues(
          tx as unknown as typeof db,
          ctx.organizationId,
          'contact',
          id,
          body.customFieldValues
        );
      }

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'contact.updated',
        entityType: 'contact',
        entityId: id,
        oldValues: { name: existing.name, visibility: existing.visibility },
        newValues: body as Record<string, unknown>,
      });

      return row;
    });

    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

router.delete('/contacts/:id', requirePermission('contacts.delete'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);

    const [existing] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, id), eq(contacts.organizationId, ctx.organizationId), isNull(contacts.deletedAt)));

    if (!existing) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Contato não encontrado.');
      return;
    }

    const allowed = await canAccessScopedRecord(ctx, 'contact', existing, 'manage', 'contacts.delete');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Sem permissão para arquivar este contato.');
      return;
    }

    await db.transaction(async (tx) => {
      await tx
        .update(contacts)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(contacts.id, id), eq(contacts.organizationId, ctx.organizationId)));

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'contact.deleted',
        entityType: 'contact',
        entityId: id,
        oldValues: { name: existing.name },
      });
    });

    res.json({ data: { id, deleted: true } });
  } catch (err) {
    next(err);
  }
});

router.get('/contacts/:id/history', requirePermission('contacts.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [existing] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, id), eq(contacts.organizationId, ctx.organizationId), isNull(contacts.deletedAt)));
    if (!existing) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Contato não encontrado.');
      return;
    }
    const allowed = await canAccessScopedRecord(ctx, 'contact', existing, 'view', 'contacts.view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Você não tem acesso a este contato.');
      return;
    }

    const [logs, ints] = await Promise.all([
      db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.organizationId, ctx.organizationId), eq(auditLogs.entityType, 'contact'), eq(auditLogs.entityId, id)))
        .orderBy(desc(auditLogs.createdAt))
        .limit(50),
      db
        .select()
        .from(interactions)
        .where(and(eq(interactions.organizationId, ctx.organizationId), eq(interactions.contactId, id)))
        .orderBy(desc(interactions.occurredAt))
        .limit(50),
    ]);

    const timeline = [
      ...logs.map((l) => ({ kind: 'audit' as const, id: l.id, action: l.action, createdAt: l.createdAt, details: l.newValues })),
      ...ints.map((i) => ({ kind: 'interaction' as const, id: i.id, action: i.interactionType, createdAt: i.occurredAt, description: i.description })),
    ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    res.json({ data: timeline });
  } catch (err) {
    next(err);
  }
});

router.get('/contacts/:id/leads', requirePermission('contacts.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [existing] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, id), eq(contacts.organizationId, ctx.organizationId), isNull(contacts.deletedAt)));
    if (!existing) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Contato não encontrado.');
      return;
    }
    const allowed = await canAccessScopedRecord(ctx, 'contact', existing, 'view', 'contacts.view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Você não tem acesso a este contato.');
      return;
    }

    const conditions = [eq(leads.organizationId, ctx.organizationId), eq(leads.contactId, id), isNull(leads.deletedAt)];
    if (!hasOrgWideScope(ctx)) {
      const now = new Date();
      const shared = await db
        .select({ leadId: entityShares.leadId, expiresAt: entityShares.expiresAt })
        .from(entityShares)
        .where(and(eq(entityShares.organizationId, ctx.organizationId), eq(entityShares.memberId, ctx.memberId)));
      const sharedIds = shared.filter((s) => s.leadId && (!s.expiresAt || s.expiresAt > now)).map((s) => s.leadId!);
      const lCond = [eq(leads.responsibleMemberId, ctx.memberId), eq(leads.createdBy, ctx.memberId)];
      if (sharedIds.length > 0) lCond.push(inArray(leads.id, sharedIds));
      conditions.push(or(...lCond)!);
    }

    const rows = await db
      .select()
      .from(leads)
      .where(and(...conditions))
      .orderBy(desc(leads.createdAt));
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.get('/contacts/:id/opportunities', requirePermission('contacts.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [existing] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, id), eq(contacts.organizationId, ctx.organizationId), isNull(contacts.deletedAt)));
    if (!existing) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Contato não encontrado.');
      return;
    }
    const allowed = await canAccessScopedRecord(ctx, 'contact', existing, 'view', 'contacts.view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Você não tem acesso a este contato.');
      return;
    }

    const conditions = [
      eq(opportunityContacts.organizationId, ctx.organizationId),
      eq(opportunityContacts.contactId, id),
      isNull(opportunities.deletedAt),
    ];

    if (!hasOrgWideScope(ctx)) {
      const now = new Date();
      const [shared, participants] = await Promise.all([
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
      const sharedIds = shared
        .filter((s) => s.opportunityId && (!s.expiresAt || s.expiresAt > now))
        .map((s) => s.opportunityId!);
      const partIds = participants.map((p) => p.opportunityId);
      const oCond = [eq(opportunities.responsibleMemberId, ctx.memberId), eq(opportunities.createdBy, ctx.memberId)];
      if (sharedIds.length > 0) oCond.push(inArray(opportunities.id, sharedIds));
      if (partIds.length > 0) oCond.push(inArray(opportunities.id, partIds));
      conditions.push(or(...oCond)!);
    }

    const rows = await db
      .select({
        id: opportunities.id,
        title: opportunities.title,
        operationType: opportunities.operationType,
        status: opportunities.status,
        estimatedValue: opportunities.estimatedValue,
        participationType: opportunityContacts.participationType,
      })
      .from(opportunityContacts)
      .innerJoin(opportunities, eq(opportunityContacts.opportunityId, opportunities.id))
      .where(and(...conditions));
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.get('/contacts/:id/properties', requirePermission('contacts.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [existing] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, id), eq(contacts.organizationId, ctx.organizationId), isNull(contacts.deletedAt)));
    if (!existing) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Contato não encontrado.');
      return;
    }
    const allowed = await canAccessScopedRecord(ctx, 'contact', existing, 'view', 'contacts.view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Você não tem acesso a este contato.');
      return;
    }

    const conditions = [
      eq(propertyOwners.organizationId, ctx.organizationId),
      eq(propertyOwners.contactId, id),
      isNull(properties.deletedAt),
    ];

    if (!hasOrgWideScope(ctx)) {
      const now = new Date();
      const shared = await db
        .select({ propertyId: entityShares.propertyId, expiresAt: entityShares.expiresAt })
        .from(entityShares)
        .where(and(eq(entityShares.organizationId, ctx.organizationId), eq(entityShares.memberId, ctx.memberId)));
      const sharedIds = shared
        .filter((s) => s.propertyId && (!s.expiresAt || s.expiresAt > now))
        .map((s) => s.propertyId!);
      const pCond = [
        eq(properties.visibility, 'organization'),
        eq(properties.responsibleMemberId, ctx.memberId),
        eq(properties.createdBy, ctx.memberId),
      ];
      if (sharedIds.length > 0) pCond.push(inArray(properties.id, sharedIds));
      conditions.push(or(...pCond)!);
    }

    const rows = await db
      .select({
        id: properties.id,
        code: properties.code,
        title: properties.title,
        status: properties.status,
        ownershipPercentage: propertyOwners.ownershipPercentage,
        isPrimary: propertyOwners.isPrimary,
      })
      .from(propertyOwners)
      .innerJoin(properties, eq(propertyOwners.propertyId, properties.id))
      .where(and(...conditions));
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/contacts/:id/shares', requirePermission('contacts.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = shareWriteSchema.parse(req.body);

    const share = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(contacts)
        .where(and(eq(contacts.id, id), eq(contacts.organizationId, ctx.organizationId), isNull(contacts.deletedAt)))
        .for('update');
      if (!existing) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Contato não encontrado.');
      }

      const allowed = await canAccessScopedRecord(ctx, 'contact', existing, 'manage', 'contacts.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para gerenciar compartilhamentos deste contato.');
      }

      await ensureActiveMemberInOrg(tx, ctx.organizationId, body.member_id);

      const [row] = await tx
        .insert(entityShares)
        .values({
          organizationId: ctx.organizationId,
          contactId: id,
          memberId: body.member_id,
          permissionLevel: body.permission_level,
          grantedBy: ctx.memberId,
          expiresAt: body.expires_at ? new Date(body.expires_at) : null,
        })
        .onConflictDoUpdate({
          target: [entityShares.contactId, entityShares.memberId],
          targetWhere: isNotNull(entityShares.contactId),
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
        action: 'contact.share_granted',
        entityType: 'contact',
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

router.delete('/contacts/:id/shares/:memberId', requirePermission('contacts.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const targetMemberId = String(req.params.memberId);

    await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(contacts)
        .where(and(eq(contacts.id, id), eq(contacts.organizationId, ctx.organizationId), isNull(contacts.deletedAt)));
      if (!existing) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Contato não encontrado.');
      }

      const allowed = await canAccessScopedRecord(ctx, 'contact', existing, 'manage', 'contacts.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para revogar compartilhamentos deste contato.');
      }

      await tx
        .delete(entityShares)
        .where(
          and(
            eq(entityShares.organizationId, ctx.organizationId),
            eq(entityShares.contactId, id),
            eq(entityShares.memberId, targetMemberId)
          )
        );

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'contact.share_revoked',
        entityType: 'contact',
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
