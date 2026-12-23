import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { InvoiceRecordsRepository } from './invoice-records.repository';
import { InvoiceRecordsService } from './invoice-records.service';

@Module({
  imports: [DatabaseModule],
  providers: [InvoiceRecordsRepository, InvoiceRecordsService],
  exports: [InvoiceRecordsService],
})
export class InvoicesModule {}
