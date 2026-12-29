import { Controller, Get } from '@nestjs/common';
import { SystemSettingsService } from './system-settings.service';

/**
 * Public runtime-settings surface (no audit metadata, cached, fail-open).
 * MaintenanceGuard always lets `/system/**` through so clients can display the
 * maintenance message returned here while writes are paused.
 */
@Controller('system')
export class SystemSettingsController {
  constructor(private readonly settings: SystemSettingsService) {}

  @Get('settings')
  getPublic(): Promise<{
    maintenanceMode: boolean;
    maintenanceMessage: string;
    signupsEnabled: boolean;
    featureFlags: Record<string, boolean>;
  }> {
    return this.settings.getPublicView();
  }
}
