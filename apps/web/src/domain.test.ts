import { describe, expect, it } from 'vitest';
import {
  applyPublicHalls,
  awardPoints,
  buildBracket,
  credentialIssue,
  directionsUrl,
  fecabiHttps,
  fecabiPostsFromApi,
  fecabiPostsFromWp,
  homeVenueId,
  nearestVenue,
  noteSampleHall,
  posterRows,
  posterText,
  recordWinner,
  sellTicket,
  telHref,
  venueOnAir,
  whatsAppShareUrl,
  type Db,
  type Table,
  type Venue,
} from './domain';

function table(partial: Partial<Table> & Pick<Table, 'id' | 'dimension'>): Table {
  return {
    venueId: 'v-bastos',
    name: partial.id,
    unitPrice: partial.dimension === 'NORMAL' ? 1000 : 2000,
    unitQuantity: partial.dimension === 'NORMAL' ? 3 : 30,
    status: 'FREE',
    remainingGames: null,
    expiresAt: null,
    playerId: null,
    alerted: false,
    ...partial,
  };
}

function fresh(): Db {
  const venue: Venue = {
    id: 'v-bastos',
    ownerId: 'owner',
    name: 'Bastos',
    city: 'Yaoundé',
    region: 'Centre',
    neighborhood: 'Bastos',
    lat: 0,
    lng: 0,
    loyaltyThreshold: 10,
    hours: '',
    coverNote: '',
    liveUrl: '',
    liveOn: false,
    subscriptionPlan: 'salle',
  };
  return {
    players: [],
    venues: [venue],
    tables: [table({ id: 'n1', dimension: 'NORMAL' }), table({ id: 's1', dimension: 'TWELVE_FEET' })],
    txs: [],
    loyalty: [],
    shifts: [],
    tournaments: [],
    matches: [],
    scores: [],
    news: [],
    waitlist: [],
    accounts: [],
    session: { playerId: null, adminVenueId: 'v-bastos' },
  };
}

describe('catalogue public', () => {
  it('garde les exemples et remplace les salles du serveur', () => {
    const db = fresh();
    db.venues[0]!.sample = true;
    db.venues.push({
      ...db.venues[0]!,
      id: 'v-local',
      name: 'Ancien cahier',
      sample: false,
    });
    applyPublicHalls(db, [
      {
        venue: {
          ...db.venues[0]!,
          id: 'v-reelle',
          name: 'Salle du gérant',
          sample: false,
          geoFallback: true,
        },
        tables: [table({ id: 'libre', dimension: 'NORMAL', venueId: 'v-reelle' })],
      },
    ]);
    expect(db.venues.map((venue) => venue.id)).toEqual(['v-bastos', 'v-reelle']);
    expect(db.venues.find((venue) => venue.id === 'v-bastos')?.sample).toBe(true);
    expect(db.tables.some((item) => item.venueId === 'v-reelle')).toBe(true);
    expect(db.tables.some((item) => item.venueId === 'v-local')).toBe(false);
  });

  it('demande 8 caractères', () => {
    expect(credentialIssue('677000000', 'court')).toBe('short');
    expect(credentialIssue('677000000', 'motdepasse')).toBeNull();
    expect(credentialIssue('123', 'motdepasse')).toBe('phone');
  });
});

describe('encaissement unique', () => {
  it('occupe la table, écrit la caisse et débloque la fidélité au 10e ticket', () => {
    const db = fresh();
    const table = db.tables.find((t) => t.dimension === 'NORMAL')!;
    db.loyalty.push({
      venueId: 'v-bastos',
      playerId: 'p-jo',
      ticketsCount: 9,
      rewardsAvailable: 0,
      rewardsUsed: 0,
    });
    const result = sellTicket(db, {
      venueId: 'v-bastos',
      tableId: table.id,
      playerId: 'p-jo',
      payment: 'CASH',
      now: 1_000,
    });
    expect(result).toEqual({ ok: true, rewardUnlocked: true });
    expect(table.status).toBe('OCCUPIED');
    expect(table.remainingGames).toBe(3);
    expect(db.txs[0]).toMatchObject({ amount: 1000, type: 'TICKET_GAMES', payment: 'CASH' });
    expect(db.loyalty[0]).toMatchObject({ ticketsCount: 0, rewardsAvailable: 1 });
  });

  it('refuse un paiement fidélité sans récompense', () => {
    const db = fresh();
    const table = db.tables.find((t) => t.dimension === 'TWELVE_FEET')!;
    const result = sellTicket(db, {
      venueId: 'v-bastos',
      tableId: table.id,
      playerId: 'p-jo',
      payment: 'LOYALTY',
    });
    expect(result.ok).toBe(false);
    expect(table.status).toBe('FREE');
    expect(db.txs).toHaveLength(0);
  });
});

describe('élimination directe', () => {
  it('aligne 5 joueurs sur 8 places et fait passer les exempts', () => {
    const matches = buildBracket('t1', ['a', 'b', 'c', 'd', 'e'], () => 0);
    const round1 = matches.filter((m) => m.round === 1);
    expect(round1).toHaveLength(4);
    expect(round1.filter((m) => m.status === 'DONE').length).toBeGreaterThan(0);
    const db = fresh();
    db.tournaments.push({
      id: 't1',
      venueId: 'v-bastos',
      title: 'Open',
      status: 'ONGOING',
      liveUrl: '',
      startDate: '2026-11-20',
    });
    db.matches = matches;
    const final = matches.reduce((a, b) => (a.round > b.round ? a : b));
    final.player1Id = 'a';
    final.player2Id = 'b';
    final.status = 'READY';
    recordWinner(db.matches, final.id, 'a');
    const tournament = db.tournaments[0]!;
    awardPoints(db, tournament, Date.UTC(2026, 10, 20));
    expect(tournament.status).toBe('COMPLETED');
    expect(db.scores.find((s) => s.playerId === 'a')?.points).toBe(100);
    expect(db.scores.find((s) => s.playerId === 'b')?.points).toBe(60);
  });
});

describe('itinéraire', () => {
  it('builds a Google Maps driving link with origin and destination', () => {
    expect(directionsUrl({ lat: 3.8667, lng: 11.5167 }, { lat: 3.8962, lng: 11.5108 })).toBe(
      'https://www.google.com/maps/dir/?api=1&origin=3.8667,11.5167&destination=3.8962,11.5108&travelmode=driving',
    );
  });

  it('builds a walking link and picks the nearest other hall', () => {
    expect(directionsUrl({ lat: 1, lng: 2 }, { lat: 3, lng: 4 }, 'walking')).toContain('travelmode=walking');
    const halls = [
      { id: 'near', lat: 3.87, lng: 11.52 },
      { id: 'here', lat: 3.89, lng: 11.51 },
      { id: 'far', lat: 4.05, lng: 9.7 },
    ];
    expect(nearestVenue(halls, halls[1]!, 'here')?.id).toBe('near');
    expect(nearestVenue(halls, halls[1]!, 'here')?.id).not.toBe('here');
    expect(telHref('6 77 00 00 01')).toBe('tel:677000001');
    expect(telHref('appeler la salle')).toBeNull();
    const kept = { id: 'v-bastos', name: 'Bastos Break Room' };
    noteSampleHall(kept);
    expect(kept).toMatchObject({ sample: true });
    const renamed = { id: 'v-bastos', name: 'Salle réelle' };
    noteSampleHall(renamed);
    expect(renamed).not.toHaveProperty('sample');
    const optedOut = { id: 'v-akka', name: 'Akwa Snooker House', sample: false as boolean };
    noteSampleHall(optedOut);
    expect(optedOut.sample).toBe(false);
  });
});

describe('affiche', () => {
  it('writes a single-elimination poster without phone numbers', () => {
    const db = fresh();
    db.players.push(
      {
        id: 'a',
        phone: '677000001',
        fullName: 'Jo',
        nickname: 'Jo',
        city: '',
        region: '',
        fecabiLicense: '',
        isVerifiedPro: false,
      },
      {
        id: 'b',
        phone: '699000002',
        fullName: 'Ngono',
        nickname: 'Ngono',
        city: '',
        region: '',
        fecabiLicense: '',
        isVerifiedPro: false,
      },
    );
    const matches = buildBracket('t1', ['a', 'b'], () => 0);
    const rows = posterRows(db, matches);
    const text = posterText({ title: 'Soirée', venue: 'Salle', date: '2026-11-20', players: 2, rows });
    expect(text).toContain('Élimination directe');
    expect(text).toContain('Finale');
    expect(text).not.toContain('677000001');
    expect(whatsAppShareUrl('Bonjour')).toBe('https://wa.me/?text=Bonjour');
  });

  it('ties the hall ranking to the player, not a fixed hall', () => {
    const db = fresh();
    db.venues.push({ ...db.venues[0]!, id: 'v-autre', name: 'Autre' });
    db.tables[0]!.playerId = 'p-jo';
    db.tables[0]!.status = 'OCCUPIED';
    db.tables[0]!.venueId = 'v-autre';
    expect(homeVenueId(db, 'p-jo', 2026)).toBe('v-autre');
    db.tables[0]!.status = 'FREE';
    db.scores.push({
      id: 's',
      playerId: 'p-jo',
      venueId: 'v-bastos',
      tournamentId: 't',
      seasonYear: 2026,
      points: 10,
      createdAt: 1,
    });
    expect(homeVenueId(db, 'p-jo', 2026)).toBe('v-bastos');
    expect(homeVenueId(db, 'inconnu', 2026)).toBeNull();
  });
});

describe('direct de la salle', () => {
  it('hides the stream until the gérant switches it on', () => {
    const facebook = 'https://www.facebook.com/essosrackandroll';
    const tiktok = 'https://www.tiktok.com/@fecabi';
    expect(venueOnAir({ liveUrl: facebook, liveOn: false })).toBeNull();
    expect(venueOnAir({ liveUrl: facebook })).toBeNull();
    expect(venueOnAir({ liveUrl: tiktok, liveOn: true })).toBe('tiktok');
    expect(venueOnAir({ liveUrl: facebook, liveOn: true })).toBe('facebook');
    expect(venueOnAir({ liveUrl: 'https://www.youtube.com/watch?v=abc', liveOn: true })).toBe('youtube');
    expect(venueOnAir({ liveUrl: '', liveOn: true })).toBeNull();
    expect(venueOnAir({ liveUrl: 'javascript:alert(1)', liveOn: true })).toBeNull();
  });
});

describe('fecabi', () => {
  it('keeps only https pages on fecabi.org and strips html', () => {
    expect(fecabiHttps('https://fecabi.org/calendrier/')).toBe('https://fecabi.org/calendrier/');
    expect(fecabiHttps('http://fecabi.org/')).toBeNull();
    expect(fecabiHttps('https://evil.example/fecabi.org')).toBeNull();
    const posts = fecabiPostsFromWp([
      {
        id: 4,
        date: '2026-11-20T08:00:00',
        link: 'https://www.fecabi.org/actu',
        title: { rendered: 'Championnat <b>national</b>' },
        excerpt: { rendered: '<p>Yaoundé &amp; Douala</p>' },
      },
      { id: 5, link: 'https://example.com/x', title: { rendered: 'Non' } },
    ]);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.title).toBe('Championnat national');
    expect(posts[0]?.summary).toBe('Yaoundé & Douala');
    expect(fecabiHttps('https://user:pass@fecabi.org/x')).toBeNull();
    const fromApi = fecabiPostsFromApi({
      posts: [
        {
          id: 'fecabi-4',
          title: 'Championnat <b>national</b>',
          summary: '<p>Yaoundé &amp; Douala</p>',
          externalUrl: 'https://www.fecabi.org/actu',
          publishedAt: '2026-11-20',
          tag: 'TOURNOI',
        },
        { title: 'Ailleurs', externalUrl: 'https://evil.example/x', summary: 'non' },
      ],
    });
    expect(fromApi).toHaveLength(1);
    expect(fromApi[0]?.tag).toBe('FECABI');
    expect(fromApi[0]?.title).toBe('Championnat national');
    expect(fromApi[0]?.externalUrl).toBe('https://www.fecabi.org/actu');
  });
});
