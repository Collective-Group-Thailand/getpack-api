import { type Tx } from '@database/prisma.service';

const MARKETING_CHANNELS = [
  { channel: 'email', purpose: 'marketing_email' },
  { channel: 'line', purpose: 'marketing_line' },
] as const;

/**
 * D-487 (4) / D-144: a customer can receive a marketing message when, for e-mail or LINE, the marketing preference is
 * not switched off and the latest PDPA marketing consent is granted. A customer who never consented gets no marketing
 * message — and no reward that only a marketing message would announce (win-back, D-493).
 */
export async function canReceiveMarketing(db: Tx, userId: bigint): Promise<boolean> {
  for (const { channel, purpose } of MARKETING_CHANNELS) {
    const pref = await db.notificationPreference.findUnique({
      where: { userId_channel_category: { userId, channel, category: 'marketing' } },
    });
    if (pref?.enabled === false) continue;
    const consent = await db.consentRecord.findFirst({
      where: { userId, purpose: { key: purpose } },
      orderBy: { recordedAt: 'desc' },
    });
    if (consent?.granted === true) return true;
  }
  return false;
}
