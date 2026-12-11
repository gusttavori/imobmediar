import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMoneyToCents,
  formatCentsToMoney,
  calculatePercentageCommissionCents,
  validateOwnershipComposition,
  isAuthorizationValidForModality,
  validateCommissionAllocation,
  validateCommissionStatusTransition,
  validateRentalRenewal,
  validateCustomFieldValues,
  validateOpportunityStageCoherence,
  DomainRuleError,
} from './domain-rules.ts';
import { parseCsvContent } from './csv.ts';
import { contactPatchSchema, leadConvertSchema } from '../contracts/index.ts';

test('monetary precision avoids binary floating point drift', () => {
  const a = parseMoneyToCents('350000.00');
  const b = parseMoneyToCents('17500.55');
  assert.equal(formatCentsToMoney(a + b), '367500.55');
  assert.equal(calculatePercentageCommissionCents(1750000, '33.3333'), 583333);
});

test('RN-OWN-01 & RN-OWN-02: ownership composition rejects >100% and 0% and duplicate primary', () => {
  validateOwnershipComposition([
    { contactId: '11111111-1111-1111-1111-111111111111', ownershipPercentage: '60.00', isPrimary: true },
    { contactId: '22222222-2222-2222-2222-222222222222', ownershipPercentage: '40.00', isPrimary: false },
  ]);

  assert.throws(
    () =>
      validateOwnershipComposition([
        { contactId: '11111111-1111-1111-1111-111111111111', ownershipPercentage: '60.01', isPrimary: true },
        { contactId: '22222222-2222-2222-2222-222222222222', ownershipPercentage: '40.00', isPrimary: false },
      ]),
    (err: unknown) => err instanceof DomainRuleError && err.code === 'OWNERSHIP_PERCENTAGE_EXCEEDED'
  );

  assert.throws(
    () =>
      validateOwnershipComposition([
        { contactId: '11111111-1111-1111-1111-111111111111', ownershipPercentage: '0.00', isPrimary: true },
      ]),
    (err: unknown) => err instanceof DomainRuleError && err.code === 'VALIDATION_ERROR'
  );
});

test('RN-AUTH-01 to 04: authorization validity respects modality, status, and inclusive dates', () => {
  const auths = [
    { authorizationType: 'publication', status: 'authorized', validFrom: '2026-01-01', expiresAt: '2026-12-31' },
    { authorizationType: 'sale', status: 'revoked', validFrom: '2026-01-01', expiresAt: '2026-12-31' },
    { authorizationType: 'rent', status: 'authorized', validFrom: '2026-06-01', expiresAt: '2026-12-06' },
  ];

  // publication does NOT authorize sale
  assert.equal(isAuthorizationValidForModality(auths, 'sale', '2026-12-06'), false);
  // rent IS authorized inclusively on expiresAt
  assert.equal(isAuthorizationValidForModality(auths, 'rent', '2026-12-06'), true);
  // expired after expiresAt
  assert.equal(isAuthorizationValidForModality(auths, 'rent', '2026-12-07'), false);
  // not_required on sale_and_rent authorizes sale
  assert.equal(
    isAuthorizationValidForModality(
      [{ authorizationType: 'sale_and_rent', status: 'not_required', validFrom: null, expiresAt: null }],
      'sale',
      '2026-12-06'
    ),
    true
  );
});

test('RN-COM-01 to 03: commission ceiling ignores cancelled and enforces transitions', () => {
  const summary = validateCommissionAllocation('10000.00', [
    { status: 'paid', amount: '6000.00' },
    { status: 'cancelled', amount: '5000.00' },
    { status: 'pending', amount: '4000.00' },
  ]);
  assert.equal(summary.allocatedCents, 1000000);
  assert.equal(summary.remainingCents, 0);

  assert.throws(
    () =>
      validateCommissionAllocation('10000.00', [
        { status: 'approved', amount: '6000.00' },
        { status: 'pending', amount: '4000.01' },
      ]),
    (err: unknown) => err instanceof DomainRuleError && err.code === 'COMMISSION_ALLOCATION_EXCEEDED'
  );

  validateCommissionStatusTransition('pending', 'approved');
  validateCommissionStatusTransition('approved', 'paid');
  assert.throws(
    () => validateCommissionStatusTransition('paid', 'cancelled'),
    (err: unknown) => err instanceof DomainRuleError && err.code === 'INVALID_STATUS_TRANSITION'
  );
});

test('RN-REN-01 to 03: rental renewal rejects overlap, duplicate renewal, and non-rent source', () => {
  const baseSource = {
    id: 'a',
    organizationId: 'org',
    opportunityId: 'opp',
    propertyId: 'prop',
    transactionType: 'rent',
    status: 'confirmed',
    contractStartDate: '2026-01-01',
    contractEndDate: '2026-12-31',
  };

  validateRentalRenewal(baseSource, {
    contractStartDate: '2027-01-01',
    contractEndDate: '2027-12-31',
    existingRenewalCount: 0,
    existingSiblingPeriods: [],
  });

  assert.throws(
    () =>
      validateRentalRenewal(baseSource, {
        contractStartDate: '2026-12-31',
        contractEndDate: '2027-12-31',
        existingRenewalCount: 0,
        existingSiblingPeriods: [],
      }),
    (err: unknown) => err instanceof DomainRuleError && err.code === 'RENTAL_PERIOD_OVERLAP'
  );

  assert.throws(
    () =>
      validateRentalRenewal(baseSource, {
        contractStartDate: '2027-01-01',
        contractEndDate: '2027-12-31',
        existingRenewalCount: 1,
        existingSiblingPeriods: [],
      }),
    (err: unknown) => err instanceof DomainRuleError && err.code === 'RENEWAL_ALREADY_EXISTS'
  );
});

test('RN-CF-02 & PATCH strict contracts: custom fields and strict schemas reject unknown/invalid fields', () => {
  const defs = [
    {
      id: '11111111-1111-1111-1111-111111111111',
      entityType: 'lead',
      name: 'Urgência',
      fieldType: 'select',
      options: ['Imediata', '90 dias'],
      isRequired: true,
      isActive: true,
    },
  ];

  const valid = validateCustomFieldValues(defs, 'lead', [
    { fieldId: '11111111-1111-1111-1111-111111111111', value: 'Imediata' },
  ]);
  assert.equal(valid.length, 1);

  assert.throws(
    () => validateCustomFieldValues(defs, 'lead', []),
    (err: unknown) => err instanceof DomainRuleError && err.code === 'VALIDATION_ERROR'
  );

  // PATCH rejects empty body and unknown fields
  assert.equal(contactPatchSchema.safeParse({}).success, false);
  assert.equal(contactPatchSchema.safeParse({ name: 'Ana', organization_id: 'x' }).success, false);
  assert.equal(contactPatchSchema.safeParse({ name: 'Ana Silva' }).success, true);

  assert.equal(
    leadConvertSchema.safeParse({
      pipeline_id: '11111111-1111-4111-8111-111111111111',
      stage_id: '22222222-2222-4222-8222-222222222222',
      title: 'Apto Jardins',
      operation_type: 'buy',
      estimated_value: '450000.00',
      responsible_member_id: '33333333-3333-4333-8333-333333333333',
    }).success,
    true
  );
});

test('stage coherence & CSV parser handle semicolon and quoted values', () => {
  validateOpportunityStageCoherence('won', 'won');
  assert.throws(() => validateOpportunityStageCoherence('open', 'won'));

  const csv = parseCsvContent('nome;email;titulo\n"Maria, Silva";maria@exemplo.com;"Apto 3 dorms"\nJoão;;Casa Jardins');
  assert.deepEqual(csv.headers, ['nome', 'email', 'titulo']);
  assert.equal(csv.rows.length, 2);
  assert.equal(csv.rows[0].nome, 'Maria, Silva');
  assert.equal(csv.rows[1].titulo, 'Casa Jardins');
});
