import { describe, expect, it } from 'vitest';
import { canonicalHash, parseFace } from './screens';

describe('profils joueur et salle', () => {
  it('garde le joueur sur le téléphone', () => {
    expect(parseFace('#autour')).toEqual({ name: 'autour' });
    expect(parseFace('#salle/v-bastos')).toEqual({ name: 'salle', id: 'v-bastos' });
    expect(parseFace('#tableau')).toEqual({ name: 'tableau', code: null });
    expect(parseFace('#tableau/lien-public')).toEqual({ name: 'tableau', code: 'lien-public' });
    expect(parseFace('#profil')).toEqual({ name: 'profil' });
    expect(parseFace('#actus')).toEqual({ name: 'actus' });
    expect(canonicalHash('#autour')).toBeNull();
    expect(canonicalHash('#tableau')).toBeNull();
    expect(canonicalHash('#salle/v-bastos')).toBeNull();
  });

  it('ouvre la caisse pour le bureau et les anciens liens', () => {
    expect(parseFace('#gestion')).toEqual({ name: 'gestion', tab: 'caisse' });
    expect(parseFace('#gestion/caisse')).toEqual({ name: 'gestion', tab: 'caisse' });
    expect(parseFace('#gestion/comptes')).toEqual({ name: 'gestion', tab: 'comptes' });
    expect(parseFace('#gestion/salle')).toEqual({ name: 'gestion', tab: 'salle' });
    expect(parseFace('#gestion/tableau')).toEqual({ name: 'gestion', tab: 'tableau' });
    expect(parseFace('#admin')).toEqual({ name: 'gestion', tab: 'caisse' });
    expect(parseFace('#admin/tableau')).toEqual({ name: 'gestion', tab: 'caisse' });
    expect(canonicalHash('#gestion')).toBe('#gestion/caisse');
    expect(canonicalHash('#admin')).toBe('#gestion/caisse');
    expect(canonicalHash('#admin/caisse')).toBe('#gestion/caisse');
    expect(canonicalHash('#gestion/comptes')).toBeNull();
  });
});
