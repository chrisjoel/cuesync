import { describe, expect, it } from 'vitest';
import { buildApp, distanceKm } from '../src/app';

const app = buildApp({ logger: false });

describe('distanceKm', () => {
  it('is ~0 for the same point and ~111 km per degree of latitude', () => {
    expect(distanceKm({ lat: 3.87, lng: 11.52 }, { lat: 3.87, lng: 11.52 })).toBeCloseTo(0, 5);
    expect(distanceKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111.19, 1);
  });
});

describe('GET /v1/public/venues', () => {
  it('lists every venue without a position (distance unknown)', async () => {
    const { venues } = (await app.inject('/v1/public/venues')).json();
    expect(venues.length).toBeGreaterThan(3);
    expect(venues[0].distanceKm).toBeNull();
  });

  it('sorts nearest first and filters by radius', async () => {
    // standing at Bastos: the Bastos venue must come first
    const { venues } = (await app.inject('/v1/public/venues?lat=3.8962&lng=11.5108')).json();
    expect(venues[0].id).toBe('v-bastos');
    const sorted = venues.map((v: { distanceKm: number }) => v.distanceKm);
    expect(sorted).toEqual([...sorted].sort((a: number, b: number) => a - b));

    const near = (await app.inject('/v1/public/venues?lat=3.8962&lng=11.5108&radiusKm=1')).json().venues;
    expect(near.map((v: { id: string }) => v.id)).toEqual(['v-bastos']);
  });

  it('filters by amenity and validates the query', async () => {
    const t = (await app.inject('/v1/public/venues?amenity=tournaments')).json().venues;
    expect(t.map((v: { id: string }) => v.id)).toEqual(['v-essos']);
    expect((await app.inject('/v1/public/venues?lat=999&lng=0')).statusCode).toBe(400);
  });

  it('returns one venue or 404', async () => {
    expect((await app.inject('/v1/public/venues/v-essos')).json().tableCount).toBe(6);
    expect((await app.inject('/v1/public/venues/nope')).statusCode).toBe(404);
  });
});
