import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { ConfigService } from '@nestjs/config';
import { SafePrismaPg } from './safe-prisma-pg';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor(configService: ConfigService = new ConfigService()) {
    const connectionString = configService.getOrThrow<string>('DATABASE_URL');

    const adapter = new SafePrismaPg(new PrismaPg({ connectionString }));
    super({ adapter });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.$connect();
      this.logger.log('✅ Database connection successful');
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unknown DB error';
      this.logger.error(`❌ Database connection failed: ${message}`);
      throw error;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    this.logger.log('Database connection closed');
  }
}
