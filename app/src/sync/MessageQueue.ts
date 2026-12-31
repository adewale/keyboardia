/**
 * MessageQueue - Priority-based offline message queue
 *
 * Manages message buffering during WebSocket disconnections with:
 * - Priority-based message ordering (high > normal > low)
 * - Size-limited queue with priority-aware eviction
 * - Age-based message expiration
 * - Sorted replay on reconnection
 *
 * Extracted from multiplayer.ts to reduce complexity (TASK-011)
 */

import type { ClientMessage } from '../shared/message-types';
import { MAX_MESSAGE_SIZE } from '../shared/constants';
import { logger } from '../utils/logger';

export type MessagePriority = 'high' | 'normal' | 'low';

export interface QueuedMessage {
  message: ClientMessage;
  timestamp: number;
  priority: MessagePriority;
}

/**
 * Get priority level for a message type.
 * High: Critical state changes (add_track, delete_track, request_snapshot)
 * Normal: User interactions (toggle_step, mute, solo, tempo, swing)
 * Low: Transient updates (cursor_move, play, stop)
 */
export function getMessagePriority(messageType: ClientMessage['type']): MessagePriority {
  switch (messageType) {
    // High priority: structural changes that must not be lost
    case 'add_track':
    case 'delete_track':
    case 'set_track_sample':
    case 'request_snapshot':
      return 'high';
    // Low priority: transient/time-sensitive (can be regenerated)
    case 'cursor_move':
    case 'play':
    case 'stop':
    case 'clock_sync_request':
      return 'low';
    // Normal priority: everything else
    default:
      return 'normal';
  }
}

export interface MessageQueueOptions {
  onDiscard?: (message: ClientMessage) => void;
  maxSize?: number;
  maxAge?: number; // milliseconds
}

/**
 * Priority-based message queue for offline buffering.
 *
 * @example
 * ```ts
 * const queue = new MessageQueue({ maxSize: 100, maxAge: 30000 });
 *
 * // Queue messages during disconnect
 * queue.enqueue(message);
 *
 * // On reconnect, replay all queued messages
 * queue.replay(websocket);
 * ```
 */
export class MessageQueue {
  private queue: QueuedMessage[] = [];
  private readonly maxSize: number;
  private readonly maxAge: number;

  private readonly options: MessageQueueOptions;

  constructor(options: MessageQueueOptions = {}) {
    this.options = options;
    this.maxSize = options.maxSize ?? 100;
    this.maxAge = options.maxAge ?? 30000; // 30 seconds default
  }

  /**
   * Queue a message for replay on reconnect.
   * Skips time-sensitive messages that shouldn't be replayed.
   */
  enqueue(message: ClientMessage): void {
    // Don't queue certain message types that are time-sensitive
    if (message.type === 'clock_sync_request' || message.type === 'state_hash') {
      return;
    }

    const priority = getMessagePriority(message.type);

    // Priority-based eviction when queue is full
    if (this.queue.length >= this.maxSize) {
      const evicted = this.evictLowestPriority();
      if (!evicted) {
        this.options.onDiscard?.(message);
        // Couldn't evict anything (all high priority), drop this message
        logger.ws.log(`Queue full, dropping ${priority} priority message: ${message.type}`);
        return;
      }
    }

    this.queue.push({
      message,
      timestamp: Date.now(),
      priority,
    });

    logger.ws.log(`Queued ${priority} priority message: ${message.type} (queue size: ${this.queue.length})`);
  }

  /**
   * Evict the lowest priority message from the queue.
   * Prefers evicting: low > normal > high (oldest first within same priority)
   * @returns true if a message was evicted, false if queue is empty or all high priority
   */
  private evictLowestPriority(): boolean {
    // Find index of lowest priority message (oldest first within same priority)
    let lowIndex = -1;
    let normalIndex = -1;

    for (let i = 0; i < this.queue.length; i++) {
      const p = this.queue[i].priority;
      if (p === 'low' && lowIndex === -1) {
        lowIndex = i;
        break; // Found oldest low priority, evict immediately
      }
      if (p === 'normal' && normalIndex === -1) {
        normalIndex = i;
      }
    }

    // Evict in order: low > normal (never evict high priority to make room)
    const evictIndex = lowIndex !== -1 ? lowIndex : normalIndex;
    if (evictIndex !== -1) {
      const evicted = this.queue.splice(evictIndex, 1)[0];
      this.options.onDiscard?.(evicted.message);
      logger.ws.log(`Evicted ${evicted.priority} priority message: ${evicted.message.type}`);
      return true;
    }

    return false;
  }

  // Discard before projecting local edits over a grant. Otherwise the
  // browser can display a stale value that will never reach the Worker.
  discardExpired(): void {
    const now = Date.now();
    this.queue = this.queue.filter(({ message, timestamp }) => {
      if (now - timestamp <= this.maxAge) return true;
      this.options.onDiscard?.(message);
      return false;
    });
  }

  // A sequenced batch must retain command order. Priority protects structure
  // from eviction, but a later delete must never overtake an earlier move.
  replay(send: (data: string, message: ClientMessage) => void, ack?: number): void {
    const now = Date.now();
    const batch = this.queue;
    const priorityOrder = { high: 0, normal: 1, low: 2 };
    if (batch.some(item => item.message.seq === undefined)) {
      batch.sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority] || a.timestamp - b.timestamp);
    }
    const next: QueuedMessage[] = [];
    this.queue = next;
    let consumed = 0;
    try {
      for (const { message, timestamp } of batch) {
        if (this.queue !== next) break;
        const data = JSON.stringify(ack !== undefined && message.seq !== undefined ? {...message,ack} : message);
        if (now - timestamp > this.maxAge || data.length > MAX_MESSAGE_SIZE) this.options.onDiscard?.(message);
        else send(data, message);
        consumed++;
      }
    } finally {
      if (this.queue === next && consumed < batch.length) {
        this.queue = batch.slice(consumed).concat(next);
        for (const item of this.queue.splice(this.maxSize)) this.options.onDiscard?.(item.message);
      }
    }
  }

  /**
   * Get current queue size (for debugging/UI).
   */
  get size(): number {
    return this.queue.length;
  }

  /**
   * Clear all queued messages.
   */
  clear(): void {
    this.queue = [];
  }
}
