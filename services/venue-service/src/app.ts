import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DEMO_VENUES, type VenueDto } from '@cuesync/contracts';
import { registerIdentity } from '@cuesync/service-kit';

/** Great-circle distance in km (haversine). Good to a few metres at city scale. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export type VenueWithDistance = VenueDto & { distanceKm: number | null };

const Query = z.object({
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  radiusKm: z.coerce.number().positive().max(500).optional(),
  amenity: z.string().max(32).optional(),
});

export interface VenueAppOptions {
  originSecret?: string;
  venues?: readonly VenueDto[];
  logger?: boolean;
}

export function buildApp(opts: VenueAppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: opts.logger ?? true });
  const catalog = opts.venues ?? DEMO_VENUES;
  registerIdentity(app, { originSecret: opts.originSecret, publicPrefixes: ['/v1/public/'] });

  app.get('/healthz', async () => ({ status: 'ok' }));
  app.get('/readyz', async () => ({ status: 'ready' }));

  // Public + cacheable at the edge (see the gateway): nearest first when a position is given.
  app.get('/v1/public/venues', async (req, reply) => {
    const q = Query.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid_query' });
    const { lat, lng, radiusKm, amenity } = q.data;
    const here = lat !== undefined && lng !== undefined ? { lat, lng } : null;

    let rows: VenueWithDistance[] = catalog
      .filter((v) => !amenity || v.amenities.includes(amenity))
      .map((v) => ({ ...v, distanceKm: here ? Math.round(distanceKm(here, v) * 100) / 100 : null }));
    if (here && radiusKm !== undefined) rows = rows.filter((v) => (v.distanceKm ?? Infinity) <= radiusKm);
    if (here) rows.sort((a, b) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0));
    return { venues: rows };
  });

  app.get<{ Params: { id: string } }>('/v1/public/venues/:id', async (req, reply) => {
    const venue = catalog.find((v) => v.id === req.params.id);
    return venue ?? reply.code(404).send({ error: 'venue_not_found' });
  });

  return app;
}
