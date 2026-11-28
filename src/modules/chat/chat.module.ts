import { Module } from '@nestjs/common';
import { AppDataSource } from '../../database/typeorm/data-source';
import { ChatController } from './chat.controller';
import { ChatService } from './chat.service';
import { ChatRealtimeService } from './chat.realtime';
import { CHAT_DATA_SOURCE, CHAT_REALTIME } from './chat.tokens';

/**
 * 1:1 chat (conversations/messages + REST history + Ably fan-out).
 * Guard chain: BetterAuthSessionGuard (global APP_GUARD) attaches authUser →
 * AuthenticatedGuard rejects anonymous calls; conversation membership is
 * enforced by ChatService (non-participants get 404, never 403).
 *
 * Realtime uses Ably REST publishing (server) + token-authenticated Ably
 * Realtime subscriptions (browser), which works on Vercel's serverless
 * functions where persistent WebSockets are unavailable. TypeORM domain tables
 * share the single AppDataSource.
 */
@Module({
  controllers: [ChatController],
  providers: [
    ChatService,
    ChatRealtimeService,
    { provide: CHAT_REALTIME, useExisting: ChatRealtimeService },
    {
      // Shared TypeORM DataSource for DOMAIN tables (same instance as todos).
      provide: CHAT_DATA_SOURCE,
      useValue: AppDataSource,
    },
  ],
})
export class ChatModule {}
