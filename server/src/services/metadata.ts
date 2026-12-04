import { XMLParser } from 'fast-xml-parser';
import zlib from 'node:zlib';
import { config } from '../config.js';
import {
  EnderDb,
  TTL_DETAILS_MS,
  TTL_LIVE_EPG_MS,
  TTL_TRENDING_SEARCH_MS,
} from '../db.js';

export interface UnifiedMedia {
  id: string; // e.g., "tmdb:movie:123" or "anilist:anime:456"
  externalIds: { tmdb?: number; imdb?: string; anilist?: number; mal?: number };
  type: 'movie' | 'series' | 'anime';
  title: string;
  poster: string;
  backdrop: string;
  overview: string;
  year: number;
  rating?: number;
}

export interface EpisodeInfo {
  episodeNumber: number;
  seasonNumber: number;
  title: string;
  overview: string;
  runtimeMinutes?: number;
  still?: string;
  airDate?: string;
}

export interface SeasonInfo {
  seasonNumber: number;
  name: string;
  episodeCount: number;
  episodes: EpisodeInfo[];
}

export interface MediaDetails extends UnifiedMedia {
  genres: string[];
  runtimeMinutes?: number;
  status?: string;
  tagline?: string;
  cast: string[];
  director?: string;
  omdbRatings?: {
    imdbRating?: string;
    imdbVotes?: string;
    rottenTomatoes?: string;
    metacritic?: string;
  };
  seasons?: SeasonInfo[];
}

export interface LiveTvProgram {
  title: string;
  description?: string;
  startIso: string;
  stopIso: string;
}

export interface LiveTvChannel {
  id: string;
  channelNumber: string;
  tvgId: string;
  name: string;
  logo?: string;
  category: string;
  streamUrl: string;
  nowPlaying: LiveTvProgram | null;
  nextUp: LiveTvProgram | null;
  progressPercent: number;
}

export interface HomeCatalogResponse {
  hero: UnifiedMedia[];
  movies: UnifiedMedia[];
  series: UnifiedMedia[];
  anime: UnifiedMedia[];
  warnings: string[];
}

const TMDB_BASE = 'https://api.themoviedb.org/3';
const TMDB_IMG_POSTER = 'https://image.tmdb.org/t/p/w500';
const TMDB_IMG_BACKDROP = 'https://image.tmdb.org/t/p/w1280';
const ANILIST_GRAPHQL = 'https://graphql.anilist.co';
const TVMAZE_BASE = 'https://api.tvmaze.com';
const OMDB_BASE = 'https://www.omdbapi.com';

function stripHtml(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseYear(dateStr: string | null | undefined): number {
  if (!dateStr) return 0;
  const match = /^(\d{4})/.exec(dateStr);
  return match ? Number.parseInt(match[1], 10) : 0;
}

export function parseXmltvDate(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  // Format: YYYYMMDDHHmmss ±HHMM (offset optional)
  const match =
    /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\s*([+-])(\d{2})(\d{2}))?/.exec(trimmed);
  if (!match) return null;
  const [, y, m, d, hh, mm, ss, sign, offH, offM] = match;
  const utcMs = Date.UTC(
    Number(y),
    Number(m) - 1,
    Number(d),
    Number(hh),
    Number(mm),
    Number(ss),
  );
  if (!sign || !offH || !offM) return utcMs;
  const offsetMinutes = (Number(offH) * 60 + Number(offM)) * (sign === '+' ? 1 : -1);
  return utcMs - offsetMinutes * 60 * 1000;
}

export interface ParsedM3uResult {
  epgUrl: string | null;
  channels: Array<{
    tvgId: string;
    name: string;
    logo?: string;
    category: string;
    streamUrl: string;
  }>;
}

export function parseM3u(m3uText: string, maxChannels = 150): ParsedM3uResult {
  const lines = m3uText.split(/\r?\n/);
  let epgUrl: string | null = null;
  const channels: ParsedM3uResult['channels'] = [];

  let pendingMeta: {
    tvgId: string;
    name: string;
    logo?: string;
    category: string;
  } | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXTM3U')) {
      const epgMatch = /(?:url-tvg|x-tvg-url)="([^"]+)"/i.exec(line);
      if (epgMatch) {
        epgUrl = epgMatch[1].split(',')[0].trim();
      }
      continue;
    }

    if (line.startsWith('#EXTINF:')) {
      const tvgId = /tvg-id="([^"]*)"/i.exec(line)?.[1]?.trim() || '';
      const logo = /tvg-logo="([^"]*)"/i.exec(line)?.[1]?.trim() || undefined;
      const groupTitle = /group-title="([^"]*)"/i.exec(line)?.[1]?.trim() || 'Live TV';
      const commaIdx = line.lastIndexOf(',');
      const displayName =
        (commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : '') ||
        /tvg-name="([^"]*)"/i.exec(line)?.[1]?.trim() ||
        'Unknown Channel';

      pendingMeta = {
        tvgId: tvgId || displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        name: displayName,
        logo,
        category: groupTitle,
      };
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    if (pendingMeta && /^https?:\/\//i.test(line)) {
      channels.push({
        ...pendingMeta,
        streamUrl: line,
      });
      pendingMeta = null;
      if (channels.length >= maxChannels) {
        break;
      }
    }
  }

  return { epgUrl, channels };
}

export interface ParsedEpgProgramme {
  channelId: string;
  title: string;
  description?: string;
  startMs: number;
  stopMs: number;
}

export function parseXmltvEpg(xmlText: string): Map<string, ParsedEpgProgramme[]> {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    textNodeName: '#text',
    trimValues: true,
  });

  const parsed = parser.parse(xmlText) as {
    tv?: { programme?: unknown };
  };

  const rawProgrammes = parsed?.tv?.programme;
  const list = Array.isArray(rawProgrammes)
    ? rawProgrammes
    : rawProgrammes
      ? [rawProgrammes]
      : [];

  const map = new Map<string, ParsedEpgProgramme[]>();

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const channelId = typeof rec['@_channel'] === 'string' ? rec['@_channel'].trim() : '';
    const startMs = parseXmltvDate(
      typeof rec['@_start'] === 'string' ? rec['@_start'] : undefined,
    );
    const stopMs = parseXmltvDate(
      typeof rec['@_stop'] === 'string' ? rec['@_stop'] : undefined,
    );
    if (!channelId || startMs === null || stopMs === null) continue;

    const rawTitle = rec.title;
    let title = 'Live Broadcast';
    if (typeof rawTitle === 'string') {
      title = rawTitle;
    } else if (Array.isArray(rawTitle) && rawTitle.length > 0) {
      const first = rawTitle[0];
      title =
        typeof first === 'string'
          ? first
          : String((first as Record<string, unknown>)['#text'] ?? title);
    } else if (rawTitle && typeof rawTitle === 'object') {
      title = String((rawTitle as Record<string, unknown>)['#text'] ?? title);
    }

    const rawDesc = rec.desc;
    let description: string | undefined;
    if (typeof rawDesc === 'string') {
      description = rawDesc;
    } else if (rawDesc && typeof rawDesc === 'object') {
      const txt = (rawDesc as Record<string, unknown>)['#text'];
      if (typeof txt === 'string') description = txt;
    }

    const existing = map.get(channelId);
    const entry: ParsedEpgProgramme = {
      channelId,
      title: title.trim() || 'Live Broadcast',
      description: description?.trim() || undefined,
      startMs,
      stopMs,
    };

    if (existing) {
      existing.push(entry);
    } else {
      map.set(channelId, [entry]);
    }
  }

  for (const programmes of map.values()) {
    programmes.sort((a, b) => a.startMs - b.startMs);
  }

  return map;
}

export class MetadataService {
  constructor(private readonly db: EnderDb) {}

  private async tmdbFetch<T>(
    endpoint: string,
    params: Record<string, string | number> = {},
  ): Promise<T> {
    if (!config.tmdbApiKey) {
      throw new Error('TMDB_API_KEY is not configured');
    }

    const url = new URL(`${TMDB_BASE}${endpoint}`);
    const isBearer = config.tmdbApiKey.includes('.') || config.tmdbApiKey.length > 45;
    if (!isBearer) {
      url.searchParams.set('api_key', config.tmdbApiKey);
    }
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, String(v));
    }

    const res = await fetch(url, {
      headers: isBearer
        ? { Authorization: `Bearer ${config.tmdbApiKey}`, Accept: 'application/json' }
        : { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      throw new Error(`TMDb HTTP ${res.status} on ${endpoint}`);
    }
    return (await res.json()) as T;
  }

  private async anilistQuery<T>(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<T> {
    const res = await fetch(ANILIST_GRAPHQL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      throw new Error(`AniList HTTP ${res.status}`);
    }
    const json = (await res.json()) as { data?: T; errors?: Array<{ message: string }> };
    if (json.errors?.length) {
      throw new Error(json.errors.map((e) => e.message).join('; '));
    }
    if (!json.data) {
      throw new Error('AniList returned empty data');
    }
    return json.data;
  }

  private normalizeTmdbItem(
    raw: Record<string, unknown>,
    forcedType?: 'movie' | 'series',
  ): UnifiedMedia | null {
    const mediaType =
      forcedType ??
      (raw.media_type === 'tv' ? 'series' : raw.media_type === 'movie' ? 'movie' : null);
    if (!mediaType) return null;

    const idNum = Number(raw.id);
    if (!Number.isFinite(idNum) || idNum <= 0) return null;

    const title = String(raw.title ?? raw.name ?? 'Untitled');
    const posterPath = typeof raw.poster_path === 'string' ? raw.poster_path : '';
    const backdropPath = typeof raw.backdrop_path === 'string' ? raw.backdrop_path : '';
    const dateStr =
      typeof raw.release_date === 'string'
        ? raw.release_date
        : typeof raw.first_air_date === 'string'
          ? raw.first_air_date
          : '';
    const voteAverage =
      typeof raw.vote_average === 'number' && raw.vote_average > 0
        ? Math.round(raw.vote_average * 10) / 10
        : undefined;

    return {
      id: `tmdb:${mediaType}:${idNum}`,
      externalIds: { tmdb: idNum },
      type: mediaType,
      title,
      poster: posterPath ? `${TMDB_IMG_POSTER}${posterPath}` : '',
      backdrop: backdropPath
        ? `${TMDB_IMG_BACKDROP}${backdropPath}`
        : posterPath
          ? `${TMDB_IMG_BACKDROP}${posterPath}`
          : '',
      overview: typeof raw.overview === 'string' ? raw.overview : '',
      year: parseYear(dateStr),
      rating: voteAverage,
    };
  }

  private normalizeAniListItem(raw: Record<string, unknown>): UnifiedMedia | null {
    const idNum = Number(raw.id);
    if (!Number.isFinite(idNum) || idNum <= 0) return null;

    const titleObj = (raw.title ?? {}) as Record<string, string | null>;
    const title = titleObj.english || titleObj.romaji || titleObj.native || 'Untitled Anime';
    const cover = (raw.coverImage ?? {}) as Record<string, string | null>;
    const banner = typeof raw.bannerImage === 'string' ? raw.bannerImage : '';
    const startDate = (raw.startDate ?? {}) as { year?: number | null };
    const seasonYear = typeof raw.seasonYear === 'number' ? raw.seasonYear : 0;
    const year = seasonYear || startDate.year || 0;
    const avgScore = typeof raw.averageScore === 'number' ? raw.averageScore : 0;
    const idMal = typeof raw.idMal === 'number' ? raw.idMal : undefined;

    return {
      id: `anilist:anime:${idNum}`,
      externalIds: { anilist: idNum, ...(idMal ? { mal: idMal } : {}) },
      type: 'anime',
      title,
      poster: cover.extraLarge || cover.large || '',
      backdrop: banner || cover.extraLarge || cover.large || '',
      overview: stripHtml(typeof raw.description === 'string' ? raw.description : ''),
      year,
      rating: avgScore > 0 ? Math.round((avgScore / 10) * 10) / 10 : undefined,
    };
  }

  async getHomeCatalog(): Promise<HomeCatalogResponse> {
    return this.db.withCache<HomeCatalogResponse>(
      'catalog:home',
      TTL_TRENDING_SEARCH_MS,
      async () => {
        const warnings: string[] = [];

        const trendingAnimeQuery = `
          query {
            Page(page: 1, perPage: 16) {
              media(type: ANIME, sort: TRENDING_DESC, isAdult: false) {
                id
                idMal
                title { english romaji native }
                description(asHtml: false)
                bannerImage
                coverImage { extraLarge large }
                seasonYear
                startDate { year }
                averageScore
              }
            }
          }
        `;

        const [moviesRes, seriesRes, animeRes] = await Promise.allSettled([
          this.tmdbFetch<{ results?: Array<Record<string, unknown>> }>('/trending/movie/week'),
          this.tmdbFetch<{ results?: Array<Record<string, unknown>> }>('/trending/tv/week'),
          this.anilistQuery<{ Page?: { media?: Array<Record<string, unknown>> } }>(
            trendingAnimeQuery,
            {},
          ),
        ]);

        let movies: UnifiedMedia[] = [];
        if (moviesRes.status === 'fulfilled') {
          movies = (moviesRes.value.results ?? [])
            .map((r) => this.normalizeTmdbItem(r, 'movie'))
            .filter((x): x is UnifiedMedia => Boolean(x));
        } else {
          warnings.push(`TMDb trending movies unavailable: ${moviesRes.reason}`);
        }

        let series: UnifiedMedia[] = [];
        if (seriesRes.status === 'fulfilled') {
          series = (seriesRes.value.results ?? [])
            .map((r) => this.normalizeTmdbItem(r, 'series'))
            .filter((x): x is UnifiedMedia => Boolean(x));
        } else {
          warnings.push(`TMDb trending series unavailable: ${seriesRes.reason}`);
        }

        let anime: UnifiedMedia[] = [];
        if (animeRes.status === 'fulfilled') {
          anime = (animeRes.value.Page?.media ?? [])
            .map((r) => this.normalizeAniListItem(r))
            .filter((x): x is UnifiedMedia => Boolean(x));
        } else {
          warnings.push(`AniList trending anime unavailable: ${animeRes.reason}`);
        }

        const hero = [movies[0], series[0], anime[0], movies[1]].filter(
          (x): x is UnifiedMedia => Boolean(x),
        );

        return { hero, movies, series, anime, warnings };
      },
    );
  }

  async search(query: string): Promise<{ results: UnifiedMedia[]; warnings: string[] }> {
    const clean = query.trim();
    if (!clean) {
      return { results: [], warnings: [] };
    }

    const cacheKey = `search:${clean.toLowerCase()}`;
    return this.db.withCache(cacheKey, TTL_TRENDING_SEARCH_MS, async () => {
      const warnings: string[] = [];

      const anilistSearchQuery = `
        query ($search: String) {
          Page(page: 1, perPage: 12) {
            media(search: $search, type: ANIME, isAdult: false) {
              id
              idMal
              title { english romaji native }
              description(asHtml: false)
              bannerImage
              coverImage { extraLarge large }
              seasonYear
              startDate { year }
              averageScore
            }
          }
        }
      `;

      const [tmdbRes, anilistRes] = await Promise.allSettled([
        this.tmdbFetch<{ results?: Array<Record<string, unknown>> }>('/search/multi', {
          query: clean,
          include_adult: 'false',
        }),
        this.anilistQuery<{ Page?: { media?: Array<Record<string, unknown>> } }>(
          anilistSearchQuery,
          { search: clean },
        ),
      ]);

      const tmdbItems: UnifiedMedia[] = [];
      if (tmdbRes.status === 'fulfilled') {
        for (const raw of tmdbRes.value.results ?? []) {
          const item = this.normalizeTmdbItem(raw);
          if (item) tmdbItems.push(item);
        }
      } else {
        warnings.push(`TMDb search unavailable: ${tmdbRes.reason}`);
      }

      const animeItems: UnifiedMedia[] = [];
      if (anilistRes.status === 'fulfilled') {
        for (const raw of anilistRes.value.Page?.media ?? []) {
          const item = this.normalizeAniListItem(raw);
          if (item) animeItems.push(item);
        }
      } else {
        warnings.push(`AniList search unavailable: ${anilistRes.reason}`);
      }

      // Interleave TMDb and AniList matches cleanly
      const results: UnifiedMedia[] = [];
      const maxLen = Math.max(tmdbItems.length, animeItems.length);
      for (let i = 0; i < maxLen; i += 1) {
        if (tmdbItems[i]) results.push(tmdbItems[i]);
        if (animeItems[i]) results.push(animeItems[i]);
      }

      return { results, warnings };
    });
  }

  private parseTargetId(
    rawType: string,
    rawId: string,
  ): { type: 'movie' | 'series' | 'anime'; numericId: number } {
    const normalizedType: 'movie' | 'series' | 'anime' =
      rawType === 'tv' || rawType === 'series'
        ? 'series'
        : rawType === 'anime'
          ? 'anime'
          : 'movie';

    const parts = rawId.split(':');
    const lastSegment = parts[parts.length - 1];
    const numericId = Number.parseInt(lastSegment, 10);
    if (!Number.isFinite(numericId) || numericId <= 0) {
      throw new Error(`Invalid media ID "${rawId}"`);
    }
    return { type: normalizedType, numericId };
  }

  private async fetchOmdbRatings(
    imdbId: string | undefined,
  ): Promise<MediaDetails['omdbRatings'] | undefined> {
    if (!imdbId || !config.omdbApiKey) return undefined;
    try {
      const url = new URL(OMDB_BASE);
      url.searchParams.set('i', imdbId);
      url.searchParams.set('apikey', config.omdbApiKey);
      const res = await fetch(url, { signal: AbortSignal.timeout(7000) });
      if (!res.ok) return undefined;
      const data = (await res.json()) as {
        Response?: string;
        imdbRating?: string;
        imdbVotes?: string;
        Ratings?: Array<{ Source: string; Value: string }>;
      };
      if (data.Response === 'False') return undefined;

      const rt = data.Ratings?.find((r) => r.Source === 'Rotten Tomatoes')?.Value;
      const mc = data.Ratings?.find((r) => r.Source === 'Metacritic')?.Value;
      return {
        imdbRating: data.imdbRating && data.imdbRating !== 'N/A' ? data.imdbRating : undefined,
        imdbVotes: data.imdbVotes && data.imdbVotes !== 'N/A' ? data.imdbVotes : undefined,
        rottenTomatoes: rt,
        metacritic: mc,
      };
    } catch {
      return undefined;
    }
  }

  private async fetchTvmazeSeasons(imdbId: string): Promise<SeasonInfo[]> {
    try {
      const lookupRes = await fetch(
        `${TVMAZE_BASE}/lookup/shows?imdb=${encodeURIComponent(imdbId)}`,
        { signal: AbortSignal.timeout(7000) },
      );
      if (!lookupRes.ok) return [];
      const show = (await lookupRes.json()) as { id?: number };
      if (!show.id) return [];

      const epRes = await fetch(`${TVMAZE_BASE}/shows/${show.id}/episodes`, {
        signal: AbortSignal.timeout(8000),
      });
      if (!epRes.ok) return [];
      const episodes = (await epRes.json()) as Array<{
        season?: number;
        number?: number;
        name?: string;
        summary?: string;
        runtime?: number;
        airdate?: string;
        image?: { medium?: string; original?: string };
      }>;

      const grouped = new Map<number, EpisodeInfo[]>();
      for (const ep of episodes) {
        const sNum = ep.season ?? 1;
        const eNum = ep.number ?? 1;
        const list = grouped.get(sNum) ?? [];
        list.push({
          seasonNumber: sNum,
          episodeNumber: eNum,
          title: ep.name || `Episode ${eNum}`,
          overview: stripHtml(ep.summary),
          runtimeMinutes: ep.runtime || undefined,
          still: ep.image?.original || ep.image?.medium || undefined,
          airDate: ep.airdate || undefined,
        });
        grouped.set(sNum, list);
      }

      return Array.from(grouped.entries())
        .sort(([a], [b]) => a - b)
        .map(([seasonNumber, eps]) => ({
          seasonNumber,
          name: `Season ${seasonNumber}`,
          episodeCount: eps.length,
          episodes: eps,
        }));
    } catch {
      return [];
    }
  }

  async getDetails(rawType: string, rawId: string): Promise<MediaDetails> {
    const { type, numericId } = this.parseTargetId(rawType, rawId);
    const cacheKey = `details:${type}:${numericId}`;

    return this.db.withCache<MediaDetails>(cacheKey, TTL_DETAILS_MS, async () => {
      if (type === 'anime') {
        const detailQuery = `
          query ($id: Int) {
            Media(id: $id, type: ANIME) {
              id
              idMal
              title { english romaji native }
              description(asHtml: false)
              bannerImage
              coverImage { extraLarge large }
              seasonYear
              startDate { year }
              averageScore
              episodes
              duration
              status
              genres
              characters(sort: ROLE, perPage: 8) {
                nodes { name { full } }
              }
              streamingEpisodes {
                title
                thumbnail
              }
            }
          }
        `;

        const data = await this.anilistQuery<{ Media?: Record<string, unknown> }>(detailQuery, {
          id: numericId,
        });
        const media = data.Media;
        if (!media) {
          throw new Error(`Anime ${numericId} not found`);
        }

        const base = this.normalizeAniListItem(media)!;
        const totalEpisodes = Number(media.episodes) || 0;
        const streamingEps = Array.isArray(media.streamingEpisodes)
          ? (media.streamingEpisodes as Array<{ title?: string; thumbnail?: string }>)
          : [];

        const episodeCount = Math.max(totalEpisodes, streamingEps.length);
        const episodes: EpisodeInfo[] = Array.from(
          { length: Math.min(episodeCount, 200) },
          (_, idx) => {
            const epNum = idx + 1;
            const streamEp = streamingEps[idx];
            return {
              seasonNumber: 1,
              episodeNumber: epNum,
              title: streamEp?.title || `Episode ${epNum}`,
              overview: '',
              runtimeMinutes: typeof media.duration === 'number' ? media.duration : undefined,
              still: streamEp?.thumbnail || undefined,
            };
          },
        );

        const characters =
          ((media.characters as { nodes?: Array<{ name?: { full?: string } }> })?.nodes ?? [])
            .map((n) => n.name?.full)
            .filter((x): x is string => Boolean(x));

        return {
          ...base,
          genres: Array.isArray(media.genres) ? (media.genres as string[]) : [],
          runtimeMinutes: typeof media.duration === 'number' ? media.duration : undefined,
          status: typeof media.status === 'string' ? media.status : undefined,
          cast: characters,
          seasons:
            episodes.length > 0
              ? [
                  {
                    seasonNumber: 1,
                    name: 'Episodes',
                    episodeCount: episodes.length,
                    episodes,
                  },
                ]
              : [],
        };
      }

      // TMDb Movie or Series
      const tmdbEndpoint = type === 'movie' ? `/movie/${numericId}` : `/tv/${numericId}`;
      const [detailData, extData] = await Promise.all([
        this.tmdbFetch<Record<string, unknown>>(tmdbEndpoint, {
          append_to_response: 'credits',
        }),
        this.tmdbFetch<{ imdb_id?: string | null }>(`${tmdbEndpoint}/external_ids`).catch(
          () => ({ imdb_id: null }),
        ),
      ]);

      const base = this.normalizeTmdbItem(detailData, type)!;
      const imdbId =
        (typeof detailData.imdb_id === 'string' && detailData.imdb_id) ||
        (typeof extData.imdb_id === 'string' && extData.imdb_id) ||
        undefined;

      const credits = (detailData.credits ?? {}) as {
        cast?: Array<{ name?: string }>;
        crew?: Array<{ name?: string; job?: string }>;
      };

      const cast = (credits.cast ?? [])
        .slice(0, 10)
        .map((c) => c.name)
        .filter((x): x is string => Boolean(x));
      const director = credits.crew?.find((c) => c.job === 'Director')?.name;

      const genres = Array.isArray(detailData.genres)
        ? (detailData.genres as Array<{ name?: string }>)
            .map((g) => g.name)
            .filter((x): x is string => Boolean(x))
        : [];

      let seasons: SeasonInfo[] | undefined;
      if (type === 'series') {
        const rawSeasons = Array.isArray(detailData.seasons)
          ? (detailData.seasons as Array<{
              season_number?: number;
              name?: string;
              episode_count?: number;
            }>)
          : [];

        const regularSeasons = rawSeasons
          .filter((s) => (s.season_number ?? 0) > 0)
          .slice(0, 10);

        const seasonResults = await Promise.allSettled(
          regularSeasons.map((s) =>
            this.tmdbFetch<{
              season_number?: number;
              name?: string;
              episodes?: Array<Record<string, unknown>>;
            }>(`/tv/${numericId}/season/${s.season_number}`),
          ),
        );

        seasons = seasonResults
          .map((res, idx) => {
            if (res.status !== 'fulfilled') return null;
            const sData = res.value;
            const sNum = sData.season_number ?? regularSeasons[idx].season_number ?? idx + 1;
            const eps: EpisodeInfo[] = (sData.episodes ?? []).map((ep) => ({
              seasonNumber: sNum,
              episodeNumber: Number(ep.episode_number) || 1,
              title: String(ep.name ?? `Episode ${ep.episode_number ?? 1}`),
              overview: typeof ep.overview === 'string' ? ep.overview : '',
              runtimeMinutes: typeof ep.runtime === 'number' ? ep.runtime : undefined,
              still:
                typeof ep.still_path === 'string'
                  ? `${TMDB_IMG_POSTER}${ep.still_path}`
                  : undefined,
              airDate: typeof ep.air_date === 'string' ? ep.air_date : undefined,
            }));

            return {
              seasonNumber: sNum,
              name: sData.name || regularSeasons[idx].name || `Season ${sNum}`,
              episodeCount: eps.length,
              episodes: eps,
            };
          })
          .filter((x): x is SeasonInfo => Boolean(x));

        // TVmaze fallback if TMDb yielded no episodes and we have an IMDb ID
        const totalEps = seasons.reduce((acc, s) => acc + s.episodes.length, 0);
        if (totalEps === 0 && imdbId) {
          seasons = await this.fetchTvmazeSeasons(imdbId);
        }
      }

      const omdbRatings = await this.fetchOmdbRatings(imdbId);
      const episodeRunTimes = Array.isArray(detailData.episode_run_time)
        ? (detailData.episode_run_time as number[])
        : [];

      return {
        ...base,
        externalIds: {
          ...base.externalIds,
          ...(imdbId ? { imdb: imdbId } : {}),
        },
        genres,
        runtimeMinutes:
          typeof detailData.runtime === 'number'
            ? detailData.runtime
            : episodeRunTimes[0],
        status: typeof detailData.status === 'string' ? detailData.status : undefined,
        tagline: typeof detailData.tagline === 'string' ? detailData.tagline : undefined,
        cast,
        director,
        omdbRatings,
        ...(seasons ? { seasons } : {}),
      };
    });
  }

  async getLiveTv(): Promise<{
    channels: LiveTvChannel[];
    epgSource: string | null;
    warnings: string[];
  }> {
    return this.db.withCache('livetv:channels', TTL_LIVE_EPG_MS, async () => {
      const warnings: string[] = [];
      if (!config.iptvM3uUrl) {
        return {
          channels: [],
          epgSource: null,
          warnings: ['IPTV_M3U_URL is not configured'],
        };
      }

      const m3uRes = await fetch(config.iptvM3uUrl, {
        signal: AbortSignal.timeout(15_000),
      });
      if (!m3uRes.ok) {
        throw new Error(`Failed to fetch M3U playlist (HTTP ${m3uRes.status})`);
      }

      const m3uText = await m3uRes.text();
      const parsedM3u = parseM3u(m3uText, config.iptvMaxChannels);
      const epgUrl = config.iptvEpgUrl || parsedM3u.epgUrl;

      let epgMap = new Map<string, ParsedEpgProgramme[]>();
      if (epgUrl) {
        try {
          const epgRes = await fetch(epgUrl, { signal: AbortSignal.timeout(15_000) });
          if (epgRes.ok) {
            const buf = Buffer.from(await epgRes.arrayBuffer());
            const xmlText =
              epgUrl.endsWith('.gz') ||
              (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b)
                ? zlib.gunzipSync(buf).toString('utf8')
                : buf.toString('utf8');
            epgMap = parseXmltvEpg(xmlText);
          } else {
            warnings.push(`EPG fetch failed (HTTP ${epgRes.status})`);
          }
        } catch (err) {
          warnings.push(`EPG unavailable: ${(err as Error).message}`);
        }
      }

      const now = Date.now();
      const channels: LiveTvChannel[] = parsedM3u.channels.map((ch, idx) => {
        const programmes = epgMap.get(ch.tvgId) ?? [];
        const currentIdx = programmes.findIndex((p) => p.startMs <= now && p.stopMs > now);
        const current = currentIdx >= 0 ? programmes[currentIdx] : null;
        const next =
          currentIdx >= 0 && programmes[currentIdx + 1]
            ? programmes[currentIdx + 1]
            : programmes.find((p) => p.startMs > now) ?? null;

        const progressPercent = current
          ? Math.max(
              0,
              Math.min(
                100,
                Math.round(((now - current.startMs) / (current.stopMs - current.startMs)) * 100),
              ),
            )
          : 0;

        return {
          id: `ch-${idx + 1}`,
          channelNumber: `CH ${String(idx + 1).padStart(2, '0')}`,
          tvgId: ch.tvgId,
          name: ch.name,
          logo: ch.logo,
          category: ch.category,
          streamUrl: ch.streamUrl,
          nowPlaying: current
            ? {
                title: current.title,
                description: current.description,
                startIso: new Date(current.startMs).toISOString(),
                stopIso: new Date(current.stopMs).toISOString(),
              }
            : null,
          nextUp: next
            ? {
                title: next.title,
                description: next.description,
                startIso: new Date(next.startMs).toISOString(),
                stopIso: new Date(next.stopMs).toISOString(),
              }
            : null,
          progressPercent,
        };
      });

      return { channels, epgSource: epgUrl, warnings };
    });
  }
}
