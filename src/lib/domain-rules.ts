export class DomainRuleError extends Error {
  statusCode: number;
  code: string;
  details?: Array<{ field?: string; issue: string }>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Array<{ field?: string; issue: string }>
  ) {
    super(message);
    this.name = 'DomainRuleError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

// Monetary precision helpers (integer cents)
export function parseMoneyToCents(value: string | number): number {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) {
      throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Valor monetário inválido.');
    }
    return Math.round(value * 100);
  }
  const trimmed = value.trim();
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(trimmed)) {
    throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Formato monetário inválido.');
  }
  const [whole, frac = ''] = trimmed.split('.');
  const centsStr = frac.padEnd(2, '0');
  return Number(whole) * 100 + Number(centsStr);
}

export function formatCentsToMoney(cents: number): string {
  const safeCents = Math.round(cents);
  const whole = Math.floor(safeCents / 100);
  const rem = Math.abs(safeCents % 100);
  return `${whole}.${String(rem).padStart(2, '0')}`;
}

export function calculatePercentageCommissionCents(
  commissionTotalCents: number,
  percentageStr: string
): number {
  const trimmed = percentageStr.trim();
  if (!/^\d{1,3}(\.\d{1,4})?$/.test(trimmed)) {
    throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Percentual de comissão inválido.');
  }
  const [whole, frac = ''] = trimmed.split('.');
  const basisTenThousandths = Number(whole) * 10000 + Number(frac.padEnd(4, '0'));
  if (basisTenThousandths < 0 || basisTenThousandths > 100 * 10000) {
    throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Percentual deve estar entre 0 e 100.');
  }
  // Exact rounding half-up on server to 2 decimal places
  return Math.round((commissionTotalCents * basisTenThousandths) / (100 * 10000));
}

// RN-OWN-01 & RN-OWN-02: Ownership composition
export interface OwnerInput {
  contactId: string;
  ownershipPercentage: string | null | undefined;
  isPrimary?: boolean;
}

export function validateOwnershipComposition(owners: OwnerInput[]): void {
  let totalBasisPoints = 0;
  let primaryCount = 0;
  const seenContacts = new Set<string>();

  for (const owner of owners) {
    if (seenContacts.has(owner.contactId)) {
      throw new DomainRuleError(409, 'DUPLICATE_RESOURCE', 'Contato duplicado na composição de proprietários.');
    }
    seenContacts.add(owner.contactId);

    if (owner.isPrimary) {
      primaryCount += 1;
    }

    if (owner.ownershipPercentage !== null && owner.ownershipPercentage !== undefined) {
      const trimmed = owner.ownershipPercentage.trim();
      if (!/^\d{1,3}(\.\d{1,2})?$/.test(trimmed)) {
        throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Percentual de participação inválido.');
      }
      const [whole, frac = ''] = trimmed.split('.');
      const bp = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
      if (bp <= 0 || bp > 10000) {
        throw new DomainRuleError(
          422,
          'VALIDATION_ERROR',
          'Participação informada deve estar entre 0.01% e 100.00%.'
        );
      }
      totalBasisPoints += bp;
    }
  }

  if (primaryCount > 1) {
    throw new DomainRuleError(409, 'RESOURCE_CONFLICT', 'Apenas um proprietário pode ser marcado como principal.');
  }

  if (totalBasisPoints > 10000) {
    throw new DomainRuleError(
      409,
      'OWNERSHIP_PERCENTAGE_EXCEEDED',
      'A soma das participações dos proprietários não pode ultrapassar 100,00%.'
    );
  }
}

// RN-AUTH-01 to RN-AUTH-04: Commercial authorization
export interface AuthorizationRecord {
  authorizationType: string;
  status: string;
  validFrom: string | null;
  expiresAt: string | null;
}

export function isAuthorizationValidForModality(
  authorizations: AuthorizationRecord[],
  modality: 'sale' | 'rent' | 'publication',
  referenceDate: string
): boolean {
  const coversModality = (authType: string): boolean => {
    if (modality === 'sale') return authType === 'sale' || authType === 'sale_and_rent';
    if (modality === 'rent') return authType === 'rent' || authType === 'sale_and_rent';
    return authType === 'publication' || authType === 'sale' || authType === 'rent' || authType === 'sale_and_rent';
  };

  for (const auth of authorizations) {
    if (!coversModality(auth.authorizationType)) continue;

    if (auth.status === 'not_required') {
      if (modality === 'sale' && (auth.authorizationType === 'sale' || auth.authorizationType === 'sale_and_rent')) {
        return true;
      }
      if (modality === 'rent' && (auth.authorizationType === 'rent' || auth.authorizationType === 'sale_and_rent')) {
        return true;
      }
      continue;
    }

    if (auth.status !== 'authorized') continue;
    if (auth.validFrom && auth.validFrom > referenceDate) continue;
    if (auth.expiresAt && auth.expiresAt < referenceDate) continue;
    return true;
  }

  return false;
}

// RN-COM-01 to RN-COM-03: Commissions
export interface CommissionEntry {
  id?: string;
  status: string;
  amount: string;
}

export function validateCommissionAllocation(
  commissionTotalAmount: string,
  entries: CommissionEntry[]
): { totalCents: number; allocatedCents: number; remainingCents: number } {
  const totalCents = parseMoneyToCents(commissionTotalAmount);
  let allocatedCents = 0;

  for (const entry of entries) {
    if (entry.status !== 'cancelled') {
      allocatedCents += parseMoneyToCents(entry.amount);
    }
  }

  if (allocatedCents > totalCents) {
    throw new DomainRuleError(
      409,
      'COMMISSION_ALLOCATION_EXCEEDED',
      'A soma das comissões ativas ultrapassa o teto de comissão disponível na transação.'
    );
  }

  return {
    totalCents,
    allocatedCents,
    remainingCents: totalCents - allocatedCents,
  };
}

export function validateCommissionStatusTransition(currentStatus: string, nextStatus: string): void {
  const allowed: Record<string, string[]> = {
    pending: ['approved', 'cancelled'],
    approved: ['paid', 'cancelled'],
    paid: [],
    cancelled: [],
  };

  if (!allowed[currentStatus]?.includes(nextStatus)) {
    throw new DomainRuleError(
      409,
      'INVALID_STATUS_TRANSITION',
      `Transição de status de comissão inválida: ${currentStatus} -> ${nextStatus}.`
    );
  }
}

// RN-REN-01 to RN-REN-03: Rental Renewals
export interface RenewalSource {
  id: string;
  organizationId: string;
  opportunityId: string;
  propertyId: string | null;
  transactionType: string;
  status: string;
  contractStartDate: string | null;
  contractEndDate: string | null;
}

export interface RenewalCandidate {
  contractStartDate: string;
  contractEndDate: string | null;
  existingRenewalCount: number;
  existingSiblingPeriods: Array<{ id: string; contractStartDate: string; contractEndDate: string | null }>;
}

export function validateRentalRenewal(source: RenewalSource, candidate: RenewalCandidate): void {
  if (source.transactionType !== 'rent' || source.status !== 'confirmed' || !source.contractEndDate) {
    throw new DomainRuleError(
      409,
      'RENEWAL_SOURCE_INVALID',
      'Somente transações de locação confirmadas e com data final podem ser renovadas.'
    );
  }

  if (candidate.existingRenewalCount > 0) {
    throw new DomainRuleError(
      409,
      'RENEWAL_ALREADY_EXISTS',
      'Esta transação de locação já possui uma renovação direta confirmada.'
    );
  }

  if (candidate.contractStartDate <= source.contractEndDate) {
    throw new DomainRuleError(
      409,
      'RENTAL_PERIOD_OVERLAP',
      'A data de início da renovação deve ser posterior ao término do contrato anterior.'
    );
  }

  if (candidate.contractEndDate && candidate.contractEndDate < candidate.contractStartDate) {
    throw new DomainRuleError(
      422,
      'VALIDATION_ERROR',
      'A data final do contrato renovado não pode anteceder a data de início.'
    );
  }

  for (const period of candidate.existingSiblingPeriods) {
    if (period.id === source.id) continue;
    const pEnd = period.contractEndDate ?? '9999-12-31';
    const cEnd = candidate.contractEndDate ?? '9999-12-31';
    if (candidate.contractStartDate <= pEnd && cEnd >= period.contractStartDate) {
      throw new DomainRuleError(
        409,
        'RENTAL_PERIOD_OVERLAP',
        'O período informado sobrepõe outro contrato de locação existente.'
      );
    }
  }
}

// Opportunity stage <-> status coherence
export function validateOpportunityStageCoherence(
  opportunityStatus: string,
  stageType: string
): void {
  const valid =
    (opportunityStatus === 'open' && stageType === 'open') ||
    (opportunityStatus === 'won' && stageType === 'won') ||
    (opportunityStatus === 'lost' && stageType === 'lost');

  if (!valid) {
    throw new DomainRuleError(
      422,
      'INVALID_PIPELINE_STAGE',
      `Estado da oportunidade (${opportunityStatus}) incompatível com o tipo da etapa (${stageType}).`
    );
  }
}

// RN-CF-02: Custom Fields Validation
export interface CustomFieldDefinition {
  id: string;
  entityType: string;
  name: string;
  fieldType: string;
  options: string[] | null;
  isRequired: boolean;
  isActive: boolean;
}

export function validateCustomFieldValues(
  definitions: CustomFieldDefinition[],
  expectedEntityType: string,
  values: Array<{ fieldId: string; value: unknown }>
): Array<{ fieldId: string; value: unknown }> {
  const defMap = new Map(definitions.map((d) => [d.id, d]));
  const seen = new Set<string>();
  const sanitized: Array<{ fieldId: string; value: unknown }> = [];

  for (const item of values) {
    if (seen.has(item.fieldId)) {
      throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Campo personalizado duplicado na requisição.');
    }
    seen.add(item.fieldId);

    const def = defMap.get(item.fieldId);
    if (!def || !def.isActive || def.entityType !== expectedEntityType) {
      throw new DomainRuleError(
        422,
        'VALIDATION_ERROR',
        'Campo personalizado inexistente, inativo ou incompatível com esta entidade.'
      );
    }

    if (item.value === null || item.value === undefined || item.value === '') {
      if (def.isRequired) {
        throw new DomainRuleError(422, 'VALIDATION_ERROR', `Campo obrigatório: ${def.name}.`);
      }
      sanitized.push({ fieldId: item.fieldId, value: null });
      continue;
    }

    switch (def.fieldType) {
      case 'text':
        if (typeof item.value !== 'string') {
          throw new DomainRuleError(422, 'VALIDATION_ERROR', `Campo ${def.name} exige texto.`);
        }
        break;
      case 'number':
        if (typeof item.value !== 'number' || !Number.isFinite(item.value)) {
          throw new DomainRuleError(422, 'VALIDATION_ERROR', `Campo ${def.name} exige número válido.`);
        }
        break;
      case 'boolean':
        if (typeof item.value !== 'boolean') {
          throw new DomainRuleError(422, 'VALIDATION_ERROR', `Campo ${def.name} exige booleano.`);
        }
        break;
      case 'date':
        if (typeof item.value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item.value)) {
          throw new DomainRuleError(422, 'VALIDATION_ERROR', `Campo ${def.name} exige data YYYY-MM-DD.`);
        }
        break;
      case 'select':
        if (typeof item.value !== 'string' || (def.options && !def.options.includes(item.value))) {
          throw new DomainRuleError(422, 'VALIDATION_ERROR', `Opção inválida para ${def.name}.`);
        }
        break;
      case 'multiselect':
        if (
          !Array.isArray(item.value) ||
          item.value.some((v) => typeof v !== 'string' || (def.options && !def.options.includes(v)))
        ) {
          throw new DomainRuleError(422, 'VALIDATION_ERROR', `Seleção múltipla inválida para ${def.name}.`);
        }
        break;
      default:
        throw new DomainRuleError(422, 'VALIDATION_ERROR', `Tipo de campo não suportado: ${def.fieldType}`);
    }

    sanitized.push({ fieldId: item.fieldId, value: item.value });
  }

  for (const def of definitions) {
    if (def.isActive && def.isRequired && def.entityType === expectedEntityType) {
      const provided = sanitized.find((s) => s.fieldId === def.id);
      if (!provided || provided.value === null) {
        throw new DomainRuleError(422, 'VALIDATION_ERROR', `Campo personalizado obrigatório ausente: ${def.name}.`);
      }
    }
  }

  return sanitized;
}

// Purpose <-> Operation consistency
export function validatePurposeOperationCompatibility(
  propertyPurpose: string,
  operationType: 'buy' | 'sell' | 'rent'
): void {
  if (propertyPurpose === 'sale_and_rent') return;
  if (propertyPurpose === 'sale' && (operationType === 'buy' || operationType === 'sell')) return;
  if (propertyPurpose === 'rent' && operationType === 'rent') return;

  throw new DomainRuleError(
    422,
    'VALIDATION_ERROR',
    `A finalidade do imóvel (${propertyPurpose}) é incompatível com a modalidade da negociação (${operationType}).`
  );
}
