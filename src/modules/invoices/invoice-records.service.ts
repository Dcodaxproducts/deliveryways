import { Injectable } from '@nestjs/common';
import {
  GeneratedInvoiceEventType,
  GeneratedInvoiceKind,
  GeneratedInvoiceStatus,
  Prisma,
} from '@prisma/client';
import { InvoiceRecordsRepository } from './invoice-records.repository';

export interface PersistInvoiceInput {
  invoiceNumber: string;
  kind: GeneratedInvoiceKind;
  sourceKey: string;
  tenantId?: string | null;
  restaurantId?: string | null;
  branchId?: string | null;
  customerId?: string | null;
  orderId?: string | null;
  subscriptionId?: string | null;
  periodFrom?: Date | null;
  periodTo?: Date | null;
  currency: string;
  totalAmount: number;
  snapshot: Prisma.InputJsonValue;
  actorId?: string | null;
  eventType?: GeneratedInvoiceEventType;
  recipientEmail?: string | null;
  status?: GeneratedInvoiceStatus;
}

@Injectable()
export class InvoiceRecordsService {
  constructor(private readonly repository: InvoiceRecordsRepository) {}

  hasEmailed(kind: GeneratedInvoiceKind, sourceKey: string) {
    return this.repository.hasEmailed(kind, sourceKey);
  }

  hasRecord(kind: GeneratedInvoiceKind, sourceKey: string) {
    return this.repository.hasRecord(kind, sourceKey);
  }

  persist(input: PersistInvoiceInput) {
    return this.repository.persist(input);
  }

  recordDownload(invoiceId: string, actorId?: string | null) {
    return this.repository.recordDownload(invoiceId, actorId);
  }

  recordEmail(
    invoiceId: string,
    recipientEmail: string,
    actorId?: string | null,
  ) {
    return this.repository.recordEmail(invoiceId, recipientEmail, actorId);
  }
}
