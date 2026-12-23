import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { UsersRepository } from './users.repository';

@Injectable()
export class UsersCleanupService {
  private readonly logger = new Logger(UsersCleanupService.name);

  constructor(private readonly usersRepository: UsersRepository) {}

  @Cron(CronExpression.EVERY_HOUR)
  async removeStaleUnverifiedUsers(): Promise<void> {
    const threshold = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const deletedCount =
      await this.usersRepository.deleteStaleUnverifiedUsers(threshold);
    if (deletedCount === 0) {
      return;
    }

    this.logger.log(
      `Removed ${deletedCount} stale unverified users/profiles older than 24h`,
    );
  }
}
