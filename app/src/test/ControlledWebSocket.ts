import { SYNC_CAPABILITIES } from '../shared/message-types';

export class ControlledWebSocket {
  readonly url: string;
  readyState: number = WebSocket.CONNECTING;
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  readonly sent: string[] = [];

  constructor(url: string) {
    this.url = url;
  }

  open(): void {
    this.readyState = WebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  receive(message: object): void {
    this.onmessage?.(new MessageEvent('message', {
      data: JSON.stringify(message),
    }));
  }

  send(data: string): void {
    if (this.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket is not open');
    }
    this.sent.push(data);
  }

  close(code = 1000, reason = 'normal'): void {
    this.readyState = WebSocket.CLOSED;
    this.onclose?.(new CloseEvent('close', { code, reason }));
  }

  drop(): void {
    this.close(1006, 'connection lost');
  }
}

export function snapshot(tempo = 120, capabilities: string[] = [...SYNC_CAPABILITIES]) {
  return {
    type: 'snapshot',
    state: {
      tracks: [],
      tempo,
      swing: 0,
      version: 1,
    },
    players: [{ id: 'player-a', name: 'Player A', color: '#fff' }],
    playerId: 'player-a',
    capabilities,
    immutable: false,
    snapshotTimestamp: Date.now(),
    serverSeq: 0,
    playingPlayerIds: [],
  };
}
