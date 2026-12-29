import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { configuration } from './config/configuration';
import { APP_CONFIG } from './config/app-config.token';
import { AppConfig } from './config/configuration';
import { AppConfigModule } from './config/app-config.module';
import { envValidationSchema } from './config/env.validation';
import { AuthModule } from './modules/auth/auth.module';
import { AdminModule } from './modules/admin/admin.module';
import { HealthModule } from './modules/health/health.module';
import { MailModule } from './modules/mail/mail.module';
import { TodosModule } from './modules/todos/todos.module';
import { ArtboardsModule } from './modules/artboards/artboards.module';
import { NotesModule } from './modules/notes/notes.module';
import { ExpertsModule } from './modules/experts/experts.module';
import { ToolsModule } from './modules/tools/tools.module';
import { IdeSnippetsModule } from './modules/ide-snippets/ide-snippets.module';
import { PresetsModule } from './modules/presets/presets.module';
import { SettingsModule } from './modules/settings/settings.module';
import { UploadsModule } from './modules/uploads/uploads.module';
import { DocumentsModule } from './modules/documents/documents.module';
import { ComponentsModule } from './modules/components/components.module';
import { SearchModule } from './modules/search/search.module';
import { ProfileModule } from './modules/profile/profile.module';
import { ChatModule } from './modules/chat/chat.module';
import { PostsModule } from './modules/posts/posts.module';
import { SystemSettingsModule } from './modules/system-settings/system-settings.module';
import { BetterAuthSessionGuard } from './common/guards/better-auth-session.guard';
import { AdminGuard } from './common/guards/admin.guard';
import { AppThrottlerGuard } from './common/guards/app-throttler.guard';
import { MaintenanceGuard } from './common/guards/maintenance.guard';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      validationSchema: envValidationSchema,
      validationOptions: { abortEarly: false, allowUnknown: true },
    }),
    // Nest-owned routes rate limiting (auth endpoints are covered by
    // BetterAuth's own rateLimit — see better-auth.instance.ts).
    ThrottlerModule.forRootAsync({
      inject: [APP_CONFIG],
      useFactory: (appConfig: AppConfig) => [
        { ttl: appConfig.throttle.ttlMs, limit: appConfig.throttle.limit },
      ],
    }),
    AppConfigModule,
    SystemSettingsModule,
    MailModule,
    AuthModule,
    AdminModule,
    HealthModule,
    TodosModule,
    ArtboardsModule,
    NotesModule,
    ExpertsModule,
    ToolsModule,
    IdeSnippetsModule,
    PresetsModule,
    SettingsModule,
    UploadsModule,
    DocumentsModule,
    ComponentsModule,
    SearchModule,
    ProfileModule,
    ChatModule,
    PostsModule,
  ],
  providers: [
    // Order matters: session first (attaches authUser for the guards below),
    // then throttling (dynamic override + abuse alerts), then maintenance
    // (needs authUser.role to let admins through while maintenance is ON).
    { provide: APP_GUARD, useClass: BetterAuthSessionGuard },
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
    { provide: APP_GUARD, useClass: MaintenanceGuard },
    // AdminGuard is per-controller (needs Reflector + AuditService + @Roles)
  ],
})
export class AppModule {}
