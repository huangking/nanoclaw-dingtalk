/**
 * DingTalk Channel for NanoClaw
 * Uses dingtalk-stream-sdk-nodejs (DWClient) to receive and send messages
 *
 * @see https://github.com/open-dingtalk/dingtalk-stream-sdk-nodejs
 */

import { DWClient, TOPIC_ROBOT, EventAck } from 'dingtalk-stream';
import axios from 'axios';

import { logger } from '../logger.js';

/**
 * DingTalk Channel Implementation
 */
export class DingTalkChannel {
  constructor({ onMessage, onChatMetadata, registeredGroups }) {
    this.name = 'dingtalk';
    this.onMessage = onMessage;
    this.onChatMetadata = onChatMetadata;
    this.registeredGroups = registeredGroups;
    this.client = null;
    this.isConnectedState = false;
    this.clientId = process.env.DINGTALK_CLIENT_ID;
    this.clientSecret = process.env.DINGTALK_CLIENT_SECRET;
  }

  /**
   * Check if this channel owns a JID
   * @param {string} jid - Chat JID to check
   * @returns {boolean}
   */
  ownsJid(jid) {
    return jid?.startsWith('dt:');
  }

  /**
   * Check if channel is connected
   * @returns {boolean}
   */
  isConnected() {
    return this.isConnectedState;
  }

  /**
   * Connect to DingTalk Stream
   * @returns {Promise<void>}
   */
  async connect() {
    if (!this.clientId || !this.clientSecret) {
      logger.warn(
        { hasClientId: !!this.clientId, hasClientSecret: !!this.clientSecret },
        'DingTalk channel not configured, skipping connect',
      );
      return;
    }

    try {
      logger.info('Connecting to DingTalk stream...');

      // Create stream client with debug mode
      this.client = new DWClient({
        clientId: this.clientId,
        clientSecret: this.clientSecret,
        debug: process.env.DEBUG === '1' || process.env.DEBUG === 'true',
      });

      // Register robot message callback
      this.client.registerCallbackListener(TOPIC_ROBOT, async (res) => {
        await this.onBotMessage(res);
      });

      // Register all event listener with ack
      this.client.registerAllEventListener((message) => {
        return { status: EventAck.SUCCESS };
      });

      // Connect to DingTalk gateway
      await this.client.connect();

      this.isConnectedState = true;
      logger.info('DingTalk channel connected');
    } catch (error) {
      logger.error(
        { error: error.message },
        'Failed to connect to DingTalk stream',
      );
      this.isConnectedState = false;
      throw error;
    }
  }

  /**
   * Handle incoming bot message
   * @param {Object} res - DWClientDownStream response
   * @returns {Promise<void>}
   */
  async onBotMessage(res) {
    try {
      const {
        conversationId,
        conversationType,
        senderId,
        senderNick,
        senderStaffId,
        text,
        createAt,
      } = JSON.parse(res.data);

      const isGroup = conversationType === 'group';
      const chatJid = `dt:${conversationId}`;
      const timestamp = createAt
        ? new Date(createAt).toISOString()
        : new Date().toISOString();

      // Report metadata
      this.onChatMetadata(chatJid, timestamp, null, 'dingtalk', isGroup);

      // Check if this chat is registered
      const groups = this.registeredGroups();
      const registeredGroup = groups[chatJid];

      if (!registeredGroup) {
        logger.debug(
          { chatJid },
          'DingTalk message from unregistered chat, ignoring',
        );
        return;
      }

      // Create message object
      const message = {
        id: `dt:${res.headers.messageId}`,
        chat_jid: chatJid,
        sender: senderId,
        sender_name: senderNick || senderId,
        content: text?.content || '',
        timestamp,
        is_from_me: false,
      };

      logger.debug(
        {
          chatJid,
          sender: senderNick,
          isGroup,
          contentLength: text?.content?.length,
        },
        'DingTalk message received',
      );

      // Pass to router
      this.onMessage(chatJid, message);

      // Send reply via session webhook
      const accessToken = await this.client.getAccessToken();
      const body = {
        at: {
          atUserIds: [senderStaffId],
          isAtAll: false,
        },
        text: {
          content: '收到',
        },
        msgtype: 'text',
      };

      await axios({
        url: res.data.sessionWebhook,
        method: 'POST',
        responseType: 'json',
        data: body,
        headers: {
          'x-acs-dingtalk-access-token': accessToken,
        },
      });

      // Acknowledge message to prevent server retry
      this.client.socketCallBackResponse(res.headers.messageId, {});
    } catch (error) {
      logger.error({ error: error.message }, 'Error processing DingTalk message');
    }
  }

  /**
   * Send message to DingTalk
   * @param {string} jid - Chat JID (dt:xxxx)
   * @param {string} text - Message text
   * @returns {Promise<void>}
   */
  async sendMessage(jid, text) {
    if (!this.isConnectedState) {
      throw new Error('DingTalk channel not connected');
    }

    if (!this.client) {
      throw new Error('DingTalk client not initialized');
    }

    // Get stored session webhook for this conversation
    const conversationId = jid.replace('dt:', '');

    // Note: In Stream mode, we need to store sessionWebhook per conversation
    // This is a simplified version - in production you'd store webhooks in a map
    const sessionWebhook = await this.getSessionWebhook(conversationId);

    if (!sessionWebhook) {
      logger.error({ jid }, 'No session webhook available for DingTalk message');
      throw new Error('No session webhook for this conversation');
    }

    try {
      const accessToken = await this.client.getAccessToken();
      const body = {
        at: { isAtAll: false },
        text: { content: text },
        msgtype: 'text',
      };

      await axios({
        url: sessionWebhook,
        method: 'POST',
        responseType: 'json',
        data: body,
        headers: {
          'x-acs-dingtalk-access-token': accessToken,
        },
      });

      logger.debug({ jid, textLength: text.length }, 'DingTalk message sent');
    } catch (error) {
      logger.error(
        { jid, error: error.message },
        'Failed to send DingTalk message',
      );
      throw error;
    }
  }

  /**
   * Get stored session webhook for a conversation
   * @param {string} conversationId - Conversation ID
   * @returns {Promise<string|null>}
   */
  async getSessionWebhook(conversationId) {
    // In a real implementation, you would store sessionWebhooks in a Map
    // when receiving messages and use them here to send replies.
    // For now, this is a placeholder that returns null.
    // The sessionWebhook is available in onBotMessage and should be cached.
    return null;
  }

  /**
   * Cache session webhook for a conversation
   * @param {string} conversationId - Conversation ID
   * @param {string} webhook - Session webhook URL
   */
  cacheSessionWebhook(conversationId, webhook) {
    // In a real implementation, store in a Map for later use by sendMessage
    // Example: this.sessionWebhooks.set(conversationId, webhook);
  }

  /**
   * Set typing indicator (not supported by DingTalk bot API)
   * @param {string} jid - Chat JID
   * @param {boolean} isTyping - Whether typing
   * @returns {Promise<void>}
   */
  async setTyping(jid, isTyping) {
    // DingTalk bot API doesn't support typing indicators
    // Silently ignore for compatibility
  }

  /**
   * Disconnect from DingTalk
   * @returns {Promise<void>}
   */
  async disconnect() {
    if (this.client) {
      this.client.disconnect();
      this.client = null;
    }
    this.isConnectedState = false;
    logger.info('DingTalk channel disconnected');
  }
}

/**
 * Register DingTalk channel factory
 */
import { registerChannel } from './registry.js';

registerChannel('dingtalk', (opts) => {
  // Only enable if credentials are configured
  if (!process.env.DINGTALK_CLIENT_ID || !process.env.DINGTALK_CLIENT_SECRET) {
    return null;
  }

  return new DingTalkChannel(opts);
});

export default DingTalkChannel;
