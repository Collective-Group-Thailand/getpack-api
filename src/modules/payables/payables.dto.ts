import { NextActionDto } from '@common/next-actions/next-action.dto';
import { PageQuery } from '@common/pagination/pagination.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UserRefDto } from '@platform/approvals/approvals.dto';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { STATEMENT_QUEUES, type StatementQueue } from './statement-queues';

/** Payables (B5.3): factory POs, GRs, billing statements, vendor invoices, payables, vendors. Money: strings, THB. */

const MONEY = /^\d{1,12}\.\d{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TAX_ID = /^\d{13}$/;
const BRANCH = /^\d{5}$/;

export const PO_KINDS = ['production', 'mockup', 'reproduction'] as const;
export const PO_STATUSES = ['issued', 'accepted', 'cancelled', 'received', 'closed'] as const;
export const PO_LINE_TYPES = ['production', 'shipping', 'mockup', 'design', 'reproduction'] as const;
export const WHT_CATEGORIES = ['hire_of_work', 'transport', 'service', 'none', 'commission'] as const;
export const BS_STATUSES = ['generated', 'sent', 'confirmed', 'disputed', 'superseded'] as const;
export const VI_STATUSES = ['recorded', 'validated', 'rejected', 'void'] as const;
export const INPUT_VAT_STATUSES = ['claimable', 'pending_document', 'not_claimable'] as const;
export const VI_SOURCES = ['e_tax', 'pdf_upload', 'manual', 'erp'] as const;
export const PAYABLE_SOURCES = ['advance', 'goods_receipt', 'vendor_invoice', 'retention'] as const;
export const PAYABLE_STATUSES = ['open', 'eligible', 'in_run', 'paid', 'cancelled'] as const;
export const VENDOR_KINDS = ['factory', 'carrier', 'freelancer', 'service', 'other', 'sales_agent'] as const;
export const JURISTIC_TYPES = ['company', 'partnership', 'individual'] as const;

export const AP_IDS = {
  po: '0192f3a0-7c1e-7d2a-9b1f-000000530001',
  gr: '0192f3a0-7c1e-7d2a-9b1f-000000530002',
  bs: '0192f3a0-7c1e-7d2a-9b1f-000000530003',
  vi: '0192f3a0-7c1e-7d2a-9b1f-000000530004',
  payable: '0192f3a0-7c1e-7d2a-9b1f-000000530005',
  vendor: '0192f3a0-7c1e-7d2a-9b1f-000000530006',
  factory: '0192f3a0-7c1e-7d2a-9b1f-000000000501',
  order: '0192f3a0-7c1e-7d2a-9b1f-0000000c0001',
  file: '0192f3a0-7c1e-7d2a-9b1f-0000000a0003',
};

export class ApLineDto {
  @ApiProperty({ type: 'integer', example: 1 })
  lineNo!: number;

  @ApiProperty({ enum: PO_LINE_TYPES, enumName: 'PoLineType', example: 'production' })
  lineType!: string;

  @ApiProperty({ example: 'กล่องพับ — JOB2610-00001' })
  description!: string;

  @ApiProperty({ type: 'integer', example: 1000 })
  quantity!: number;

  @ApiProperty({ example: '8.000000', description: 'Unit price (6 decimals)' })
  unitPrice!: string;

  @ApiProperty({ example: '8000.00' })
  netAmount!: string;

  @ApiProperty({ example: '560.00' })
  vatAmount!: string;

  @ApiProperty({ example: '8560.00' })
  grossAmount!: string;

  @ApiProperty({ enum: WHT_CATEGORIES, enumName: 'WhtCategory', example: 'hire_of_work' })
  whtCategory!: string;
}

export class PurchaseOrderDto {
  @ApiProperty({ format: 'uuid', example: AP_IDS.po })
  id!: string;

  @ApiProperty({ example: 'DEVPO-26-00001' })
  poNumber!: string;

  @ApiProperty({
    enum: PO_KINDS,
    enumName: 'JobKind',
    example: 'production',
    description: 'The kind of the released job',
  })
  poKind!: string;

  @ApiProperty({ enum: PO_STATUSES, enumName: 'PoStatus', example: 'accepted' })
  status!: string;

  @ApiProperty({ format: 'uuid', example: AP_IDS.factory })
  factoryId!: string;

  @ApiProperty({ example: 'JOB2610-00001' })
  jobNo!: string;

  @ApiProperty({ example: 'O2610-00001' })
  orderCode!: string;

  @ApiProperty({ format: 'date-time', example: '2026-10-05T10:00:00+07:00' })
  issuedAt!: string;

  @ApiProperty({ example: '8000.00' })
  netAmount!: string;

  @ApiProperty({ example: '560.00' })
  vatAmount!: string;

  @ApiProperty({ example: '8560.00' })
  grossAmount!: string;

  @ApiProperty({ example: 'THB' })
  currency!: string;

  @ApiProperty({ type: [ApLineDto] })
  lines!: ApLineDto[];
}

const LINE_EXAMPLE: ApLineDto = {
  lineNo: 1,
  lineType: 'production',
  description: 'กล่องพับ — JOB2610-00001',
  quantity: 1000,
  unitPrice: '8.000000',
  netAmount: '8000.00',
  vatAmount: '560.00',
  grossAmount: '8560.00',
  whtCategory: 'hire_of_work',
};
export const PO_EXAMPLE: PurchaseOrderDto = {
  id: AP_IDS.po,
  poNumber: 'DEVPO-26-00001',
  poKind: 'production',
  status: 'accepted',
  factoryId: AP_IDS.factory,
  jobNo: 'JOB2610-00001',
  orderCode: 'O2610-00001',
  issuedAt: '2026-10-05T10:00:00+07:00',
  netAmount: '8000.00',
  vatAmount: '560.00',
  grossAmount: '8560.00',
  currency: 'THB',
  lines: [LINE_EXAMPLE],
};

/**
 * Admin finance (D-463 follow-up, 2026-10-31): staff see which factory a purchase order is for by name and code,
 * not only its id. Admin only — the factory reads its own POs as {@link PurchaseOrderDto}; customers never see
 * factories (D-050, D-435). No rule restricts factory names on getpack's own finance documents (D-010, D-090).
 */
export class AdminPurchaseOrderDto extends PurchaseOrderDto {
  @ApiProperty({
    example: 'โรงพิมพ์ตัวอย่าง',
    description: 'The factory’s trade name, else its legal name',
  })
  factoryName!: string;

  @ApiProperty({ example: 'F0001', description: 'Staff-facing factory code' })
  factoryCode!: string;
}

export const ADMIN_PO_EXAMPLE: AdminPurchaseOrderDto = {
  ...PO_EXAMPLE,
  factoryName: 'โรงพิมพ์ตัวอย่าง',
  factoryCode: 'F0001',
};

export class ApListQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid', description: 'Factory (staff only; factories see their own)' })
  @IsOptional()
  @IsUUID()
  factoryId?: string;

  @ApiPropertyOptional({ example: 'accepted', description: 'Status of the listed documents' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  status?: string;
}

export class GoodsReceiptDto {
  @ApiProperty({ format: 'uuid', example: AP_IDS.gr })
  id!: string;

  @ApiProperty({ example: 'DEVGR-26-00001' })
  grNumber!: string;

  @ApiProperty({ example: 'DEVPO-26-00001' })
  poNumber!: string;

  @ApiProperty({ format: 'date', example: '2026-10-20' })
  receivedOn!: string;

  @ApiProperty({ type: 'integer', example: 990 })
  receivedQuantity!: number;

  @ApiProperty({ type: 'integer', example: 990, description: 'min(delivered, ordered) (D-165)' })
  payableQuantity!: number;

  @ApiProperty({ example: '7960.00' })
  netAmount!: string;

  @ApiProperty({ example: '557.20' })
  vatAmount!: string;

  @ApiProperty({ example: '8517.20' })
  grossAmount!: string;

  @ApiProperty({ type: [ApLineDto] })
  lines!: ApLineDto[];
}

export const GR_EXAMPLE: GoodsReceiptDto = {
  id: AP_IDS.gr,
  grNumber: 'DEVGR-26-00001',
  poNumber: 'DEVPO-26-00001',
  receivedOn: '2026-10-20',
  receivedQuantity: 990,
  payableQuantity: 990,
  netAmount: '7960.00',
  vatAmount: '557.20',
  grossAmount: '8517.20',
  lines: [LINE_EXAMPLE],
};

/** What a statement line bills (U-B0.3): the goods-receipt line type, or a claim deduction (D-083). */
export const BS_LINE_KINDS = [
  'production',
  'shipping',
  'mockup',
  'design',
  'reproduction',
  'deduction',
  // D-506: the factory's co-funding share of a capacity deal discount, netted (negative, VAT 0).
  'cofunding',
] as const;

export class BillingStatementLineDto {
  @ApiProperty({ type: 'integer', example: 1, description: 'The line id within the statement' })
  lineNo!: number;

  @ApiProperty({ enum: BS_LINE_KINDS, enumName: 'BillingStatementLineKind', example: 'production' })
  kind!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'DEVGR-26-00001',
    description: 'The goods receipt (production) or shipment (shipping) or claim (deduction) the line bills',
  })
  reference!: string | null;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    example: 1000,
    description: 'Billed quantity: min(delivered, ordered) for production (D-165); null for a deduction',
  })
  quantity!: number | null;

  @ApiProperty({ example: 'DEVGR-26-00001 กล่องพับ' })
  description!: string;

  @ApiProperty({ example: '7920.00' })
  netAmount!: string;

  @ApiProperty({ example: '554.40' })
  vatAmount!: string;

  @ApiProperty({ example: '8474.40' })
  grossAmount!: string;
}

/**
 * The money of a statement (U-B0.3, D-022). Net amounts by line kind; `advanceOffset` is the advance getpack already
 * paid and applied to this job (P16); `alreadyPaid` what getpack paid on the statement's jobs (advance, balance and
 * released retention, tax withheld included — the factory holds the 50 ทวิ); `remaining` what getpack still owes
 * on them (open, eligible and in-run payables, retention held included), VAT included.
 */
export class BillingStatementTotalsDto {
  @ApiProperty({ example: '7920.00' })
  production!: string;

  @ApiProperty({ example: '40.00' })
  shipping!: string;

  @ApiProperty({ example: '0.00', description: 'Mock-up, design and reproduction lines' })
  other!: string;

  @ApiProperty({
    example: '0.00',
    description: 'Claim deductions applied to the statement’s payables (D-083)',
  })
  deductions!: string;

  @ApiProperty({
    example: '0.00',
    description: 'Sum of the `cofunding` lines “ส่วนร่วมส่วนลด (co-funding)” (≤ 0, D-506)',
  })
  cofunding!: string;

  @ApiProperty({ example: '7960.00' })
  net!: string;

  @ApiProperty({ example: '557.20' })
  vat!: string;

  @ApiProperty({ example: '8517.20' })
  gross!: string;

  @ApiProperty({ example: '2555.16' })
  advanceOffset!: string;

  @ApiProperty({ example: '2555.16' })
  alreadyPaid!: string;

  @ApiProperty({ example: '5962.04' })
  remaining!: string;
}

/** Where the factory tax invoice for a statement stands: `none` until one is submitted, else the latest one’s status. */
export const BS_TAX_INVOICE_STATUSES = ['none', 'recorded', 'validated', 'rejected'] as const;

export class BillingStatementDto {
  @ApiProperty({ format: 'uuid', example: AP_IDS.bs })
  id!: string;

  @ApiProperty({ example: 'DEVBS-26-00001' })
  bsNumber!: string;

  @ApiProperty({ format: 'uuid', example: AP_IDS.factory })
  factoryId!: string;

  @ApiProperty({ enum: BS_STATUSES, enumName: 'BillingStatementStatus', example: 'sent' })
  status!: string;

  @ApiProperty({ format: 'date', example: '2026-10-05' })
  periodFrom!: string;

  @ApiProperty({ format: 'date', example: '2026-10-20' })
  periodTo!: string;

  @ApiProperty({ example: '7960.00' })
  netAmount!: string;

  @ApiProperty({ example: '557.20' })
  vatAmount!: string;

  @ApiProperty({ example: '8517.20' })
  grossAmount!: string;

  @ApiProperty({ type: String, nullable: true, example: null })
  disputeNote!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: null })
  confirmedAt!: string | null;

  @ApiProperty({ type: [BillingStatementLineDto] })
  lines!: BillingStatementLineDto[];

  @ApiProperty({ format: 'date-time', example: '2026-10-20T10:00:00+07:00' })
  generatedAt!: string;

  @ApiProperty({ example: 'THB' })
  currency!: string;

  @ApiProperty({ type: BillingStatementTotalsDto })
  totals!: BillingStatementTotalsDto;

  @ApiProperty({ type: UserRefDto, nullable: true, example: null, description: 'Who confirmed it' })
  confirmedBy!: UserRefDto | null;

  @ApiProperty({
    type: 'integer',
    isArray: true,
    example: [],
    description: 'Line numbers the factory named in its latest dispute (empty when none were named)',
  })
  disputedLineNos!: number[];

  @ApiProperty({
    enum: BS_TAX_INVOICE_STATUSES,
    enumName: 'BillingStatementTaxInvoiceStatus',
    example: 'none',
  })
  taxInvoiceStatus!: string;

  @ApiProperty({
    enum: INPUT_VAT_STATUSES,
    enumName: 'InputVatStatus',
    nullable: true,
    example: null,
    description: 'Input VAT status of the latest tax invoice (§2); null before one is submitted',
  })
  inputVatStatus!: string | null;

  @ApiProperty({
    type: () => VendorInvoiceDto,
    isArray: true,
    description: 'The factory tax invoices submitted for the statement, newest first (void ones left out)',
  })
  taxInvoices!: VendorInvoiceDto[];

  @ApiProperty({ type: [NextActionDto], description: 'What the signed-in user may do on it now (U-B0.3)' })
  nextActions!: NextActionDto[];
}

export const BS_EXAMPLE: BillingStatementDto = {
  id: AP_IDS.bs,
  bsNumber: 'DEVBS-26-00001',
  factoryId: AP_IDS.factory,
  status: 'sent',
  periodFrom: '2026-10-05',
  periodTo: '2026-10-20',
  netAmount: '7960.00',
  vatAmount: '557.20',
  grossAmount: '8517.20',
  disputeNote: null,
  confirmedAt: null,
  lines: [
    {
      lineNo: 1,
      kind: 'production',
      reference: 'DEVGR-26-00001',
      quantity: 1000,
      description: 'DEVGR-26-00001 กล่องพับ',
      netAmount: '7920.00',
      vatAmount: '554.40',
      grossAmount: '8474.40',
    },
  ],
  generatedAt: '2026-10-20T10:00:00+07:00',
  currency: 'THB',
  totals: {
    production: '7920.00',
    shipping: '40.00',
    other: '0.00',
    deductions: '0.00',
    cofunding: '0.00',
    net: '7960.00',
    vat: '557.20',
    gross: '8517.20',
    advanceOffset: '2555.16',
    alreadyPaid: '2555.16',
    remaining: '5962.04',
  },
  confirmedBy: null,
  disputedLineNos: [],
  taxInvoiceStatus: 'none',
  inputVatStatus: null,
  taxInvoices: [],
  nextActions: [
    { key: 'billing_statement.confirm', irreversible: true, disabledReason: null },
    { key: 'billing_statement.dispute', irreversible: false, disabledReason: null },
  ],
};

/** Admin finance: the billing statement with the factory's name and code (D-463 follow-up; admin only). */
export class AdminBillingStatementDto extends BillingStatementDto {
  @ApiProperty({
    example: 'โรงพิมพ์ตัวอย่าง',
    description: 'The factory’s trade name, else its legal name',
  })
  factoryName!: string;

  @ApiProperty({ example: 'F0001', description: 'Staff-facing factory code' })
  factoryCode!: string;
}

export const ADMIN_BS_EXAMPLE: AdminBillingStatementDto = {
  ...BS_EXAMPLE,
  factoryName: 'โรงพิมพ์ตัวอย่าง',
  factoryCode: 'F0001',
};

export class DisputeStatementDto {
  @ApiProperty({ example: 'ยอดขนส่งไม่ตรงกับใบส่งของ', description: 'What is wrong with the statement' })
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  note!: string;

  @ApiPropertyOptional({
    type: 'integer',
    isArray: true,
    example: [2],
    description: 'The disputed lines (`lineNo` of the statement), when the factory can name them (U-B0.3)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  @Min(1, { each: true })
  lineNos?: number[];
}

export class StatementListQuery extends PageQuery {
  @ApiPropertyOptional({ format: 'uuid', description: 'Factory (staff only; factories see their own)' })
  @IsOptional()
  @IsUUID()
  factoryId?: string;

  @ApiPropertyOptional({ enum: BS_STATUSES, enumName: 'BillingStatementStatus' })
  @IsOptional()
  @IsIn(BS_STATUSES)
  status?: (typeof BS_STATUSES)[number];

  @ApiPropertyOptional({
    enum: STATEMENT_QUEUES,
    enumName: 'BillingStatementQueue',
    description:
      'A work queue: `missing_tax_invoice` = confirmed with no recorded or validated factory tax invoice (the ' +
      'dashboard card, D-090)',
  })
  @IsOptional()
  @IsIn(STATEMENT_QUEUES)
  queue?: StatementQueue;
}

export class CaptureTaxInvoiceDto {
  @ApiProperty({ example: 'IV2610-0099', description: 'The factory’s own tax invoice number' })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  vendorInvoiceNo!: string;

  @ApiProperty({ format: 'date', example: '2026-10-21' })
  @Matches(DAY)
  invoiceDate!: string;

  @ApiProperty({ example: '0000000000001', pattern: TAX_ID.source })
  @Matches(TAX_ID)
  sellerTaxId!: string;

  @ApiProperty({ example: '00000', pattern: BRANCH.source })
  @Matches(BRANCH)
  sellerBranchCode!: string;

  @ApiProperty({ example: '7960.00', pattern: MONEY.source })
  @Matches(MONEY)
  netAmount!: string;

  @ApiProperty({ example: '557.20', pattern: MONEY.source })
  @Matches(MONEY)
  vatAmount!: string;

  @ApiProperty({ enum: ['e_tax', 'pdf_upload'], enumName: 'TaxInvoiceCaptureSource', example: 'pdf_upload' })
  @IsIn(['e_tax', 'pdf_upload'])
  source!: 'e_tax' | 'pdf_upload';

  @ApiPropertyOptional({
    example: '0192f3a0-7c1e-7d2a-9b1f-0000000b2000',
    format: 'uuid',
    description:
      'The uploaded PDF / e-Tax file (purpose `document`). For `e_tax` this file is the e-Tax document itself; its ' +
      'reference is `vendorInvoiceNo` — there is no separate e-Tax reference field (U-B0.3).',
  })
  @IsOptional()
  @IsUUID()
  fileId?: string;
}

export class ValidateInvoiceDto {
  @ApiProperty({ example: true, description: 'false rejects the invoice (reason required)' })
  @IsBoolean()
  valid!: boolean;

  @ApiPropertyOptional({ example: 'เลขผู้เสียภาษีไม่ตรง' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class VendorInvoiceLineDto {
  @ApiProperty({ example: 'ค่าขนส่ง Flash' })
  description!: string;

  @ApiProperty({ type: String, nullable: true, example: '5130' })
  accountCode!: string | null;

  @ApiProperty({ example: '100.00' })
  netAmount!: string;

  @ApiProperty({ example: '7.00' })
  vatAmount!: string;

  @ApiProperty({ enum: WHT_CATEGORIES, enumName: 'WhtCategory', example: 'transport' })
  whtCategory!: string;
}

export class VendorInvoiceDto {
  @ApiProperty({ format: 'uuid', example: AP_IDS.vi })
  id!: string;

  @ApiProperty({ format: 'uuid', example: AP_IDS.vendor })
  vendorId!: string;

  @ApiProperty({ example: 'บริษัท ขนส่งตัวอย่าง จำกัด (fake)' })
  vendorName!: string;

  @ApiProperty({ type: String, nullable: true, example: 'DEVBS-26-00001' })
  bsNumber!: string | null;

  @ApiProperty({ example: 'IV2610-0099' })
  vendorInvoiceNo!: string;

  @ApiProperty({ format: 'date', example: '2026-10-21' })
  invoiceDate!: string;

  @ApiProperty({ example: '0000000000001' })
  sellerTaxId!: string;

  @ApiProperty({ example: '00000' })
  sellerBranchCode!: string;

  @ApiProperty({ example: true })
  isTaxInvoice!: boolean;

  @ApiProperty({ enum: VI_SOURCES, enumName: 'VendorInvoiceSource', example: 'pdf_upload' })
  source!: string;

  @ApiProperty({ example: '7960.00' })
  netAmount!: string;

  @ApiProperty({ example: '557.20' })
  vatAmount!: string;

  @ApiProperty({ example: '8517.20' })
  grossAmount!: string;

  @ApiProperty({ enum: INPUT_VAT_STATUSES, enumName: 'InputVatStatus', example: 'pending_document' })
  inputVatStatus!: string;

  @ApiProperty({ enum: VI_STATUSES, enumName: 'VendorInvoiceStatus', example: 'recorded' })
  status!: string;

  @ApiProperty({ type: String, nullable: true, example: null })
  rejectionReason!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true, example: AP_IDS.file })
  fileId!: string | null;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    example: null,
    description: 'D-433: the factory’s own ERP invoice this tax invoice is (source `erp`)',
  })
  erpInvoiceId!: string | null;

  @ApiProperty({ type: [VendorInvoiceLineDto] })
  lines!: VendorInvoiceLineDto[];
}

export const VI_EXAMPLE: VendorInvoiceDto = {
  id: AP_IDS.vi,
  vendorId: AP_IDS.vendor,
  vendorName: 'โรงพิมพ์ตัวอย่าง (fake)',
  bsNumber: 'DEVBS-26-00001',
  vendorInvoiceNo: 'IV2610-0099',
  invoiceDate: '2026-10-21',
  sellerTaxId: '0000000000001',
  sellerBranchCode: '00000',
  isTaxInvoice: true,
  source: 'pdf_upload',
  netAmount: '7960.00',
  vatAmount: '557.20',
  grossAmount: '8517.20',
  inputVatStatus: 'pending_document',
  status: 'recorded',
  rejectionReason: null,
  fileId: AP_IDS.file,
  erpInvoiceId: null,
  lines: [],
};

export class VendorInvoiceListQuery extends PageQuery {
  @ApiPropertyOptional({ enum: VI_STATUSES, enumName: 'VendorInvoiceStatus' })
  @IsOptional()
  @IsIn(VI_STATUSES)
  status?: (typeof VI_STATUSES)[number];

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  vendorId?: string;
}

export class PayableDto {
  @ApiProperty({ format: 'uuid', example: AP_IDS.payable })
  id!: string;

  @ApiProperty({ format: 'uuid', example: AP_IDS.vendor })
  vendorId!: string;

  @ApiProperty({ example: 'โรงพิมพ์ตัวอย่าง (fake)' })
  vendorName!: string;

  @ApiProperty({ enum: PAYABLE_SOURCES, enumName: 'PayableSource', example: 'goods_receipt' })
  source!: string;

  @ApiProperty({ type: String, nullable: true, example: 'DEVPO-26-00001' })
  poNumber!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'O2610-00001' })
  orderCode!: string | null;

  @ApiProperty({ example: '5560.00', description: 'Net still to pay' })
  openNetAmount!: string;

  @ApiProperty({ example: '389.20', description: 'VAT still to pay' })
  openVatAmount!: string;

  @ApiProperty({ example: '5.0000', description: 'Retention % held on payment (D-164)' })
  retentionPct!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: '2026-10-27T10:00:00+07:00' })
  eligibleAt!: string | null;

  @ApiProperty({ enum: PAYABLE_STATUSES, enumName: 'PayableStatus', example: 'open' })
  status!: string;

  @ApiProperty({ example: 'THB' })
  currency!: string;
}

export const PAYABLE_EXAMPLE: PayableDto = {
  id: AP_IDS.payable,
  vendorId: AP_IDS.vendor,
  vendorName: 'โรงพิมพ์ตัวอย่าง (fake)',
  source: 'goods_receipt',
  poNumber: 'DEVPO-26-00001',
  orderCode: 'O2610-00001',
  openNetAmount: '5560.00',
  openVatAmount: '389.20',
  retentionPct: '5.0000',
  eligibleAt: '2026-10-27T10:00:00+07:00',
  status: 'open',
  currency: 'THB',
};

export class PayableListQuery extends PageQuery {
  @ApiPropertyOptional({ enum: PAYABLE_STATUSES, enumName: 'PayableStatus' })
  @IsOptional()
  @IsIn(PAYABLE_STATUSES)
  status?: (typeof PAYABLE_STATUSES)[number];

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  vendorId?: string;
}

export class VendorDto {
  @ApiProperty({ format: 'uuid', example: AP_IDS.vendor })
  id!: string;

  @ApiProperty({ enum: VENDOR_KINDS, enumName: 'VendorKind', example: 'carrier' })
  kind!: string;

  @ApiProperty({ example: 'บริษัท ขนส่งตัวอย่าง จำกัด (fake)' })
  legalName!: string;

  @ApiProperty({ enum: JURISTIC_TYPES, enumName: 'JuristicType', example: 'company' })
  juristicType!: string;

  @ApiProperty({ example: '0000000000002' })
  taxId!: string;

  @ApiProperty({ example: '00000' })
  branchCode!: string;

  @ApiProperty({ example: true })
  isVatRegistered!: boolean;

  @ApiProperty({ enum: WHT_CATEGORIES, enumName: 'WhtCategory', example: 'transport' })
  defaultWhtCategory!: string;

  @ApiProperty({ type: 'integer', example: 30 })
  paymentTermsDays!: number;
}

export const VENDOR_EXAMPLE: VendorDto = {
  id: AP_IDS.vendor,
  kind: 'carrier',
  legalName: 'บริษัท ขนส่งตัวอย่าง จำกัด (fake)',
  juristicType: 'company',
  taxId: '0000000000002',
  branchCode: '00000',
  isVatRegistered: true,
  defaultWhtCategory: 'transport',
  paymentTermsDays: 30,
};

export class CreateVendorDto {
  @ApiProperty({
    enum: ['carrier', 'freelancer', 'service', 'other'],
    enumName: 'OtherVendorKind',
    example: 'carrier',
  })
  @IsIn(['carrier', 'freelancer', 'service', 'other'])
  kind!: 'carrier' | 'freelancer' | 'service' | 'other';

  @ApiProperty({ example: 'บริษัท ขนส่งตัวอย่าง จำกัด (fake)' })
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  legalName!: string;

  @ApiProperty({
    enum: JURISTIC_TYPES,
    enumName: 'JuristicType',
    example: 'company',
    description: 'individual → ภ.ง.ด.3, else ภ.ง.ด.53',
  })
  @IsIn(JURISTIC_TYPES)
  juristicType!: (typeof JURISTIC_TYPES)[number];

  @ApiProperty({ example: '0000000000002', pattern: TAX_ID.source })
  @Matches(TAX_ID)
  taxId!: string;

  @ApiPropertyOptional({ example: '00000', pattern: BRANCH.source })
  @IsOptional()
  @Matches(BRANCH)
  branchCode?: string;

  @ApiProperty({ example: true })
  @IsBoolean()
  isVatRegistered!: boolean;

  @ApiProperty({ enum: WHT_CATEGORIES, enumName: 'WhtCategory', example: 'transport' })
  @IsIn(WHT_CATEGORIES)
  defaultWhtCategory!: (typeof WHT_CATEGORIES)[number];

  @ApiProperty({ type: 'integer', example: 30 })
  @IsInt()
  @Min(0)
  @Max(180)
  paymentTermsDays!: number;
}

export class BillLineInputDto {
  @ApiProperty({ example: 'ค่าขนส่ง Flash ออเดอร์ O2610-00001' })
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  description!: string;

  @ApiProperty({ example: '5130', description: 'Expense / cost / asset account (not a control account)' })
  @Matches(/^[0-9A-Z][0-9A-Z.-]*$/)
  accountCode!: string;

  @ApiProperty({ example: '100.00', pattern: MONEY.source })
  @Matches(MONEY)
  netAmount!: string;

  @ApiProperty({ example: '7.00', pattern: MONEY.source })
  @Matches(MONEY)
  vatAmount!: string;

  @ApiProperty({ enum: WHT_CATEGORIES, enumName: 'WhtCategory', example: 'transport' })
  @IsIn(WHT_CATEGORIES)
  whtCategory!: (typeof WHT_CATEGORIES)[number];
}

export class RecordBillDto {
  @ApiProperty({ example: 'FL-2610-0001' })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  vendorInvoiceNo!: string;

  @ApiProperty({ format: 'date', example: '2026-10-21' })
  @Matches(DAY)
  invoiceDate!: string;

  @ApiProperty({ example: true, description: 'A valid tax invoice (input VAT claimable, §2)' })
  @IsBoolean()
  isTaxInvoice!: boolean;

  @ApiProperty({ type: [BillLineInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => BillLineInputDto)
  lines!: BillLineInputDto[];

  @ApiPropertyOptional({ example: '0192f3a0-7c1e-7d2a-9b1f-0000000b2016', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  orderId?: string;

  @ApiPropertyOptional({ example: '0192f3a0-7c1e-7d2a-9b1f-0000000b2017', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  shipmentId?: string;

  @ApiPropertyOptional({ example: '0192f3a0-7c1e-7d2a-9b1f-0000000b2015', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  fileId?: string;
}

export class VendorListQuery {
  @ApiPropertyOptional({ enum: VENDOR_KINDS, enumName: 'VendorKind' })
  @IsOptional()
  @IsIn(VENDOR_KINDS)
  kind?: (typeof VENDOR_KINDS)[number];
}
