-- Documento 01 — DDL SQL completo
-- CRM Imobiliário | Versão 1.2.1 (correção de triggers updated_at)
-- PostgreSQL 15+
-- Stack de aplicação: Node.js + Express + pg
-- Estratégia: multi-tenant por organization_id, UUID, monólito modular.
--
-- IMPORTANTE:
-- 1. Executar em banco vazio de desenvolvimento.
-- 2. A aplicação deve definir organization_id a partir da sessão/membro autenticado.
-- 3. Regras que envolvem somatórios/concorrência exigem transações e bloqueios no serviço.
-- 4. Versão consolidada para validação em PostgreSQL; não declarar executada sem teste real.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE schema_migrations (
    version VARCHAR(100) PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    checksum VARCHAR(128),
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$;

-- 1. Organizações, usuários, papéis e autenticação

CREATE TABLE organizations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(150) NOT NULL,
    slug VARCHAR(100) NOT NULL UNIQUE,
    document VARCHAR(30),
    email VARCHAR(255),
    phone VARCHAR(30),
    status VARCHAR(20) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'inactive', 'suspended')),
    settings JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ
);

CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(150) NOT NULL,
    email VARCHAR(255) NOT NULL,
    password_hash TEXT NOT NULL,
    phone VARCHAR(30),
    avatar_url TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'inactive', 'blocked')),
    email_verified_at TIMESTAMPTZ,
    last_login_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ,
    CHECK (email = lower(btrim(email)))
);
CREATE UNIQUE INDEX uq_users_email_normalized ON users (lower(email));

CREATE TABLE roles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    name VARCHAR(80) NOT NULL,
    description TEXT,
    is_system BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (organization_id, name),
    UNIQUE (id, organization_id)
);

CREATE TABLE permissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code VARCHAR(100) NOT NULL UNIQUE,
    description TEXT NOT NULL
);

CREATE TABLE role_permissions (
    role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    permission_id UUID NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE organization_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    user_id UUID NOT NULL REFERENCES users(id),
    role_id UUID NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'invited', 'inactive')),
    joined_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (organization_id, user_id),
    UNIQUE (user_id, organization_id),
    UNIQUE (id, organization_id),
    FOREIGN KEY (role_id, organization_id)
        REFERENCES roles(id, organization_id)
);

CREATE TABLE organization_invitations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    role_id UUID NOT NULL,
    invited_email VARCHAR(255) NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    invited_by UUID NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
    expires_at TIMESTAMPTZ NOT NULL,
    accepted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (invited_email = lower(btrim(invited_email))),
    CHECK ((status = 'accepted' AND accepted_at IS NOT NULL) OR (status <> 'accepted' AND accepted_at IS NULL)),
    FOREIGN KEY (role_id, organization_id)
        REFERENCES roles(id, organization_id),
    FOREIGN KEY (invited_by, organization_id)
        REFERENCES organization_members(id, organization_id)
);
CREATE INDEX idx_org_invitations_email_status
    ON organization_invitations (lower(invited_email), status);

CREATE TABLE user_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_token_hash TEXT NOT NULL UNIQUE,
    active_organization_id UUID,
    ip_address INET,
    user_agent TEXT,
    expires_at TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (active_organization_id, user_id)
        REFERENCES organization_members(organization_id, user_id)
);
CREATE INDEX idx_user_sessions_user_active
    ON user_sessions(user_id, expires_at DESC)
    WHERE revoked_at IS NULL;

CREATE TABLE password_reset_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    requested_ip INET,
    consumed_ip INET,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (used_at IS NULL OR used_at <= expires_at)
);
CREATE INDEX idx_password_reset_user_expiry
    ON password_reset_tokens(user_id, expires_at DESC);

-- 2. Contatos

CREATE TABLE contacts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    name VARCHAR(180) NOT NULL,
    contact_type VARCHAR(20) NOT NULL DEFAULT 'person'
        CHECK (contact_type IN ('person', 'company')),
    document VARCHAR(30),
    email VARCHAR(255),
    phone VARCHAR(30),
    secondary_phone VARCHAR(30),
    birth_date DATE,
    notes TEXT,
    address JSONB,
    responsible_member_id UUID,
    visibility VARCHAR(20) NOT NULL DEFAULT 'private'
        CHECK (visibility IN ('private', 'shared', 'organization')),
    created_by UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ,
    UNIQUE (id, organization_id),
    FOREIGN KEY (responsible_member_id, organization_id)
        REFERENCES organization_members(id, organization_id),
    FOREIGN KEY (created_by, organization_id)
        REFERENCES organization_members(id, organization_id)
);

CREATE TABLE contact_roles (
    contact_id UUID NOT NULL,
    organization_id UUID NOT NULL,
    role VARCHAR(40) NOT NULL
        CHECK (role IN (
            'client', 'buyer', 'seller', 'tenant', 'landlord',
            'owner', 'partner', 'supplier', 'broker', 'other'
        )),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (contact_id, role),
    FOREIGN KEY (contact_id, organization_id)
        REFERENCES contacts(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_contacts_org_name ON contacts(organization_id, name);
CREATE INDEX idx_contacts_org_email ON contacts(organization_id, email);
CREATE INDEX idx_contacts_org_phone ON contacts(organization_id, phone);
CREATE INDEX idx_contacts_responsible
    ON contacts(organization_id, responsible_member_id);

-- 3. Arquivos privados e importação de leads

CREATE TABLE files (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    uploaded_by UUID NOT NULL,
    storage_provider VARCHAR(40) NOT NULL,
    storage_key TEXT NOT NULL,
    original_name VARCHAR(255) NOT NULL,
    mime_type VARCHAR(150) NOT NULL,
    file_size BIGINT NOT NULL CHECK (file_size >= 0),
    checksum_sha256 VARCHAR(64),
    visibility VARCHAR(20) NOT NULL DEFAULT 'private'
        CHECK (visibility IN ('private', 'organization')),
    status VARCHAR(20) NOT NULL DEFAULT 'available'
        CHECK (status IN ('pending', 'available', 'quarantined', 'deleted')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ,
    UNIQUE (id, organization_id),
    UNIQUE (storage_provider, storage_key),
    FOREIGN KEY (uploaded_by, organization_id)
        REFERENCES organization_members(id, organization_id)
);
CREATE INDEX idx_files_org_created ON files(organization_id, created_at DESC);

CREATE TABLE lead_sources (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    name VARCHAR(100) NOT NULL,
    source_type VARCHAR(40) NOT NULL DEFAULT 'other'
        CHECK (source_type IN (
            'whatsapp', 'instagram', 'referral', 'portal',
            'website', 'phone', 'walk_in', 'internal_crm', 'other'
        )),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (organization_id, name),
    UNIQUE (id, organization_id)
);

CREATE TABLE lead_imports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    imported_by UUID NOT NULL,
    file_id UUID NOT NULL,
    file_name VARCHAR(255) NOT NULL,
    total_rows INTEGER NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
    imported_rows INTEGER NOT NULL DEFAULT 0 CHECK (imported_rows >= 0),
    skipped_rows INTEGER NOT NULL DEFAULT 0 CHECK (skipped_rows >= 0),
    failed_rows INTEGER NOT NULL DEFAULT 0 CHECK (failed_rows >= 0),
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'cancelled')),
    mapping JSONB NOT NULL DEFAULT '{}'::jsonb,
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (id, organization_id),
    FOREIGN KEY (imported_by, organization_id)
        REFERENCES organization_members(id, organization_id),
    FOREIGN KEY (file_id, organization_id)
        REFERENCES files(id, organization_id)
);

CREATE TABLE leads (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    contact_id UUID,
    source_id UUID,
    import_id UUID,
    title VARCHAR(180) NOT NULL,
    description TEXT,
    operation_type VARCHAR(20)
        CHECK (operation_type IN ('buy', 'sell', 'rent', 'other')),
    property_type VARCHAR(80),
    desired_location JSONB,
    min_price NUMERIC(14,2),
    max_price NUMERIC(14,2),
    status VARCHAR(30) NOT NULL DEFAULT 'new'
        CHECK (status IN ('new', 'contacted', 'qualified', 'converted', 'discarded')),
    priority VARCHAR(20) NOT NULL DEFAULT 'normal'
        CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
    responsible_member_id UUID,
    created_by UUID NOT NULL,
    converted_at TIMESTAMPTZ,
    discarded_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ,
    UNIQUE (id, organization_id),
    FOREIGN KEY (contact_id, organization_id)
        REFERENCES contacts(id, organization_id),
    FOREIGN KEY (source_id, organization_id)
        REFERENCES lead_sources(id, organization_id),
    FOREIGN KEY (import_id, organization_id)
        REFERENCES lead_imports(id, organization_id),
    FOREIGN KEY (responsible_member_id, organization_id)
        REFERENCES organization_members(id, organization_id),
    FOREIGN KEY (created_by, organization_id)
        REFERENCES organization_members(id, organization_id),
    CHECK (min_price IS NULL OR min_price >= 0),
    CHECK (max_price IS NULL OR max_price >= 0),
    CHECK (min_price IS NULL OR max_price IS NULL OR min_price <= max_price),
    CHECK (status <> 'discarded' OR discarded_reason IS NOT NULL),
    CHECK ((status = 'converted' AND converted_at IS NOT NULL) OR (status <> 'converted' AND converted_at IS NULL))
);

CREATE TABLE lead_import_rows (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL,
    import_id UUID NOT NULL,
    row_number INTEGER NOT NULL CHECK (row_number > 0),
    raw_data JSONB NOT NULL,
    normalized_data JSONB,
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'imported', 'skipped', 'failed')),
    lead_id UUID,
    errors JSONB,
    processed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (import_id, row_number),
    FOREIGN KEY (import_id, organization_id)
        REFERENCES lead_imports(id, organization_id) ON DELETE CASCADE,
    FOREIGN KEY (lead_id, organization_id)
        REFERENCES leads(id, organization_id),
    CHECK ((status = 'imported' AND lead_id IS NOT NULL AND processed_at IS NOT NULL)
        OR (status = 'failed' AND errors IS NOT NULL AND processed_at IS NOT NULL)
        OR (status = 'skipped' AND processed_at IS NOT NULL)
        OR (status = 'pending' AND processed_at IS NULL))
);
CREATE INDEX idx_lead_import_rows_status
    ON lead_import_rows(organization_id, import_id, status);

CREATE INDEX idx_leads_org_status ON leads(organization_id, status);
CREATE INDEX idx_leads_responsible ON leads(organization_id, responsible_member_id);
CREATE INDEX idx_leads_created ON leads(organization_id, created_at DESC);

CREATE TABLE lead_status_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    lead_id UUID NOT NULL,
    previous_status VARCHAR(30),
    new_status VARCHAR(30) NOT NULL
        CHECK (new_status IN ('new', 'contacted', 'qualified', 'converted', 'discarded')),
    changed_by UUID NOT NULL,
    reason TEXT,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (lead_id, organization_id)
        REFERENCES leads(id, organization_id) ON DELETE CASCADE,
    FOREIGN KEY (changed_by, organization_id)
        REFERENCES organization_members(id, organization_id)
);
CREATE INDEX idx_lead_status_history_lead
    ON lead_status_history(organization_id, lead_id, changed_at DESC);

-- 4. Imóveis, proprietários, origem, autorização, atribuição e mídia

CREATE TABLE properties (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    code VARCHAR(50) NOT NULL,
    title VARCHAR(180) NOT NULL,
    description TEXT,
    property_type VARCHAR(60) NOT NULL,
    purpose VARCHAR(20) NOT NULL DEFAULT 'sale'
        CHECK (purpose IN ('sale', 'rent', 'sale_and_rent')),
    status VARCHAR(30) NOT NULL DEFAULT 'draft'
        CHECK (status IN (
            'draft', 'available', 'reserved', 'negotiating',
            'sold', 'rented', 'inactive', 'archived'
        )),
    sale_price NUMERIC(14,2),
    rent_price NUMERIC(14,2),
    condominium_fee NUMERIC(14,2),
    iptu_amount NUMERIC(14,2),
    built_area NUMERIC(12,2),
    land_area NUMERIC(12,2),
    bedrooms SMALLINT,
    bathrooms SMALLINT,
    suites SMALLINT,
    parking_spaces SMALLINT,
    address JSONB NOT NULL DEFAULT '{}'::jsonb,
    city VARCHAR(100),
    neighborhood VARCHAR(120),
    state CHAR(2),
    postal_code VARCHAR(9),
    latitude NUMERIC(10,7),
    longitude NUMERIC(10,7),
    features JSONB NOT NULL DEFAULT '{}'::jsonb,
    notes TEXT,
    visibility VARCHAR(20) NOT NULL DEFAULT 'private'
        CHECK (visibility IN ('private', 'shared', 'organization')),
    responsible_member_id UUID,
    created_by UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ,
    UNIQUE (organization_id, code),
    UNIQUE (id, organization_id),
    FOREIGN KEY (responsible_member_id, organization_id)
        REFERENCES organization_members(id, organization_id),
    FOREIGN KEY (created_by, organization_id)
        REFERENCES organization_members(id, organization_id),
    CHECK (sale_price IS NULL OR sale_price >= 0),
    CHECK (rent_price IS NULL OR rent_price >= 0),
    CHECK (condominium_fee IS NULL OR condominium_fee >= 0),
    CHECK (iptu_amount IS NULL OR iptu_amount >= 0),
    CHECK (built_area IS NULL OR built_area >= 0),
    CHECK (land_area IS NULL OR land_area >= 0),
    CHECK (bedrooms IS NULL OR bedrooms >= 0),
    CHECK (bathrooms IS NULL OR bathrooms >= 0),
    CHECK (suites IS NULL OR suites >= 0),
    CHECK (parking_spaces IS NULL OR parking_spaces >= 0),
    CHECK (purpose <> 'sale' OR rent_price IS NULL),
    CHECK (purpose <> 'rent' OR sale_price IS NULL),
    CHECK (state IS NULL OR state = upper(state)),
    CHECK (state IS NULL OR char_length(state) = 2)
);

CREATE TABLE property_owners (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    property_id UUID NOT NULL,
    contact_id UUID NOT NULL,
    ownership_percentage NUMERIC(5,2),
    is_primary BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (property_id, organization_id)
        REFERENCES properties(id, organization_id),
    FOREIGN KEY (contact_id, organization_id)
        REFERENCES contacts(id, organization_id),
    UNIQUE (property_id, contact_id),
    CHECK (ownership_percentage IS NULL OR ownership_percentage BETWEEN 0 AND 100)
);
CREATE UNIQUE INDEX uq_property_primary_owner
    ON property_owners(property_id) WHERE is_primary = TRUE;

CREATE TABLE property_sources (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    property_id UUID NOT NULL,
    source_type VARCHAR(30) NOT NULL
        CHECK (source_type IN ('direct_capture', 'agency_catalog', 'partner', 'third_party', 'other')),
    source_name VARCHAR(180),
    partner_contact_id UUID,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (property_id, organization_id)
        REFERENCES properties(id, organization_id),
    FOREIGN KEY (partner_contact_id, organization_id)
        REFERENCES contacts(id, organization_id)
);

CREATE TABLE property_authorizations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    property_id UUID NOT NULL,
    authorization_type VARCHAR(30) NOT NULL
        CHECK (authorization_type IN ('sale', 'rent', 'sale_and_rent', 'publication', 'other')),
    status VARCHAR(25) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'authorized', 'denied', 'expired', 'revoked', 'not_required')),
    document_file_id UUID,
    authorized_by_contact_id UUID,
    valid_from DATE,
    expires_at DATE,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (property_id, organization_id)
        REFERENCES properties(id, organization_id),
    FOREIGN KEY (document_file_id, organization_id)
        REFERENCES files(id, organization_id),
    FOREIGN KEY (authorized_by_contact_id, organization_id)
        REFERENCES contacts(id, organization_id),
    CHECK (expires_at IS NULL OR valid_from IS NULL OR expires_at >= valid_from)
);

CREATE TABLE property_assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    property_id UUID NOT NULL,
    member_id UUID NOT NULL,
    assignment_type VARCHAR(30) NOT NULL DEFAULT 'responsible'
        CHECK (assignment_type IN ('responsible', 'collaborator')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (property_id, organization_id)
        REFERENCES properties(id, organization_id),
    FOREIGN KEY (member_id, organization_id)
        REFERENCES organization_members(id, organization_id),
    UNIQUE (property_id, member_id)
);

CREATE TABLE property_media (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    property_id UUID NOT NULL,
    file_id UUID NOT NULL,
    media_type VARCHAR(20) NOT NULL
        CHECK (media_type IN ('image', 'video', 'document')),
    position INTEGER NOT NULL DEFAULT 0,
    is_cover BOOLEAN NOT NULL DEFAULT FALSE,
    uploaded_by UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (property_id, organization_id)
        REFERENCES properties(id, organization_id) ON DELETE CASCADE,
    FOREIGN KEY (file_id, organization_id)
        REFERENCES files(id, organization_id),
    FOREIGN KEY (uploaded_by, organization_id)
        REFERENCES organization_members(id, organization_id)
);
CREATE UNIQUE INDEX uq_property_media_cover
    ON property_media(property_id) WHERE is_cover = TRUE;

CREATE INDEX idx_properties_org_status ON properties(organization_id, status);
CREATE INDEX idx_properties_org_type ON properties(organization_id, property_type);
CREATE INDEX idx_properties_org_city_neighborhood ON properties(organization_id, city, neighborhood);
CREATE INDEX idx_properties_responsible
    ON properties(organization_id, responsible_member_id);
CREATE INDEX idx_property_owners_contact
    ON property_owners(organization_id, contact_id);

-- 5. Funis e oportunidades

CREATE TABLE pipelines (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    name VARCHAR(100) NOT NULL,
    operation_type VARCHAR(20) NOT NULL
        CHECK (operation_type IN ('buy', 'sell', 'rent', 'general')),
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (id, organization_id)
);

CREATE UNIQUE INDEX uq_default_pipeline_per_org_operation
    ON pipelines(organization_id, operation_type) WHERE is_default = TRUE;

CREATE TABLE pipeline_stages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    pipeline_id UUID NOT NULL,
    name VARCHAR(100) NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    stage_type VARCHAR(20) NOT NULL DEFAULT 'open'
        CHECK (stage_type IN ('open', 'won', 'lost')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    color VARCHAR(20),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (pipeline_id, organization_id)
        REFERENCES pipelines(id, organization_id) ON DELETE CASCADE,
    UNIQUE (pipeline_id, position),
    UNIQUE (id, organization_id),
    UNIQUE (id, pipeline_id, organization_id)
);

CREATE TABLE opportunities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    pipeline_id UUID NOT NULL,
    stage_id UUID NOT NULL,
    lead_id UUID,
    title VARCHAR(180) NOT NULL,
    operation_type VARCHAR(20) NOT NULL
        CHECK (operation_type IN ('buy', 'sell', 'rent')),
    estimated_value NUMERIC(14,2),
    probability SMALLINT NOT NULL DEFAULT 0 CHECK (probability BETWEEN 0 AND 100),
    expected_close_date DATE,
    status VARCHAR(20) NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'won', 'lost')),
    lost_reason TEXT,
    responsible_member_id UUID NOT NULL,
    created_by UUID NOT NULL,
    won_at TIMESTAMPTZ,
    lost_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ,
    UNIQUE (id, organization_id),
    UNIQUE (id, organization_id, lead_id),
    UNIQUE (id, pipeline_id, organization_id),
    FOREIGN KEY (pipeline_id, organization_id)
        REFERENCES pipelines(id, organization_id),
    FOREIGN KEY (stage_id, pipeline_id, organization_id)
        REFERENCES pipeline_stages(id, pipeline_id, organization_id),
    FOREIGN KEY (lead_id, organization_id)
        REFERENCES leads(id, organization_id),
    FOREIGN KEY (responsible_member_id, organization_id)
        REFERENCES organization_members(id, organization_id),
    FOREIGN KEY (created_by, organization_id)
        REFERENCES organization_members(id, organization_id),
    CHECK (estimated_value IS NULL OR estimated_value >= 0),
    CHECK (status <> 'lost' OR lost_reason IS NOT NULL),
    CHECK ((status = 'open' AND won_at IS NULL AND lost_at IS NULL)
        OR (status = 'won' AND won_at IS NOT NULL AND lost_at IS NULL)
        OR (status = 'lost' AND lost_at IS NOT NULL AND won_at IS NULL))
);

CREATE TABLE lead_conversions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    lead_id UUID NOT NULL,
    opportunity_id UUID NOT NULL,
    converted_by UUID NOT NULL,
    converted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (lead_id),
    UNIQUE (opportunity_id),
    FOREIGN KEY (lead_id, organization_id)
        REFERENCES leads(id, organization_id),
    FOREIGN KEY (opportunity_id, organization_id, lead_id)
        REFERENCES opportunities(id, organization_id, lead_id),
    FOREIGN KEY (converted_by, organization_id)
        REFERENCES organization_members(id, organization_id)
);
CREATE INDEX idx_lead_conversions_org_date
    ON lead_conversions(organization_id, converted_at DESC);

CREATE TABLE opportunity_contacts (
    opportunity_id UUID NOT NULL,
    organization_id UUID NOT NULL,
    contact_id UUID NOT NULL,
    participation_type VARCHAR(30) NOT NULL DEFAULT 'client'
        CHECK (participation_type IN ('buyer', 'seller', 'tenant', 'landlord', 'owner', 'partner', 'other')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (opportunity_id, contact_id),
    FOREIGN KEY (opportunity_id, organization_id)
        REFERENCES opportunities(id, organization_id) ON DELETE CASCADE,
    FOREIGN KEY (contact_id, organization_id)
        REFERENCES contacts(id, organization_id)
);

CREATE TABLE opportunity_properties (
    opportunity_id UUID NOT NULL,
    organization_id UUID NOT NULL,
    property_id UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (opportunity_id, property_id),
    FOREIGN KEY (opportunity_id, organization_id)
        REFERENCES opportunities(id, organization_id) ON DELETE CASCADE,
    FOREIGN KEY (property_id, organization_id)
        REFERENCES properties(id, organization_id)
);

CREATE TABLE opportunity_participants (
    opportunity_id UUID NOT NULL,
    organization_id UUID NOT NULL,
    member_id UUID NOT NULL,
    participation_type VARCHAR(30) NOT NULL DEFAULT 'collaborator',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (opportunity_id, member_id),
    FOREIGN KEY (opportunity_id, organization_id)
        REFERENCES opportunities(id, organization_id) ON DELETE CASCADE,
    FOREIGN KEY (member_id, organization_id)
        REFERENCES organization_members(id, organization_id)
);

CREATE TABLE opportunity_stage_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    opportunity_id UUID NOT NULL,
    pipeline_id UUID NOT NULL,
    previous_stage_id UUID,
    new_stage_id UUID NOT NULL,
    changed_by UUID NOT NULL,
    notes TEXT,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (opportunity_id, pipeline_id, organization_id)
        REFERENCES opportunities(id, pipeline_id, organization_id) ON DELETE CASCADE,
    FOREIGN KEY (previous_stage_id, pipeline_id, organization_id)
        REFERENCES pipeline_stages(id, pipeline_id, organization_id),
    FOREIGN KEY (new_stage_id, pipeline_id, organization_id)
        REFERENCES pipeline_stages(id, pipeline_id, organization_id),
    FOREIGN KEY (changed_by, organization_id)
        REFERENCES organization_members(id, organization_id)
);

CREATE OR REPLACE FUNCTION validate_opportunity_stage_status()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_stage_type VARCHAR(20);
BEGIN
    SELECT stage_type INTO v_stage_type
    FROM pipeline_stages
    WHERE id = NEW.stage_id
      AND pipeline_id = NEW.pipeline_id
      AND organization_id = NEW.organization_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Opportunity stage does not belong to pipeline and organization'
            USING ERRCODE = '23503';
    END IF;

    IF (NEW.status = 'open' AND v_stage_type <> 'open')
       OR (NEW.status = 'won' AND v_stage_type <> 'won')
       OR (NEW.status = 'lost' AND v_stage_type <> 'lost') THEN
        RAISE EXCEPTION 'Opportunity status must match pipeline stage type'
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER trg_opportunities_stage_status
BEFORE INSERT OR UPDATE OF pipeline_id, stage_id, status
ON opportunities
FOR EACH ROW EXECUTE FUNCTION validate_opportunity_stage_status();

CREATE INDEX idx_opportunities_org_status ON opportunities(organization_id, status);
CREATE INDEX idx_opportunities_pipeline_stage
    ON opportunities(organization_id, pipeline_id, stage_id);
CREATE INDEX idx_opportunities_responsible
    ON opportunities(organization_id, responsible_member_id);
CREATE INDEX idx_opportunities_expected_close
    ON opportunities(organization_id, expected_close_date);

-- 6. Atividades, visitas e interações

CREATE TABLE activities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    title VARCHAR(180) NOT NULL,
    description TEXT,
    activity_type VARCHAR(30) NOT NULL
        CHECK (activity_type IN ('call', 'meeting', 'task', 'follow_up', 'document', 'other')),
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'completed', 'cancelled')),
    priority VARCHAR(20) NOT NULL DEFAULT 'normal'
        CHECK (priority IN ('low', 'normal', 'high')),
    due_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    responsible_member_id UUID NOT NULL,
    contact_id UUID,
    opportunity_id UUID,
    property_id UUID,
    created_by UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (responsible_member_id, organization_id)
        REFERENCES organization_members(id, organization_id),
    FOREIGN KEY (contact_id, organization_id)
        REFERENCES contacts(id, organization_id),
    FOREIGN KEY (opportunity_id, organization_id)
        REFERENCES opportunities(id, organization_id),
    FOREIGN KEY (property_id, organization_id)
        REFERENCES properties(id, organization_id),
    FOREIGN KEY (created_by, organization_id)
        REFERENCES organization_members(id, organization_id),
    CHECK ((status = 'completed' AND completed_at IS NOT NULL)
        OR (status <> 'completed' AND completed_at IS NULL))
);

CREATE TABLE visits (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    property_id UUID NOT NULL,
    opportunity_id UUID,
    contact_id UUID NOT NULL,
    responsible_member_id UUID NOT NULL,
    scheduled_at TIMESTAMPTZ NOT NULL,
    duration_minutes INTEGER CHECK (duration_minutes IS NULL OR duration_minutes > 0),
    status VARCHAR(20) NOT NULL DEFAULT 'scheduled'
        CHECK (status IN ('scheduled', 'completed', 'cancelled', 'no_show')),
    feedback TEXT,
    next_steps TEXT,
    created_by UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (property_id, organization_id)
        REFERENCES properties(id, organization_id),
    FOREIGN KEY (opportunity_id, organization_id)
        REFERENCES opportunities(id, organization_id),
    FOREIGN KEY (contact_id, organization_id)
        REFERENCES contacts(id, organization_id),
    FOREIGN KEY (responsible_member_id, organization_id)
        REFERENCES organization_members(id, organization_id),
    FOREIGN KEY (created_by, organization_id)
        REFERENCES organization_members(id, organization_id)
);

CREATE TABLE interactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    contact_id UUID,
    lead_id UUID,
    opportunity_id UUID,
    interaction_type VARCHAR(30) NOT NULL
        CHECK (interaction_type IN ('whatsapp', 'phone', 'email', 'meeting', 'in_person', 'note', 'other')),
    description TEXT NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (contact_id, organization_id)
        REFERENCES contacts(id, organization_id),
    FOREIGN KEY (lead_id, organization_id)
        REFERENCES leads(id, organization_id),
    FOREIGN KEY (opportunity_id, organization_id)
        REFERENCES opportunities(id, organization_id),
    FOREIGN KEY (created_by, organization_id)
        REFERENCES organization_members(id, organization_id),
    CHECK (num_nonnulls(contact_id, lead_id, opportunity_id) >= 1)
);

CREATE INDEX idx_activities_due
    ON activities(organization_id, responsible_member_id, due_at);
CREATE INDEX idx_visits_schedule ON visits(organization_id, scheduled_at);
CREATE INDEX idx_interactions_contact
    ON interactions(organization_id, contact_id, occurred_at DESC);

-- 7. Propostas, transações e comissões

CREATE TABLE proposals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    opportunity_id UUID NOT NULL,
    property_id UUID,
    contact_id UUID,
    proposal_type VARCHAR(20) NOT NULL
        CHECK (proposal_type IN ('buy', 'sell', 'rent')),
    amount NUMERIC(14,2) NOT NULL CHECK (amount >= 0),
    conditions TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'sent', 'accepted', 'rejected', 'expired', 'cancelled')),
    valid_until DATE,
    sent_at TIMESTAMPTZ,
    responded_at TIMESTAMPTZ,
    created_by UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (id, organization_id),
    FOREIGN KEY (opportunity_id, organization_id)
        REFERENCES opportunities(id, organization_id),
    FOREIGN KEY (property_id, organization_id)
        REFERENCES properties(id, organization_id),
    FOREIGN KEY (contact_id, organization_id)
        REFERENCES contacts(id, organization_id),
    FOREIGN KEY (created_by, organization_id)
        REFERENCES organization_members(id, organization_id),
    CHECK ((status = 'draft' AND sent_at IS NULL AND responded_at IS NULL)
        OR (status = 'sent' AND sent_at IS NOT NULL AND responded_at IS NULL)
        OR (status IN ('accepted', 'rejected') AND sent_at IS NOT NULL AND responded_at IS NOT NULL)
        OR (status = 'expired' AND sent_at IS NOT NULL)
        OR (status = 'cancelled' AND responded_at IS NULL))
);

CREATE TABLE transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    opportunity_id UUID NOT NULL,
    proposal_id UUID,
    property_id UUID,
    transaction_type VARCHAR(20) NOT NULL
        CHECK (transaction_type IN ('sale', 'rent')),
    gross_amount NUMERIC(14,2) NOT NULL CHECK (gross_amount >= 0),
    commission_total_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (commission_total_amount >= 0),
    transaction_date DATE NOT NULL,
    contract_start_date DATE,
    contract_end_date DATE,
    renewal_of_transaction_id UUID,
    contract_reference VARCHAR(120),
    notes TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'confirmed'
        CHECK (status IN ('pending', 'confirmed', 'cancelled')),
    created_by UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (id, organization_id),
    FOREIGN KEY (opportunity_id, organization_id)
        REFERENCES opportunities(id, organization_id),
    FOREIGN KEY (renewal_of_transaction_id, organization_id)
        REFERENCES transactions(id, organization_id),
    FOREIGN KEY (proposal_id, organization_id)
        REFERENCES proposals(id, organization_id),
    FOREIGN KEY (property_id, organization_id)
        REFERENCES properties(id, organization_id),
    FOREIGN KEY (created_by, organization_id)
        REFERENCES organization_members(id, organization_id),
    CHECK ((transaction_type = 'rent' AND contract_start_date IS NOT NULL
            AND (contract_end_date IS NULL OR contract_end_date >= contract_start_date))
        OR (transaction_type = 'sale' AND contract_start_date IS NULL AND contract_end_date IS NULL))
);
CREATE UNIQUE INDEX uq_confirmed_sale_per_opportunity
    ON transactions(organization_id, opportunity_id)
    WHERE transaction_type = 'sale' AND status = 'confirmed';
CREATE INDEX idx_transactions_org_date
    ON transactions(organization_id, transaction_date DESC);
CREATE INDEX idx_transactions_opportunity
    ON transactions(organization_id, opportunity_id);

CREATE TABLE commissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    transaction_id UUID NOT NULL,
    member_id UUID NOT NULL,
    calculation_type VARCHAR(20) NOT NULL
        CHECK (calculation_type IN ('percentage', 'fixed')),
    percentage NUMERIC(7,4),
    amount NUMERIC(14,2) NOT NULL CHECK (amount >= 0),
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'paid', 'cancelled')),
    paid_at TIMESTAMPTZ,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (transaction_id, organization_id)
        REFERENCES transactions(id, organization_id),
    FOREIGN KEY (member_id, organization_id)
        REFERENCES organization_members(id, organization_id),
    CHECK (
        (calculation_type = 'percentage' AND percentage IS NOT NULL AND percentage BETWEEN 0 AND 100)
        OR (calculation_type = 'fixed' AND percentage IS NULL)
    ),
    CHECK ((status = 'paid' AND paid_at IS NOT NULL)
        OR (status <> 'paid' AND paid_at IS NULL)),
    UNIQUE (transaction_id, member_id)
);
CREATE INDEX idx_commissions_member_status
    ON commissions(organization_id, member_id, status);

-- 8. Compartilhamentos com FKs tipadas (sem referência polimórfica sem integridade)

CREATE TABLE entity_shares (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    contact_id UUID,
    lead_id UUID,
    property_id UUID,
    opportunity_id UUID,
    member_id UUID NOT NULL,
    permission_level VARCHAR(20) NOT NULL DEFAULT 'view'
        CHECK (permission_level IN ('view', 'edit', 'manage')),
    granted_by UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ,
    FOREIGN KEY (contact_id, organization_id)
        REFERENCES contacts(id, organization_id) ON DELETE CASCADE,
    FOREIGN KEY (lead_id, organization_id)
        REFERENCES leads(id, organization_id) ON DELETE CASCADE,
    FOREIGN KEY (property_id, organization_id)
        REFERENCES properties(id, organization_id) ON DELETE CASCADE,
    FOREIGN KEY (opportunity_id, organization_id)
        REFERENCES opportunities(id, organization_id) ON DELETE CASCADE,
    FOREIGN KEY (member_id, organization_id)
        REFERENCES organization_members(id, organization_id),
    FOREIGN KEY (granted_by, organization_id)
        REFERENCES organization_members(id, organization_id),
    CHECK (num_nonnulls(contact_id, lead_id, property_id, opportunity_id) = 1)
);
CREATE UNIQUE INDEX uq_share_contact_member ON entity_shares(contact_id, member_id)
    WHERE contact_id IS NOT NULL;
CREATE UNIQUE INDEX uq_share_lead_member ON entity_shares(lead_id, member_id)
    WHERE lead_id IS NOT NULL;
CREATE UNIQUE INDEX uq_share_property_member ON entity_shares(property_id, member_id)
    WHERE property_id IS NOT NULL;
CREATE UNIQUE INDEX uq_share_opportunity_member ON entity_shares(opportunity_id, member_id)
    WHERE opportunity_id IS NOT NULL;
CREATE INDEX idx_entity_shares_member ON entity_shares(organization_id, member_id);

-- 9. Notificações, campos personalizados e auditoria

CREATE TABLE notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    member_id UUID NOT NULL,
    title VARCHAR(180) NOT NULL,
    message TEXT,
    notification_type VARCHAR(40) NOT NULL DEFAULT 'system',
    reference_type VARCHAR(30),
    reference_id UUID,
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (member_id, organization_id)
        REFERENCES organization_members(id, organization_id)
);
CREATE INDEX idx_notifications_member_unread
    ON notifications(organization_id, member_id, created_at DESC)
    WHERE read_at IS NULL;

CREATE TABLE custom_fields (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    entity_type VARCHAR(30) NOT NULL
        CHECK (entity_type IN ('contact', 'property', 'lead', 'opportunity')),
    name VARCHAR(100) NOT NULL,
    field_key VARCHAR(100) NOT NULL,
    field_type VARCHAR(20) NOT NULL
        CHECK (field_type IN ('text', 'number', 'date', 'boolean', 'select', 'multiselect')),
    options JSONB,
    is_required BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (organization_id, entity_type, field_key),
    UNIQUE (id, organization_id, entity_type)
);

CREATE TABLE custom_field_values (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    custom_field_id UUID NOT NULL,
    entity_type VARCHAR(30) NOT NULL,
    contact_id UUID,
    property_id UUID,
    lead_id UUID,
    opportunity_id UUID,
    value JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (custom_field_id, organization_id, entity_type)
        REFERENCES custom_fields(id, organization_id, entity_type) ON DELETE CASCADE,
    FOREIGN KEY (contact_id, organization_id)
        REFERENCES contacts(id, organization_id) ON DELETE CASCADE,
    FOREIGN KEY (property_id, organization_id)
        REFERENCES properties(id, organization_id) ON DELETE CASCADE,
    FOREIGN KEY (lead_id, organization_id)
        REFERENCES leads(id, organization_id) ON DELETE CASCADE,
    FOREIGN KEY (opportunity_id, organization_id)
        REFERENCES opportunities(id, organization_id) ON DELETE CASCADE,
    CHECK (
        (entity_type = 'contact' AND contact_id IS NOT NULL
            AND num_nonnulls(contact_id, property_id, lead_id, opportunity_id) = 1)
        OR (entity_type = 'property' AND property_id IS NOT NULL
            AND num_nonnulls(contact_id, property_id, lead_id, opportunity_id) = 1)
        OR (entity_type = 'lead' AND lead_id IS NOT NULL
            AND num_nonnulls(contact_id, property_id, lead_id, opportunity_id) = 1)
        OR (entity_type = 'opportunity' AND opportunity_id IS NOT NULL
            AND num_nonnulls(contact_id, property_id, lead_id, opportunity_id) = 1)
    )
);
CREATE UNIQUE INDEX uq_custom_value_contact
    ON custom_field_values(custom_field_id, contact_id) WHERE contact_id IS NOT NULL;
CREATE UNIQUE INDEX uq_custom_value_property
    ON custom_field_values(custom_field_id, property_id) WHERE property_id IS NOT NULL;
CREATE UNIQUE INDEX uq_custom_value_lead
    ON custom_field_values(custom_field_id, lead_id) WHERE lead_id IS NOT NULL;
CREATE UNIQUE INDEX uq_custom_value_opportunity
    ON custom_field_values(custom_field_id, opportunity_id) WHERE opportunity_id IS NOT NULL;

CREATE TABLE audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    member_id UUID,
    action VARCHAR(80) NOT NULL,
    entity_type VARCHAR(50) NOT NULL,
    entity_id UUID,
    old_values JSONB,
    new_values JSONB,
    ip_address INET,
    user_agent TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (member_id, organization_id)
        REFERENCES organization_members(id, organization_id)
);
CREATE INDEX idx_audit_logs_entity
    ON audit_logs(organization_id, entity_type, entity_id, created_at DESC);

-- 10. Idempotência de requisições

CREATE TABLE idempotency_keys (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    user_id UUID NOT NULL,
    idempotency_key VARCHAR(255) NOT NULL,
    request_hash VARCHAR(128) NOT NULL,
    response_status SMALLINT,
    response_body JSONB,
    status VARCHAR(20) NOT NULL DEFAULT 'processing'
        CHECK (status IN ('processing', 'completed', 'failed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    UNIQUE (organization_id, user_id, idempotency_key),
    FOREIGN KEY (organization_id, user_id)
        REFERENCES organization_members(organization_id, user_id)
);
CREATE INDEX idx_idempotency_expiration ON idempotency_keys(expires_at);

-- 11. Triggers updated_at

DO $$
DECLARE
    t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'organizations', 'users', 'organization_members', 'organization_invitations',
        'contacts', 'leads', 'lead_sources', 'lead_imports', 'lead_import_rows', 'files', 'properties', 'property_owners', 'property_sources', 'property_authorizations', 'property_media',
        'opportunities', 'activities', 'visits', 'proposals',
        'transactions', 'commissions', 'custom_fields', 'custom_field_values',
        'pipelines', 'pipeline_stages'
    ]
    LOOP
        EXECUTE format(
            'CREATE TRIGGER %I BEFORE UPDATE ON %I
             FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
            'trg_' || t || '_updated_at', t
        );
    END LOOP;
END;
$$;

-- 12. Permissões globais iniciais

INSERT INTO permissions (code, description) VALUES
('dashboard.view', 'Visualizar dashboard'),
('contacts.view', 'Visualizar contatos'),
('contacts.create', 'Criar contatos'),
('contacts.edit', 'Editar contatos'),
('contacts.delete', 'Excluir contatos'),
('leads.view', 'Visualizar leads'),
('leads.create', 'Criar leads'),
('leads.edit', 'Editar leads'),
('leads.delete', 'Excluir leads'),
('properties.view', 'Visualizar imóveis'),
('properties.create', 'Criar imóveis'),
('properties.edit', 'Editar imóveis'),
('properties.delete', 'Excluir imóveis'),
('opportunities.view', 'Visualizar oportunidades'),
('opportunities.create', 'Criar oportunidades'),
('opportunities.edit', 'Editar oportunidades'),
('activities.manage', 'Gerenciar atividades'),
('transactions.view', 'Visualizar transações'),
('transactions.manage', 'Gerenciar transações'),
('commissions.manage', 'Gerenciar comissões'),
('reports.view', 'Visualizar relatórios'),
('members.manage', 'Gerenciar membros'),
('settings.manage', 'Gerenciar configurações')
ON CONFLICT (code) DO NOTHING;

INSERT INTO schema_migrations (version, name, checksum)
VALUES ('001', 'initial_schema_v1_2_1', NULL);

COMMIT;

-- CRM Imobiliário | DDL v1.2
-- Regras que devem ser implementadas na camada de serviço:
-- A. Soma de ownership_percentage por imóvel <= 100%, com lock da linha de properties.
-- B. Soma/limite das comissões por transação, com lock da linha de transactions.
-- C. Conversão de lead e criação de oportunidade na mesma transação.
-- D. Alteração de etapa somente se a etapa pertencer ao pipeline da oportunidade.
-- E. Ao marcar oportunidade como ganha, criar/associar transação com idempotência.
-- F. Validar autorização comercial ativa antes de publicar/ofertar imóvel de terceiro.
-- G. Validar consistência semântica entre property purpose e modalidade da oportunidade/transação.
-- H. Todas as consultas comerciais devem aplicar organization_id e autorização por registro.
-- I. Nunca expor storage_key nem URL permanente de arquivos privados ao cliente.
-- J. Limpar sessões expiradas, chaves idempotentes expiradas e convites vencidos por job.
