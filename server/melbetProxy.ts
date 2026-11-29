/**
 * Relais vers l'API Melbet / Xenvelop, partagé par les fonctions serverless
 * Vercel (`api/melbet.ts`), Netlify (`netlify/functions/melbet.ts`) et le
 * serveur de développement Vite (`vite.config.ts`).
 *
 * Routes :
 *   /api/melbet/ChampsBySport?…   → liste des ligues (réponse brute Melbet)
 *   /api/melbet-league?champId=1  → gamesByChamp : matchs, scores et cotes d'une ligue
 *   /api/melbet-odds?gameId=123   → GetGame, réduit aux cotes vainqueur :
 *                                   { home, away, draw? } (draw absent si marché à 2 issues)
 *   /api/melbet-odds?gameId=123&debug=1 → réponse GetGame brute (diagnostic)
 * Les en-têtes Melbet (impossibles à envoyer depuis un navigateur) sont
 * ajoutés ici.
 */
import { extractOdds } from '../src/lib/odds';

export const MELBET_ORIGIN = 'https://n4vkteatv6x0.com/MainFeedLive/mobile/v3';

export const MELBET_HEADERS: Record<string, string> = {
  accept: 'application/vnd.xenvelop+json',
  'x-language': 'fr_FR',
  'x-whence': '22',
  'x-referral': '8',
  'x-group': '2710',
  'x-bundleid': 'org.melbet.vac',
  appguid: '7c961562a8f43193_2',
  'x-fcountry': '96',
  'x-country': '96',
  'content-type': 'application/json; charset=utf-8',
  'user-agent': 'org.melbet.vac-user-agent/melbet-v258.0.5',
  version: 'melbet-v258.0.5',
};

/** Seuls ces endpoints sont relayés : la fonction n'est pas un proxy ouvert. */
export const ALLOWED_ENDPOINTS = new Set(['ChampsBySport', 'gamesByChamp']);

const TIMEOUT_MS = 8000;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

/** Extrait le nom de l'endpoint : `?path=` (réécriture Vercel) ou `/…/melbet/<endpoint>` (Netlify). */
export function endpointFrom(url: URL): string {
  const fromQuery = url.searchParams.get('path');
  if (fromQuery) return fromQuery.replace(/^\/+|\/+$/g, '');
  const m = url.pathname.match(/\/melbet\/(.+?)\/?$/);
  return m ? m[1] : '';
}

export async function handleMelbetRequest(request: Request, fetchImpl: typeof fetch = fetch): Promise<Response> {
  if (request.method !== 'GET') return json(405, { error: 'Méthode non autorisée' });

  const url = new URL(request.url);
  const endpoint = endpointFrom(url);
  if (!ALLOWED_ENDPOINTS.has(endpoint)) return json(404, { error: `Endpoint non relayé : ${endpoint || '(vide)'}` });

  const query = new URLSearchParams(url.searchParams);
  query.delete('path');
  const target = `${MELBET_ORIGIN}/${endpoint}${query.size ? `?${query}` : ''}`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const upstream = await fetchImpl(target, { headers: MELBET_HEADERS, signal: ctrl.signal });
    const body = await upstream.text();
    return new Response(body, {
      status: upstream.status, // un 400 de Melbet est renvoyé tel quel : le front essaiera la variante suivante
      headers: {
        'content-type': upstream.headers.get('content-type') ?? 'application/json',
        // Cache CDN court : limite les appels à Melbet quand beaucoup de visiteurs sont connectés.
        'cache-control': upstream.ok ? 'public, s-maxage=15, stale-while-revalidate=30' : 'no-store',
      },
    });
  } catch (e) {
    const aborted = e instanceof Error && e.name === 'AbortError';
    return json(aborted ? 504 : 502, { error: aborted ? 'Délai dépassé côté Melbet' : 'API Melbet injoignable' });
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* Route /api/melbet-odds : cotes 1X2 d'un match (GetGame)             */
/* ------------------------------------------------------------------ */

/** Paramètres fixes de GetGame (seul gameId varie). */
export const GET_GAME_PARAMS = 'cfView=3&fcountry=96&gr=2710&lng=fr_FR&ref=8&whence=22';

export async function handleMelbetOddsRequest(request: Request, fetchImpl: typeof fetch = fetch): Promise<Response> {
  if (request.method !== 'GET') return json(405, { error: 'Méthode non autorisée' });

  const params = new URL(request.url).searchParams;
  const gameId = params.get('gameId') ?? '';
  const debug = params.get('debug') === '1';
  if (!/^\d{1,15}$/.test(gameId)) return json(400, { error: 'Paramètre gameId manquant ou invalide (entier attendu)' });

  const target = `${MELBET_ORIGIN}/GetGame?gameId=${gameId}&${GET_GAME_PARAMS}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const upstream = await fetchImpl(target, { headers: MELBET_HEADERS, signal: ctrl.signal });
    if (!upstream.ok) {
      return json(502, { error: `Melbet a répondu HTTP ${upstream.status}`, upstreamStatus: upstream.status });
    }
    if (debug) {
      return new Response(await upstream.text(), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      });
    }
    let data: unknown;
    try {
      data = await upstream.json();
    } catch {
      return json(502, { error: 'Réponse Melbet illisible (JSON invalide)' });
    }
    const odds = extractOdds(data);
    if (!odds) return json(404, { error: 'Cotes vainqueur indisponibles pour ce match' });
    return new Response(JSON.stringify(odds), {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'public, s-maxage=20, stale-while-revalidate=40',
      },
    });
  } catch (e) {
    const aborted = e instanceof Error && e.name === 'AbortError';
    return json(aborted ? 504 : 502, { error: aborted ? 'Délai dépassé côté Melbet' : 'API Melbet injoignable' });
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* Diagnostic : /api/melbet-odds?probe=1                               */
/* ------------------------------------------------------------------ */

/**
 * Prend le prochain match détaillé de ChampsBySport (tout championnat) et essaie plusieurs
 * variantes d'appel des cotes, en renvoyant statut et début de réponse de
 * chacune. Les identifiants viennent de Melbet lui-même (aucune entrée
 * utilisateur dans les URL appelées).
 */
const CHAMPS_QUERY = 'cfView=3&fcountry=96&gr=2710&lng=fr_FR&ref=8&sportIds=85&whence=22';
const PROBE_BODY_CHARS = 4000;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Matchs des ligues Penalty : [{ id, league, label, nonStarted }]. */
export function detailedGames(data: unknown): { id: number; league: string; leagueId?: number; label: string; nonStarted: unknown }[] {
  const out: { id: number; league: string; leagueId?: number; label: string; nonStarted: unknown }[] = [];
  const walk = (node: unknown, depth: number) => {
    if (depth > 8) return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, depth + 1));
    if (!isObj(node)) return;
    if (Array.isArray(node.games) && typeof node.name === 'string') {
      for (const g of node.games) {
        if (!isObj(g) || typeof g.id !== 'number') continue;
        const name = (o: unknown) => (isObj(o) && typeof o.fullName === 'string' ? o.fullName : '?');
        out.push({ id: g.id, league: node.name, leagueId: typeof node.id === 'number' ? node.id : undefined, label: `${name(g.opponent1)} - ${name(g.opponent2)}`, nonStarted: g.nonStarted });
      }
    }
    for (const v of Object.values(node)) if (typeof v === 'object') walk(v, depth + 1);
  };
  walk(data, 0);
  return out;
}

export async function handleMelbetProbe(fetchImpl: typeof fetch = fetch): Promise<Response> {
  const call = async (url: string) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const r = await fetchImpl(url, { headers: MELBET_HEADERS, signal: ctrl.signal });
      const body = await r.text();
      return { url, status: r.status, length: body.length, body: body.slice(0, PROBE_BODY_CHARS) };
    } catch (e) {
      return { url, status: 0, error: e instanceof Error ? e.message : String(e) };
    } finally {
      clearTimeout(timer);
    }
  };

  const list = await call(`${MELBET_ORIGIN}/ChampsBySport?${CHAMPS_QUERY}`);
  let games: ReturnType<typeof detailedGames> = [];
  try {
    games = detailedGames(JSON.parse(list.body ?? ''));
  } catch {
    /* réponse illisible : signalée ci-dessous */
  }
  const game = games.find((g) => g.nonStarted === true) ?? games[0];
  if (!game) {
    return json(200, { error: 'Aucun match détaillé dans ChampsBySport', champsBySport: { status: list.status, body: list.body?.slice(0, 500) } });
  }

  const id = game.id;
  const root = MELBET_ORIGIN.replace(/\/MainFeedLive\//, '/');
  const variants = [
    `${MELBET_ORIGIN}/GetGame?gameId=${id}&${GET_GAME_PARAMS}`,
    `${MELBET_ORIGIN}/GetGame?gameId=${id}`,
    `${MELBET_ORIGIN}/GetGame?id=${id}&${GET_GAME_PARAMS}`,
    `${root.replace('/mobile/v3', '')}/LineFeed/mobile/v3/GetGame?gameId=${id}&${GET_GAME_PARAMS}`,
    `${root.replace('/mobile/v3', '')}/LiveFeed/mobile/v3/GetGame?gameId=${id}&${GET_GAME_PARAMS}`,
  ];
  const attempts = await Promise.all(variants.map(call));

  // Recherche des noms d'adresses qui existent : 404 vide = n'existe pas,
  // autre statut (400 JSON compris) = existe. Tous reçoivent les mêmes paramètres.
  const champ = String(game.leagueId ?? '');
  const names = [ 'GameById', 'GetGameById', 'Game', 'Games', 'GamesByIds', 'GetGameZip', 'GameZip', 'GetGames',
    'Event', 'Events', 'EventsByChamp', 'ChampGames', 'Champ', 'Champs', 'ChampsByIds', 'Liga', 'Ligas', 'GamesBySport',
    'Markets', 'GameMarkets', 'GetMarkets', 'Coefs', 'GamesByChamps', 'TopGames', 'TopChamps', 'Line', 'Live',
    'GameEvents', 'GetGameEvents', 'GameDetails', 'GetGameDetails', 'MainGame', 'GameFull',
  ];
  const endpoints = await Promise.all(
    names.map(async (n) => {
      const r = await call(`${MELBET_ORIGIN}/${n}?${CHAMPS_QUERY}&gameId=${id}&champId=${champ}`);
      return { name: n, status: r.status, exists: !(r.status === 404 && !r.body), body: r.body?.slice(0, 300) };
    }),
  );
  return json(200, {
    game,
    otherDetailedGames: games.length - 1,
    attempts,
    existingEndpoints: endpoints.filter((e) => e.exists),
    missingEndpoints: endpoints.filter((e) => !e.exists).map((e) => e.name),
  });
}

/* ------------------------------------------------------------------ */
/* Route /api/melbet-league?champId=… : matchs d'un championnat         */
/* ------------------------------------------------------------------ */

/**
 * gamesByChamp renvoie tous les matchs (en direct et à venir) d'un championnat,
 * avec scores et cotes (eventGroups). Réponse : data[0] = { liga: { id, name }, games: [...] }.
 */
/*
 * ATTENTION : Melbet exige les paramètres dans l'ordre alphabétique. `champIds` placé
 * ailleurs qu'entre cfView et fcountry → 400 « InvalidQueryParametersException ».
 */
export const gamesByChampUrl = (champId: string) =>
  `${MELBET_ORIGIN}/gamesByChamp?cfView=3&champIds=${champId}&fcountry=96&gr=2710&lng=fr_FR&mode=2&ref=8&whence=22`;

export async function handleMelbetLeagueRequest(request: Request, fetchImpl: typeof fetch = fetch): Promise<Response> {
  if (request.method !== 'GET') return json(405, { error: 'Méthode non autorisée' });
  const champId = new URL(request.url).searchParams.get('champId') ?? '';
  if (!/^\d{1,12}$/.test(champId)) return json(400, { error: 'Paramètre champId manquant ou invalide (entier attendu)' });

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const upstream = await fetchImpl(gamesByChampUrl(champId), { headers: MELBET_HEADERS, signal: ctrl.signal });
    const body = await upstream.text();
    if (!upstream.ok) return json(502, { error: `Melbet a répondu HTTP ${upstream.status}`, upstreamStatus: upstream.status });
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'public, s-maxage=10, stale-while-revalidate=20',
      },
    });
  } catch (e) {
    const aborted = e instanceof Error && e.name === 'AbortError';
    return json(aborted ? 504 : 502, { error: aborted ? 'Délai dépassé côté Melbet' : 'API Melbet injoignable' });
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* Aiguillage commun                                                   */
/* ------------------------------------------------------------------ */

/** Route vers les cotes si `?route=odds` (réécriture Vercel) ou chemin `/melbet-odds`. */
export function isOddsRoute(url: URL): boolean {
  return url.searchParams.get('route') === 'odds' || /\/melbet-odds\/?$/.test(url.pathname);
}

export function handleMelbet(request: Request, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const url = new URL(request.url);
  if (url.searchParams.get('route') === 'league' || /\/melbet-league\/?$/.test(url.pathname)) {
    return handleMelbetLeagueRequest(request, fetchImpl);
  }
  if (isOddsRoute(url) && url.searchParams.get('probe') === '1') return handleMelbetProbe(fetchImpl);
  return isOddsRoute(url)
    ? handleMelbetOddsRequest(request, fetchImpl)
    : handleMelbetRequest(request, fetchImpl);
}
