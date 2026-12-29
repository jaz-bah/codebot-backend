import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminGuard } from '../../common/guards/admin.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JoiValidationPipe } from '../../common/pipes/joi-validation.pipe';
import { toWebHeaders } from '../../utils/better-auth-node';
import {
  AdminService,
  AdminPostPage,
  AdminStats,
  AdminUserDetail,
  AdminUserPage,
} from './admin.service';
import {
  AdminAnalytics,
  AdminHealth,
  AdminSystemInfo,
  AdminSystemService,
  ThrottleStatus,
} from './admin-system.service';
import { AdminExportService } from './admin-export.service';
import { AuditLogPage, AuditService } from './audit.service';
import {
  queryAdminExportSchema,
  queryAdminPostsSchema,
  queryAnalyticsSchema,
  queryAuditLogsSchema,
  queryUsersSchema,
  impersonateUserSchema,
  updateUserRoleSchema,
  type ImpersonateUserDto,
  type QueryAdminExportDto,
  type QueryAdminPostsDto,
  type QueryAnalyticsDto,
  type QueryAuditLogsDto,
  type QueryUsersDto,
  type UpdateUserRoleDto,
} from './dto/admin.dto';
import {
  updateSystemSettingsSchema,
  updateThrottleSchema,
  type UpdateSystemSettingsDto,
  type UpdateThrottleDto,
} from '../system-settings/dto/system-settings.dto';
import type { SystemSettingsView } from '../system-settings/system-settings.service';

/**
 * Admin-only dashboard surface. Guard chain: BetterAuthSessionGuard (global)
 * attaches authUser -> AdminGuard + @Roles('admin') enforce 401/403. Every
 * route is validated with Joi and every mutation is audited.
 */
@Controller('admin')
@UseGuards(AdminGuard)
@Roles('admin')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly audit: AuditService,
    private readonly system: AdminSystemService,
    private readonly exporter: AdminExportService,
  ) {}

  /* ---------------------------- Overview --------------------------- */

  @Get('stats')
  async stats(): Promise<AdminStats> {
    return this.admin.stats();
  }

  @Get('analytics')
  async analytics(
    @Query(new JoiValidationPipe(queryAnalyticsSchema)) query: QueryAnalyticsDto,
  ): Promise<AdminAnalytics> {
    return this.system.analytics(query?.days);
  }

  /* ----------------------------- Users ----------------------------- */

  @Get('users')
  async users(
    @Query(new JoiValidationPipe(queryUsersSchema)) query: QueryUsersDto,
  ): Promise<AdminUserPage> {
    return this.admin.listUsers(query ?? {});
  }

  @Get('users/:id')
  async userDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ): Promise<AdminUserDetail> {
    const detail = await this.admin.userDetail(id, user);
    if (!detail) throw new NotFoundException(`User ${id} not found`);
    return detail;
  }

  @Patch('users/:id/role')
  async updateRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body(new JoiValidationPipe(updateUserRoleSchema)) body: UpdateUserRoleDto,
  ): Promise<AdminUserDetail> {
    return this.admin.updateUserRole(user, id, body.role);
  }

  @Post('users/:id/revoke-sessions')
  @HttpCode(200)
  async revokeSessions(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ): Promise<{ userId: string; revoked: number }> {
    return this.admin.revokeUserSessions(user, id);
  }

  @Post('users/:id/send-verification')
  @HttpCode(200)
  async sendVerification(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ): Promise<{ sent: true; email: string }> {
    return this.admin.sendUserVerification(user, id);
  }

  @Post('users/:id/send-password-reset')
  @HttpCode(200)
  async sendPasswordReset(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ): Promise<{ sent: true; email: string }> {
    return this.admin.sendUserPasswordReset(user, id);
  }

  /**
   * "View as user": starts a BetterAuth impersonation session. The request
   * MUST carry `{ consent: true }` (the UI shows an explicit confirmation
   * dialog). BetterAuth's Set-Cookie headers replace the browser session and
   * park the admin session in the signed `admin_session` cookie.
   */
  @Post('users/:id/impersonate')
  @HttpCode(200)
  async impersonate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body(new JoiValidationPipe(impersonateUserSchema)) body: ImpersonateUserDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{
    started: true;
    userId: string;
    userName: string;
    userEmail: string;
    expiresAt: string | null;
  }> {
    const headers = await toWebHeaders(req.headers as Record<string, unknown>);
    const result = await this.admin.startImpersonation(user, id, headers, body?.consent === true);
    if (result.cookies.length > 0) res.setHeader('Set-Cookie', result.cookies);
    return {
      started: true,
      userId: result.userId,
      userName: result.userName,
      userEmail: result.userEmail,
      expiresAt: result.expiresAt,
    };
  }

  /* --------------------------- Moderation -------------------------- */

  @Get('posts')
  async posts(
    @Query(new JoiValidationPipe(queryAdminPostsSchema)) query: QueryAdminPostsDto,
  ): Promise<AdminPostPage> {
    return this.admin.listPosts(query ?? {});
  }

  @Delete('posts/:id')
  async removePost(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ removed: true; id: string }> {
    return this.admin.removePost(user, id);
  }

  /* --------------------------- Audit logs -------------------------- */

  @Get('audit-logs')
  async auditLogs(
    @Query(new JoiValidationPipe(queryAuditLogsSchema)) query: QueryAuditLogsDto,
  ): Promise<AuditLogPage> {
    return this.audit.list({
      page: query?.page,
      limit: query?.limit,
      action: query?.action || undefined,
      userId: query?.userId || undefined,
      search: query?.search || undefined,
    });
  }

  /* ------------------------ Exports (CSV/JSON) --------------------- */

  /**
   * Streams users / posts / audit logs as CSV or JSON (filters mirror the list
   * endpoints). Audit row `ADMIN_DATA_EXPORTED` is written by the service.
   */
  @Get('export/:resource')
  async export(
    @CurrentUser() user: AuthenticatedUser,
    @Param('resource') resource: string,
    @Query(new JoiValidationPipe(queryAdminExportSchema)) query: QueryAdminExportDto,
    @Res() res: Response,
  ): Promise<void> {
    if (!AdminExportService.isResource(resource)) {
      throw new BadRequestException(
        `Unsupported export resource "${resource}". Use users, posts or audit-logs.`,
      );
    }
    await this.exporter.streamExport(user, resource, query ?? {}, res);
  }

  /* --------------------- Operations & settings --------------------- */

  @Get('health')
  async health(): Promise<AdminHealth> {
    return this.system.health();
  }

  @Get('system')
  async systemInfo(): Promise<AdminSystemInfo> {
    return this.system.system();
  }

  @Get('settings')
  async settings(): Promise<SystemSettingsView> {
    return this.system.settingsView();
  }

  @Patch('settings')
  async updateSettings(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new JoiValidationPipe(updateSystemSettingsSchema)) body: UpdateSystemSettingsDto,
  ): Promise<SystemSettingsView> {
    return this.system.updateSettings(user, body ?? {});
  }

  @Get('throttle')
  async throttle(): Promise<ThrottleStatus> {
    return this.system.throttleStatus();
  }

  @Patch('throttle')
  async updateThrottle(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new JoiValidationPipe(updateThrottleSchema)) body: UpdateThrottleDto,
  ): Promise<ThrottleStatus> {
    return this.system.updateThrottle(user, body);
  }

  /* ------------------------------ Smoke ---------------------------- */

  @Get('me')
  me(@CurrentUser() user: AuthenticatedUser): AuthenticatedUser {
    return user; // smoke endpoint proving the guard chain + decorator wiring
  }
}
