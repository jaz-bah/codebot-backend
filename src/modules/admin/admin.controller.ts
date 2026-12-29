import {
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
  UseGuards,
} from '@nestjs/common';
import { AdminGuard } from '../../common/guards/admin.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JoiValidationPipe } from '../../common/pipes/joi-validation.pipe';
import {
  AdminService,
  AdminPostPage,
  AdminStats,
  AdminUserDetail,
  AdminUserPage,
} from './admin.service';
import { AuditLogPage, AuditService } from './audit.service';
import {
  queryAdminPostsSchema,
  queryAuditLogsSchema,
  queryUsersSchema,
  updateUserRoleSchema,
  type QueryAdminPostsDto,
  type QueryAuditLogsDto,
  type QueryUsersDto,
  type UpdateUserRoleDto,
} from './dto/admin.dto';

/**
 * Admin-only dashboard surface. Guard chain: BetterAuthSessionGuard (global)
 * attaches authUser -> AdminGuard + @Roles('admin') enforce 401/403. Every
 * route is validated with Joi and every mutation is audited by AdminService.
 */
@Controller('admin')
@UseGuards(AdminGuard)
@Roles('admin')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly audit: AuditService,
  ) {}

  /* ---------------------------- Overview --------------------------- */

  @Get('stats')
  async stats(): Promise<AdminStats> {
    return this.admin.stats();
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

  /* ------------------------------ Smoke ---------------------------- */

  @Get('me')
  me(@CurrentUser() user: AuthenticatedUser): AuthenticatedUser {
    return user; // smoke endpoint proving the guard chain + decorator wiring
  }
}
