import { Global, Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { CurrentSessionValidator } from './current-session-validator.service';
import { CurrentSessionRepository } from './current-session.repository';

@Global()
@Module({
  imports: [DatabaseModule],
  providers: [CurrentSessionRepository, CurrentSessionValidator],
  exports: [CurrentSessionValidator],
})
export class CurrentSessionModule {}
