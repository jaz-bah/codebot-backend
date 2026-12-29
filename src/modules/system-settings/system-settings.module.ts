import { Module } from '@nestjs/common';
import { AppDataSource } from '../../database/typeorm/data-source';
import { SystemSettingsController } from './system-settings.controller';
import {
  SYSTEM_SETTINGS_DATA_SOURCE,
  SystemSettingsService,
} from './system-settings.service';
import { AbuseAlertService } from './abuse-alert.service';

/**
 * Platform-wide runtime settings (maintenance mode, sign-up toggle, feature
 * flags, throttle override) + the in-memory abuse alert ring buffer.
 * Imported by AppModule (global guards) and AdminModule (admin endpoints).
 */
@Module({
  controllers: [SystemSettingsController],
  providers: [
    SystemSettingsService,
    AbuseAlertService,
    {
      // Shared TypeORM DataSource for DOMAIN tables (same instance as todos).
      provide: SYSTEM_SETTINGS_DATA_SOURCE,
      useValue: AppDataSource,
    },
  ],
  exports: [SystemSettingsService, AbuseAlertService],
})
export class SystemSettingsModule {}
