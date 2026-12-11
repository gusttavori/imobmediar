import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  organizations,
  roles,
  permissions,
  rolePermissions,
  organizationMembers,
  users,
  leadSources,
  pipelines,
  pipelineStages,
  contacts,
  contactRoles,
  properties,
  propertyOwners,
  propertySources,
  propertyAuthorizations,
  propertyMedia,
  leads,
  leadStatusHistory,
  opportunities,
  opportunityContacts,
  opportunityProperties,
  opportunityStageHistory,
  activities,
  visits,
  interactions,
  notifications,
} from '../../db/schema.ts';

export const ALL_PERMISSION_CODES = [
  'dashboard.view',
  'contacts.view',
  'contacts.create',
  'contacts.edit',
  'contacts.delete',
  'leads.view',
  'leads.create',
  'leads.edit',
  'leads.delete',
  'leads.convert',
  'leads.import',
  'properties.view',
  'properties.create',
  'properties.edit',
  'properties.delete',
  'files.manage',
  'pipelines.manage',
  'opportunities.view',
  'opportunities.create',
  'opportunities.edit',
  'opportunities.move_stage',
  'opportunities.win',
  'opportunities.lose',
  'activities.view',
  'activities.manage',
  'visits.view',
  'visits.manage',
  'interactions.create',
  'proposals.view',
  'proposals.manage',
  'transactions.view',
  'transactions.manage',
  'commissions.view',
  'commissions.manage',
  'reports.view',
  'members.manage',
  'settings.manage',
] as const;

export const DEFAULT_ROLE_DEFINITIONS: Array<{
  name: 'Administrador' | 'Gestor' | 'Corretor' | 'Assistente';
  description: string;
  codes: string[];
}> = [
  {
    name: 'Administrador',
    description: 'Acesso completo à organização, equipe, configurações e módulos comerciais.',
    codes: [...ALL_PERMISSION_CODES],
  },
  {
    name: 'Gestor',
    description: 'Gestão comercial, equipe, funis, aprovações e relatórios.',
    codes: ALL_PERMISSION_CODES.filter((c) => c !== 'settings.manage'),
  },
  {
    name: 'Corretor',
    description: 'Atendimento de leads, contatos, carteira de imóveis, oportunidades e agenda.',
    codes: [
      'dashboard.view',
      'contacts.view',
      'contacts.create',
      'contacts.edit',
      'leads.view',
      'leads.create',
      'leads.edit',
      'leads.convert',
      'properties.view',
      'properties.create',
      'properties.edit',
      'files.manage',
      'opportunities.view',
      'opportunities.create',
      'opportunities.edit',
      'opportunities.move_stage',
      'opportunities.win',
      'opportunities.lose',
      'activities.view',
      'activities.manage',
      'visits.view',
      'visits.manage',
      'interactions.create',
      'proposals.view',
      'proposals.manage',
      'transactions.view',
      'commissions.view',
    ],
  },
  {
    name: 'Assistente',
    description: 'Apoio operacional em cadastros, agenda e recepção de leads.',
    codes: [
      'dashboard.view',
      'contacts.view',
      'contacts.create',
      'leads.view',
      'leads.create',
      'properties.view',
      'opportunities.view',
      'activities.view',
      'activities.manage',
      'visits.view',
      'visits.manage',
      'interactions.create',
    ],
  },
];

type DbLike = Pick<typeof db, 'insert' | 'select'>;

export async function syncRbacPermissions(
  options: { organizationId?: string } = {},
  executor?: DbLike
): Promise<{ permissionCount: number; syncedRoleCount: number; insertedAssignments: number }> {
  const run = async (exec: DbLike) => {
    await exec
      .insert(permissions)
      .values(ALL_PERMISSION_CODES.map((code) => ({ code, description: code })))
      .onConflictDoNothing();

    const permRows = await exec
      .select()
      .from(permissions)
      .where(inArray(permissions.code, [...ALL_PERMISSION_CODES]));
    const permByCode = new Map(permRows.map((p) => [p.code, p.id]));

    const systemNames = DEFAULT_ROLE_DEFINITIONS.map((d) => d.name);
    const roleConds = [eq(roles.isSystem, true), inArray(roles.name, systemNames)];
    if (options.organizationId) {
      roleConds.push(eq(roles.organizationId, options.organizationId));
    }

    const existingSystemRoles = await exec
      .select()
      .from(roles)
      .where(and(...roleConds));

    const defByName = new Map(DEFAULT_ROLE_DEFINITIONS.map((d) => [d.name, d.codes]));
    let insertedAssignments = 0;

    for (const role of existingSystemRoles) {
      const codes = defByName.get(role.name as (typeof DEFAULT_ROLE_DEFINITIONS)[number]['name']);
      if (!codes) continue;
      const values = codes
        .map((code) => permByCode.get(code))
        .filter((pid): pid is string => Boolean(pid))
        .map((permissionId) => ({ roleId: role.id, permissionId }));

      if (values.length > 0) {
        const inserted = await exec
          .insert(rolePermissions)
          .values(values)
          .onConflictDoNothing()
          .returning({ roleId: rolePermissions.roleId });
        insertedAssignments += inserted.length;
      }
    }

    return {
      permissionCount: permRows.length,
      syncedRoleCount: existingSystemRoles.length,
      insertedAssignments,
    };
  };

  if (executor) {
    return run(executor);
  }
  return db.transaction(async (tx) => run(tx));
}

function slugify(name: string): string {
  const base = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  const suffix = Math.random().toString(36).slice(2, 7);
  return `${base || 'org'}-${suffix}`;
}

export async function provisionOrganization(
  params: {
    userId: string;
    name: string;
    slug?: string;
    document?: string | null;
    email?: string | null;
    phone?: string | null;
    seedSampleData?: boolean;
  },
  existingTx?: Parameters<Parameters<typeof db.transaction>[0]>[0]
) {
  const run = async (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => {
    const [org] = await tx
      .insert(organizations)
      .values({
        name: params.name,
        slug: params.slug ?? slugify(params.name),
        document: params.document ?? null,
        email: params.email ?? null,
        phone: params.phone ?? null,
        settings: {
          currency: 'BRL',
          timezone: 'America/Sao_Paulo',
          requirePropertyAuthorizationToPublish: true,
        },
      })
      .returning();

    // Ensure global permissions exist
    await tx
      .insert(permissions)
      .values(ALL_PERMISSION_CODES.map((code) => ({ code, description: code })))
      .onConflictDoNothing();

    const permRows = await tx
      .select()
      .from(permissions)
      .where(inArray(permissions.code, [...ALL_PERMISSION_CODES]));
    const permByCode = new Map(permRows.map((p) => [p.code, p.id]));

    let adminRoleId = '';
    for (const def of DEFAULT_ROLE_DEFINITIONS) {
      const [createdRole] = await tx
        .insert(roles)
        .values({
          organizationId: org.id,
          name: def.name,
          description: def.description,
          isSystem: true,
        })
        .returning();

      if (def.name === 'Administrador') {
        adminRoleId = createdRole.id;
      }

      const rpValues = def.codes
        .map((code) => permByCode.get(code))
        .filter((pid): pid is string => Boolean(pid))
        .map((permissionId) => ({ roleId: createdRole.id, permissionId }));

      if (rpValues.length > 0) {
        await tx.insert(rolePermissions).values(rpValues).onConflictDoNothing();
      }
    }

    const [member] = await tx
      .insert(organizationMembers)
      .values({
        organizationId: org.id,
        userId: params.userId,
        roleId: adminRoleId,
        status: 'active',
        joinedAt: new Date(),
      })
      .returning();

    await tx
      .update(users)
      .set({ activeOrganizationId: org.id })
      .where(inArray(users.id, [params.userId]));

    // Default lead sources
    const insertedSources = await tx
      .insert(leadSources)
      .values([
        { organizationId: org.id, name: 'WhatsApp Comercial', sourceType: 'whatsapp' },
        { organizationId: org.id, name: 'Instagram Direct', sourceType: 'instagram' },
        { organizationId: org.id, name: 'Indicação de Cliente', sourceType: 'referral' },
        { organizationId: org.id, name: 'Portal Imobiliário', sourceType: 'portal' },
        { organizationId: org.id, name: 'Site da Imobiliária', sourceType: 'website' },
        { organizationId: org.id, name: 'Carteira Própria', sourceType: 'internal_crm' },
      ])
      .returning();

    // Default pipelines (buy, sell, rent)
    const [buyPipeline] = await tx
      .insert(pipelines)
      .values({
        organizationId: org.id,
        name: 'Funil de Compra & Venda',
        operationType: 'buy',
        isDefault: true,
      })
      .returning();

    const [sellPipeline] = await tx
      .insert(pipelines)
      .values({
        organizationId: org.id,
        name: 'Funil de Captação & Venda',
        operationType: 'sell',
        isDefault: true,
      })
      .returning();

    const [rentPipeline] = await tx
      .insert(pipelines)
      .values({
        organizationId: org.id,
        name: 'Funil de Locação',
        operationType: 'rent',
        isDefault: true,
      })
      .returning();

    const buyStages = await tx
      .insert(pipelineStages)
      .values([
        { organizationId: org.id, pipelineId: buyPipeline.id, name: 'Qualificação', position: 0, stageType: 'open', color: '#0369A1' },
        { organizationId: org.id, pipelineId: buyPipeline.id, name: 'Visita Agendada', position: 1, stageType: 'open', color: '#2563EB' },
        { organizationId: org.id, pipelineId: buyPipeline.id, name: 'Proposta Enviada', position: 2, stageType: 'open', color: '#B45309' },
        { organizationId: org.id, pipelineId: buyPipeline.id, name: 'Negociação & Crédito', position: 3, stageType: 'open', color: '#7C3AED' },
        { organizationId: org.id, pipelineId: buyPipeline.id, name: 'Fechado Ganho', position: 4, stageType: 'won', color: '#15803D' },
        { organizationId: org.id, pipelineId: buyPipeline.id, name: 'Perdido', position: 5, stageType: 'lost', color: '#B91C1C' },
      ])
      .returning();

    await tx.insert(pipelineStages).values([
      { organizationId: org.id, pipelineId: sellPipeline.id, name: 'Estudo de Mercado', position: 0, stageType: 'open', color: '#0369A1' },
      { organizationId: org.id, pipelineId: sellPipeline.id, name: 'Captação Autorizada', position: 1, stageType: 'open', color: '#2563EB' },
      { organizationId: org.id, pipelineId: sellPipeline.id, name: 'Em Negociação', position: 2, stageType: 'open', color: '#B45309' },
      { organizationId: org.id, pipelineId: sellPipeline.id, name: 'Venda Concluída', position: 3, stageType: 'won', color: '#15803D' },
      { organizationId: org.id, pipelineId: sellPipeline.id, name: 'Desistência', position: 4, stageType: 'lost', color: '#B91C1C' },
    ]);

    const rentStages = await tx
      .insert(pipelineStages)
      .values([
        { organizationId: org.id, pipelineId: rentPipeline.id, name: 'Atendimento Inicial', position: 0, stageType: 'open', color: '#0369A1' },
        { organizationId: org.id, pipelineId: rentPipeline.id, name: 'Visita Realizada', position: 1, stageType: 'open', color: '#2563EB' },
        { organizationId: org.id, pipelineId: rentPipeline.id, name: 'Análise Cadastral', position: 2, stageType: 'open', color: '#B45309' },
        { organizationId: org.id, pipelineId: rentPipeline.id, name: 'Contrato Assinado', position: 3, stageType: 'won', color: '#15803D' },
        { organizationId: org.id, pipelineId: rentPipeline.id, name: 'Perdido', position: 4, stageType: 'lost', color: '#B91C1C' },
      ])
      .returning();

    if (params.seedSampleData) {
      const [c1, c2, c3] = await tx
        .insert(contacts)
        .values([
          {
            organizationId: org.id,
            name: 'Marina Albuquerque',
            contactType: 'person',
            email: 'marina.albuquerque@exemplo.com.br',
            phone: '(11) 98842-1190',
            visibility: 'organization',
            responsibleMemberId: member.id,
            createdBy: member.id,
            notes: 'Proprietária de cobertura nos Jardins e investidora em lajes corporativas.',
          },
          {
            organizationId: org.id,
            name: 'Ricardo & Beatriz Vasconcelos',
            contactType: 'person',
            email: 'ricardo.vasconcelos@exemplo.com.br',
            phone: '(11) 97710-4402',
            visibility: 'organization',
            responsibleMemberId: member.id,
            createdBy: member.id,
            notes: 'Buscam apartamento de 3 suítes com boa iluminação natural e 2 vagas.',
          },
          {
            organizationId: org.id,
            name: 'Grupo Horizonte Arquitetura',
            contactType: 'company',
            document: '42.198.400/0001-12',
            email: 'expansao@grupohorizonte.com.br',
            phone: '(11) 3044-8910',
            visibility: 'organization',
            responsibleMemberId: member.id,
            createdBy: member.id,
            notes: 'Procurando conjunto comercial de 180m² na região da Faria Lima / Vila Olímpia.',
          },
        ])
        .returning();

      await tx.insert(contactRoles).values([
        { contactId: c1.id, organizationId: org.id, role: 'owner' },
        { contactId: c2.id, organizationId: org.id, role: 'buyer' },
        { contactId: c3.id, organizationId: org.id, role: 'tenant' },
      ]);

      const [p1, p2, p3] = await tx
        .insert(properties)
        .values([
          {
            organizationId: org.id,
            code: 'IMB-101',
            title: 'Apartamento Panorama Jardins',
            description: 'Planta integrada com piso em travertino, marcenaria sob medida e vista aberta.',
            propertyType: 'Apartamento',
            purpose: 'sale',
            status: 'available',
            salePrice: '2850000.00',
            condominiumFee: '2450.00',
            iptuAmount: '980.00',
            builtArea: '198.00',
            bedrooms: 3,
            bathrooms: 4,
            suites: 3,
            parkingSpaces: 3,
            address: { street: 'Alameda Lorena', number: '1420', complement: 'Apto 121' },
            city: 'São Paulo',
            neighborhood: 'Jardins',
            state: 'SP',
            postalCode: '01424-001',
            visibility: 'organization',
            responsibleMemberId: member.id,
            createdBy: member.id,
          },
          {
            organizationId: org.id,
            code: 'IMB-102',
            title: 'Casa Contemporânea Jardim Europa',
            description: 'Residência térrea e superior com jardim tropical privativo, terraço gourmet e suíte master.',
            propertyType: 'Casa',
            purpose: 'sale_and_rent',
            status: 'negotiating',
            salePrice: '4900000.00',
            rentPrice: '22000.00',
            iptuAmount: '1650.00',
            builtArea: '340.00',
            landArea: '450.00',
            bedrooms: 4,
            bathrooms: 5,
            suites: 4,
            parkingSpaces: 4,
            address: { street: 'Rua Polônia', number: '318' },
            city: 'São Paulo',
            neighborhood: 'Jardim Europa',
            state: 'SP',
            postalCode: '01447-000',
            visibility: 'organization',
            responsibleMemberId: member.id,
            createdBy: member.id,
          },
          {
            organizationId: org.id,
            code: 'IMB-103',
            title: 'Conjunto Corporativo Faria Lima',
            description: 'Sala pronta com divisórias acústicas em vidro, forro ripado em carvalho e 2 salas de reunião.',
            propertyType: 'Comercial',
            purpose: 'rent',
            status: 'available',
            rentPrice: '18500.00',
            condominiumFee: '3100.00',
            iptuAmount: '1120.00',
            builtArea: '185.00',
            bathrooms: 3,
            parkingSpaces: 4,
            address: { street: 'Av. Brigadeiro Faria Lima', number: '3144', complement: 'Conj. 84' },
            city: 'São Paulo',
            neighborhood: 'Itaim Bibi',
            state: 'SP',
            postalCode: '01451-000',
            visibility: 'organization',
            responsibleMemberId: member.id,
            createdBy: member.id,
          },
        ])
        .returning();

      await tx.insert(propertyOwners).values([
        { organizationId: org.id, propertyId: p1.id, contactId: c1.id, ownershipPercentage: '100.00', isPrimary: true },
        { organizationId: org.id, propertyId: p2.id, contactId: c1.id, ownershipPercentage: '70.00', isPrimary: true },
        { organizationId: org.id, propertyId: p3.id, contactId: c1.id, ownershipPercentage: '100.00', isPrimary: true },
      ]);

      await tx.insert(propertySources).values([
        { organizationId: org.id, propertyId: p1.id, sourceType: 'direct_capture', sourceName: 'Captação Direta Proprietário' },
        { organizationId: org.id, propertyId: p2.id, sourceType: 'agency_catalog', sourceName: 'Carteira Interna' },
        { organizationId: org.id, propertyId: p3.id, sourceType: 'partner', sourceName: 'Parceria Itaim Corporate' },
      ]);

      await tx.insert(propertyAuthorizations).values([
        {
          organizationId: org.id,
          propertyId: p1.id,
          authorizationType: 'sale',
          status: 'authorized',
          authorizedByContactId: c1.id,
          validFrom: '2026-01-01',
          expiresAt: '2027-12-31',
          notes: 'Autorização assinada com exclusividade de 180 dias.',
        },
        {
          organizationId: org.id,
          propertyId: p2.id,
          authorizationType: 'sale_and_rent',
          status: 'authorized',
          authorizedByContactId: c1.id,
          validFrom: '2026-01-01',
          expiresAt: '2027-06-30',
        },
        {
          organizationId: org.id,
          propertyId: p3.id,
          authorizationType: 'rent',
          status: 'authorized',
          authorizedByContactId: c1.id,
          validFrom: '2026-01-01',
          expiresAt: '2027-12-31',
        },
      ]);

      await tx.insert(propertyMedia).values([
        {
          organizationId: org.id,
          propertyId: p1.id,
          staticUrl: '/src/assets/images/property_penthouse_living_1796606647746.jpg',
          mediaType: 'image',
          position: 0,
          isCover: true,
          uploadedBy: member.id,
        },
        {
          organizationId: org.id,
          propertyId: p2.id,
          staticUrl: '/src/assets/images/property_garden_house_1796606647148.jpg',
          mediaType: 'image',
          position: 0,
          isCover: true,
          uploadedBy: member.id,
        },
        {
          organizationId: org.id,
          propertyId: p3.id,
          staticUrl: '/src/assets/images/property_commercial_suite_1796606648369.jpg',
          mediaType: 'image',
          position: 0,
          isCover: true,
          uploadedBy: member.id,
        },
      ]);

      const [l1, l2] = await tx
        .insert(leads)
        .values([
          {
            organizationId: org.id,
            contactId: c2.id,
            sourceId: insertedSources[0].id,
            title: 'Busca Apartamento 3 Suítes — Jardins',
            description: 'Família com mudança prevista para o próximo trimestre; preferência por andar alto.',
            operationType: 'buy',
            propertyType: 'Apartamento',
            desiredLocation: { city: 'São Paulo', neighborhood: 'Jardins' },
            minPrice: '2200000.00',
            maxPrice: '3100000.00',
            status: 'qualified',
            priority: 'high',
            responsibleMemberId: member.id,
            createdBy: member.id,
          },
          {
            organizationId: org.id,
            contactId: c3.id,
            sourceId: insertedSources[2].id,
            title: 'Locação Laje Corporativa — Itaim / Faria Lima',
            description: 'Escritório de arquitetura precisa de 180m² prontos para 25 estações.',
            operationType: 'rent',
            propertyType: 'Comercial',
            desiredLocation: { city: 'São Paulo', neighborhood: 'Itaim Bibi' },
            minPrice: '15000.00',
            maxPrice: '22000.00',
            status: 'new',
            priority: 'urgent',
            responsibleMemberId: member.id,
            createdBy: member.id,
          },
        ])
        .returning();

      await tx.insert(leadStatusHistory).values([
        {
          organizationId: org.id,
          leadId: l1.id,
          previousStatus: null,
          newStatus: 'qualified',
          changedBy: member.id,
          reason: 'Qualificação inicial concluída em ligação.',
        },
        {
          organizationId: org.id,
          leadId: l2.id,
          previousStatus: null,
          newStatus: 'new',
          changedBy: member.id,
          reason: 'Lead recebido via indicação.',
        },
      ]);

      const [opp1, opp2] = await tx
        .insert(opportunities)
        .values([
          {
            organizationId: org.id,
            pipelineId: buyPipeline.id,
            stageId: buyStages[1].id,
            title: 'Venda Panorama Jardins — Família Vasconcelos',
            operationType: 'buy',
            estimatedValue: '2850000.00',
            probability: 55,
            expectedCloseDate: '2027-01-20',
            status: 'open',
            responsibleMemberId: member.id,
            createdBy: member.id,
          },
          {
            organizationId: org.id,
            pipelineId: rentPipeline.id,
            stageId: rentStages[2].id,
            title: 'Locação Conj. 84 — Grupo Horizonte',
            operationType: 'rent',
            estimatedValue: '18500.00',
            probability: 75,
            expectedCloseDate: '2026-12-18',
            status: 'open',
            responsibleMemberId: member.id,
            createdBy: member.id,
          },
        ])
        .returning();

      await tx.insert(opportunityContacts).values([
        { opportunityId: opp1.id, organizationId: org.id, contactId: c2.id, participationType: 'buyer' },
        { opportunityId: opp2.id, organizationId: org.id, contactId: c3.id, participationType: 'tenant' },
      ]);

      await tx.insert(opportunityProperties).values([
        { opportunityId: opp1.id, organizationId: org.id, propertyId: p1.id },
        { opportunityId: opp2.id, organizationId: org.id, propertyId: p3.id },
      ]);

      await tx.insert(opportunityStageHistory).values([
        {
          organizationId: org.id,
          opportunityId: opp1.id,
          pipelineId: buyPipeline.id,
          previousStageId: null,
          newStageId: buyStages[1].id,
          changedBy: member.id,
          notes: 'Segunda visita agendada com arquiteto do comprador.',
        },
        {
          organizationId: org.id,
          opportunityId: opp2.id,
          pipelineId: rentPipeline.id,
          previousStageId: null,
          newStageId: rentStages[2].id,
          changedBy: member.id,
          notes: 'Documentação enviada para análise jurídica.',
        },
      ]);

      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const laterToday = new Date(Date.now() + 3 * 60 * 60 * 1000);

      await tx.insert(activities).values([
        {
          organizationId: org.id,
          title: 'Confirmar documentação de crédito com Ricardo',
          description: 'Validar carta de aprovação bancária antes da apresentação de proposta.',
          activityType: 'call',
          status: 'pending',
          priority: 'high',
          dueAt: laterToday,
          responsibleMemberId: member.id,
          contactId: c2.id,
          opportunityId: opp1.id,
          propertyId: p1.id,
          createdBy: member.id,
        },
        {
          organizationId: org.id,
          title: 'Enviar minuta de locação ao Grupo Horizonte',
          description: 'Incluir cláusula de carência de 30 dias para adequação de layout.',
          activityType: 'document',
          status: 'pending',
          priority: 'normal',
          dueAt: tomorrow,
          responsibleMemberId: member.id,
          contactId: c3.id,
          opportunityId: opp2.id,
          propertyId: p3.id,
          createdBy: member.id,
        },
      ]);

      await tx.insert(visits).values([
        {
          organizationId: org.id,
          propertyId: p1.id,
          opportunityId: opp1.id,
          contactId: c2.id,
          responsibleMemberId: member.id,
          scheduledAt: tomorrow,
          durationMinutes: 45,
          status: 'scheduled',
          nextSteps: 'Apresentar planta elétrica e memorial de acabamentos.',
          createdBy: member.id,
        },
      ]);

      await tx.insert(interactions).values([
        {
          organizationId: org.id,
          contactId: c2.id,
          leadId: l1.id,
          opportunityId: opp1.id,
          interactionType: 'whatsapp',
          description: 'Cliente confirmou interesse no Apartamento Panorama Jardins e solicitou vistoria técnica.',
          createdBy: member.id,
        },
      ]);

      await tx.insert(notifications).values([
        {
          organizationId: org.id,
          memberId: member.id,
          title: 'Organização configurada',
          message: 'Carteira inicial, funis padrão e autorizações de imóveis prontos para operação.',
          notificationType: 'system',
          referenceType: 'organization',
          referenceId: org.id,
        },
      ]);
    }

    return { organization: org, member };
  };

  if (existingTx) {
    return run(existingTx);
  }
  return db.transaction(run);
}
