import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { ComptoirStore } from '../src/store';

let app: ReturnType<typeof buildApp>;

beforeEach(() => {
  app = buildApp({ store: new ComptoirStore(), logger: false });
});

const post = (url: string, payload: unknown, token?: string) =>
  app.inject({
    method: 'POST',
    url,
    payload: payload as object,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

async function register(phone = '677100001', password = 'motdepasse') {
  const res = await post('/comptes', { phone, password });
  expect(res.statusCode).toBe(201);
  return res.json() as {
    token: string;
    account: { id: string; phone: string; playerId: string; venueId: string | null };
  };
}

describe('compte téléphone', () => {
  it('ouvre un seul compte pour le numéro, avec un mot de passe lent et un jeton révocable', async () => {
    const created = await register();
    expect(created.account.phone).toBe('677100001');
    expect(created.account.venueId).toBeNull();
    expect(JSON.stringify(created)).not.toMatch(/salt|password|scrypt/i);

    const again = await post('/comptes', { phone: '677 10 00 01', password: 'motdepasse' });
    expect(again.statusCode).toBe(409);

    const weak = await post('/comptes', { phone: '677100002', password: 'court' });
    expect(weak.statusCode).toBe(400);

    const bad = await post('/sessions', { phone: '677100001', password: 'mauvaisxx' });
    expect(bad.statusCode).toBe(401);
    expect(bad.json().message).toBe('Téléphone ou mot de passe incorrect.');

    const logged = await post('/sessions', { phone: '677100001', password: 'motdepasse' });
    expect(logged.statusCode).toBe(200);
    const token = logged.json().token as string;
    const me = await app.inject({
      method: 'GET',
      url: '/moi',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().player.isVerifiedPro).toBe(false);

    const gone = await app.inject({
      method: 'DELETE',
      url: '/sessions',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(gone.statusCode).toBe(204);
    const after = await app.inject({
      method: 'GET',
      url: '/moi',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(after.statusCode).toBe(401);
  });
});

describe('origine du PWA', () => {
  it('autorise seulement le domaine configuré et répond au preflight', async () => {
    const corsApp = buildApp({
      store: new ComptoirStore(),
      originSecret: 'test-secret',
      webOrigin: 'https://staging.cuesync.app',
      logger: false,
    });
    try {
      const preflight = await corsApp.inject({
        method: 'OPTIONS',
        url: '/sessions',
        headers: {
          origin: 'https://staging.cuesync.app',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'authorization,content-type',
          'x-origin-secret': 'test-secret',
        },
      });
      expect(preflight.statusCode).toBe(204);
      expect(preflight.headers['access-control-allow-origin']).toBe('https://staging.cuesync.app');

      const denied = await corsApp.inject({
        method: 'GET',
        url: '/public/salles',
        headers: { origin: 'https://attacker.example', 'x-origin-secret': 'test-secret' },
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.headers['access-control-allow-origin']).toBeUndefined();

      const metrics = await corsApp.inject({ method: 'GET', url: '/metrics' });
      expect(metrics.statusCode).toBe(401);
      const ready = await corsApp.inject({ method: 'GET', url: '/readyz' });
      expect(ready.statusCode).toBe(200);
    } finally {
      await corsApp.close();
    }
  });
});

describe('caisse et catalogue', () => {
  it('partage les tickets entre deux jetons et publie la salle sans en inventer', async () => {
    const owner = await register('677200001');
    const player = await register('677200002');
    const created = await post(
      '/salles',
      {
        name: 'Salle du test',
        city: 'Yaoundé',
        neighborhood: 'Mvog-Ada',
        hours: '14h – 23h',
        plan: { normalCount: 1, twelveCount: 1 },
      },
      owner.token,
    );
    expect(created.statusCode).toBe(201);
    const me = created.json();
    const venueId = me.account.venueId as string;
    expect(me.cahier.venue.geoFallback).toBe(true);
    expect(me.cahier.venue.lat).toBe(3.8667);
    expect(me.cahier.venue.address).toBeUndefined();
    expect(me.cahier.venue.sample).not.toBe(true);

    const catalog = await app.inject({ method: 'GET', url: '/public/salles' });
    const halls = catalog.json().halls as { venue: { name: string; id: string } }[];
    expect(halls.map((item) => item.venue.name)).toEqual(['Salle du test']);

    const tableId = me.cahier.tables.find((item: { dimension: string }) => item.dimension === 'NORMAL')
      .id as string;
    const sold = await post(
      `/salles/${venueId}/tickets`,
      { tableId, payment: 'ORANGE', playerPhone: '677200002' },
      owner.token,
    );
    expect(sold.statusCode).toBe(200);
    const tx = sold.json().cahier.txs[0];
    expect(tx.payment).toBe('ORANGE');
    expect(tx.amount).toBe(1000);
    expect(tx.playerId).toBe(player.account.playerId);

    const second = await post('/sessions', { phone: '677200001', password: 'motdepasse' });
    const seen = second.json().cahier.txs as { amount: number }[];
    expect(seen).toHaveLength(1);
    expect(seen[0]?.amount).toBe(1000);
    expect(second.json().token).not.toBe(owner.token);

    const loyalty = sold.json().cahier.loyalty[0];
    expect(loyalty.ticketsCount).toBe(1);

    const opened = await post(`/salles/${venueId}/service`, {}, owner.token);
    expect(opened.statusCode).toBe(200);
    const closed = await post(
      `/salles/${venueId}/service/cloture`,
      { declared: 1000, notes: 'soir' },
      owner.token,
    );
    expect(closed.statusCode).toBe(200);
    const shifts = closed.json().cahier.shifts as { closedAt: number | null; declared: number | null }[];
    expect(shifts.some((item) => item.closedAt != null && item.declared === 1000)).toBe(true);
  });
});

describe('tableau public', () => {
  it('donne un lien sans numéro de téléphone et des points 100/60/30/5', async () => {
    const owner = await register('677300001');
    const created = await post(
      '/salles',
      { name: 'Salle tableau', city: 'Douala', plan: { normalCount: 1, twelveCount: 0 } },
      owner.token,
    );
    const venueId = created.json().account.venueId as string;
    const drawn = await app.inject({
      method: 'PUT',
      url: `/salles/${venueId}/tableau`,
      headers: { authorization: `Bearer ${owner.token}` },
      payload: { names: ['Awa', 'Boris', 'Cyrille'] },
    });
    expect(drawn.statusCode).toBe(200);
    const tournament = drawn.json().cahier.tournaments[0];
    expect(tournament.publicId).not.toContain('677300001');
    expect(String(tournament.publicId)).not.toMatch(/^6\d{8}$/);

    const pub = await app.inject({ method: 'GET', url: `/public/tableaux/${tournament.publicId}` });
    expect(pub.statusCode).toBe(200);
    const body = JSON.stringify(pub.json());
    expect(body).not.toContain('677300001');
    expect(pub.json().board.unofficial).toBe(true);
    expect(pub.json().board.players.every((item: { phone?: string }) => item.phone == null)).toBe(true);

    const matches = drawn.json().cahier.matches as {
      id: string;
      status: string;
      player1Id: string | null;
      player2Id: string | null;
      round: number;
    }[];
    const ready = matches.find((item) => item.status === 'READY' && item.player1Id && item.player2Id);
    expect(ready).toBeTruthy();
    let guard = 0;
    let latest = drawn.json();
    while (guard < 8) {
      const open = (latest.cahier.matches as typeof matches).find(
        (item) => item.status === 'READY' && item.player1Id && item.player2Id,
      );
      if (!open) break;
      const won = await post(
        `/salles/${venueId}/tableau/${open.id}`,
        { winnerId: open.player1Id },
        owner.token,
      );
      expect(won.statusCode).toBe(200);
      latest = won.json();
      guard += 1;
    }
    const scores = latest.cahier.scores as { points: number }[];
    expect(scores.map((item) => item.points).sort((a, b) => b - a)).toEqual([100, 60, 30]);
  });
});
