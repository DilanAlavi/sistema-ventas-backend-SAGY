import { Global, Module } from '@nestjs/common';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';
import { SessionsService } from './sessions.service';

@Global()
@Module({
  controllers: [AuditController],
  providers: [AuditService, SessionsService],
  exports: [AuditService, SessionsService],
})
export class AuditModule {}
