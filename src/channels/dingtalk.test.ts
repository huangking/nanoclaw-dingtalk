/**
 * Tests for DingTalk Channel
 * @vitest-environment node
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock dependencies
vi.mock('../logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('./registry.js', () => ({
  registerChannel: vi.fn(),
}));

vi.mock('axios', () => ({
  default: vi.fn().mockResolvedValue({ data: {} }),
}));

// Mock dingtalk-stream
const mockClient = {
  registerCallbackListener: vi.fn(),
  registerAllEventListener: vi.fn(),
  connect: vi.fn().mockResolvedValue(undefined),
  disconnect: vi.fn().mockResolvedValue(undefined),
  getAccessToken: vi.fn().mockResolvedValue('test-token'),
  socketCallBackResponse: vi.fn(),
};

class MockDWClient {
  constructor(_options: any) {
    Object.assign(this, mockClient);
  }
}

vi.mock('dingtalk-stream', async () => {
  const actual = await vi.importActual('dingtalk-stream');
  return {
    ...(actual as object),
    DWClient: MockDWClient,
    TOPIC_ROBOT: '/v1.0/im/bot/messages/get',
    EventAck: { SUCCESS: 0 },
  };
});

// Import after mocks are set up
// @ts-ignore - JS module, no types
const { DingTalkChannel } = await import('./dingtalk.js');

// Mock TOPIC_ROBOT for tests
const TOPIC_ROBOT = '/v1.0/im/bot/messages/get';

describe('DingTalkChannel', () => {
  let channel: any;
  let onMessage: any;
  let onChatMetadata: any;
  let registeredGroups: any;

  beforeEach(() => {
    // Reset mocks
    vi.clearAllMocks();

    // Mock callbacks
    onMessage = vi.fn();
    onChatMetadata = vi.fn();
    registeredGroups = vi.fn().mockReturnValue({
      'dt:test-conversation': {
        name: 'Test Group',
        folder: 'dingtalk_test',
        trigger: '@assistant',
        requiresTrigger: false,
      },
    });

    // Set env vars
    process.env.DINGTALK_CLIENT_ID = 'test-client-id';
    process.env.DINGTALK_CLIENT_SECRET = 'test-client-secret';

    // Create channel instance
    channel = new DingTalkChannel({
      onMessage,
      onChatMetadata,
      registeredGroups,
    });
  });

  afterEach(() => {
    // Clean up env vars
    delete process.env.DINGTALK_CLIENT_ID;
    delete process.env.DINGTALK_CLIENT_SECRET;
  });

  describe('constructor', () => {
    it('should create channel with correct name', () => {
      expect(channel.name).toBe('dingtalk');
    });

    it('should initialize disconnected state', () => {
      expect(channel.isConnected()).toBe(false);
    });

    it('should read credentials from environment', () => {
      expect(channel.clientId).toBe('test-client-id');
      expect(channel.clientSecret).toBe('test-client-secret');
    });
  });

  describe('ownsJid', () => {
    it('should return true for DingTalk JIDs', () => {
      expect(channel.ownsJid('dt:123456')).toBe(true);
      expect(channel.ownsJid('dt:conversation-id')).toBe(true);
    });

    it('should return false for non-DingTalk JIDs', () => {
      expect(channel.ownsJid('tg:123456')).toBe(false);
      expect(channel.ownsJid('dc:123456')).toBe(false);
      expect(channel.ownsJid('unknown:123456')).toBe(false);
      expect(channel.ownsJid('')).toBe(false);
      // null returns undefined due to optional chaining, which is falsy
      expect(channel.ownsJid(null)).toBeFalsy();
    });
  });

  describe('isConnected', () => {
    it('should return connection state', () => {
      expect(channel.isConnected()).toBe(false);
    });
  });

  describe('connect', () => {
    it('should skip connect if no credentials', async () => {
      delete process.env.DINGTALK_CLIENT_ID;

      const noCredsChannel = new DingTalkChannel({
        onMessage,
        onChatMetadata,
        registeredGroups,
      });

      await noCredsChannel.connect();

      expect(mockClient.connect).not.toHaveBeenCalled();
    });

    it('should create client and connect', async () => {
      await channel.connect();

      expect(mockClient.registerCallbackListener).toHaveBeenCalledWith(
        TOPIC_ROBOT,
        expect.any(Function),
      );
      expect(mockClient.registerAllEventListener).toHaveBeenCalledWith(
        expect.any(Function),
      );
      expect(mockClient.connect).toHaveBeenCalled();
      expect(channel.isConnected()).toBe(true);
    });

    it('should handle connection errors', async () => {
      mockClient.connect.mockRejectedValueOnce(new Error('Connection failed'));

      await expect(channel.connect()).rejects.toThrow('Connection failed');
      expect(channel.isConnected()).toBe(false);
    });
  });

  describe('onBotMessage', () => {
    beforeEach(async () => {
      await channel.connect();
    });

    it('should process group text message', async () => {
      const res = {
        headers: { messageId: 'msg-123' },
        data: JSON.stringify({
          conversationId: 'test-conversation',
          conversationType: 'group',
          senderId: 'user-123',
          senderNick: 'Test User',
          senderStaffId: 'staff-123',
          text: { content: 'Hello, assistant!' },
          createAt: Date.now(),
          sessionWebhook: 'https://dingtalk.webhook/test',
        }),
      };

      await channel.onBotMessage(res);

      expect(onChatMetadata).toHaveBeenCalledWith(
        'dt:test-conversation',
        expect.any(String),
        null,
        'dingtalk',
        true,
      );
      expect(onMessage).toHaveBeenCalledWith('dt:test-conversation', {
        id: 'dt:msg-123',
        chat_jid: 'dt:test-conversation',
        sender: 'user-123',
        sender_name: 'Test User',
        content: 'Hello, assistant!',
        timestamp: expect.any(String),
        is_from_me: false,
      });
    });

    it('should process single chat message', async () => {
      const res = {
        headers: { messageId: 'msg-456' },
        data: JSON.stringify({
          conversationId: 'test-conversation',
          conversationType: 'single',
          senderId: 'user-456',
          senderNick: 'Another User',
          senderStaffId: 'staff-456',
          text: { content: 'Hi there' },
          createAt: Date.now(),
          sessionWebhook: 'https://dingtalk.webhook/test2',
        }),
      };

      await channel.onBotMessage(res);

      expect(onChatMetadata).toHaveBeenCalledWith(
        'dt:test-conversation',
        expect.any(String),
        null,
        'dingtalk',
        false,
      );
    });

    it('should ignore unregistered chats', async () => {
      const res = {
        headers: { messageId: 'msg-789' },
        data: JSON.stringify({
          conversationId: 'unknown-conversation',
          conversationType: 'group',
          senderId: 'user-789',
          senderNick: 'Unknown User',
          senderStaffId: 'staff-789',
          text: { content: 'Hello' },
          createAt: Date.now(),
          sessionWebhook: 'https://dingtalk.webhook/test3',
        }),
      };

      await channel.onBotMessage(res);

      expect(onMessage).not.toHaveBeenCalled();
    });

    it('should handle missing text content', async () => {
      const res = {
        headers: { messageId: 'msg-empty' },
        data: JSON.stringify({
          conversationId: 'test-conversation',
          conversationType: 'single',
          senderId: 'user-empty',
          senderNick: 'Empty User',
          senderStaffId: 'staff-empty',
          text: null,
          createAt: Date.now(),
          sessionWebhook: 'https://dingtalk.webhook/test4',
        }),
      };

      await channel.onBotMessage(res);

      expect(onMessage).toHaveBeenCalledWith('dt:test-conversation', {
        id: 'dt:msg-empty',
        chat_jid: 'dt:test-conversation',
        sender: 'user-empty',
        sender_name: 'Empty User',
        content: '',
        timestamp: expect.any(String),
        is_from_me: false,
      });
    });

    it('should handle errors gracefully', async () => {
      const res = {
        headers: { messageId: 'msg-error' },
        data: 'invalid json',
      };

      await expect(channel.onBotMessage(res)).resolves.toBeUndefined();
    });
  });

  describe('sendMessage', () => {
    beforeEach(async () => {
      await channel.connect();
    });

    it('should throw if not connected', async () => {
      const disconnectedChannel = new DingTalkChannel({
        onMessage,
        onChatMetadata,
        registeredGroups,
      });

      await expect(
        disconnectedChannel.sendMessage('dt:test', 'Hello'),
      ).rejects.toThrow('DingTalk channel not connected');
    });

    it('should throw if no session webhook', async () => {
      await expect(
        channel.sendMessage('dt:test-conversation', 'Hello'),
      ).rejects.toThrow('No session webhook');
    });
  });

  describe('setTyping', () => {
    it('should silently ignore typing indicators (not supported)', async () => {
      await expect(
        channel.setTyping('dt:test-conversation', true),
      ).resolves.toBeUndefined();
    });
  });

  describe('disconnect', () => {
    beforeEach(async () => {
      await channel.connect();
    });

    it('should disconnect client and update state', async () => {
      await channel.disconnect();

      expect(mockClient.disconnect).toHaveBeenCalled();
      expect(channel.isConnected()).toBe(false);
    });
  });
});
