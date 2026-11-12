import { MoneyDecimal } from '@common/money/money';
import { type ActionRule, nextActions } from '@common/next-actions/next-actions';
import { bangkokDate, toBangkokIso } from '@common/time/bangkok';
import { type Vendor } from '@generated/prisma/client';

import {
  type AdminBillingStatementDto,
  type AdminPurchaseOrderDto,
  type ApLineDto,
  type BillingStatementDto,
  type GoodsReceiptDto,
  type PayableDto,
  type PurchaseOrderDto,
  type VendorDto,
  type VendorInvoiceDto,
} from './payables.dto';
import {
  type BsRow,
  type GrRow,
  type PayableRow,
  type PoRow,
  type StatementMoney,
} from './payables-query.service';
import { type StatementFacts } from './statement-actions';
import { type InvoiceRow } from './vendor-invoices.service';

type Amount = { toFixed(dp: number): string };
const m = (v: Amount) => v.toFixed(2);
const ZERO = new MoneyDecimal(0);

const lineDto = (l: PoRow['lines'][number] | GrRow['lines'][number]): ApLineDto => ({
  lineNo: l.lineNo,
  lineType: l.lineType,
  description: l.description,
  quantity: l.quantity,
  unitPrice: l.unitPrice.toFixed(6),
  netAmount: m(l.netAmount),
  vatAmount: m(l.vatAmount),
  grossAmount: m(l.grossAmount),
  whtCategory: l.whtCategory,
});

export const poDto = (r: PoRow): PurchaseOrderDto => ({
  id: r.publicId,
  poNumber: r.poNumber,
  poKind: r.poKind,
  status: r.status,
  factoryId: r.factory.publicId,
  jobNo: r.productionJob.jobNo,
  orderCode: r.order.orderCode,
  issuedAt: toBangkokIso(r.issuedAt),
  netAmount: m(r.netAmount),
  vatAmount: m(r.vatAmount),
  grossAmount: m(r.grossAmount),
  currency: 'THB',
  lines: r.lines.map(lineDto),
});

/** The factory as staff name it: trade name, else legal name (as the agents views do). */
export const factoryLabel = (f: { legalName: string; tradeName: string | null }): string =>
  f.tradeName?.trim() || f.legalName;

/** Admin finance only: the PO with the factory's name and code (never on a partner or store response). */
export const adminPoDto = (r: PoRow): AdminPurchaseOrderDto => ({
  ...poDto(r),
  factoryName: factoryLabel(r.factory),
  factoryCode: r.factory.code,
});

export const grDto = (r: GrRow): GoodsReceiptDto => ({
  id: r.publicId,
  grNumber: r.grNumber,
  poNumber: r.po.poNumber,
  receivedOn: bangkokDate(r.receivedOn),
  receivedQuantity: r.receivedQuantity,
  payableQuantity: r.payableQuantity,
  netAmount: m(r.netAmount),
  vatAmount: m(r.vatAmount),
  grossAmount: m(r.grossAmount),
  lines: r.lines.map(lineDto),
});

const lineKind = (l: BsRow['lines'][number]) => {
  if (l.cofundingContributionId !== null)
    return { kind: 'cofunding', reference: l.cofundingContribution?.order.orderCode ?? null, quantity: null };
  if (l.vendorDeductionId !== null)
    return { kind: 'deduction', reference: l.vendorDeduction?.claim?.claimNo ?? null, quantity: null };
  const gr = l.goodsReceipt;
  const grLine = gr?.lines.find((x) => x.lineNo === l.lineNo);
  const kind = grLine?.lineType ?? 'production';
  return {
    kind,
    reference: (kind === 'shipping' ? grLine?.shipment?.shipmentNo : null) ?? gr?.grNumber ?? null,
    quantity: grLine?.quantity ?? null,
  };
};

const NONE: StatementMoney = { deductions: ZERO, advanceOffset: ZERO, alreadyPaid: ZERO, remaining: ZERO };

/** A statement with its line kinds, money by kind and what is paid / owed on its jobs (U-B0.3). */
export const bsDto = (
  r: BsRow,
  money: StatementMoney = NONE,
  actions: { rules: ActionRule<StatementFacts>[]; perms: ReadonlySet<string> } | null = null,
): BillingStatementDto => {
  const lines = r.lines.map((l) => ({
    lineNo: l.lineNo,
    ...lineKind(l),
    description: l.description,
    netAmount: m(l.netAmount),
    vatAmount: m(l.vatAmount),
    grossAmount: m(l.grossAmount),
  }));
  const netOf = (kinds: string[]) =>
    lines
      .filter((l) => kinds.includes(l.kind))
      .reduce((a, l) => a.add(l.netAmount), new MoneyDecimal(0))
      .toFixed(2);
  const latest = r.vendorInvoices[0];
  return {
    id: r.publicId,
    bsNumber: r.bsNumber,
    factoryId: r.factory.publicId,
    status: r.status,
    periodFrom: bangkokDate(r.periodFrom),
    periodTo: bangkokDate(r.periodTo),
    netAmount: m(r.netAmount),
    vatAmount: m(r.vatAmount),
    grossAmount: m(r.grossAmount),
    disputeNote: r.disputeNote,
    confirmedAt: r.confirmedAt ? toBangkokIso(r.confirmedAt) : null,
    lines,
    generatedAt: toBangkokIso(r.generatedAt),
    currency: 'THB',
    totals: {
      production: netOf(['production']),
      shipping: netOf(['shipping']),
      other: netOf(['mockup', 'design', 'reproduction']),
      deductions: m(money.deductions),
      cofunding: netOf(['cofunding']),
      net: m(r.netAmount),
      vat: m(r.vatAmount),
      gross: m(r.grossAmount),
      advanceOffset: m(money.advanceOffset),
      alreadyPaid: m(money.alreadyPaid),
      remaining: m(money.remaining),
    },
    confirmedBy: r.confirmedBy
      ? { id: r.confirmedBy.publicId, displayName: r.confirmedBy.displayName }
      : null,
    disputedLineNos: r.disputedLineNos,
    taxInvoiceStatus: latest?.status ?? 'none',
    inputVatStatus: latest?.inputVatStatus ?? null,
    taxInvoices: r.vendorInvoices.map(invoiceDto),
    nextActions: actions
      ? nextActions(
          { status: r.status, invoiceStatuses: r.vendorInvoices.map((i) => i.status) },
          actions.rules,
          actions.perms,
        )
      : [],
  };
};

/** Admin finance only: the statement with the factory's name and code. */
export const adminBsDto = (r: BsRow, dto: BillingStatementDto): AdminBillingStatementDto => ({
  ...dto,
  factoryName: factoryLabel(r.factory),
  factoryCode: r.factory.code,
});

export const invoiceDto = (r: InvoiceRow): VendorInvoiceDto => ({
  id: r.publicId,
  vendorId: r.vendor.publicId,
  vendorName: r.vendor.legalName,
  bsNumber: r.billingStatement?.bsNumber ?? null,
  vendorInvoiceNo: r.vendorInvoiceNo,
  invoiceDate: bangkokDate(r.invoiceDate),
  sellerTaxId: r.sellerTaxId,
  sellerBranchCode: r.sellerBranchCode,
  isTaxInvoice: r.isTaxInvoice,
  source: r.source,
  netAmount: m(r.netAmount),
  vatAmount: m(r.vatAmount),
  grossAmount: m(r.grossAmount),
  inputVatStatus: r.inputVatStatus,
  status: r.status,
  rejectionReason: r.rejectionReason,
  fileId: r.file?.publicId ?? null,
  erpInvoiceId: r.erpSalesInvoice?.publicId ?? null,
  lines: r.lines.map((l) => ({
    description: l.description,
    accountCode: l.account?.code ?? null,
    netAmount: m(l.netAmount),
    vatAmount: m(l.vatAmount),
    whtCategory: l.whtCategory,
  })),
});

export const payableDto = (r: PayableRow): PayableDto => ({
  id: r.publicId,
  vendorId: r.vendor.publicId,
  vendorName: r.vendor.legalName,
  source: r.source,
  poNumber: r.purchaseOrder?.poNumber ?? null,
  orderCode: r.order?.orderCode ?? null,
  openNetAmount: m(r.openNetAmount),
  openVatAmount: m(r.openVatAmount),
  retentionPct: r.retentionPct.toFixed(4),
  eligibleAt: r.eligibleAt ? toBangkokIso(r.eligibleAt) : null,
  status: r.status,
  currency: 'THB',
});

export const vendorDto = (v: Vendor): VendorDto => ({
  id: v.publicId,
  kind: v.kind,
  legalName: v.legalName,
  juristicType: v.juristicType,
  taxId: v.taxId,
  branchCode: v.branchCode,
  isVatRegistered: v.isVatRegistered,
  defaultWhtCategory: v.defaultWhtCategory,
  paymentTermsDays: v.paymentTermsDays,
});
