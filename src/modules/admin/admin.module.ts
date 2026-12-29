import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminImpersonationController } from './admin-impersonation.controller';
import { AdminService, ADMIN_DATA_SOURCE, ADMIN_DB } from './admin.service';
import { AdminSystemService } from './admin-system.service';
import { AdminExportService } from './admin-export.service';
import { AuditService } from './audit.service';
import { AdminBootstrapService } from './admin-bootstrap.service';
import { APP_CONFIG } from '../../config/app-config.token';
import { AppConfig } from '../../config/configuration';
import { getAuthKysely } from '../../database/kysely/auth-db';
import { AppDataSource } from '../../database/typeorm/data-source';
import { AuthModule } from '../auth/auth.module';
import { SystemSettingsModule } from '../system-settings/system-settings.module';

/**
 * Admin endpoints + audit. AdminGuard is applied at controller level because
 * it needs Reflector + AuditService; the session guard is global (APP_GUARD).
 * US-6 boot promotion also lives here (AdminBootstrapService).
 *
 * AuthModule provides AUTH_INSTANCE so admin actions can trigger BetterAuth's
 * verification / password-reset emails and impersonation sessions;
 * ADMIN_DATA_SOURCE is the shared TypeORM DataSource for domain tables (post,
 * audit_log, system_setting, content counts).
 */
@Module({
  imports: [AuthModule, SystemSettingsModule],
  controllers: [AdminController, AdminImpersonationController],
  providers: [
    AuditService,
    AdminService,
    AdminSystemService,
    AdminExportService,
    AdminBootstrapService,
    {
      provide: ADMIN_DB,
      // Kysely is ESM-only, so the handle is created asynchronously.
      useFactory: (appConfig: AppConfig) =>
        getAuthKysely(appConfig.databaseUrl),
      inject: [APP_CONFIG],
    },
    {
      provide: ADMIN_DATA_SOURCE,
      useValue: AppDataSource,
    },
  ],
  exports: [AuditService],
})
export class AdminModule {}
