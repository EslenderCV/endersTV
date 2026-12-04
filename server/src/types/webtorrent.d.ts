declare module 'webtorrent' {
  import type { EventEmitter } from 'node:events';

  export interface TorrentFile {
    name: string;
    path: string;
    length: number;
    select(priority?: number): void;
    deselect(): void;
    createReadStream(opts?: { start?: number; end?: number }): NodeJS.ReadableStream;
  }

  export interface Torrent extends EventEmitter {
    infoHash: string;
    name: string;
    files: TorrentFile[];
    progress: number;
    downloadSpeed: number;
    numPeers: number;
    ready: boolean;
    destroy(opts?: { destroyStore?: boolean }, cb?: (err?: Error) => void): void;
  }

  export interface WebTorrentOptions {
    dht?: boolean;
    tracker?: boolean;
    webSeeds?: boolean;
    maxConns?: number;
  }

  export interface AddTorrentOptions {
    path?: string;
    announce?: string[];
  }

  export default class WebTorrent extends EventEmitter {
    constructor(opts?: WebTorrentOptions);
    add(
      torrentId: string,
      opts?: AddTorrentOptions,
      ontorrent?: (torrent: Torrent) => void,
    ): Torrent;
    destroy(cb?: (err?: Error) => void): void;
  }
}
