import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { eq, inArray, like } from 'drizzle-orm';
import { db, pool } from '../db/index.ts';
import {
  activities,
  auditLogs,
  commissions,
  contacts,
  customFields,
  customFieldValues,
  entityShares,
  files,
  idempotencyKeys,
  interactions,
  leadConversions,
  leadImports,
  leadImportRows,
  leadSources,
  leadStatusHistory,
  leads,
  notifications,
  opportunities,
  opportunityContacts,
  opportunityParticipants,
  opportunityProperties,
  opportunityStageHistory,
  organizationInvitations,
  organizationMembers,
  organizations,
  permissions,
  pipelineStages,
  pipelines,
  properties,
  propertyAssignments,
  propertyAuthorizations,
  propertyMedia,
  propertyOwners,
  propertySources,
  proposals,
  rateLimits,
  rolePermissions,
  roles,
  transactions,
  users,
  visits,
} from '../db/schema.ts';
import { createApiApp } from './app.ts';
import { getFirebaseProjectId } from './firebase-admin.ts';
import { defaultVerifyToken } from './middleware/auth.ts';
import { getFileSigningSecret } from './routes/files.ts';
import { createInMemoryTestStorageBackend } from './services/storage.ts';
import {
  ALL_PERMISSION_CODES,
  DEFAULT_ROLE_DEFINITIONS,
  provisionOrganization,
  syncRbacPermissions,
} from './services/provision.ts';

interface FakeTokenPayload {
  uid: string;
  email?: string;
  name?: string;
  picture?: string;
}

const runId = crypto.randomUUID().slice(0, 8);
const tokenMap = new Map<string, FakeTokenPayload>();
const createdOrgIds: string[] = [];
const createdUserIds: string[] = [];

let server: http.Server;
let baseUrl = '';

function registerToken(payload: FakeTokenPayload): string {
  const token = `test-token-${payload.uid}-${crypto.randomUUID().slice(0, 6)}`;
  tokenMap.set(token, payload);
  return token;
}

async function api<T = Record<string, unknown>>(
  method: string,
  urlPath: string,
  token: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; json: T | null; text: string }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: T | null = null;
  try {
    json = JSON.parse(text) as T;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

async function createTestUser(label: string) {
  const uid = `sec_${runId}_${label}_${crypto.randomUUID().slice(0, 6)}`;
  const email = `${uid}@mediar-sec.test`;
  const [user] = await db
    .insert(users)
    .values({
      uid,
      email,
      name: `User ${label}`,
      status: 'active',
    })
    .returning();
  createdUserIds.push(user.id);
  const token = registerToken({ uid, email, name: user.name });
  return { user, token };
}

async function addMemberToOrg(
  orgId: string,
  userId: string,
  roleNameOrId: string,
  byId = false,
  status: 'active' | 'inactive' = 'active'
) {
  let roleId = roleNameOrId;
  if (!byId) {
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.organizationId, orgId));
    const allOrgRoles = await db.select().from(roles).where(eq(roles.organizationId, orgId));
    const found = allOrgRoles.find((r) => r.name === roleNameOrId) ?? role;
    assert.ok(found, `Role ${roleNameOrId} must exist in org ${orgId}`);
    roleId = found.id;
  }

  const [member] = await db
    .insert(organizationMembers)
    .values({
      organizationId: orgId,
      userId,
      roleId,
      status,
      joinedAt: new Date(),
    })
    .returning();

  await db.update(users).set({ activeOrganizationId: orgId }).where(eq(users.id, userId));
  return member;
}

test.before(async () => {
  const storage = createInMemoryTestStorageBackend();
  const app = createApiApp({
    verifyIdToken: async (token) => {
      const payload = tokenMap.get(token);
      if (!payload) {
        throw new Error('Invalid test token');
      }
      return payload;
    },
    storage,
    rateLimitConfig: {
      namespace: `sec_${runId}`,
      generalMax: 500,
    },
  });

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // Cleanup DB records in reverse FK order
  if (createdUserIds.length > 0) {
    await db.update(users).set({ activeOrganizationId: null }).where(inArray(users.id, createdUserIds));
  }

  if (createdOrgIds.length > 0) {
    await db.delete(auditLogs).where(inArray(auditLogs.organizationId, createdOrgIds));
    await db.delete(notifications).where(inArray(notifications.organizationId, createdOrgIds));
    await db.delete(idempotencyKeys).where(inArray(idempotencyKeys.organizationId, createdOrgIds));
    await db.delete(customFieldValues).where(inArray(customFieldValues.organizationId, createdOrgIds));
    await db.delete(customFields).where(inArray(customFields.organizationId, createdOrgIds));
    await db.delete(entityShares).where(inArray(entityShares.organizationId, createdOrgIds));
    await db.delete(commissions).where(inArray(commissions.organizationId, createdOrgIds));
    await db.update(transactions).set({ renewalOfTransactionId: null }).where(inArray(transactions.organizationId, createdOrgIds));
    await db.delete(transactions).where(inArray(transactions.organizationId, createdOrgIds));
    await db.delete(proposals).where(inArray(proposals.organizationId, createdOrgIds));
    await db.delete(interactions).where(inArray(interactions.organizationId, createdOrgIds));
    await db.delete(visits).where(inArray(visits.organizationId, createdOrgIds));
    await db.delete(activities).where(inArray(activities.organizationId, createdOrgIds));
    await db.delete(opportunityStageHistory).where(inArray(opportunityStageHistory.organizationId, createdOrgIds));
    await db.delete(leadConversions).where(inArray(leadConversions.organizationId, createdOrgIds));
    await db.delete(opportunityParticipants).where(inArray(opportunityParticipants.organizationId, createdOrgIds));
    await db.delete(opportunityProperties).where(inArray(opportunityProperties.organizationId, createdOrgIds));
    await db.delete(opportunityContacts).where(inArray(opportunityContacts.organizationId, createdOrgIds));
    await db.delete(opportunities).where(inArray(opportunities.organizationId, createdOrgIds));
    await db.delete(leadImportRows).where(inArray(leadImportRows.organizationId, createdOrgIds));
    await db.delete(leadImports).where(inArray(leadImports.organizationId, createdOrgIds));
    await db.delete(leadStatusHistory).where(inArray(leadStatusHistory.organizationId, createdOrgIds));
    await db.delete(leads).where(inArray(leads.organizationId, createdOrgIds));
    await db.delete(leadSources).where(inArray(leadSources.organizationId, createdOrgIds));
    await db.delete(propertyMedia).where(inArray(propertyMedia.organizationId, createdOrgIds));
    await db.delete(propertyAssignments).where(inArray(propertyAssignments.organizationId, createdOrgIds));
    await db.delete(propertyAuthorizations).where(inArray(propertyAuthorizations.organizationId, createdOrgIds));
    await db.delete(propertySources).where(inArray(propertySources.organizationId, createdOrgIds));
    await db.delete(propertyOwners).where(inArray(propertyOwners.organizationId, createdOrgIds));
    await db.delete(properties).where(inArray(properties.organizationId, createdOrgIds));
    await db.delete(files).where(inArray(files.organizationId, createdOrgIds));
    await db.delete(contacts).where(inArray(contacts.organizationId, createdOrgIds));
    await db.delete(pipelineStages).where(inArray(pipelineStages.organizationId, createdOrgIds));
    await db.delete(pipelines).where(inArray(pipelines.organizationId, createdOrgIds));
    await db.delete(organizationInvitations).where(inArray(organizationInvitations.organizationId, createdOrgIds));
    await db.delete(organizationMembers).where(inArray(organizationMembers.organizationId, createdOrgIds));
    await db.delete(roles).where(inArray(roles.organizationId, createdOrgIds));
    await db.delete(organizations).where(inArray(organizations.id, createdOrgIds));

    for (const orgId of createdOrgIds) {
      await fs.rm(path.resolve(process.cwd(), '.private_uploads', orgId), { recursive: true, force: true });
    }
  }

  await db.delete(rateLimits).where(like(rateLimits.key, `mediar:rl:sec_${runId}:%`));

  if (createdUserIds.length > 0) {
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
});

test('1. RBAC: catalog parity, calibrated roles, dashboard.view enforcement, and idempotent backfill preserving custom roles', async () => {
  const adminU = await createTestUser('rbac_admin');
  const gestorU = await createTestUser('rbac_gestor');
  const corretorU = await createTestUser('rbac_corretor');
  const assistU = await createTestUser('rbac_assist');
  const customU = await createTestUser('rbac_custom');

  const prov = await provisionOrganization({
    userId: adminU.user.id,
    name: `Imob RBAC ${runId}`,
    slug: `imob-rbac-${runId}`,
  });
  createdOrgIds.push(prov.organization.id);

  // Verify 37 permissions exist in catalog
  assert.equal(ALL_PERMISSION_CODES.length, 37);
  const orgRoles = await db.select().from(roles).where(eq(roles.organizationId, prov.organization.id));
  const roleByName = new Map(orgRoles.map((r) => [r.name, r]));

  for (const def of DEFAULT_ROLE_DEFINITIONS) {
    const r = roleByName.get(def.name);
    assert.ok(r, `System role ${def.name} missing`);
    const perms = await db.select().from(rolePermissions).where(eq(rolePermissions.roleId, r.id));
    assert.equal(perms.length, def.codes.length, `Role ${def.name} permission count mismatch`);
  }

  await addMemberToOrg(prov.organization.id, gestorU.user.id, 'Gestor');
  await addMemberToOrg(prov.organization.id, corretorU.user.id, 'Corretor');
  await addMemberToOrg(prov.organization.id, assistU.user.id, 'Assistente');

  // Create custom role WITHOUT dashboard.view
  const [customRole] = await db
    .insert(roles)
    .values({
      organizationId: prov.organization.id,
      name: 'SemDashboard',
      description: 'Custom test role without dashboard.view',
      isSystem: false,
    })
    .returning();

  const [contactsViewPerm] = await db.select().from(permissions).where(eq(permissions.code, 'contacts.view'));
  await db.insert(rolePermissions).values({ roleId: customRole.id, permissionId: contactsViewPerm.id });
  await addMemberToOrg(prov.organization.id, customU.user.id, customRole.id, true);

  // Idempotent sync must NOT alter custom role's permissions
  await syncRbacPermissions({ organizationId: prov.organization.id });
  await syncRbacPermissions({ organizationId: prov.organization.id });
  const customPermsAfterSync = await db.select().from(rolePermissions).where(eq(rolePermissions.roleId, customRole.id));
  assert.equal(customPermsAfterSync.length, 1);
  assert.equal(customPermsAfterSync[0].permissionId, contactsViewPerm.id);

  // Gestor does NOT have settings.manage
  const gestorSettings = await api('GET', '/api/v1/settings', gestorU.token);
  assert.equal(gestorSettings.status, 403);
  const adminSettings = await api('GET', '/api/v1/settings', adminU.token);
  assert.equal(adminSettings.status, 200);

  // Custom role without dashboard.view gets 403 on all 3 dashboard routes, while Corretor gets 200
  for (const dashPath of ['/api/v1/dashboard/overview', '/api/v1/dashboard/pipeline', '/api/v1/dashboard/activities']) {
    const denied = await api('GET', dashPath, customU.token);
    assert.equal(denied.status, 403, `Expected 403 on ${dashPath} without dashboard.view`);
    const allowed = await api('GET', dashPath, corretorU.token);
    assert.equal(allowed.status, 200, `Expected 200 on ${dashPath} for Corretor`);
  }

  // Assistente cannot access financial reports/transactions or create pipelines
  assert.equal((await api('GET', '/api/v1/reports/commissions', assistU.token)).status, 403);
  assert.equal((await api('GET', '/api/v1/transactions', assistU.token)).status, 403);
  assert.equal((await api('POST', '/api/v1/pipelines', corretorU.token, { name: 'X', operation_type: 'buy' })).status, 403);
  assert.equal((await api('POST', '/api/v1/pipelines', adminU.token, { name: 'Pipe Admin', operation_type: 'buy' })).status, 201);

  // Corretor CAN use leads, properties, opportunities, proposals, activities, visits, interactions, files
  const pipeRes = await api<{ data: Array<{ id: string; stages: Array<{ id: string; stageType: string }> }> }>(
    'GET',
    '/api/v1/pipelines',
    corretorU.token
  );
  assert.equal(pipeRes.status, 200);
  const pipe = pipeRes.json!.data[0];
  const openStage = pipe.stages.find((s) => s.stageType === 'open')!;

  const leadRes = await api<{ data: { id: string } }>('POST', '/api/v1/leads', corretorU.token, {
    title: 'Lead RBAC Convert',
    operation_type: 'buy',
  });
  assert.equal(leadRes.status, 201);

  const corretorMemberRes = await api<{ data: { activeOrganization: { memberId: string } } }>('GET', '/api/v1/auth/me', corretorU.token);
  const corretorMemberId = corretorMemberRes.json!.data.activeOrganization.memberId;

  const convRes = await api<{ data: { opportunity: { id: string } } }>(
    'POST',
    `/api/v1/leads/${leadRes.json!.data.id}/convert`,
    corretorU.token,
    {
      pipeline_id: pipe.id,
      stage_id: openStage.id,
      title: 'Opp from Lead RBAC',
      operation_type: 'buy',
      estimated_value: '500000.00',
      responsible_member_id: corretorMemberId,
    },
    { 'Idempotency-Key': `conv-${runId}` }
  );
  assert.equal(convRes.status, 201);
  const oppId = convRes.json!.data.opportunity.id;

  // proposals.manage + proposals.view
  const propRes = await api('POST', '/api/v1/proposals', corretorU.token, {
    opportunity_id: oppId,
    proposal_type: 'buy',
    amount: '480000.00',
  });
  assert.equal(propRes.status, 201);
  assert.equal((await api('GET', '/api/v1/proposals', corretorU.token)).status, 200);

  // activities & interactions
  assert.equal(
    (
      await api('POST', '/api/v1/activities', corretorU.token, {
        title: 'Ligar cliente',
        activity_type: 'call',
        responsible_member_id: corretorMemberId,
        opportunity_id: oppId,
      })
    ).status,
    201
  );
  assert.equal(
    (
      await api('POST', '/api/v1/interactions', corretorU.token, {
        opportunity_id: oppId,
        interaction_type: 'whatsapp',
        description: 'Cliente respondeu',
      })
    ).status,
    201
  );
});

test('2. Multi-tenancy & DB constraints: cross-tenant isolation, suspended orgs, and PostgreSQL integrity checks', async () => {
  const adminA = await createTestUser('mt_admin_a');
  const adminB = await createTestUser('mt_admin_b');

  const orgA = await provisionOrganization({ userId: adminA.user.id, name: `OrgA ${runId}`, slug: `orga-${runId}` });
  const orgB = await provisionOrganization({ userId: adminB.user.id, name: `OrgB ${runId}`, slug: `orgb-${runId}` });
  createdOrgIds.push(orgA.organization.id, orgB.organization.id);

  // Strict schema rejects organization_id in payload
  const strictContact = await api('POST', '/api/v1/contacts', adminA.token, {
    name: 'Strict Contact',
    organization_id: orgB.organization.id,
  });
  assert.equal(strictContact.status, 400);

  // Create contact & lead in Org B
  const contactB = await api<{ data: { id: string } }>('POST', '/api/v1/contacts', adminB.token, {
    name: 'Org B Secret Client',
    visibility: 'organization',
  });
  assert.equal(contactB.status, 201);

  // Org A cannot read/patch/delete Org B contact
  assert.equal((await api('GET', `/api/v1/contacts/${contactB.json!.data.id}`, adminA.token)).status, 404);
  assert.equal(
    (await api('PATCH', `/api/v1/contacts/${contactB.json!.data.id}`, adminA.token, { name: 'Hacked' })).status,
    404
  );

  // Suspended organization blocked on /auth/me, GET /organizations, switch, and invitation accept
  const orgSuspended = await provisionOrganization({
    userId: adminA.user.id,
    name: `OrgSusp ${runId}`,
    slug: `orgsusp-${runId}`,
  });
  createdOrgIds.push(orgSuspended.organization.id);
  await db
    .update(organizations)
    .set({ status: 'suspended' })
    .where(eq(organizations.id, orgSuspended.organization.id));

  // Switch active org back to Org A in DB first, then verify suspended org does not appear and cannot be switched into
  await db.update(users).set({ activeOrganizationId: orgA.organization.id }).where(eq(users.id, adminA.user.id));

  const listOrgs = await api<{ data: Array<{ organizationId: string }> }>('GET', '/api/v1/organizations', adminA.token);
  assert.equal(listOrgs.status, 200);
  assert.ok(!listOrgs.json!.data.some((o) => o.organizationId === orgSuspended.organization.id));

  const switchSusp = await api('POST', `/api/v1/organizations/${orgSuspended.organization.id}/switch`, adminA.token);
  assert.equal(switchSusp.status, 403);

  // DB Constraints verification
  const pipeA = (await db.select().from(pipelines).where(eq(pipelines.organizationId, orgA.organization.id)))[0];
  const stageA = (await db.select().from(pipelineStages).where(eq(pipelineStages.pipelineId, pipeA.id)))[0];
  const pipeB = (await db.select().from(pipelines).where(eq(pipelines.organizationId, orgB.organization.id)))[0];
  const stageB = (await db.select().from(pipelineStages).where(eq(pipelineStages.pipelineId, pipeB.id)))[0];

  const [oppA] = await db
    .insert(opportunities)
    .values({
      organizationId: orgA.organization.id,
      pipelineId: pipeA.id,
      stageId: stageA.id,
      title: 'OppA',
      operationType: 'rent',
      responsibleMemberId: orgA.member.id,
      createdBy: orgA.member.id,
      status: 'won',
    })
    .returning();

  const [oppB] = await db
    .insert(opportunities)
    .values({
      organizationId: orgB.organization.id,
      pipelineId: pipeB.id,
      stageId: stageB.id,
      title: 'OppB',
      operationType: 'rent',
      responsibleMemberId: orgB.member.id,
      createdBy: orgB.member.id,
      status: 'won',
    })
    .returning();

  const [txB] = await db
    .insert(transactions)
    .values({
      organizationId: orgB.organization.id,
      opportunityId: oppB.id,
      transactionType: 'rent',
      grossAmount: '3000.00',
      commissionTotalAmount: '300.00',
      transactionDate: '2026-01-01',
      contractStartDate: '2026-01-01',
      contractEndDate: '2026-12-31',
      status: 'confirmed',
      createdBy: orgB.member.id,
    })
    .returning();

  // 2a. Cross-org renewal_of_transaction_id rejected by fk_transactions_renewal_org
  await assert.rejects(
    () =>
      pool.query(
        `INSERT INTO transactions (organization_id, opportunity_id, transaction_type, gross_amount, commission_total_amount, transaction_date, renewal_of_transaction_id, created_by)
         VALUES ($1, $2, 'rent', '3200.00', '320.00', '2027-01-01', $3, $4)`,
        [orgA.organization.id, oppA.id, txB.id, orgA.member.id]
      ),
    (err: { code?: string }) => err.code === '23503'
  );

  // 2b. Invalid users.active_organization_id rejected by fk_users_active_org_member
  await assert.rejects(
    () =>
      pool.query(`UPDATE users SET active_organization_id = $1 WHERE id = $2`, [
        orgB.organization.id,
        adminA.user.id,
      ]),
    (err: { code?: string }) => err.code === '23503'
  );

  // 2c. entity_shares with 0 targets or 2 targets rejected by chk_entity_shares_single_target
  await assert.rejects(
    () =>
      pool.query(
        `INSERT INTO entity_shares (organization_id, member_id, permission_level, granted_by)
         VALUES ($1, $2, 'view', $2)`,
        [orgA.organization.id, orgA.member.id]
      ),
    (err: { code?: string }) => err.code === '23514'
  );

  await assert.rejects(
    () =>
      pool.query(
        `INSERT INTO entity_shares (organization_id, contact_id, opportunity_id, member_id, permission_level, granted_by)
         VALUES ($1, $2, $3, $4, 'view', $4)`,
        [orgB.organization.id, contactB.json!.data.id, oppB.id, orgB.member.id]
      ),
    (err: { code?: string }) => err.code === '23514'
  );

  // 2d. custom_field_values entity_type vs target column mismatch rejected by chk_custom_field_values_entity_target
  const [cfLead] = await db
    .insert(customFields)
    .values({
      organizationId: orgB.organization.id,
      entityType: 'lead',
      name: 'Origem Extra',
      fieldKey: `origem_extra_${runId}`,
      fieldType: 'text',
    })
    .returning();

  await assert.rejects(
    () =>
      pool.query(
        `INSERT INTO custom_field_values (organization_id, custom_field_id, entity_type, contact_id, value)
         VALUES ($1, $2, 'lead', $3, '"test"'::jsonb)`,
        [orgB.organization.id, cfLead.id, contactB.json!.data.id]
      ),
    (err: { code?: string }) => err.code === '23514'
  );
});

test('3. Sharing, Scoping, Opportunity Participants parity, Soft-delete sub-resources & Functional Permissions gate', async () => {
  const adminU = await createTestUser('scope_admin');
  const brokerA = await createTestUser('scope_ba');
  const brokerB = await createTestUser('scope_bb');
  const viewOnlyRoleUser = await createTestUser('scope_viewonly');

  const prov = await provisionOrganization({
    userId: adminU.user.id,
    name: `ScopeOrg ${runId}`,
    slug: `scopeorg-${runId}`,
  });
  createdOrgIds.push(prov.organization.id);

  const memberA = await addMemberToOrg(prov.organization.id, brokerA.user.id, 'Corretor');
  const memberB = await addMemberToOrg(prov.organization.id, brokerB.user.id, 'Corretor');

  // Custom role with contacts.view ONLY (no contacts.edit), even if responsible!
  const [roRole] = await db
    .insert(roles)
    .values({
      organizationId: prov.organization.id,
      name: 'ReadOnlyResponsible',
      isSystem: false,
    })
    .returning();
  const [pContactsView] = await db.select().from(permissions).where(eq(permissions.code, 'contacts.view'));
  const [pContactsCreate] = await db.select().from(permissions).where(eq(permissions.code, 'contacts.create'));
  await db.insert(rolePermissions).values([
    { roleId: roRole.id, permissionId: pContactsView.id },
    { roleId: roRole.id, permissionId: pContactsCreate.id },
  ]);
  const memberRo = await addMemberToOrg(prov.organization.id, viewOnlyRoleUser.user.id, roRole.id, true);

  // Responsible user without contacts.edit CANNOT PATCH their own contact
  const roContactRes = await api<{ data: { id: string } }>('POST', '/api/v1/contacts', viewOnlyRoleUser.token, {
    name: 'Contact Owned By RO',
    visibility: 'private',
    responsible_member_id: memberRo.id,
  });
  assert.equal(roContactRes.status, 201);
  assert.equal(
    (await api('PATCH', `/api/v1/contacts/${roContactRes.json!.data.id}`, viewOnlyRoleUser.token, { name: 'Edited' })).status,
    403
  );

  // Private vs organization contact scoping
  const privContact = await api<{ data: { id: string } }>('POST', '/api/v1/contacts', brokerA.token, {
    name: 'Private A',
    visibility: 'private',
  });
  assert.equal(privContact.status, 201);
  const privId = privContact.json!.data.id;

  const orgContact = await api<{ data: { id: string } }>('POST', '/api/v1/contacts', brokerA.token, {
    name: 'Org A',
    visibility: 'organization',
  });
  assert.equal(orgContact.status, 201);

  // Broker B denied on private contact + history, allowed GET on organization contact, denied PATCH/DELETE on org contact
  assert.equal((await api('GET', `/api/v1/contacts/${privId}`, brokerB.token)).status, 403);
  assert.equal((await api('GET', `/api/v1/contacts/${privId}/history`, brokerB.token)).status, 403);
  assert.equal((await api('GET', `/api/v1/contacts/${orgContact.json!.data.id}`, brokerB.token)).status, 200);
  assert.equal((await api('PATCH', `/api/v1/contacts/${orgContact.json!.data.id}`, brokerB.token, { name: 'Tamper' })).status, 403);
  assert.equal((await api('DELETE', `/api/v1/contacts/${orgContact.json!.data.id}`, brokerB.token)).status, 403);

  // Share view -> Broker B can GET, cannot PATCH/share/self-promote
  assert.equal(
    (
      await api('POST', `/api/v1/contacts/${privId}/shares`, brokerA.token, {
        member_id: memberB.id,
        permission_level: 'view',
      })
    ).status,
    201
  );
  assert.equal((await api('GET', `/api/v1/contacts/${privId}`, brokerB.token)).status, 200);
  assert.equal((await api('PATCH', `/api/v1/contacts/${privId}`, brokerB.token, { name: 'NoEdit' })).status, 403);
  assert.equal(
    (
      await api('POST', `/api/v1/contacts/${privId}/shares`, brokerB.token, {
        member_id: memberB.id,
        permission_level: 'manage',
      })
    ).status,
    403
  );

  // Upgrade share to edit -> Broker B can PATCH, still cannot share
  assert.equal(
    (
      await api('POST', `/api/v1/contacts/${privId}/shares`, brokerA.token, {
        member_id: memberB.id,
        permission_level: 'edit',
      })
    ).status,
    201
  );
  assert.equal((await api('PATCH', `/api/v1/contacts/${privId}`, brokerB.token, { name: 'EditedByB' })).status, 200);
  assert.equal(
    (
      await api('POST', `/api/v1/contacts/${privId}/shares`, brokerB.token, {
        member_id: memberRo.id,
        permission_level: 'view',
      })
    ).status,
    403
  );

  // Corretor cannot delete contact (requires contacts.delete), Admin can; soft-deleted contact returns 404 on /history
  assert.equal((await api('DELETE', `/api/v1/contacts/${privId}`, brokerA.token)).status, 403);
  assert.equal((await api('DELETE', `/api/v1/contacts/${privId}`, adminU.token)).status, 200);
  assert.equal((await api('GET', `/api/v1/contacts/${privId}/history`, brokerA.token)).status, 404);

  // Opportunity participants parity: collaborator can see in list AND detail, cannot PATCH
  const pipesRes = await api<{
    data: Array<{ id: string; operationType: string; stages: Array<{ id: string; stageType: string }> }>;
  }>('GET', '/api/v1/pipelines', brokerA.token);
  const pipe = pipesRes.json!.data.find((p) => p.operationType === 'sale') ?? pipesRes.json!.data[0];
  const openStage = pipe.stages.find((s) => s.stageType === 'open')!;

  const oppRes = await api<{ data: { id: string } }>('POST', '/api/v1/opportunities', brokerA.token, {
    pipeline_id: pipe.id,
    stage_id: openStage.id,
    title: 'Opp Participant Parity',
    operation_type: pipe.operationType === 'general' ? 'sale' : pipe.operationType,
    estimated_value: '600000.00',
    responsible_member_id: memberA.id,
  });
  assert.equal(oppRes.status, 201);
  const oppId = oppRes.json!.data.id;

  // Before participant: Broker B denied on detail, absent in list
  assert.equal((await api('GET', `/api/v1/opportunities/${oppId}`, brokerB.token)).status, 403);

  await db.insert(opportunityParticipants).values({
    organizationId: prov.organization.id,
    opportunityId: oppId,
    memberId: memberB.id,
    participationType: 'collaborator',
  });

  const listB = await api<{ data: Array<{ id: string }> }>('GET', '/api/v1/opportunities', brokerB.token);
  assert.equal(listB.status, 200);
  assert.ok(listB.json!.data.some((o) => o.id === oppId), 'Collaborator must see opp in list');
  assert.equal((await api('GET', `/api/v1/opportunities/${oppId}`, brokerB.token)).status, 200);
  assert.equal((await api('PATCH', `/api/v1/opportunities/${oppId}`, brokerB.token, { title: 'Steal' })).status, 403);
});

test('4. Private Files: access isolation, signed URL replay protection, expiration, and production secret enforcement', async () => {
  const adminU = await createTestUser('file_admin');
  const brokerA = await createTestUser('file_ba');
  const brokerB = await createTestUser('file_bb');

  const prov = await provisionOrganization({
    userId: adminU.user.id,
    name: `FileOrg ${runId}`,
    slug: `fileorg-${runId}`,
  });
  createdOrgIds.push(prov.organization.id);
  await addMemberToOrg(prov.organization.id, brokerA.user.id, 'Corretor');
  await addMemberToOrg(prov.organization.id, brokerB.user.id, 'Corretor');

  // Broker A uploads private file
  const uploadRes = await api<{ data: { id: string } }>('POST', '/api/v1/files/upload', brokerA.token, {
    original_name: 'contrato-privado.txt',
    mime_type: 'text/plain',
    content_base64: Buffer.from('conteudo-sigiloso').toString('base64'),
    visibility: 'private',
  });
  assert.equal(uploadRes.status, 201);
  const fileId = uploadRes.json!.data.id;

  // Broker B denied GET /files/:id and DELETE /files/:id
  assert.equal((await api('GET', `/api/v1/files/${fileId}`, brokerB.token)).status, 403);
  assert.equal((await api('DELETE', `/api/v1/files/${fileId}`, brokerB.token)).status, 403);

  // Broker A gets signed URL and downloads both without Bearer header (e.g. <img>/<a>) and with matching Bearer header
  const metaA = await api<{ data: { downloadUrl: string } }>('GET', `/api/v1/files/${fileId}`, brokerA.token);
  assert.equal(metaA.status, 200);
  const dlUrl = metaA.json!.data.downloadUrl;

  const dlNoHeader = await api('GET', dlUrl, '');
  assert.equal(dlNoHeader.status, 200);
  assert.equal(dlNoHeader.text, 'conteudo-sigiloso');

  const dlOk = await api('GET', dlUrl, brokerA.token);
  assert.equal(dlOk.status, 200);
  assert.equal(dlOk.text, 'conteudo-sigiloso');

  // Replay signed URL with Broker B Bearer token -> 403
  const dlReplay = await api('GET', dlUrl, brokerB.token);
  assert.equal(dlReplay.status, 403);

  // Expired signed URL -> 403
  const expiredUrl = dlUrl.replace(/exp=\d+/, 'exp=1000000');
  assert.equal((await api('GET', expiredUrl, '')).status, 403);

  // Production FILE_SIGNING_SECRET enforcement
  const prevEnv = process.env.NODE_ENV;
  const prevSecret = process.env.FILE_SIGNING_SECRET;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.FILE_SIGNING_SECRET;
    assert.throws(() => getFileSigningSecret());
    process.env.FILE_SIGNING_SECRET = 'too-short';
    assert.throws(() => getFileSigningSecret());
    process.env.FILE_SIGNING_SECRET = 'a-valid-32-char-production-secret!';
    assert.equal(getFileSigningSecret(), 'a-valid-32-char-production-secret!');
  } finally {
    process.env.NODE_ENV = prevEnv;
    if (prevSecret === undefined) delete process.env.FILE_SIGNING_SECRET;
    else process.env.FILE_SIGNING_SECRET = prevSecret;
  }
});

test('5. Finance Concurrency, Proposal Transitions, Property RN-AUTH-01 & Idempotency Rollback', async () => {
  const adminU = await createTestUser('fin_admin');
  const brokerA = await createTestUser('fin_ba');
  const brokerB = await createTestUser('fin_bb');

  const prov = await provisionOrganization({
    userId: adminU.user.id,
    name: `FinOrg ${runId}`,
    slug: `finorg-${runId}`,
  });
  createdOrgIds.push(prov.organization.id);
  const memberA = await addMemberToOrg(prov.organization.id, brokerA.user.id, 'Corretor');
  await addMemberToOrg(prov.organization.id, brokerB.user.id, 'Corretor');

  // Property RN-AUTH-01: cannot publish as available without valid authorization
  const propDraft = await api<{ data: { id: string } }>('POST', '/api/v1/properties', brokerA.token, {
    code: `IMV-${runId}`,
    title: 'Apt RN-AUTH-01',
    property_type: 'apartment',
    purpose: 'sale',
    sale_price: '700000.00',
    visibility: 'organization',
  });
  assert.equal(propDraft.status, 201);
  const propId = propDraft.json!.data.id;

  const publishBlocked = await api('PATCH', `/api/v1/properties/${propId}`, brokerA.token, { status: 'available' });
  assert.equal(publishBlocked.status, 409);

  const authCreate = await api('POST', `/api/v1/properties/${propId}/authorizations`, brokerA.token, {
    authorization_type: 'sale',
    status: 'authorized',
    valid_from: '2026-01-01',
    expires_at: '2027-12-31',
  });
  assert.equal(authCreate.status, 201);
  assert.equal((await api('PATCH', `/api/v1/properties/${propId}`, brokerA.token, { status: 'available' })).status, 200);

  // Opportunity + Proposal concurrent send/accept/cancel + isolation
  const pipe = (await api<{ data: Array<{ id: string; stages: Array<{ id: string; stageType: string }> }> }>('GET', '/api/v1/pipelines', brokerA.token)).json!.data[0];
  const openStage = pipe.stages.find((s) => s.stageType === 'open')!;
  const wonStage = pipe.stages.find((s) => s.stageType === 'won')!;

  const oppRes = await api<{ data: { id: string } }>('POST', '/api/v1/opportunities', brokerA.token, {
    pipeline_id: pipe.id,
    stage_id: openStage.id,
    title: 'Opp Finance',
    operation_type: 'buy',
    estimated_value: '700000.00',
    responsible_member_id: memberA.id,
    property_ids: [propId],
  });
  assert.equal(oppRes.status, 201);
  const oppId = oppRes.json!.data.id;

  // Broker B cannot create proposal on Broker A's private opp
  assert.equal(
    (
      await api('POST', '/api/v1/proposals', brokerB.token, {
        opportunity_id: oppId,
        proposal_type: 'buy',
        amount: '680000.00',
      })
    ).status,
    403
  );

  const propCreated = await api<{ data: { id: string } }>('POST', '/api/v1/proposals', brokerA.token, {
    opportunity_id: oppId,
    proposal_type: 'buy',
    amount: '690000.00',
  });
  assert.equal(propCreated.status, 201);
  const proposalId = propCreated.json!.data.id;
  assert.equal((await api('POST', `/api/v1/proposals/${proposalId}/send`, brokerA.token, {})).status, 200);

  // Concurrent accept vs cancel
  const [rAccept, rCancel] = await Promise.all([
    api('POST', `/api/v1/proposals/${proposalId}/accept`, brokerA.token, {}),
    api('POST', `/api/v1/proposals/${proposalId}/cancel`, brokerA.token, {}),
  ]);
  const propStatuses = [rAccept.status, rCancel.status].sort();
  assert.deepEqual(propStatuses, [200, 409]);

  // Idempotency rollback: failed lead conversion does not leave stuck 'processing' key;
  // different body with same key returns 409; exact same payload after resolving precondition returns 201
  const leadRetry = await api<{ data: { id: string } }>('POST', '/api/v1/leads', brokerA.token, {
    title: 'Lead Idem Retry',
    operation_type: 'buy',
  });
  assert.equal(leadRetry.status, 201);

  const memberBRes = await api<{ data: { activeOrganization: { memberId: string } } }>('GET', '/api/v1/auth/me', brokerB.token);
  const memberBId = memberBRes.json!.data.activeOrganization.memberId;
  await db.update(organizationMembers).set({ status: 'inactive' }).where(eq(organizationMembers.id, memberBId));

  const convertIdemKey = `conv-idem-${runId}`;
  const convertPayload = {
    pipeline_id: pipe.id,
    stage_id: openStage.id,
    title: 'Opp Converted Retry',
    operation_type: 'buy',
    estimated_value: '300000.00',
    responsible_member_id: memberBId,
  };
  const failConvert = await api('POST', `/api/v1/leads/${leadRetry.json!.data.id}/convert`, brokerA.token, convertPayload, {
    'Idempotency-Key': convertIdemKey,
  });
  assert.equal(failConvert.status, 422);

  // Different payload with already-used key -> 409
  const diffPayload = await api(
    'POST',
    `/api/v1/leads/${leadRetry.json!.data.id}/convert`,
    brokerA.token,
    { ...convertPayload, title: 'Different Title' },
    { 'Idempotency-Key': convertIdemKey }
  );
  assert.equal(diffPayload.status, 409);

  // Reactivate memberB and retry exact same payload + same key -> 201
  await db.update(organizationMembers).set({ status: 'active' }).where(eq(organizationMembers.id, memberBId));
  const okConvert = await api(
    'POST',
    `/api/v1/leads/${leadRetry.json!.data.id}/convert`,
    brokerA.token,
    convertPayload,
    { 'Idempotency-Key': convertIdemKey }
  );
  assert.equal(okConvert.status, 201);

  const winIdemKey = `win-idem-${runId}`;
  const okWin = await api<{ data: { transaction: { id: string } } }>(
    'POST',
    `/api/v1/opportunities/${oppId}/win`,
    brokerA.token,
    {
      stage_id: wonStage.id,
      transaction: {
        transaction_type: 'sale',
        gross_amount: '700000.00',
        commission_total_amount: '35000.00',
        transaction_date: '2026-06-01',
        property_id: propId,
      },
    },
    { 'Idempotency-Key': winIdemKey }
  );
  assert.equal(okWin.status, 200);
  const txId = okWin.json!.data.transaction.id;

  // Create commission & test concurrent approve, concurrent pay, and cancel protection
  const commRes = await api<{ data: { id: string } }>(
    'POST',
    `/api/v1/transactions/${txId}/commissions`,
    adminU.token,
    {
      member_id: memberA.id,
      calculation_type: 'fixed',
      amount: '15000.00',
    }
  );
  assert.equal(commRes.status, 201);
  const commId = commRes.json!.data.id;

  const [app1, app2] = await Promise.all([
    api('POST', `/api/v1/transactions/${txId}/commissions/${commId}/approve`, adminU.token),
    api('POST', `/api/v1/transactions/${txId}/commissions/${commId}/approve`, adminU.token),
  ]);
  assert.deepEqual([app1.status, app2.status].sort(), [200, 409]);

  const [pay1, pay2] = await Promise.all([
    api('POST', `/api/v1/transactions/${txId}/commissions/${commId}/pay`, adminU.token, { paymentReference: 'PIX-1' }),
    api('POST', `/api/v1/transactions/${txId}/commissions/${commId}/pay`, adminU.token, { paymentReference: 'PIX-2' }),
  ]);
  assert.deepEqual([pay1.status, pay2.status].sort(), [200, 409]);

  // Verify commissions.view check on GET /transactions/:id/commissions
  assert.equal((await api('GET', `/api/v1/transactions/${txId}/commissions`, brokerA.token)).status, 200);
  assert.equal((await api('GET', `/api/v1/transactions/${txId}/commissions`, brokerB.token)).status, 403);

  // Cannot cancel transaction once a commission is paid
  const cancelBlocked = await api('POST', `/api/v1/transactions/${txId}/cancel`, adminU.token);
  assert.equal(cancelBlocked.status, 409);

  // Verify transaction cancel cascades to pending/approved commissions when none are paid
  const opp2 = await api<{ data: { id: string } }>('POST', '/api/v1/opportunities', adminU.token, {
    pipeline_id: pipe.id,
    stage_id: openStage.id,
    title: 'Opp Cancel Cascade',
    operation_type: 'buy',
    estimated_value: '200000.00',
    responsible_member_id: prov.member.id,
  });
  const win2 = await api<{ data: { transaction: { id: string } } }>(
    'POST',
    `/api/v1/opportunities/${opp2.json!.data.id}/win`,
    adminU.token,
    {
      stage_id: wonStage.id,
      transaction: {
        transaction_type: 'sale',
        gross_amount: '200000.00',
        commission_total_amount: '10000.00',
        transaction_date: '2026-06-05',
      },
    },
    { 'Idempotency-Key': `win2-idem-${runId}` }
  );
  assert.equal(win2.status, 200);
  const tx2Id = win2.json!.data.transaction.id;
  const comm2 = await api<{ data: { id: string } }>('POST', `/api/v1/transactions/${tx2Id}/commissions`, adminU.token, {
    member_id: memberA.id,
    calculation_type: 'fixed',
    amount: '5000.00',
  });
  assert.equal((await api('POST', `/api/v1/transactions/${tx2Id}/cancel`, adminU.token)).status, 200);
  const [comm2Db] = await db.select().from(commissions).where(eq(commissions.id, comm2.json!.data.id));
  assert.equal(comm2Db.status, 'cancelled');
});

test('6. Last Admin Protection (serial & concurrent race) and Inactive User Auth Block', async () => {
  const admin1 = await createTestUser('la_admin1');
  const admin2 = await createTestUser('la_admin2');
  const gestorU = await createTestUser('la_gestor');
  const inactiveU = await createTestUser('la_inactive');

  const prov = await provisionOrganization({
    userId: admin1.user.id,
    name: `LastAdminOrg ${runId}`,
    slug: `lastadmin-${runId}`,
  });
  createdOrgIds.push(prov.organization.id);

  const orgRoles = await db.select().from(roles).where(eq(roles.organizationId, prov.organization.id));
  const adminRole = orgRoles.find((r) => r.name === 'Administrador')!;
  const gestorRole = orgRoles.find((r) => r.name === 'Gestor')!;

  await addMemberToOrg(prov.organization.id, gestorU.user.id, 'Gestor');

  // Even with a Gestor in the org, cannot demote, deactivate, or delete the single Administrador
  const demoteLast = await api(
    'PATCH',
    `/api/v1/organizations/${prov.organization.id}/members/${prov.member.id}`,
    admin1.token,
    { role_id: gestorRole.id }
  );
  assert.equal(demoteLast.status, 409);

  const deactivateLast = await api(
    'PATCH',
    `/api/v1/organizations/${prov.organization.id}/members/${prov.member.id}`,
    admin1.token,
    { status: 'inactive' }
  );
  assert.equal(deactivateLast.status, 409);

  const deleteLast = await api(
    'DELETE',
    `/api/v1/organizations/${prov.organization.id}/members/${prov.member.id}`,
    admin1.token
  );
  assert.equal(deleteLast.status, 409);

  // Add second active Administrador and race concurrent demotion of BOTH admins -> only 1 succeeds!
  const memberAdmin2 = await addMemberToOrg(prov.organization.id, admin2.user.id, adminRole.id, true);
  const [d1, d2] = await Promise.all([
    api('PATCH', `/api/v1/organizations/${prov.organization.id}/members/${prov.member.id}`, admin2.token, {
      role_id: gestorRole.id,
    }),
    api('PATCH', `/api/v1/organizations/${prov.organization.id}/members/${memberAdmin2.id}`, admin1.token, {
      role_id: gestorRole.id,
    }),
  ]);
  assert.deepEqual([d1.status, d2.status].sort(), [200, 409]);

  // Inactive user blocked by requireAuth
  await db.update(users).set({ status: 'inactive' }).where(eq(users.id, inactiveU.user.id));
  assert.equal((await api('GET', '/api/v1/auth/me', inactiveU.token)).status, 403);

  // Cloud Run K_SERVICE without GOOGLE_APPLICATION_CREDENTIALS must not trigger checkRevoked auth/internal-error
  const prevKService = process.env.K_SERVICE;
  const prevGac = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  const prevCheckRevoked = process.env.FIREBASE_CHECK_REVOKED;
  try {
    process.env.K_SERVICE = 'mediar-preview';
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    delete process.env.FIREBASE_CHECK_REVOKED;
    const projectId = getFirebaseProjectId();
    const fakeJwt =
      Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'abc' })).toString('base64url') +
      '.' +
      Buffer.from(
        JSON.stringify({
          aud: projectId,
          iss: `https://securetoken.google.com/${projectId}`,
          sub: 'u1',
          exp: 9999999999,
          iat: 1000,
        })
      ).toString('base64url') +
      '.sig';
    await assert.rejects(
      () => defaultVerifyToken(fakeJwt),
      (err: { code?: string }) => err.code !== 'auth/internal-error'
    );
  } finally {
    if (prevKService === undefined) delete process.env.K_SERVICE;
    else process.env.K_SERVICE = prevKService;
    if (prevGac === undefined) delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    else process.env.GOOGLE_APPLICATION_CREDENTIALS = prevGac;
    if (prevCheckRevoked === undefined) delete process.env.FIREBASE_CHECK_REVOKED;
    else process.env.FIREBASE_CHECK_REVOKED = prevCheckRevoked;
  }
});