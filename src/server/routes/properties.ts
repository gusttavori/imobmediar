import { Router } from 'express';
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  properties,
  propertyOwners,
  propertySources,
  propertyAuthorizations,
  propertyAssignments,
  propertyMedia,
  contacts,
  entityShares,
  files,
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
  ownerSetSchema,
  propertyAuthorizationPatchSchema,
  propertyAuthorizationWriteSchema,
  propertyPatchSchema,
  propertySourceWriteSchema,
  propertyWriteSchema,
  shareWriteSchema,
  uuidSchema,
} from '../../contracts/index.ts';
import { parsePagination, sendError, sendPaginated } from '../errors.ts';
import { recordAuditLog } from '../services/audit.ts';
import { getCustomFieldValuesMap, syncCustomFieldValues } from '../services/custom-fields.ts';
import {
  DomainRuleError,
  isAuthorizationValidForModality,
  validateOwnershipComposition,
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

router.get('/properties', requirePermission('properties.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const { page, limit, offset, search, order } = parsePagination(req.query);
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const propertyType = typeof req.query.property_type === 'string' ? req.query.property_type : undefined;
    const purpose = typeof req.query.purpose === 'string' ? req.query.purpose : undefined;
    const city = typeof req.query.city === 'string' ? req.query.city.trim() : undefined;
    const neighborhood = typeof req.query.neighborhood === 'string' ? req.query.neighborhood.trim() : undefined;
    const state = typeof req.query.state === 'string' ? req.query.state.trim().toUpperCase() : undefined;

    const conditions = [eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)];
    if (status) conditions.push(eq(properties.status, status));
    if (propertyType) conditions.push(eq(properties.propertyType, propertyType));
    if (purpose) conditions.push(eq(properties.purpose, purpose));
    if (city) conditions.push(ilike(properties.city, `%${city}%`));
    if (neighborhood) conditions.push(ilike(properties.neighborhood, `%${neighborhood}%`));
    if (state) conditions.push(eq(properties.state, state));
    if (search) {
      const p = `%${search}%`;
      conditions.push(or(ilike(properties.title, p), ilike(properties.code, p), ilike(properties.neighborhood, p))!);
    }

    if (!hasOrgWideScope(ctx)) {
      const sharedRows = await db
        .select({ propertyId: entityShares.propertyId, expiresAt: entityShares.expiresAt })
        .from(entityShares)
        .where(and(eq(entityShares.organizationId, ctx.organizationId), eq(entityShares.memberId, ctx.memberId)));
      const now = new Date();
      const sharedIds = sharedRows
        .filter((s) => s.propertyId && (!s.expiresAt || s.expiresAt > now))
        .map((s) => s.propertyId!);

      const accessCond = [
        eq(properties.visibility, 'organization'),
        eq(properties.responsibleMemberId, ctx.memberId),
        eq(properties.createdBy, ctx.memberId),
      ];
      if (sharedIds.length > 0) accessCond.push(inArray(properties.id, sharedIds));
      conditions.push(or(...accessCond)!);
    }

    const whereClause = and(...conditions);
    const [countRow] = await db.select({ total: sql<number>`count(*)::int` }).from(properties).where(whereClause);
    const rows = await db
      .select()
      .from(properties)
      .where(whereClause)
      .orderBy(order === 'asc' ? asc(properties.createdAt) : desc(properties.createdAt))
      .limit(limit)
      .offset(offset);

    const propIds = rows.map((r) => r.id);
    const mediaRows =
      propIds.length > 0
        ? await db
            .select()
            .from(propertyMedia)
            .where(and(eq(propertyMedia.organizationId, ctx.organizationId), inArray(propertyMedia.propertyId, propIds)))
            .orderBy(desc(propertyMedia.isCover), asc(propertyMedia.position))
        : [];
    const mediaMap = new Map<string, typeof mediaRows>();
    for (const m of mediaRows) {
      const arr = mediaMap.get(m.propertyId) ?? [];
      arr.push(m);
      mediaMap.set(m.propertyId, arr);
    }

    const authRows =
      propIds.length > 0
        ? await db
            .select()
            .from(propertyAuthorizations)
            .where(
              and(
                eq(propertyAuthorizations.organizationId, ctx.organizationId),
                inArray(propertyAuthorizations.propertyId, propIds)
              )
            )
        : [];
    const authMap = new Map<string, typeof authRows>();
    for (const a of authRows) {
      const arr = authMap.get(a.propertyId) ?? [];
      arr.push(a);
      authMap.set(a.propertyId, arr);
    }

    const cfMap = await getCustomFieldValuesMap(ctx.organizationId, 'property', propIds);

    const enriched = rows.map((r) => ({
      ...r,
      media: mediaMap.get(r.id) ?? [],
      authorizations: authMap.get(r.id) ?? [],
      customFieldValues: cfMap.get(r.id) ?? [],
    }));

    sendPaginated(res, enriched, countRow?.total ?? 0, page, limit);
  } catch (err) {
    next(err);
  }
});

router.post('/properties', requirePermission('properties.create'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const body = propertyWriteSchema.parse(req.body);

    const created = await db.transaction(async (tx) => {
      if (body.responsible_member_id) {
        await ensureActiveMemberInOrg(tx, ctx.organizationId, body.responsible_member_id);
      }

      const [prop] = await tx
        .insert(properties)
        .values({
          organizationId: ctx.organizationId,
          code: body.code,
          title: body.title,
          description: body.description ?? null,
          propertyType: body.property_type,
          purpose: body.purpose,
          status: body.status ?? 'draft',
          salePrice: body.sale_price ?? null,
          rentPrice: body.rent_price ?? null,
          condominiumFee: body.condominium_fee ?? null,
          iptuAmount: body.iptu_amount ?? null,
          builtArea: body.built_area !== undefined && body.built_area !== null ? String(body.built_area) : null,
          landArea: body.land_area !== undefined && body.land_area !== null ? String(body.land_area) : null,
          bedrooms: body.bedrooms ?? null,
          bathrooms: body.bathrooms ?? null,
          suites: body.suites ?? null,
          parkingSpaces: body.parking_spaces ?? null,
          address: body.address ?? {},
          city: body.city ?? null,
          neighborhood: body.neighborhood ?? null,
          state: body.state ?? null,
          postalCode: body.postal_code ?? null,
          latitude: body.latitude !== undefined && body.latitude !== null ? String(body.latitude) : null,
          longitude: body.longitude !== undefined && body.longitude !== null ? String(body.longitude) : null,
          features: body.features ?? {},
          notes: body.notes ?? null,
          visibility: body.visibility,
          responsibleMemberId: body.responsible_member_id ?? ctx.memberId,
          createdBy: ctx.memberId,
        })
        .returning();

      await syncCustomFieldValues(
        tx as unknown as typeof db,
        ctx.organizationId,
        'property',
        prop.id,
        body.customFieldValues,
        { isCreate: true }
      );

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'property.created',
        entityType: 'property',
        entityId: prop.id,
        newValues: { code: prop.code, title: prop.title, status: prop.status },
      });

      return prop;
    });

    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

router.get('/properties/:id', requirePermission('properties.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [prop] = await db
      .select()
      .from(properties)
      .where(and(eq(properties.id, id), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)));
    if (!prop) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Imóvel não encontrado.');
      return;
    }

    const allowed = await canAccessScopedRecord(ctx, 'property', prop, 'view', 'properties.view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Sem acesso a este imóvel.');
      return;
    }

    const [owners, sources, authorizations, assignments, media, shares, cfMap] = await Promise.all([
      db
        .select({
          id: propertyOwners.id,
          contactId: propertyOwners.contactId,
          ownershipPercentage: propertyOwners.ownershipPercentage,
          isPrimary: propertyOwners.isPrimary,
          contactName: contacts.name,
          contactEmail: contacts.email,
          contactPhone: contacts.phone,
        })
        .from(propertyOwners)
        .innerJoin(contacts, eq(propertyOwners.contactId, contacts.id))
        .where(and(eq(propertyOwners.organizationId, ctx.organizationId), eq(propertyOwners.propertyId, id))),
      db
        .select()
        .from(propertySources)
        .where(and(eq(propertySources.organizationId, ctx.organizationId), eq(propertySources.propertyId, id))),
      db
        .select()
        .from(propertyAuthorizations)
        .where(
          and(eq(propertyAuthorizations.organizationId, ctx.organizationId), eq(propertyAuthorizations.propertyId, id))
        ),
      db
        .select({
          id: propertyAssignments.id,
          memberId: propertyAssignments.memberId,
          assignmentType: propertyAssignments.assignmentType,
          memberName: users.name,
        })
        .from(propertyAssignments)
        .innerJoin(organizationMembers, eq(propertyAssignments.memberId, organizationMembers.id))
        .innerJoin(users, eq(organizationMembers.userId, users.id))
        .where(and(eq(propertyAssignments.organizationId, ctx.organizationId), eq(propertyAssignments.propertyId, id))),
      db
        .select()
        .from(propertyMedia)
        .where(and(eq(propertyMedia.organizationId, ctx.organizationId), eq(propertyMedia.propertyId, id)))
        .orderBy(desc(propertyMedia.isCover), asc(propertyMedia.position)),
      db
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
        .where(and(eq(entityShares.organizationId, ctx.organizationId), eq(entityShares.propertyId, id))),
      getCustomFieldValuesMap(ctx.organizationId, 'property', [id]),
    ]);

    res.json({
      data: {
        ...prop,
        owners,
        sources,
        authorizations,
        assignments,
        media,
        shares,
        customFieldValues: cfMap.get(id) ?? [],
      },
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/properties/:id', requirePermission('properties.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = propertyPatchSchema.parse(req.body);

    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(properties)
        .where(and(eq(properties.id, id), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)))
        .for('update');
      if (!existing) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Imóvel não encontrado.');
      }

      const allowed = await canAccessScopedRecord(ctx, 'property', existing, 'edit', 'properties.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para editar este imóvel.');
      }

      if (body.responsible_member_id) {
        await ensureActiveMemberInOrg(tx, ctx.organizationId, body.responsible_member_id);
      }

      // RN-AUTH-01 validated atomically inside transaction after locking property row
      if (body.status === 'available' && existing.status !== 'available') {
        const auths = await tx
          .select()
          .from(propertyAuthorizations)
          .where(
            and(eq(propertyAuthorizations.organizationId, ctx.organizationId), eq(propertyAuthorizations.propertyId, id))
          );
        const today = new Date().toISOString().slice(0, 10);
        const purpose = body.purpose ?? existing.purpose;
        const saleOk = purpose === 'rent' ? false : isAuthorizationValidForModality(auths, 'sale', today);
        const rentOk = purpose === 'sale' ? false : isAuthorizationValidForModality(auths, 'rent', today);
        const pubOk = isAuthorizationValidForModality(auths, 'publication', today);
        if (!saleOk && !rentOk && !pubOk) {
          throw new DomainRuleError(
            409,
            'PROPERTY_AUTHORIZATION_REQUIRED',
            'Para disponibilizar o imóvel no catálogo, registre uma autorização válida e dentro da vigência.'
          );
        }
      }

      const [row] = await tx
        .update(properties)
        .set({
          ...(body.code !== undefined ? { code: body.code } : {}),
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.property_type !== undefined ? { propertyType: body.property_type } : {}),
          ...(body.purpose !== undefined ? { purpose: body.purpose } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.sale_price !== undefined ? { salePrice: body.sale_price } : {}),
          ...(body.rent_price !== undefined ? { rentPrice: body.rent_price } : {}),
          ...(body.condominium_fee !== undefined ? { condominiumFee: body.condominium_fee } : {}),
          ...(body.iptu_amount !== undefined ? { iptuAmount: body.iptu_amount } : {}),
          ...(body.built_area !== undefined
            ? { builtArea: body.built_area !== null ? String(body.built_area) : null }
            : {}),
          ...(body.land_area !== undefined
            ? { landArea: body.land_area !== null ? String(body.land_area) : null }
            : {}),
          ...(body.bedrooms !== undefined ? { bedrooms: body.bedrooms } : {}),
          ...(body.bathrooms !== undefined ? { bathrooms: body.bathrooms } : {}),
          ...(body.suites !== undefined ? { suites: body.suites } : {}),
          ...(body.parking_spaces !== undefined ? { parkingSpaces: body.parking_spaces } : {}),
          ...(body.address !== undefined ? { address: body.address } : {}),
          ...(body.city !== undefined ? { city: body.city } : {}),
          ...(body.neighborhood !== undefined ? { neighborhood: body.neighborhood } : {}),
          ...(body.state !== undefined ? { state: body.state } : {}),
          ...(body.postal_code !== undefined ? { postalCode: body.postal_code } : {}),
          ...(body.features !== undefined ? { features: body.features } : {}),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
          ...(body.visibility !== undefined ? { visibility: body.visibility } : {}),
          ...(body.responsible_member_id !== undefined ? { responsibleMemberId: body.responsible_member_id } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(properties.id, id), eq(properties.organizationId, ctx.organizationId)))
        .returning();

      if (body.customFieldValues !== undefined) {
        await syncCustomFieldValues(
          tx as unknown as typeof db,
          ctx.organizationId,
          'property',
          id,
          body.customFieldValues
        );
      }

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'property.updated',
        entityType: 'property',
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

router.delete('/properties/:id', requirePermission('properties.delete'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);

    const [existing] = await db
      .select()
      .from(properties)
      .where(and(eq(properties.id, id), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)));
    if (!existing) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Imóvel não encontrado.');
      return;
    }

    const allowed = await canAccessScopedRecord(ctx, 'property', existing, 'manage', 'properties.delete');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Sem permissão para arquivar este imóvel.');
      return;
    }

    await db.transaction(async (tx) => {
      await tx
        .update(properties)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(properties.id, id), eq(properties.organizationId, ctx.organizationId)));

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'property.deleted',
        entityType: 'property',
        entityId: id,
        oldValues: { code: existing.code, title: existing.title },
      });
    });

    res.json({ data: { id, deleted: true } });
  } catch (err) {
    next(err);
  }
});

router.get('/properties/:id/history', requirePermission('properties.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [prop] = await db
      .select()
      .from(properties)
      .where(and(eq(properties.id, id), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)));
    if (!prop) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Imóvel não encontrado.');
      return;
    }
    const allowed = await canAccessScopedRecord(ctx, 'property', prop, 'view', 'properties.view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Sem acesso a este imóvel.');
      return;
    }

    const rows = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.organizationId, ctx.organizationId),
          eq(auditLogs.entityType, 'property'),
          eq(auditLogs.entityId, id)
        )
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(50);
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

// Property Owners (with SELECT ... FOR UPDATE + <=100% check)
router.get('/properties/:id/owners', requirePermission('properties.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [prop] = await db
      .select()
      .from(properties)
      .where(and(eq(properties.id, id), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)));
    if (!prop) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Imóvel não encontrado.');
      return;
    }
    const allowed = await canAccessScopedRecord(ctx, 'property', prop, 'view', 'properties.view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Sem acesso a este imóvel.');
      return;
    }

    const rows = await db
      .select({
        id: propertyOwners.id,
        contactId: propertyOwners.contactId,
        ownershipPercentage: propertyOwners.ownershipPercentage,
        isPrimary: propertyOwners.isPrimary,
        contactName: contacts.name,
      })
      .from(propertyOwners)
      .innerJoin(contacts, eq(propertyOwners.contactId, contacts.id))
      .where(and(eq(propertyOwners.organizationId, ctx.organizationId), eq(propertyOwners.propertyId, id)));
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.put('/properties/:id/owners', requirePermission('properties.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = ownerSetSchema.parse(req.body);

    validateOwnershipComposition(
      body.owners.map((o) => ({
        contactId: o.contact_id,
        ownershipPercentage: o.ownership_percentage ?? null,
        isPrimary: o.is_primary,
      }))
    );

    const saved = await db.transaction(async (tx) => {
      const [prop] = await tx
        .select()
        .from(properties)
        .where(and(eq(properties.id, id), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)))
        .for('update');
      if (!prop) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Imóvel não encontrado.');
      }

      const allowed = await canAccessScopedRecord(ctx, 'property', prop, 'manage', 'properties.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para gerenciar proprietários deste imóvel.');
      }

      if (body.owners.length > 0) {
        const contactIds = Array.from(new Set(body.owners.map((o) => o.contact_id)));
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
        .delete(propertyOwners)
        .where(and(eq(propertyOwners.organizationId, ctx.organizationId), eq(propertyOwners.propertyId, id)));

      if (body.owners.length === 0) return [];

      const inserted = await tx
        .insert(propertyOwners)
        .values(
          body.owners.map((o) => ({
            organizationId: ctx.organizationId,
            propertyId: id,
            contactId: o.contact_id,
            ownershipPercentage: o.ownership_percentage ?? null,
            isPrimary: Boolean(o.is_primary),
          }))
        )
        .returning();

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'property.owners_updated',
        entityType: 'property',
        entityId: id,
        newValues: { ownerCount: inserted.length },
      });

      return inserted;
    });

    res.json({ data: saved });
  } catch (err) {
    next(err);
  }
});

// Property Sources
router.get('/properties/:id/sources', requirePermission('properties.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [prop] = await db
      .select()
      .from(properties)
      .where(and(eq(properties.id, id), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)));
    if (!prop) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Imóvel não encontrado.');
      return;
    }
    const allowed = await canAccessScopedRecord(ctx, 'property', prop, 'view', 'properties.view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Sem acesso a este imóvel.');
      return;
    }

    const rows = await db
      .select()
      .from(propertySources)
      .where(and(eq(propertySources.organizationId, ctx.organizationId), eq(propertySources.propertyId, id)));
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/properties/:id/sources', requirePermission('properties.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = propertySourceWriteSchema.parse(req.body);

    const created = await db.transaction(async (tx) => {
      const [prop] = await tx
        .select()
        .from(properties)
        .where(and(eq(properties.id, id), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)));
      if (!prop) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Imóvel não encontrado.');
      }
      const allowed = await canAccessScopedRecord(ctx, 'property', prop, 'edit', 'properties.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para editar captação deste imóvel.');
      }

      if (body.partner_contact_id) {
        const [partner] = await tx
          .select({ id: contacts.id })
          .from(contacts)
          .where(
            and(
              eq(contacts.id, body.partner_contact_id),
              eq(contacts.organizationId, ctx.organizationId),
              isNull(contacts.deletedAt)
            )
          );
        if (!partner) {
          throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Contato parceiro inválido.');
        }
      }

      const [row] = await tx
        .insert(propertySources)
        .values({
          organizationId: ctx.organizationId,
          propertyId: id,
          sourceType: body.source_type,
          sourceName: body.source_name ?? null,
          partnerContactId: body.partner_contact_id ?? null,
          notes: body.notes ?? null,
        })
        .returning();

      return row;
    });
    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

// Property Authorizations
router.get('/properties/:id/authorizations', requirePermission('properties.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [prop] = await db
      .select()
      .from(properties)
      .where(and(eq(properties.id, id), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)));
    if (!prop) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Imóvel não encontrado.');
      return;
    }
    const allowed = await canAccessScopedRecord(ctx, 'property', prop, 'view', 'properties.view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Sem acesso a este imóvel.');
      return;
    }

    const rows = await db
      .select()
      .from(propertyAuthorizations)
      .where(and(eq(propertyAuthorizations.organizationId, ctx.organizationId), eq(propertyAuthorizations.propertyId, id)))
      .orderBy(desc(propertyAuthorizations.createdAt));
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/properties/:id/authorizations', requirePermission('properties.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = propertyAuthorizationWriteSchema.parse(req.body);
    if (body.valid_from && body.expires_at && body.expires_at < body.valid_from) {
      throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Data de vencimento não pode anteceder o início da vigência.');
    }

    const created = await db.transaction(async (tx) => {
      const [prop] = await tx
        .select()
        .from(properties)
        .where(and(eq(properties.id, id), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)))
        .for('update');
      if (!prop) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Imóvel não encontrado.');
      }
      const allowed = await canAccessScopedRecord(ctx, 'property', prop, 'manage', 'properties.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para gerenciar autorizações deste imóvel.');
      }

      if (body.authorized_by_contact_id) {
        const [c] = await tx
          .select({ id: contacts.id })
          .from(contacts)
          .where(
            and(
              eq(contacts.id, body.authorized_by_contact_id),
              eq(contacts.organizationId, ctx.organizationId),
              isNull(contacts.deletedAt)
            )
          );
        if (!c) throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Contato autorizador inválido.');
      }

      const [row] = await tx
        .insert(propertyAuthorizations)
        .values({
          organizationId: ctx.organizationId,
          propertyId: id,
          authorizationType: body.authorization_type,
          status: body.status,
          documentFileId: body.document_file_id ?? null,
          authorizedByContactId: body.authorized_by_contact_id ?? null,
          validFrom: body.valid_from ?? null,
          expiresAt: body.expires_at ?? null,
          notes: body.notes ?? null,
        })
        .returning();

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'property.authorization_created',
        entityType: 'property',
        entityId: id,
        newValues: { authorizationType: row.authorizationType, status: row.status },
      });

      return row;
    });

    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

router.patch('/properties/:id/authorizations/:authId', requirePermission('properties.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const authId = String(req.params.authId);
    const body = propertyAuthorizationPatchSchema.parse(req.body);

    const updated = await db.transaction(async (tx) => {
      const [prop] = await tx
        .select()
        .from(properties)
        .where(and(eq(properties.id, id), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)))
        .for('update');
      if (!prop) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Imóvel não encontrado.');
      }
      const allowed = await canAccessScopedRecord(ctx, 'property', prop, 'manage', 'properties.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para gerenciar autorizações deste imóvel.');
      }

      const [existingAuth] = await tx
        .select()
        .from(propertyAuthorizations)
        .where(
          and(
            eq(propertyAuthorizations.id, authId),
            eq(propertyAuthorizations.propertyId, id),
            eq(propertyAuthorizations.organizationId, ctx.organizationId)
          )
        );
      if (!existingAuth) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Autorização não encontrada.');
      }

      const nextValidFrom = body.valid_from !== undefined ? body.valid_from : existingAuth.validFrom;
      const nextExpiresAt = body.expires_at !== undefined ? body.expires_at : existingAuth.expiresAt;
      if (nextValidFrom && nextExpiresAt && nextExpiresAt < nextValidFrom) {
        throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Data de vencimento não pode anteceder o início da vigência.');
      }

      const [row] = await tx
        .update(propertyAuthorizations)
        .set({
          ...(body.authorization_type !== undefined ? { authorizationType: body.authorization_type } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.document_file_id !== undefined ? { documentFileId: body.document_file_id } : {}),
          ...(body.authorized_by_contact_id !== undefined ? { authorizedByContactId: body.authorized_by_contact_id } : {}),
          ...(body.valid_from !== undefined ? { validFrom: body.valid_from } : {}),
          ...(body.expires_at !== undefined ? { expiresAt: body.expires_at } : {}),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
          updatedAt: new Date(),
        })
        .where(eq(propertyAuthorizations.id, authId))
        .returning();

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'property.authorization_updated',
        entityType: 'property',
        entityId: id,
        oldValues: { status: existingAuth.status },
        newValues: { status: row.status, authId },
      });

      return row;
    });

    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

// Assignments
router.get('/properties/:id/assignments', requirePermission('properties.view'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const [prop] = await db
      .select()
      .from(properties)
      .where(and(eq(properties.id, id), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)));
    if (!prop) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Imóvel não encontrado.');
      return;
    }
    const allowed = await canAccessScopedRecord(ctx, 'property', prop, 'view', 'properties.view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Sem acesso a este imóvel.');
      return;
    }

    const rows = await db
      .select()
      .from(propertyAssignments)
      .where(and(eq(propertyAssignments.organizationId, ctx.organizationId), eq(propertyAssignments.propertyId, id)));
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/properties/:id/assignments', requirePermission('properties.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = z
      .object({
        member_id: uuidSchema,
        assignment_type: z.enum(['capturer', 'responsible', 'support']),
      })
      .strict()
      .parse(req.body);

    const created = await db.transaction(async (tx) => {
      const [prop] = await tx
        .select()
        .from(properties)
        .where(and(eq(properties.id, id), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)));
      if (!prop) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Imóvel não encontrado.');
      }
      const allowed = await canAccessScopedRecord(ctx, 'property', prop, 'manage', 'properties.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para gerenciar responsáveis deste imóvel.');
      }
      await ensureActiveMemberInOrg(tx, ctx.organizationId, body.member_id);

      const [row] = await tx
        .insert(propertyAssignments)
        .values({
          organizationId: ctx.organizationId,
          propertyId: id,
          memberId: body.member_id,
          assignmentType: body.assignment_type,
        })
        .onConflictDoUpdate({
          target: [propertyAssignments.propertyId, propertyAssignments.memberId],
          set: { assignmentType: body.assignment_type },
        })
        .returning();

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'property.assignment_saved',
        entityType: 'property',
        entityId: id,
        newValues: { memberId: body.member_id, assignmentType: body.assignment_type },
      });

      return row;
    });

    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

// Property Media
router.post('/properties/:id/media', requirePermission('properties.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const propId = String(req.params.id);
    const body = z
      .object({
        file_id: uuidSchema.nullable().optional(),
        static_url: z.string().max(1000).nullable().optional(),
        media_type: z.enum(['image', 'video', 'document', 'floor_plan']),
        position: z.number().int().min(0).optional(),
        is_cover: z.boolean().optional(),
      })
      .strict()
      .refine((d) => Boolean(d.file_id || d.static_url), { message: 'Informe file_id ou static_url.' })
      .parse(req.body);

    const created = await db.transaction(async (tx) => {
      const [prop] = await tx
        .select()
        .from(properties)
        .where(and(eq(properties.id, propId), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)))
        .for('update');
      if (!prop) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Imóvel não encontrado.');
      }
      const allowed = await canAccessScopedRecord(ctx, 'property', prop, 'edit', 'properties.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para gerenciar mídias deste imóvel.');
      }

      if (body.file_id) {
        const [f] = await tx
          .select({ id: files.id })
          .from(files)
          .where(and(eq(files.id, body.file_id), eq(files.organizationId, ctx.organizationId), isNull(files.deletedAt)));
        if (!f) {
          throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Arquivo não encontrado na organização.');
        }
      }

      if (body.is_cover) {
        await tx
          .update(propertyMedia)
          .set({ isCover: false })
          .where(and(eq(propertyMedia.organizationId, ctx.organizationId), eq(propertyMedia.propertyId, propId)));
      }
      const [row] = await tx
        .insert(propertyMedia)
        .values({
          organizationId: ctx.organizationId,
          propertyId: propId,
          fileId: body.file_id ?? null,
          staticUrl: body.static_url ?? null,
          mediaType: body.media_type,
          position: body.position ?? 0,
          isCover: Boolean(body.is_cover),
          uploadedBy: ctx.memberId,
        })
        .returning();

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'property.media_added',
        entityType: 'property',
        entityId: propId,
        newValues: { mediaId: row.id, mediaType: row.mediaType },
      });

      return row;
    });

    res.status(201).json({ data: created });
  } catch (err) {
    next(err);
  }
});

router.delete('/properties/:id/media/:mediaId', requirePermission('properties.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const propId = String(req.params.id);
    const mediaId = String(req.params.mediaId);

    await db.transaction(async (tx) => {
      const [prop] = await tx
        .select()
        .from(properties)
        .where(and(eq(properties.id, propId), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)));
      if (!prop) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Imóvel não encontrado.');
      }
      const allowed = await canAccessScopedRecord(ctx, 'property', prop, 'edit', 'properties.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para remover mídias deste imóvel.');
      }

      await tx
        .delete(propertyMedia)
        .where(
          and(
            eq(propertyMedia.id, mediaId),
            eq(propertyMedia.propertyId, propId),
            eq(propertyMedia.organizationId, ctx.organizationId)
          )
        );
    });
    res.json({ data: { removed: true } });
  } catch (err) {
    next(err);
  }
});

// Shares
router.post('/properties/:id/shares', requirePermission('properties.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const body = shareWriteSchema.parse(req.body);

    const share = await db.transaction(async (tx) => {
      const [prop] = await tx
        .select()
        .from(properties)
        .where(and(eq(properties.id, id), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)))
        .for('update');
      if (!prop) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Imóvel não encontrado.');
      }
      const allowed = await canAccessScopedRecord(ctx, 'property', prop, 'manage', 'properties.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para gerenciar compartilhamentos deste imóvel.');
      }

      await ensureActiveMemberInOrg(tx, ctx.organizationId, body.member_id);

      const [row] = await tx
        .insert(entityShares)
        .values({
          organizationId: ctx.organizationId,
          propertyId: id,
          memberId: body.member_id,
          permissionLevel: body.permission_level,
          grantedBy: ctx.memberId,
          expiresAt: body.expires_at ? new Date(body.expires_at) : null,
        })
        .onConflictDoUpdate({
          target: [entityShares.propertyId, entityShares.memberId],
          targetWhere: isNotNull(entityShares.propertyId),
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
        action: 'property.share_granted',
        entityType: 'property',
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

router.delete('/properties/:id/shares/:memberId', requirePermission('properties.edit'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const id = String(req.params.id);
    const targetMemberId = String(req.params.memberId);

    await db.transaction(async (tx) => {
      const [prop] = await tx
        .select()
        .from(properties)
        .where(and(eq(properties.id, id), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)));
      if (!prop) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Imóvel não encontrado.');
      }
      const allowed = await canAccessScopedRecord(ctx, 'property', prop, 'manage', 'properties.edit', tx);
      if (!allowed) {
        throw new DomainRuleError(403, 'AUTH_FORBIDDEN', 'Sem permissão para revogar compartilhamentos deste imóvel.');
      }

      await tx
        .delete(entityShares)
        .where(
          and(
            eq(entityShares.organizationId, ctx.organizationId),
            eq(entityShares.propertyId, id),
            eq(entityShares.memberId, targetMemberId)
          )
        );

      await recordAuditLog(tx, {
        organizationId: ctx.organizationId,
        memberId: ctx.memberId,
        action: 'property.share_revoked',
        entityType: 'property',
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
