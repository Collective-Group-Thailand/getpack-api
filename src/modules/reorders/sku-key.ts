import { sha256 } from '@common/crypto/hashing';
import { type Tx } from '@database/prisma.service';
import { specificationHash } from '@modules/quotes/specification-hash';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

/**
 * D-288 SKU key: sha256 of the owner (the company for company orders, else the customer), the specification (product
 * type + configuration without quantities or delivery) and the approved artwork's sha256, as hex. Shared by the
 * reorder suggestions, the P2 reorder reminders and the ×1.5 reorder campaign (D-492).
 */
export function skuKeyOf(input: {
  companyId: bigint | null;
  customerUserId: bigint;
  productTypeCode: string;
  configuration: Record<string, unknown>;
  artworkSha256: Uint8Array;
}): string {
  const owner = input.companyId ? `company:${input.companyId}` : `customer:${input.customerUserId}`;
  return hex(
    sha256(
      [
        owner,
        hex(specificationHash(input.productTypeCode, input.configuration)),
        hex(input.artworkSha256),
      ].join('|'),
    ),
  );
}

/** The SKU key of one order, or null when it has no instant specification or no approved artwork. */
export async function skuKeyOfOrder(db: Tx, orderId: bigint): Promise<string | null> {
  const o = await db.order.findUnique({
    where: { id: orderId },
    select: {
      customerUserId: true,
      orderGroup: { select: { companyId: true } },
      quote: { select: { input: true } },
      proofs: {
        where: { status: 'approved' },
        orderBy: { versionNo: 'desc' },
        take: 1,
        select: { approvedFileSha256: true },
      },
    },
  });
  if (!o) return null;
  const input = o.quote.input as { productTypeCode?: string; configuration?: Record<string, unknown> };
  const artwork = o.proofs[0]?.approvedFileSha256;
  if (!input.productTypeCode || !input.configuration || !artwork) return null;
  return skuKeyOf({
    companyId: o.orderGroup.companyId,
    customerUserId: o.customerUserId,
    productTypeCode: input.productTypeCode,
    configuration: input.configuration,
    artworkSha256: artwork,
  });
}
