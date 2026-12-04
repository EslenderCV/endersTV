import { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { promisify } from 'node:util';
import { config } from '../config.js';

const execFileAsync = promisify(execFile);

export type AppId = 'enderstv' | 'youtube' | 'spotify' | 'mpv';

export type DpadAction = 'UP' | 'DOWN' | 'LEFT' | 'RIGHT' | 'SELECT' | 'BACK' | 'HOME';

const SMART_TV_UA =
  'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/4.0 Chrome/76.0.3809.146 TV Safari/537.36';

const X11_KEY_MAP: Record<Exclude<DpadAction, 'HOME'>, string> = {
  UP: 'Up',
  DOWN: 'Down',
  LEFT: 'Left',
  RIGHT: 'Right',
  SELECT: 'Return',
  BACK: 'Escape',
};

export interface SwitchAppResult {
  ok: boolean;
  activeApp: AppId;
  method?: 'wmctrl' | 'spawn' | 'virtual';
  warning?: string;
}

export class WindowOrchestrator extends EventEmitter {
  private activeApp: AppId = 'enderstv';
  private stopMpvHandler: (() => Promise<void>) | null = null;

  getActiveApp(): AppId {
    return this.activeApp;
  }

  setStopMpvHandler(handler: () => Promise<void>): void {
    this.stopMpvHandler = handler;
  }

  markActiveApp(app: AppId): void {
    if (this.activeApp !== app) {
      this.activeApp = app;
      this.emit('appChange', app);
    }
  }

  private getEnv(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      DISPLAY: config.display,
    };
  }

  private async tryFocusWindow(windowTitleFragment: string): Promise<boolean> {
    if (process.platform !== 'linux') return false;
    try {
      await execFileAsync('wmctrl', ['-a', windowTitleFragment], {
        env: this.getEnv(),
        timeout: 2500,
      });
      return true;
    } catch {
      return false;
    }
  }

  private async launchChromiumKiosk(options: {
    profileName: string;
    url: string;
    userAgent?: string;
  }): Promise<{ ok: boolean; warning?: string }> {
    if (process.platform !== 'linux') {
      return {
        ok: false,
        warning: `Kiosk window launch skipped on ${process.platform}; activeApp updated virtually.`,
      };
    }

    const userDataDir = path.join(config.tvProfilesDir, options.profileName);
    const args = [
      '--kiosk',
      '--noerrdialogs',
      '--disable-infobars',
      '--disable-session-crashed-bubble',
      '--autoplay-policy=no-user-gesture-required',
      `--user-data-dir=${userDataDir}`,
    ];

    if (options.userAgent) {
      args.push(`--user-agent=${options.userAgent}`);
    }
    args.push(options.url);

    const candidates = [config.chromiumBin, 'chromium-browser', 'google-chrome'].filter(
      (bin, idx, arr) => Boolean(bin) && arr.indexOf(bin) === idx,
    );

    let lastErr: unknown;
    for (const bin of candidates) {
      try {
        const child = spawn(bin, args, {
          detached: true,
          stdio: 'ignore',
          env: this.getEnv(),
        });
        await new Promise<void>((resolve, reject) => {
          child.once('error', reject);
          child.once('spawn', () => resolve());
        });
        child.unref();
        return { ok: true };
      } catch (err) {
        lastErr = err;
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'ENOENT') break;
      }
    }

    return {
      ok: false,
      warning: `Could not launch Chromium kiosk: ${(lastErr as Error)?.message ?? 'binary not found'}`,
    };
  }

  async switchApp(app: AppId): Promise<SwitchAppResult> {
    if (app !== 'mpv' && this.activeApp === 'mpv' && this.stopMpvHandler) {
      await this.stopMpvHandler().catch(() => {});
    }

    if (app === 'mpv') {
      const focused = await this.tryFocusWindow('mpv');
      this.markActiveApp('mpv');
      return {
        ok: true,
        activeApp: this.activeApp,
        method: focused ? 'wmctrl' : 'virtual',
      };
    }

    const targetSpec: Record<
      Exclude<AppId, 'mpv'>,
      { titleHint: string; profileName: string; url: string; userAgent?: string }
    > = {
      enderstv: {
        titleHint: 'endersTV',
        profileName: 'enderstv',
        url: config.kioskUrl,
      },
      youtube: {
        titleHint: 'YouTube',
        profileName: 'youtube',
        url: 'https://www.youtube.com/tv',
        userAgent: SMART_TV_UA,
      },
      spotify: {
        titleHint: 'Spotify',
        profileName: 'spotify',
        url: config.spotifyUrl,
      },
    };

    const spec = targetSpec[app];
    const focused = await this.tryFocusWindow(spec.titleHint);
    if (focused) {
      this.markActiveApp(app);
      return { ok: true, activeApp: this.activeApp, method: 'wmctrl' };
    }

    const launchRes = await this.launchChromiumKiosk(spec);
    this.markActiveApp(app);

    if (launchRes.ok) {
      return { ok: true, activeApp: this.activeApp, method: 'spawn' };
    }

    return {
      ok: false,
      activeApp: this.activeApp,
      method: 'virtual',
      warning: launchRes.warning,
    };
  }

  async sendX11Dpad(action: Exclude<DpadAction, 'HOME'>): Promise<{ ok: boolean; warning?: string }> {
    const key = X11_KEY_MAP[action];
    if (process.platform !== 'linux') {
      return { ok: false, warning: `xdotool skipped on ${process.platform}` };
    }

    try {
      await execFileAsync('xdotool', ['key', '--clearmodifiers', key], {
        env: this.getEnv(),
        timeout: 2000,
      });
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        warning: `xdotool key failed: ${(err as Error).message}`,
      };
    }
  }

  async sendX11Text(text: string, submit = false): Promise<{ ok: boolean; warning?: string }> {
    if (process.platform !== 'linux') {
      return { ok: false, warning: `xdotool skipped on ${process.platform}` };
    }

    try {
      if (text) {
        await execFileAsync('xdotool', ['type', '--delay', '25', '--clearmodifiers', '--', text], {
          env: this.getEnv(),
          timeout: 4000,
        });
      }
      if (submit) {
        await execFileAsync('xdotool', ['key', '--clearmodifiers', 'Return'], {
          env: this.getEnv(),
          timeout: 2000,
        });
      }
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        warning: `xdotool type failed: ${(err as Error).message}`,
      };
    }
  }

  async closeExternalAppsAndFocusHome(): Promise<void> {
    if (process.platform === 'linux') {
      for (const titleHint of ['YouTube', 'Spotify']) {
        try {
          await execFileAsync('wmctrl', ['-c', titleHint], {
            env: this.getEnv(),
            timeout: 2000,
          });
        } catch {
          // ignore if window is not currently open
        }
      }
    }
    await this.switchApp('enderstv');
  }

  async sendIrCommand(command: string): Promise<{ ok: boolean; status?: number; reason?: string }> {
    if (!config.esp32IrUrl) {
      return { ok: false, reason: 'ESP32_IR_URL not configured' };
    }

    try {
      const res = await fetch(config.esp32IrUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command }),
        signal: AbortSignal.timeout(3000),
      });
      return { ok: res.ok, status: res.status };
    } catch (err) {
      return { ok: false, reason: (err as Error).message };
    }
  }
}
