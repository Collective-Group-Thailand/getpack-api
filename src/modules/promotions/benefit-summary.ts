/** D-497 finish / coating names a `free_addon` may name (customer words; unknown codes show as written). */
export const ADDON_NAMES: Record<string, { th: string; en: string }> = {
  spot_uv: { th: 'Spot UV', en: 'Spot UV' },
  foil: { th: 'ปั๊มฟอยล์', en: 'Foil stamping' },
  emboss: { th: 'ปั๊มนูน', en: 'Embossing' },
  deboss: { th: 'ปั๊มจม', en: 'Debossing' },
  coating: { th: 'เคลือบ', en: 'Coating' },
  lamination: { th: 'เคลือบลามิเนต', en: 'Lamination' },
  window: { th: 'หน้าต่างพลาสติก', en: 'Window patch' },
};

export function addonName(code: string): { th: string; en: string } {
  return ADDON_NAMES[code] ?? { th: code, en: code };
}

/**
 * A promotion benefit (v1 and v2 schemas, D-053, D-497) in words, Thai and English, so screens never re-derive it. Amounts are the
 * stored decimal strings (THB); nothing is computed.
 */
export function benefitSummary(benefit: unknown): { th: string; en: string } {
  const b = (benefit ?? {}) as Record<string, unknown>;
  const cap = typeof b['maxAmount'] === 'string' ? b['maxAmount'] : null;
  const capTh = cap ? ` สูงสุด ${cap} บาท` : '';
  const capEn = cap ? `, up to THB ${cap}` : '';
  switch (b['type']) {
    case 'percent':
      return { th: `ลด ${String(b['pct'])}%${capTh}`, en: `${String(b['pct'])}% off${capEn}` };
    case 'fixed':
      return { th: `ลด ${String(b['amount'])} บาท`, en: `THB ${String(b['amount'])} off` };
    case 'tiered': {
      const tiers = (b['tiers'] as { min: string; pct?: string; amount?: string }[] | undefined) ?? [];
      const byQty = b['basis'] === 'quantity';
      const th = tiers
        .map(
          (t) =>
            `${byQty ? `${t.min} ชิ้นขึ้นไป` : `${t.min} บาทขึ้นไป`} ลด ${t.pct ? `${t.pct}%` : `${t.amount} บาท`}`,
        )
        .join(', ');
      const en = tiers
        .map(
          (t) =>
            `${byQty ? `${t.min}+ pieces` : `THB ${t.min}+`}: ${t.pct ? `${t.pct}% off` : `THB ${t.amount} off`}`,
        )
        .join('; ');
      return { th: th + capTh, en: en + capEn };
    }
    case 'unit_price_override':
      return {
        th: `ราคาพิเศษ ${String(b['unitPrice'])} บาท/ชิ้น`,
        en: `Special price THB ${String(b['unitPrice'])} per piece`,
      };
    case 'free_revision_rounds':
      return {
        th: `แก้แบบฟรี ${String(b['rounds'])} รอบ`,
        en: `${String(b['rounds'])} free revision rounds`,
      };
    case 'points_multiplier':
      return { th: `แต้ม x${String(b['multiplier'])}`, en: `${String(b['multiplier'])}× points` };
    case 'bonus_points':
      return { th: `รับแต้มพิเศษ ${String(b['points'])} แต้ม`, en: `${String(b['points'])} bonus points` };
    case 'free_shipping':
      return { th: `ส่งฟรี${capTh}`, en: `Free shipping${capEn}` };
    // --- v2 (D-497)
    case 'free_sample':
      return { th: `ตัวอย่างฟรี${capTh}`, en: `Free sample${capEn}` };
    case 'free_rush':
      return { th: 'ผลิตด่วนฟรี (ตามคิว)', en: 'Free rush production (subject to schedule)' };
    case 'free_addon': {
      const n = addonName(String(b['addonCode']));
      return { th: `อัปเกรดงานพิมพ์ฟรี: ${n.th}${capTh}`, en: `Free print upgrade: ${n.en}${capEn}` };
    }
    case 'revision_round':
      return {
        th: `แก้แบบเพิ่มฟรี ${String(b['rounds'])} รอบ`,
        en: `${String(b['rounds'])} extra free revision round(s)`,
      };
    case 'free_design':
      return { th: 'ออกแบบฟรี', en: 'Free design' };
    case 'free_mockup':
      return { th: 'ตัวอย่างฟรี', en: 'Free mock-up' };
    default:
      return { th: '—', en: '—' };
  }
}
