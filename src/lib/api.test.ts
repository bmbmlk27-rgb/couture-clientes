import { describe, expect, it } from 'vitest';
import { extractLeagues, extractMatches } from './api';

/** Extrait de la vraie réponse ChampsBySport (sportIds=85) reçue via le relais Cloudflare. */
const game = (id: number, a: string, b: string, extra: Record<string, unknown> = {}) => ({
  opponent1: { fullName: a, countryId: 53, opps: [{ id: 180069, name: a }] },
  opponent2: { fullName: b, countryId: 231, opps: [{ id: 251219, name: b }] },
  scores: { fullScore: '0-0', scoreOpp1: 0, scoreOpp2: 0, statusLineStr: 'Début dans 2 minutes' },
  nonStarted: true, id, mainGameId: id, startTs: 1795615500, kind: 1,
  ...extra,
});

const payload = {
  data: [{
    mainLigas: [
      { countryId: 225, gamesCount: 3, id: 2986291, name: 'FC 26. 5x5 Rush. Superligue' },
      { countryId: 53, gamesCount: 4, id: 3074685, name: "FC 26. Championnat d'Allemagne" },
      { countryId: 225, gamesCount: 1, id: 2812138, name: 'FC25. Penalty', games: [game(774047882, 'Bayern Munich', 'Arsenal')] },
      { countryId: 225, gamesCount: 1, id: 2952096, name: 'FC26. Penalty', games: [
        game(774047900, 'Real Madrid', 'Juventus', { nonStarted: false, scores: { scoreOpp1: 3, scoreOpp2: 2 } }),
      ] },
      { countryId: 225, gamesCount: 1, id: 3000000, name: 'FC 26. Championnat d’Espagne', games: [game(1, 'Barcelone', 'Séville')] },
    ],
    gamesCount: 98,
    sport: { id: 85, name: 'FIFA' },
  }],
};

describe('extractLeagues', () => {
  it('liste tous les championnats annoncés avec id, pays, nombre de matchs et type', () => {
    const ls = extractLeagues(payload);
    expect(ls).toHaveLength(5);
    expect(ls[1]).toEqual({ id: 3074685, name: "FC 26. Championnat d'Allemagne", country: undefined, gamesCount: 4, kind: 'match' });
    expect(ls[2].kind).toBe('penalty');
  });
});

describe('extractMatches', () => {
  it('garde tous les championnats, avec leur id et leur type', () => {
    const ms = extractMatches(payload);
    expect(ms).toHaveLength(3);
    expect(ms.map((m) => [m.league, m.leagueId, m.kind])).toEqual(expect.arrayContaining([
      ['FC25. Penalty', 2812138, 'penalty'],
      ['FC 26. Championnat d’Espagne', 3000000, 'match'],
      ['FC26. Penalty', 2952096, 'penalty'],
    ]));
  });

  it('lit opponent1/opponent2, startTs, nonStarted et l’id Melbet', () => {
    const m = extractMatches(payload).find((x) => x.apiGameId === '774047882')!;
    expect(m.home.name).toBe('Bayern Munich');
    expect(m.home.short).toBe('FCB');
    expect(m.away.name).toBe('Arsenal');
    expect(m.status).toBe('upcoming');
    expect(m.startsAt).toBe(1795615500 * 1000);
    expect(m.liveScore).toBeUndefined();
  });

  it('match commencé : statut « live » et score en cours', () => {
    const m = extractMatches(payload).find((x) => x.apiGameId === '774047900')!;
    expect(m.status).toBe('live');
    expect(m.liveScore).toBe('3 - 2');
  });

  it('lit les cotes vainqueur présentes dans le nœud du match', () => {
    const [m] = extractMatches({ games: [{ I: 77, O1: 'A', O2: 'B', L: 'FC24. Penalty', E: [{ T: 1, C: 1.7 }, { T: 3, C: 2.1 }] }] });
    expect(m.odds).toEqual({ home: 1.7, away: 2.1 });
  });

  it('ignore une réponse sans match', () => {
    expect(extractMatches({ data: [] })).toEqual([]);
  });
});

/** Extrait de la vraie réponse gamesByChamp (champIds=2648573), 29/11/2026. */
const gamesByChamp = {
  data: [{
    liga: { cyberType: 1, id: 2648573, name: "FC 24. 4x4. Championnat d'Angleterre" },
    gamesCount: 2,
    games: [
      game(775323291, 'Bournemouth', 'Tottenham Hotspur', {
        eventGroups: [
          { groupId: 1, events: [[{ type: 1, cf: 2.912, cfView: '2.912' }], [{ type: 2, cf: 9, cfView: '9' }], [{ type: 3, cf: 1.592, cfView: '1.592' }]] },
          { groupId: 2, events: [[{ type: 4, cf: 2.232 }], [{ type: 5, blocked: true, cf: 1.001 }], [{ type: 6, cf: 1.344 }]] },
          { groupId: 4, events: [[{ type: 9, parameter: 14.5, cf: 2.035 }], [{ type: 10, parameter: 14.5, cf: 1.77 }]] },
        ],
      }),
      game(775320908, 'Chelsea', 'Burnley', {
        nonStarted: undefined, // absent pendant le match
        scores: { fullScore: '1-10', scoreOpp1: 1, scoreOpp2: 10, timer: { timeSec: 331, timeRun: false }, periodScores: [{ period: 1, scoreOpp2: 4 }], statusLineStr: '5 minutes' },
        eventGroups: [{ groupId: 1, events: [[{ type: 1, cf: 1.5, blocked: true }], [{ type: 3, cf: 1.01 }]] }],
      }),
    ],
  }],
};

describe('extractMatches (gamesByChamp)', () => {
  it('lit la ligue dans liga, les cotes 1X2 dans eventGroups et le score en cours', () => {
    const ms = extractMatches(gamesByChamp);
    expect(ms).toHaveLength(2);
    expect(ms.every((m) => m.leagueId === 2648573 && m.league === "FC 24. 4x4. Championnat d'Angleterre")).toBe(true);
    const bou = ms.find((m) => m.id === '775323291')!;
    expect(bou.odds).toEqual({ home: 2.912, draw: 9, away: 1.592 });
    const che = ms.find((m) => m.id === '775320908')!;
    expect(che.status).toBe('live');
    expect(che.liveScore).toBe('1 - 10');
    expect(che.odds).toBeUndefined(); // cote domicile bloquée : marché incomplet
  });
});
