import { BACKUP_RECEIPT_HEADER } from './backup-schema';

const receiptHeader = new RegExp(BACKUP_RECEIPT_HEADER);

function requireReceiptBytes(source: unknown): void {
  if (typeof source !== 'string')
    throw new Error('This backup does not include its receipt bytes.');
  const separator = source.indexOf(',');
  const length = source.length - separator - 1;
  if (!receiptHeader.test(source.slice(0, separator)) || length === 0 || length % 4 !== 0)
    throw new Error('Invalid CardNest receipt bytes.');
  for (let index = separator + 1; index < source.length; index++) {
    const byte = source.charCodeAt(index);
    if (
      (byte >= 65 && byte <= 90) ||
      (byte >= 97 && byte <= 122) ||
      (byte >= 48 && byte <= 57) ||
      byte === 43 ||
      byte === 47 ||
      (byte === 61 &&
        (index === source.length - 1 ||
          (index === source.length - 2 && source.charCodeAt(index + 1) === 61)))
    )
      continue;
    throw new Error('Invalid CardNest receipt bytes.');
  }
}

/** Tracks only receipt ownership metadata while validating one ledger row at a time. */
export class BackupReceipts {
  private readonly transactions = new Set<unknown>();
  private readonly walletParents = new Map<string, string | undefined>();
  private readonly attachments = new Map<unknown, unknown>();
  private readonly references: { id: string; transaction: unknown }[] = [];
  private count = 0;

  accept(table: string, row: Record<string, unknown>): void {
    if (table === 'attachments') {
      if (typeof row['id'] !== 'string' || !row['id'] || this.attachments.has(row['id']))
        throw new Error('Invalid CardNest attachment ID.');
      requireReceiptBytes(row['private_path']);
      this.attachments.set(row['id'], row['transaction_id']);
      return;
    }
    if (table !== 'card_transactions' && table !== 'consumer_wallet_events') return;
    if (table === 'card_transactions') this.transactions.add(row['id']);
    if (typeof row['payload'] !== 'string') throw new Error('Invalid CardNest backup record.');
    const payload: unknown = JSON.parse(row['payload']);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      throw new Error('Invalid CardNest backup record.');
    if (table === 'consumer_wallet_events') {
      const id = row['id'];
      if (typeof id !== 'string' || !id || this.walletParents.has(id))
        throw new Error('Invalid CardNest wallet event ID.');
      const parent =
        row['reversal_of_event_id'] ||
        ('reversalOfEventId' in payload && payload.reversalOfEventId);
      this.walletParents.set(id, typeof parent === 'string' ? parent : undefined);
    }
    if (!('attachmentIds' in payload)) return;
    if (!Array.isArray(payload.attachmentIds))
      throw new Error('Invalid CardNest receipt references.');
    for (const receipt of payload.attachmentIds as unknown[]) {
      if (typeof receipt !== 'string' || !receipt)
        throw new Error('Invalid CardNest receipt reference.');
      if (receipt.startsWith('data:') || table === 'consumer_wallet_events')
        requireReceiptBytes(receipt);
      else this.references.push({ id: receipt, transaction: row['id'] });
      this.count++;
    }
  }

  finish(): number {
    if (
      [...this.attachments.values()].some((owner) => !this.transactions.has(owner)) ||
      this.references.some(
        ({ id, transaction }) =>
          !this.attachments.has(id) || this.attachments.get(id) !== transaction,
      )
    )
      throw new Error('This backup references a missing or incorrectly owned receipt.');
    const visited = new Set<string>();
    for (const id of this.walletParents.keys()) {
      const path = new Set<string>();
      let event: string | undefined = id;
      while (event && this.walletParents.has(event) && !visited.has(event)) {
        if (path.has(event))
          throw new Error('The backup contains cyclic wallet event relationships.');
        path.add(event);
        event = this.walletParents.get(event);
      }
      for (const related of path) visited.add(related);
    }
    return this.count;
  }
}
