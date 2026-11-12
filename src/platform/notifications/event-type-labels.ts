/**
 * What a notification is about, in words, for the inbox chip (UX round 2 Phase 4 §A6 B2, D-313): one label per
 * event domain; the title and body carry the details. Customer wording follows the glossary ("แบบตัวอย่าง").
 */
const DOMAINS: Record<string, { th: string; en: string }> = {
  approval: { th: 'คำขออนุมัติ', en: 'Approval' },
  artwork: { th: 'ไฟล์งาน', en: 'Artwork' },
  // D-459: a finished file check (the upload page's check before ordering, D-457).
  file_check: { th: 'ตรวจไฟล์งาน', en: 'File check' },
  proof: { th: 'แบบตัวอย่าง', en: 'Proof' },
  design: { th: 'งานออกแบบ', en: 'Design' },
  design_service: { th: 'บริการออกแบบ', en: 'Design service' },
  order_group: { th: 'คำสั่งซื้อ', en: 'Order' },
  order: { th: 'คำสั่งซื้อ', en: 'Order' },
  instalment: { th: 'การชำระเงิน', en: 'Payment' },
  payment: { th: 'การชำระเงิน', en: 'Payment' },
  refund: { th: 'การคืนเงิน', en: 'Refund' },
  customer_document: { th: 'เอกสาร', en: 'Document' },
  // D-489: customer copy says "แต้ม".
  points: { th: 'แต้มสะสม', en: 'Points' },
  // P2 (D-490…D-493).
  loyalty: { th: 'แต้มสะสม', en: 'Points' },
  survey: { th: 'แบบสอบถาม', en: 'Survey' },
  showcase_consent: { th: 'แสดงผลงาน', en: 'Showcase' },
  // P3 (D-498, D-501, D-502).
  reward: { th: 'แลกแต้ม', en: 'Rewards' },
  credit_limit: { th: 'วงเงินเครดิต', en: 'Credit limit' },
  capacity_deal: { th: 'ดีลคิวว่าง', en: 'Capacity deal' },
  // P4 (D-506, D-507).
  cofunding: { th: 'ร่วมสนับสนุนส่วนลด', en: 'Co-funding' },
  programme_budget: { th: 'งบโปรแกรมสะสมแต้ม', en: 'Programme budget' },
  production: { th: 'การผลิต', en: 'Production' },
  production_job: { th: 'งานผลิต', en: 'Production job' },
  shipment: { th: 'การจัดส่ง', en: 'Delivery' },
  claim: { th: 'เคลม', en: 'Claim' },
  rfq: { th: 'ขอใบเสนอราคา', en: 'Quote request' },
  // P1.5 saved-quotation recovery (D-484).
  quotation: { th: 'ใบเสนอราคา', en: 'Quotation' },
  call_off: { th: 'สัญญาเรียกส่ง', en: 'Call-off' },
  reorder: { th: 'สั่งซ้ำ', en: 'Reorder' },
  conversation: { th: 'ข้อความ', en: 'Message' },
  company: { th: 'บัญชีบริษัท', en: 'Company account' },
  factory: { th: 'โรงงานพาร์ตเนอร์', en: 'Partner factory' },
  factory_change_request: { th: 'คำขอแก้ไขข้อมูลโรงงาน', en: 'Factory change request' },
  price_proposal: { th: 'ข้อเสนอราคา', en: 'Price proposal' },
  structural_request: { th: 'คำขอแบบโครงสร้าง', en: 'Structural request' },
  style_intake: { th: 'คำขอเพิ่มแบบกล่อง', en: 'Style request' },
  ops: { th: 'การแจ้งเตือนระบบ', en: 'Operations alert' },
  report_run: { th: 'รายงาน', en: 'Report' },
  erp_alert: { th: 'ระบบโรงงาน', en: 'Factory ERP' },
  erp_daily: { th: 'สรุปโรงงานประจำวัน', en: 'Factory daily summary' },
  sales_agent_application: { th: 'สมัครตัวแทนขาย', en: 'Agent application' },
  sales_agent_lead: { th: 'ผู้มุ่งหวัง', en: 'Lead' },
  sales_agent_quote: { th: 'ใบเสนอราคาของตัวแทน', en: 'Agent quotation' },
  sales_agent_discount: { th: 'คำขอส่วนลดของตัวแทน', en: 'Agent discount request' },
  // D-469 / D-470: the company sales desk.
  sales_inbound_lead: { th: 'งานขายเข้าใหม่', en: 'Sales enquiry' },
  sales_discount_approval: { th: 'อนุมัติส่วนลด', en: 'Discount approval' },
  sales_agent_statement: { th: 'ค่าตอบแทนตัวแทน', en: 'Agent commission' },
  sales_agent_commission: { th: 'ค่าคอมตัวแทน', en: 'Agent commission' },
  sales_agent_tax_declaration: { th: 'ลดหย่อนภาษี (ล.ย.01)', en: 'Tax allowances' },
  sales_agent_payout_profile: { th: 'ข้อมูลรับเงิน', en: 'Payout details' },
};
const OTHER = { th: 'การแจ้งเตือน', en: 'Notification' };

export function hasEventTypeLabel(eventType: string): boolean {
  return eventType.slice(0, eventType.indexOf('.')) in DOMAINS;
}

/** `eventTypeLabelTh` / `eventTypeLabelEn` of an inbox item. */
export function eventTypeLabels(eventType: string): { eventTypeLabelTh: string; eventTypeLabelEn: string } {
  const l = DOMAINS[eventType.slice(0, eventType.indexOf('.'))] ?? OTHER;
  return { eventTypeLabelTh: l.th, eventTypeLabelEn: l.en };
}
