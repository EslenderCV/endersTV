import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { AuthService } from './services/auth.js';
import type { AppId, DpadAction, WindowOrchestrator } from './services/orchestrator.js';
import type { PlayerService } from './services/player.js';

export type ClientRole = 'tv' | 'remote';

interface TaggedWebSocket extends WebSocket {
  role: ClientRole;
  isAlive: boolean;
  authenticated: boolean;
}

export type PlayerCmd =
  | 'pause'
  | 'play'
  | 'togglePause'
  | 'seek'
  | 'cycleSubtitle'
  | 'cycleAudio'
  | 'setVolume'
  | 'stop';

export type RemoteMessage =
  | { type: 'AUTH'; sessionToken: string }
  | { type: 'DPAD'; action?: DpadAction; key?: DpadAction }
  | { type: 'TEXT_INPUT'; text: string; submit?: boolean }
  | { type: 'APP_SWITCH'; app: AppId }
  | {
      type: 'PLAYER_CMD';
      command?: PlayerCmd;
      cmd?: PlayerCmd;
      value?: number;
      mode?: 'relative' | 'absolute';
    }
  | { type: 'TV_IR_CMD'; command: string }
  | { type: 'PING' };

export interface WebSocketHub {
  broadcastState: () => void;
  close: () => Promise<void>;
}

function isLoopbackAddress(addr?: string): boolean {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

export function attachWebSocketHub(
  httpServer: HttpServer,
  deps: { player: PlayerService; orchestrator: WindowOrchestrator; auth: AuthService },
): WebSocketHub {
  const wss = new WebSocketServer({ noServer: true });
  const tvClients = new Set<TaggedWebSocket>();
  const remoteClients = new Set<TaggedWebSocket>();

  const buildStateSync = () => {
    const pState = deps.player.getState();
    return JSON.stringify({
      type: 'STATE_SYNC',
      payload: {
        activeApp: deps.orchestrator.getActiveApp(),
        status: pState.status,
        timePos: pState.timePos,
        duration: pState.duration,
        paused: pState.paused,
        volume: pState.volume,
        nowPlaying: pState.nowPlaying,
        tvConnected: tvClients.size > 0,
      },
    });
  };

  const buildAuthState = (includeTvToken: boolean) => {
    const locked = deps.auth.isLocked();
    const token = includeTvToken && !locked ? deps.auth.getUnlockToken() : null;
    return JSON.stringify({
      type: 'AUTH_STATE',
      locked,
      activeUser: deps.auth.getActiveUser(),
      lockNonce: deps.auth.getLockNonce(),
      ...(token ? { sessionToken: token } : {}),
    });
  };

  const broadcastState = () => {
    const packet = buildStateSync();
    for (const client of tvClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(packet);
      }
    }
    for (const client of remoteClients) {
      if (client.readyState === WebSocket.OPEN && client.authenticated) {
        client.send(packet);
      }
    }
  };

  const broadcastAuthState = () => {
    const locked = deps.auth.isLocked();
    const tvPacket = buildAuthState(true);
    const remotePacket = buildAuthState(false);

    for (const tv of tvClients) {
      if (tv.readyState === WebSocket.OPEN) {
        tv.send(tvPacket);
      }
    }
    for (const remote of remoteClients) {
      if (locked) {
        remote.authenticated = false;
      }
      if (remote.readyState === WebSocket.OPEN) {
        remote.send(remotePacket);
      }
    }
  };

  const sendToTvClients = (message: unknown): boolean => {
    const payload = JSON.stringify(message);
    let sent = false;
    for (const tv of tvClients) {
      if (tv.readyState === WebSocket.OPEN) {
        tv.send(payload);
        sent = true;
      }
    }
    return sent;
  };

  const handleUpgrade = (req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (reqUrl.pathname !== '/ws') {
      return;
    }

    const roleParam = reqUrl.searchParams.get('role');
    const role: ClientRole = roleParam === 'tv' ? 'tv' : 'remote';

    if (role === 'tv' && !isLoopbackAddress(req.socket.remoteAddress)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      const tagged = ws as TaggedWebSocket;
      tagged.role = role;
      tagged.isAlive = true;
      tagged.authenticated = role === 'tv';
      wss.emit('connection', tagged, req);
    });
  };

  httpServer.on('upgrade', handleUpgrade);

  wss.on('connection', (rawWs: WebSocket) => {
    const ws = rawWs as TaggedWebSocket;
    if (ws.role === 'tv') {
      tvClients.add(ws);
    } else {
      remoteClients.add(ws);
    }

    // Push immediate auth snapshot; TV clients also get current player state
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(buildAuthState(ws.role === 'tv'));
      if (ws.role === 'tv') {
        ws.send(buildStateSync());
      }
    }
    if (ws.role === 'tv') {
      broadcastState();
    }

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (data) => {
      let msg: RemoteMessage;
      try {
        msg = JSON.parse(data.toString('utf8')) as RemoteMessage;
      } catch {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ERROR', message: 'Invalid JSON payload' }));
        }
        return;
      }

      void routeMessage(ws, msg);
    });

    ws.on('close', () => {
      const wasTv = tvClients.delete(ws);
      remoteClients.delete(ws);
      if (wasTv) {
        broadcastState();
      }
    });
  });

  const routeMessage = async (sender: TaggedWebSocket, msg: RemoteMessage): Promise<void> => {
    try {
      switch (msg.type) {
        case 'PING': {
          if (sender.readyState === WebSocket.OPEN) {
            sender.send(JSON.stringify({ type: 'PONG' }));
          }
          return;
        }

        case 'AUTH': {
          const user = deps.auth.verifySessionToken(msg.sessionToken);
          if (!user) {
            sender.authenticated = false;
            if (sender.readyState === WebSocket.OPEN) {
              sender.send(
                JSON.stringify({
                  type: 'AUTH_REQUIRED',
                  locked: deps.auth.isLocked(),
                  lockNonce: deps.auth.getLockNonce(),
                  message: 'Invalid or expired session token',
                }),
              );
            }
            return;
          }

          sender.authenticated = true;
          deps.auth.touchActivity();
          if (sender.readyState === WebSocket.OPEN) {
            sender.send(JSON.stringify({ type: 'AUTH_OK', activeUser: user }));
            sender.send(buildStateSync());
          }
          return;
        }

        case 'APP_SWITCH':
        case 'DPAD':
        case 'TEXT_INPUT':
        case 'PLAYER_CMD':
        case 'TV_IR_CMD': {
          if (deps.auth.isLocked() || !sender.authenticated) {
            if (sender.readyState === WebSocket.OPEN) {
              sender.send(
                JSON.stringify({
                  type: 'AUTH_REQUIRED',
                  locked: deps.auth.isLocked(),
                  lockNonce: deps.auth.getLockNonce(),
                  message: 'TV is locked or session is not authenticated',
                }),
              );
            }
            return;
          }

          deps.auth.touchActivity();

          if (msg.type === 'APP_SWITCH') {
            await deps.orchestrator.switchApp(msg.app);
            return;
          }

          if (msg.type === 'DPAD') {
            const action = msg.action ?? msg.key;
            if (!action) return;

            if (action === 'HOME') {
              await deps.orchestrator.switchApp('enderstv');
              sendToTvClients({ type: 'DPAD', action: 'HOME', key: 'HOME' });
              return;
            }

            const activeApp = deps.orchestrator.getActiveApp();
            if (activeApp === 'enderstv') {
              sendToTvClients({ type: 'DPAD', action, key: action });
              return;
            }

            if (activeApp === 'mpv') {
              if (action === 'SELECT') {
                await deps.player.togglePause();
              } else if (action === 'LEFT') {
                await deps.player.seek(-10, 'relative');
              } else if (action === 'RIGHT') {
                await deps.player.seek(10, 'relative');
              } else if (action === 'UP') {
                await deps.player.setVolume(deps.player.getState().volume + 5);
              } else if (action === 'DOWN') {
                await deps.player.setVolume(deps.player.getState().volume - 5);
              } else if (action === 'BACK') {
                await deps.player.stop();
              }
              return;
            }

            await deps.orchestrator.sendX11Dpad(action);
            return;
          }

          if (msg.type === 'TEXT_INPUT') {
            const activeApp = deps.orchestrator.getActiveApp();
            if (activeApp === 'enderstv') {
              sendToTvClients({
                type: 'TEXT_INPUT',
                text: msg.text,
                submit: Boolean(msg.submit),
              });
            } else {
              await deps.orchestrator.sendX11Text(msg.text, Boolean(msg.submit));
            }
            return;
          }

          if (msg.type === 'PLAYER_CMD') {
            const command = msg.command ?? msg.cmd;
            if (!command) return;
            const p = deps.player;
            if (command === 'pause') await p.pause();
            else if (command === 'play') await p.setPaused(false);
            else if (command === 'togglePause') await p.togglePause();
            else if (command === 'seek') await p.seek(msg.value ?? 10, msg.mode ?? 'relative');
            else if (command === 'cycleSubtitle') await p.cycleSubtitle();
            else if (command === 'cycleAudio') await p.cycleAudio();
            else if (command === 'setVolume') await p.setVolume(msg.value ?? 100);
            else if (command === 'stop') await p.stop();
            return;
          }

          const result = await deps.orchestrator.sendIrCommand(msg.command);
          if (sender.readyState === WebSocket.OPEN) {
            sender.send(JSON.stringify({ type: 'IR_RESULT', command: msg.command, ...result }));
          }
          return;
        }
      }
    } catch (err) {
      if (sender.readyState === WebSocket.OPEN) {
        sender.send(
          JSON.stringify({
            type: 'ERROR',
            message: (err as Error).message,
          }),
        );
      }
    }
  };

  deps.player.on('state', broadcastState);
  deps.orchestrator.on('appChange', broadcastState);
  deps.auth.on('authState', broadcastAuthState);

  const heartbeat = setInterval(() => {
    for (const client of [...tvClients, ...remoteClients]) {
      if (!client.isAlive) {
        client.terminate();
        tvClients.delete(client);
        remoteClients.delete(client);
        continue;
      }
      client.isAlive = false;
      client.ping();
    }
  }, 30_000);
  heartbeat.unref();

  return {
    broadcastState,
    async close() {
      clearInterval(heartbeat);
      deps.player.off('state', broadcastState);
      deps.orchestrator.off('appChange', broadcastState);
      deps.auth.off('authState', broadcastAuthState);
      httpServer.off('upgrade', handleUpgrade);

      for (const client of [...tvClients, ...remoteClients]) {
        client.terminate();
      }
      tvClients.clear();
      remoteClients.clear();

      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    },
  };
}
