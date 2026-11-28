import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import * as Ably from 'ably';
import { APP_CONFIG } from '../../config/app-config.token';
import { AppConfig } from '../../config/configuration';

/**
 * Realtime chat fan-out over Ably.
 *
 * Vercel functions are short-lived and cannot hold WebSocket connections, so
 * the old Socket.IO gateway is replaced by Ably:
 *
 * - The SERVER publishes to one channel per user (`user:{id}`) using the Ably
 *   REST client. No persistent connection is kept in the function.
 * - The BROWSER subscribes with an Ably Realtime client authenticated by a
 *   short-lived token request issued from `GET /chat/realtime-token`.
 * - Tokens are scoped to the caller's own user channel (`subscribe` only), so
 *   a compromised browser token cannot publish to anyone or read another
 *   user's events.
 *
 * Event names and payloads are identical to the previous Socket.IO gateway,
 * so ChatService and the frontend keep their existing contracts.
 */

/** One channel per user — every device of that user subscribes to it. */
export const chatChannelName = (userId: string): string => `user:${userId}`;

export const CHAT_EVENTS = {
  messageNew: 'message:new',
  conversationUpdated: 'conversation:updated',
  messagesRead: 'messages:read',
} as const;

@Injectable()
export class ChatRealtimeService {
  private readonly logger = new Logger(ChatRealtimeService.name);
  private readonly rest: Ably.Rest | null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    const key = this.config.ablyApiKey?.trim();
    this.rest = key ? new Ably.Rest({ key }) : null;
    if (!this.rest) {
      // Do not crash the whole API when realtime is not configured — REST chat
      // history still works and the token endpoint reports 503.
      this.logger.warn('ABLY_API_KEY is not set — realtime chat is disabled');
    }
  }

  /**
   * Signed token request for the browser. The clientId is the BetterAuth user
   * id and the capability is limited to subscribing to that user's channel.
   */
  createTokenRequest(userId: string): Promise<Ably.TokenRequest> {
    if (!this.rest) {
      throw new ServiceUnavailableException('Realtime chat is not configured');
    }
    return this.rest.auth.createTokenRequest({
      clientId: userId,
      capability: { [chatChannelName(userId)]: ['subscribe'] },
      ttl: 60 * 60 * 1000,
    });
  }

  // ── fan-out (called by ChatService after a committed transaction) ─────────

  /** A message was persisted — deliver it to BOTH participants' devices. */
  async broadcastMessage(
    userIds: [string, string],
    payload: {
      conversationId: string;
      message: {
        id: string;
        content: string;
        senderId: string;
        createdAt: string;
        isRead: boolean;
      };
    },
  ): Promise<void> {
    await this.publishToUsers(userIds, CHAT_EVENTS.messageNew, payload);
  }

  /** New message happened in the thread → refresh the conversation list. */
  async broadcastConversationUpdated(
    userIds: [string, string],
    payload: {
      conversationId: string;
      preview: {
        content: string;
        senderId: string;
        createdAt: string;
        isRead: boolean;
      } | null;
      updatedAt: string;
    },
  ): Promise<void> {
    await this.publishToUsers(userIds, CHAT_EVENTS.conversationUpdated, payload);
  }

  /** The recipient read the thread → update sender-side read indicators. */
  async broadcastRead(
    userIds: [string, string],
    payload: {
      conversationId: string;
      readByUserId: string;
      markedRead: number;
    },
  ): Promise<void> {
    const recipients = userIds.filter((userId) => userId !== payload.readByUserId);
    await this.publishToUsers(recipients, CHAT_EVENTS.messagesRead, payload);
  }

  private async publishToUsers(
    userIds: string[],
    event: string,
    payload: unknown,
  ): Promise<void> {
    if (!this.rest) return;
    await Promise.all(
      userIds.map(async (userId) => {
        const channel = chatChannelName(userId);
        try {
          await this.rest!.channels.get(channel).publish(event, payload);
        } catch (error) {
          // Realtime is best-effort: the message is already durable in Postgres
          // and clients recover via REST. Never fail the HTTP request.
          const detail = error instanceof Error ? error.message : String(error);
          this.logger.warn(`Ably publish failed on ${channel} (${event}): ${detail}`);
        }
      }),
    );
  }
}
