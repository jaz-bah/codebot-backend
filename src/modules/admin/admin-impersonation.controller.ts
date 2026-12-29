import {
  BadRequestException,
  Controller,
  HttpCode,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthenticatedGuard } from '../../common/guards/authenticated.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { toWebHeaders } from '../../utils/better-auth-node';
import { AdminService } from './admin.service';

type RequestWithSession = Request & {
  authUser?: AuthenticatedUser;
  authSession?: { impersonatedBy?: string | null } | null;
};

/**
 * Ends an impersonation session. Deliberately NOT behind AdminGuard +
 * @Roles('admin'): while impersonating, the caller IS the target user (role
 * `user`), but the browser still carries the parked admin session cookie that
 * BetterAuth's stopImpersonating validates. Only signed-in sessions that
 * actually carry `impersonatedBy` can call it.
 */
@Controller('admin')
export class AdminImpersonationController {
  constructor(private readonly admin: AdminService) {}

  @Post('impersonation/stop')
  @HttpCode(200)
  @UseGuards(AuthenticatedGuard)
  async stop(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: RequestWithSession,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ stopped: true }> {
    const impersonatedBy = req.authSession?.impersonatedBy;
    if (!user || !impersonatedBy) {
      throw new BadRequestException('You are not impersonating anyone');
    }
    const headers = await toWebHeaders(req.headers as Record<string, unknown>);
    const result = await this.admin.stopImpersonation(user, String(impersonatedBy), headers);
    if (result.cookies.length > 0) res.setHeader('Set-Cookie', result.cookies);
    return { stopped: true };
  }
}
