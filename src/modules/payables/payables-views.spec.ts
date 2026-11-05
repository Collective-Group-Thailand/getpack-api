import { MoneyDecimal } from '@common/money/money';
import { ACCOUNT_ENTRY_KINDS } from '@modules/payouts/payouts.dto';
import { DECORATORS } from '@nestjs/swagger';

import {
  ADMIN_BS_EXAMPLE,
  ADMIN_PO_EXAMPLE,
  AdminBillingStatementDto,
  AdminPurchaseOrderDto,
  BillingStatementDto,
  PurchaseOrderDto,
} from './payables.dto';
import { ACCOUNT_ENTRY_KIND, type BsRow, type PoRow } from './payables-query.service';
import { adminBsDto, adminPoDto, bsDto, factoryLabel, poDto } from './payables-views';

const fields = (cls: abstract new () => unknown): string[] =>
  (
    (Reflect.getMetadata(DECORATORS.API_MODEL_PROPERTIES_ARRAY, cls.prototype) as string[] | undefined) ?? []
  ).map((k) => k.replace(/^:/, ''));

const factory = {
  publicId: '0192f3a0-7c1e-7d2a-9b1f-000000000009',
  code: 'F9001',
  legalName: 'บริษัท โรงพิมพ์ทดสอบ จำกัด',
  tradeName: 'โรงพิมพ์ทดสอบ',
};
const zero = new MoneyDecimal(0);
const po = {
  publicId: 'po-1',
  poNumber: 'DEVPO-26-00001',
  poKind: 'production',
  status: 'issued',
  factory,
  productionJob: { jobNo: 'JOB-1' },
  order: { orderCode: 'PK-1' },
  issuedAt: new Date('2026-10-20T03:00:00Z'),
  netAmount: zero,
  vatAmount: zero,
  grossAmount: zero,
  lines: [],
} as unknown as PoRow;

/** Admin finance names the factory on purchase orders and billing statements (D-463 follow-up, admin only). */
describe('payables views: factory name for staff', () => {
  it('adds the factory name (trade name, else legal name) and code to the admin PO only', () => {
    expect(adminPoDto(po)).toMatchObject({
      factoryId: factory.publicId,
      factoryName: 'โรงพิมพ์ทดสอบ',
      factoryCode: 'F9001',
    });
    expect(poDto(po)).not.toHaveProperty('factoryName');
    expect(poDto(po)).not.toHaveProperty('factoryCode');
    expect(factoryLabel({ legalName: 'บริษัท ก จำกัด', tradeName: null })).toBe('บริษัท ก จำกัด');
    expect(factoryLabel({ legalName: 'บริษัท ก จำกัด', tradeName: '  ' })).toBe('บริษัท ก จำกัด');
  });

  it('adds them to the admin billing statement', () => {
    const base = { id: 'bs-1', factoryId: factory.publicId } as unknown as BillingStatementDto;
    expect(adminBsDto({ factory } as unknown as BsRow, base)).toEqual({
      ...base,
      factoryName: 'โรงพิมพ์ทดสอบ',
      factoryCode: 'F9001',
    });
  });

  it('documents the fields on the admin contracts only', () => {
    for (const cls of [AdminPurchaseOrderDto, AdminBillingStatementDto])
      expect(fields(cls)).toEqual(expect.arrayContaining(['factoryId', 'factoryName', 'factoryCode']));
    for (const cls of [PurchaseOrderDto, BillingStatementDto]) {
      expect(fields(cls)).not.toContain('factoryName');
      expect(fields(cls)).not.toContain('factoryCode');
    }
    expect(ADMIN_PO_EXAMPLE).toHaveProperty('factoryName');
    expect(ADMIN_BS_EXAMPLE).toHaveProperty('factoryCode');
  });
});

/** D-506: the co-funding line of a statement — its own kind, the order as reference and a totals row (≤ 0). */
describe('payables views: co-funding lines', () => {
  const money = (v: string) => new MoneyDecimal(v);
  const statement = {
    publicId: 'bs-2',
    bsNumber: 'BS-26-00088',
    factory,
    status: 'sent',
    periodFrom: new Date('2026-11-01T00:00:00Z'),
    periodTo: new Date('2026-11-18T00:00:00Z'),
    netAmount: money('7520.00'),
    vatAmount: money('560.00'),
    grossAmount: money('8080.00'),
    disputeNote: null,
    confirmedAt: null,
    generatedAt: new Date('2026-11-18T09:40:00Z'),
    confirmedBy: null,
    disputedLineNos: [],
    vendorInvoices: [],
    lines: [
      {
        lineNo: 1,
        vendorDeductionId: null,
        cofundingContributionId: null,
        goodsReceipt: {
          grNumber: 'GR-1',
          lines: [{ lineNo: 1, lineType: 'production', quantity: 500, shipment: null }],
        },
        description: 'GR-1 production',
        netAmount: money('8000.00'),
        vatAmount: money('560.00'),
        grossAmount: money('8560.00'),
      },
      {
        lineNo: 2,
        vendorDeductionId: null,
        cofundingContributionId: 7n,
        cofundingContribution: { order: { orderCode: 'GP-2611-00123' } },
        goodsReceipt: null,
        description: 'ส่วนร่วมส่วนลด (co-funding) — สั่งกล่องลูกฟูกสัปดาห์นี้ ลด 5%',
        netAmount: money('-480.00'),
        vatAmount: money('0.00'),
        grossAmount: money('-480.00'),
      },
    ],
  } as unknown as BsRow;

  it('names the line kind cofunding with the order code and sums it in totals.cofunding', () => {
    const dto = bsDto(statement);
    expect(dto.lines[1]).toMatchObject({
      kind: 'cofunding',
      reference: 'GP-2611-00123',
      quantity: null,
      netAmount: '-480.00',
      vatAmount: '0.00',
    });
    expect(dto.totals.cofunding).toBe('-480.00');
    expect(dto.totals.production).toBe('8000.00');
    expect(dto.totals.net).toBe('7520.00');
  });
});

describe('statement of account: co-funding entries (D-506)', () => {
  it('shows P20F / P20FR journals (source cofunding_contribution) as kind cofunding', () => {
    expect(ACCOUNT_ENTRY_KIND['cofunding_contribution']).toBe('cofunding');
    expect(ACCOUNT_ENTRY_KINDS).toContain('cofunding');
  });
});
