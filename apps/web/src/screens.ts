import { bracketTree } from './bracket';
import { el } from './dom';
import {
  accountTitle,
  applyMe,
  authMessage,
  credentialIssue,
  directionsUrl,
  expectedSince,
  fcfa,
  homeVenueId,
  kmBetween,
  nearestVenue,
  normalizePhone,
  playerName,
  posterRows,
  posterText,
  rankRows,
  telHref,
  totals,
  upsertPlayer,
  venueOnAir,
  whatsAppShareUrl,
  type Account,
  type Db,
  type Pay,
  type Player,
  type Table,
  type TMatch,
  type Venue,
} from './domain';
import { icon, type IconName } from './icons';
import {
  ApiError,
  closeService,
  createHall,
  drawOnServer,
  extendOnServer,
  frameOnServer,
  loginAccount,
  openService,
  readToken,
  registerAccount,
  saveHall,
  saveProfile,
  sellOnServer,
  winOnServer,
  writeToken,
  type PublicBoard,
} from './remote';

export type DeskTab = 'caisse' | 'comptes' | 'salle' | 'tableau';

export type Face =
  | { name: 'autour' }
  | { name: 'salle'; id: string }
  | { name: 'profil' }
  | { name: 'actus' }
  | { name: 'tableau'; code: string | null }
  | { name: 'compte' }
  | { name: 'gestion'; tab: DeskTab };

export interface Actions {
  go: (hash: string) => void;
  commit: () => void;
  flash: (text: string, ok?: boolean) => void;
  account: Account | null;
  signIn: (account: Account) => void;
  signOut: () => void;
  here: { lat: number; lng: number };
  /** True when the browser refused location and Yaoundé remains the stand-in point. */
  hereApprox: boolean;
  message: string;
  ok: boolean;
  rank: 'salle' | 'region' | 'national';
  setRank: (rank: Actions['rank']) => void;
  /** Catalog search. Empty shows every hall. */
  catalogQuery: string;
  setCatalogQuery: (query: string) => void;
  /** On: nearest first. Off: name order. Distance stays on the card either way. */
  nearMe: boolean;
  setNearMe: (on: boolean) => void;
  fecabi: 'idle' | 'loading' | 'live' | 'down';
  fecabiMessage: string;
  refreshFecabi: () => void;
  /** Le catalogue public n’a pas pu être relu. */
  catalogOffline: boolean;
  catalogCached: boolean;
  /** Le jeton existe mais le serveur ne répond pas : personne n’est connecté. */
  accountOffline: boolean;
  board: PublicBoard | null;
  boardOffline: boolean;
}

const DESK_TABS: readonly DeskTab[] = ['caisse', 'comptes', 'salle', 'tableau'];

function isDeskTab(value: string): value is DeskTab {
  return (DESK_TABS as readonly string[]).includes(value);
}

/** Anciens liens admin, et #gestion sans onglet, ouvrent la caisse. */
export function canonicalHash(hash: string): string | null {
  const raw = hash.replace(/^#/, '').split('?')[0]!.replace(/\/+$/, '');
  if (raw === 'admin' || raw.startsWith('admin/')) return '#gestion/caisse';
  if (raw === 'gestion') return '#gestion/caisse';
  return null;
}

export function parseFace(hash: string): Face {
  const raw = hash.replace(/^#/, '').split('?')[0]!.replace(/\/+$/, '');
  if (raw === 'admin' || raw.startsWith('admin/')) return { name: 'gestion', tab: 'caisse' };
  if (raw === 'gestion' || raw.startsWith('gestion/')) {
    const tab = raw.slice('gestion/'.length);
    return { name: 'gestion', tab: isDeskTab(tab) ? tab : 'caisse' };
  }
  if (raw.startsWith('salle/')) return { name: 'salle', id: raw.slice(6) };
  if (raw === 'tableau') return { name: 'tableau', code: null };
  if (raw.startsWith('tableau/')) {
    const code = raw.slice('tableau/'.length);
    return { name: 'tableau', code: code || null };
  }
  if (raw === 'profil' || raw === 'actus' || raw === 'compte') return { name: raw };
  return { name: 'autour' };
}

function moneyClock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function nav(face: Exclude<Face, { name: 'gestion' }>, go: (hash: string) => void): HTMLElement {
  const item = (hash: string, label: string, mark: IconName, on: boolean) =>
    el(
      'button',
      { type: 'button', 'aria-current': on ? 'page' : false, onclick: () => go(hash) },
      icon(mark),
      el('span', {}, label),
    );
  return el(
    'nav',
    { class: 'nav', 'aria-label': 'Joueur' },
    item('#autour', 'Autour', 'pin', face.name === 'autour' || face.name === 'salle'),
    item('#tableau', 'Tableau', 'bracket', face.name === 'tableau'),
    item('#profil', 'Profil', 'person', face.name === 'profil'),
    item('#actus', 'FECABI', 'federation', face.name === 'actus'),
  );
}

export function shell(db: Db, face: Face, actions: Actions): HTMLElement {
  const bannerText =
    actions.message ||
    (actions.accountOffline
      ? 'Le serveur des comptes est injoignable. Aucun compte partagé n’est ouvert sur cet appareil.'
      : '');
  const banner = bannerText
    ? el('p', { class: actions.message && actions.ok ? 'okmsg' : 'error', role: 'status' }, bannerText)
    : null;
  if (face.name === 'gestion') {
    if (!actions.account) return deskGate(db, actions, banner);
    return deskShell(db, face.tab, actions, banner);
  }
  const body =
    face.name === 'autour'
      ? around(db, actions)
      : face.name === 'salle'
        ? venueCard(db, face.id, actions)
        : face.name === 'profil'
          ? actions.account
            ? profile(db, actions)
            : compteScreen(db, actions)
          : face.name === 'compte'
            ? compteScreen(db, actions)
            : face.name === 'actus'
              ? news(db, actions)
              : tableau(db, face.code, actions);
  return el('div', { class: 'phone' }, playerTop(db, actions), banner, body, nav(face, actions.go));
}

function sessionControls(db: Db, actions: Actions, hallLink: boolean): HTMLElement {
  const account = actions.account;
  if (!account) {
    return el(
      'button',
      {
        class: 'btn text',
        type: 'button',
        onclick: () => {
          compteIntent = 'login';
          actions.go('#compte');
        },
      },
      'Connexion',
    );
  }
  return el(
    'div',
    { class: 'session' },
    el('span', { class: 'session-name' }, accountTitle(db, account)),
    hallLink
      ? el(
          'button',
          { class: 'btn text', type: 'button', onclick: () => actions.go('#gestion/caisse') },
          'Espace salle',
        )
      : null,
    el('button', { class: 'btn text', type: 'button', onclick: () => actions.signOut() }, 'Quitter'),
  );
}

function playerTop(db: Db, actions: Actions): HTMLElement {
  return el(
    'div',
    { class: 'top' },
    el(
      'div',
      { class: 'brandline' },
      el('div', { class: 'brand' }, 'CueSync'),
      el('span', { class: 'role' }, 'Joueur'),
    ),
    sessionControls(db, actions, true),
  );
}

function deskTop(db: Db, actions: Actions): HTMLElement {
  return el(
    'div',
    { class: 'top' },
    el(
      'div',
      { class: 'brandline' },
      el('div', { class: 'brand' }, 'CueSync'),
      el('span', { class: 'role' }, 'Salle'),
    ),
    el(
      'div',
      { class: 'top-actions' },
      sessionControls(db, actions, false),
      el(
        'button',
        { class: 'btn text', type: 'button', onclick: () => actions.go('#autour') },
        'Espace joueur',
      ),
    ),
  );
}

let compteIntent: 'login' | 'create' = 'login';

function deskGate(db: Db, actions: Actions, banner: HTMLElement | null): HTMLElement {
  return el('div', { class: 'phone desk' }, deskTop(db, actions), banner, compteScreen(db, actions));
}

function compteScreen(db: Db, actions: Actions): HTMLElement {
  const redraw = () => actions.go(location.hash || '#compte');
  return el(
    'div',
    {},
    el('h1', {}, 'Compte'),
    el(
      'p',
      { class: 'fine' },
      'Un seul compte, votre téléphone. Il ouvre l’espace joueur et l’espace salle. Le mot de passe est gardé sur le serveur.',
    ),
    el(
      'div',
      { class: 'chips' },
      el(
        'button',
        {
          class: compteIntent === 'login' ? 'chip on' : 'chip',
          type: 'button',
          onclick: () => {
            compteIntent = 'login';
            redraw();
          },
        },
        'Se connecter',
      ),
      el(
        'button',
        {
          class: compteIntent === 'create' ? 'chip on' : 'chip',
          type: 'button',
          onclick: () => {
            compteIntent = 'create';
            redraw();
          },
        },
        'Créer un compte',
      ),
    ),
    el(
      'form',
      {
        noValidate: true,
        onsubmit: (ev: Event) => {
          ev.preventDefault();
          const data = new FormData(ev.target as HTMLFormElement);
          const phone = normalizePhone(String(data.get('phone') ?? ''));
          const password = String(data.get('password') ?? '');
          void submitCompte(db, actions, compteIntent, phone, password);
        },
      },
      el(
        'label',
        { class: 'field' },
        'Téléphone',
        el('input', {
          id: 'auth-phone',
          name: 'phone',
          type: 'tel',
          inputmode: 'tel',
          autocomplete: 'tel',
          placeholder: '6XXXXXXXX',
        }),
      ),
      el(
        'label',
        { class: 'field' },
        'Mot de passe',
        el('input', {
          id: 'auth-password',
          name: 'password',
          type: 'password',
          autocomplete: compteIntent === 'create' ? 'new-password' : 'current-password',
          minlength: '8',
        }),
      ),
      el(
        'button',
        { class: 'btn primary block', type: 'submit' },
        compteIntent === 'create' ? 'Créer un compte' : 'Se connecter',
      ),
    ),
  );
}

async function submitCompte(
  db: Db,
  actions: Actions,
  intent: 'login' | 'create',
  phone: string,
  password: string,
): Promise<void> {
  const issue = credentialIssue(phone, password);
  if (issue) {
    actions.flash(authMessage(issue));
    return;
  }
  try {
    const session =
      intent === 'create' ? await registerAccount(phone, password) : await loginAccount(phone, password);
    writeToken(session.token);
    applyMe(db, session);
    actions.signIn(session.account);
    actions.go('#profil');
  } catch (error) {
    actions.flash(
      error instanceof ApiError
        ? error.message
        : 'Le serveur des comptes est injoignable. Aucun compte partagé n’est ouvert sur cet appareil.',
    );
  }
}

function figures(n: number): string {
  return n.toLocaleString('fr-FR').replace(/\u202f|\u00a0/g, ' ');
}

function priceNode(amount: number, detail: string, accent: boolean): HTMLElement {
  return el(
    'div',
    { class: accent ? 'price accent tnum' : 'price sub tnum' },
    figures(amount),
    el('small', {}, detail),
  );
}

function priceDetail(table: Table): string {
  return table.dimension === 'NORMAL'
    ? `FCFA · ${table.unitQuantity} parties`
    : `FCFA · ${table.unitQuantity} min`;
}

const APPROX = 'Position approximative, jusqu’à ce que le navigateur autorise la localisation.';

function kmLabel(km: number): string {
  return `${km.toFixed(1).replace('.', ',')} km`;
}

function presentationLine(venue: Pick<Venue, 'coverNote' | 'city' | 'hours'>): string {
  const note = venue.coverNote.trim();
  return note || `${venue.city} · ${venue.hours}`;
}

function freeCount(n: number): string {
  return `${n} ${n === 1 ? 'libre' : 'libres'}`;
}

const OCCUPANCY = 'Nombre de tables libres enregistré par la salle. Ce n’est pas un capteur.';

function catalogLine(actions: Actions): HTMLElement | null {
  if (!actions.catalogOffline) return null;
  return el(
    'p',
    { class: 'fine' },
    actions.catalogCached
      ? 'Hors ligne. Dernier catalogue reçu : il peut être ancien.'
      : 'Hors ligne. Le catalogue des salles n’a pas pu être lu. Les exemples restent affichés.',
  );
}

function hallMatches(venue: Venue, raw: string): boolean {
  const q = raw.trim().toLocaleLowerCase('fr');
  if (!q) return true;
  return [venue.name, venue.neighborhood, venue.city].some((part) =>
    part.toLocaleLowerCase('fr').includes(q),
  );
}

function listedVenues(db: Db, actions: Actions): Venue[] {
  const list = db.venues.filter((venue) => hallMatches(venue, actions.catalogQuery));
  if (actions.nearMe) list.sort((a, b) => kmBetween(actions.here, a) - kmBetween(actions.here, b));
  else list.sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
  return list;
}

function hallName(name: string): HTMLElement {
  return el('span', { class: 'name with-ico' }, icon('table'), name);
}

function around(db: Db, actions: Actions): HTMLElement {
  const venues = listedVenues(db, actions);
  const searching = actions.catalogQuery.trim().length > 0;
  return el(
    'div',
    {},
    el('h1', {}, 'Où jouer ce soir ?'),
    catalogLine(actions),
    el(
      'p',
      { class: 'fine' },
      actions.nearMe
        ? 'Les salles les plus proches d’abord. Touchez une salle pour la présentation et l’itinéraire.'
        : 'Ordre alphabétique. Touchez une salle pour la présentation et l’itinéraire.',
    ),
    el('p', { class: 'fine' }, OCCUPANCY),
    actions.hereApprox ? el('p', { class: 'fine' }, APPROX) : null,
    el(
      'div',
      { class: 'catalog-tools' },
      el('input', {
        id: 'hall-search',
        type: 'search',
        placeholder: 'Salle, quartier ou ville',
        'aria-label': 'Salle, quartier ou ville',
        value: actions.catalogQuery,
        autocomplete: 'off',
        oninput: (ev: Event) => actions.setCatalogQuery((ev.target as HTMLInputElement).value),
      }),
      el(
        'button',
        {
          class: actions.nearMe ? 'chip on' : 'chip',
          type: 'button',
          'aria-pressed': actions.nearMe ? 'true' : 'false',
          onclick: () => actions.setNearMe(!actions.nearMe),
        },
        icon('pin'),
        'Près de moi',
      ),
    ),
    !db.venues.length && !searching
      ? el(
          'div',
          { class: 'card' },
          el('p', {}, 'Aucune salle enregistrée.'),
          el('p', { class: 'fine' }, 'Elles apparaîtront ici dès qu’une salle réelle est ajoutée.'),
          el(
            'button',
            { class: 'btn line', type: 'button', onclick: () => actions.go('#tableau') },
            'Voir les tableaux',
          ),
        )
      : null,
    searching && !venues.length ? el('p', { class: 'fine' }, 'Aucune salle pour cette recherche.') : null,
    el(
      'div',
      { class: 'halls' },
      ...venues.map((venue) => {
        const tables = db.tables.filter((t) => t.venueId === venue.id);
        const freeN = tables.filter((t) => t.dimension === 'NORMAL' && t.status === 'FREE').length;
        const freeS = tables.filter((t) => t.dimension === 'TWELVE_FEET' && t.status === 'FREE').length;
        const normal = tables.find((t) => t.dimension === 'NORMAL');
        const twelve = tables.find((t) => t.dimension === 'TWELVE_FEET');
        const km = kmBetween(actions.here, venue);
        return el(
          'button',
          { class: 'hall', type: 'button', onclick: () => actions.go(`#salle/${venue.id}`) },
          el('div', { class: 'row' }, hallName(venue.name), el('span', { class: 'dist tnum' }, kmLabel(km))),
          venue.sample ? el('p', { class: 'sample' }, 'Exemple') : null,
          el('p', { class: 'meta' }, `${venue.neighborhood} · ${venue.city}`),
          el('p', { class: 'meta' }, venue.hours),
          el('p', { class: 'pitch' }, presentationLine(venue)),
          el(
            'div',
            { class: 'facts' },
            el(
              'div',
              {},
              el('p', { class: 'meta with-ico' }, icon('ball'), 'Normales'),
              el('b', {}, freeCount(freeN)),
            ),
            el(
              'div',
              { class: 'right' },
              el('p', { class: 'meta with-ico end' }, icon('stripe'), '12 pieds'),
              el('b', {}, freeCount(freeS)),
            ),
            normal ? priceNode(normal.unitPrice, priceDetail(normal), true) : el('div', {}),
            twelve ? priceNode(twelve.unitPrice, priceDetail(twelve), !normal) : el('div', {}),
          ),
        );
      }),
    ),
  );
}

function venueCard(db: Db, id: string, actions: Actions): HTMLElement {
  const venue = db.venues.find((v) => v.id === id);
  if (!venue) {
    return el(
      'div',
      {},
      el('button', { class: 'back', type: 'button', onclick: () => actions.go('#autour') }, '‹ Retour'),
      el('h1', {}, 'Salle introuvable'),
      el('p', { class: 'fine' }, 'Cette salle n’est pas dans la liste.'),
      el(
        'button',
        { class: 'btn line', type: 'button', onclick: () => actions.go('#autour') },
        'Voir les salles',
      ),
    );
  }
  const tables = db.tables.filter((t) => t.venueId === id);
  const normal = tables.find((t) => t.dimension === 'NORMAL');
  const twelve = tables.find((t) => t.dimension === 'TWELVE_FEET');
  const km = kmBetween(actions.here, venue);
  const address = venue.address?.trim() ?? '';
  const phone = venue.phone?.trim() ?? '';
  const call = phone ? telHref(phone) : null;
  const next = nearestVenue(db.venues, venue, venue.id);
  return el(
    'div',
    {},
    el('button', { class: 'back', type: 'button', onclick: () => actions.go('#autour') }, '‹ Retour'),
    el('h1', {}, venue.name),
    catalogLine(actions),
    venue.sample ? el('p', { class: 'sample' }, 'Exemple') : null,
    venue.geoFallback
      ? el('p', { class: 'fine' }, 'Coordonnées non saisies. La distance part de Yaoundé.')
      : null,
    el('p', { class: 'fine' }, `${venue.neighborhood}, ${venue.city} · ${venue.region}`),
    el('p', { class: 'meta' }, venue.hours),
    address ? el('p', {}, address) : null,
    el('p', { class: 'pitch' }, presentationLine(venue)),
    phone ? (call ? el('a', { class: 'ext', href: call }, `Appeler ${phone}`) : el('p', {}, phone)) : null,
    el('p', {}, `Fidélité : ${venue.loyaltyThreshold} tickets achetés = 1 ticket offert.`),
    el(
      'div',
      { class: 'facts' },
      normal ? priceNode(normal.unitPrice, priceDetail(normal), true) : null,
      twelve ? priceNode(twelve.unitPrice, priceDetail(twelve), !normal) : null,
    ),
    el('h2', {}, 'Tables'),
    el('p', { class: 'fine' }, OCCUPANCY),
    tables.length
      ? el(
          'div',
          {},
          ...tables.map((table) =>
            el(
              'div',
              { class: 'table-line' },
              el(
                'span',
                { class: 'who' },
                icon(table.dimension === 'NORMAL' ? 'ball' : 'stripe'),
                table.name,
              ),
              el('span', { class: table.expiresAt ? 'status tnum' : 'status' }, statusLabel(table)),
            ),
          ),
        )
      : el('p', { class: 'fine' }, 'Aucune table enregistrée dans cette salle.'),
    hallLive(venue),
    el(
      'section',
      { class: 'section' },
      el('h2', {}, 'Itinéraire'),
      actions.hereApprox ? el('p', { class: 'fine' }, APPROX) : null,
      el(
        'p',
        {},
        `Départ : votre position. Arrivée : ${venue.name}, ${venue.neighborhood}, ${venue.city}. ${kmLabel(km)}.`,
      ),
      el(
        'a',
        {
          class: 'primary',
          href: directionsUrl(actions.here, venue, 'driving'),
          target: '_blank',
          rel: 'noopener noreferrer',
        },
        'Itinéraire en voiture',
      ),
      el(
        'a',
        {
          class: 'textlink',
          href: directionsUrl(actions.here, venue, 'walking'),
          target: '_blank',
          rel: 'noopener noreferrer',
        },
        'À pied',
      ),
    ),
    next
      ? el(
          'section',
          { class: 'section' },
          el('h2', {}, 'Salle suivante'),
          el(
            'button',
            { class: 'hall', type: 'button', onclick: () => actions.go(`#salle/${next.id}`) },
            el(
              'div',
              { class: 'row' },
              hallName(next.name),
              el('span', { class: 'dist tnum' }, kmLabel(kmBetween(venue, next))),
            ),
            next.sample ? el('p', { class: 'sample' }, 'Exemple') : null,
            el('p', { class: 'meta' }, `${next.neighborhood} · ${next.city}`),
          ),
        )
      : null,
  );
}

function statusLabel(table: Table): string {
  if (table.status === 'FREE') return 'Libre';
  if (table.status === 'TOURNAMENT') return 'Tournoi';
  if (table.status === 'ENDING_SOON' && table.expiresAt)
    return `Bientôt finie · ${moneyClock(table.expiresAt - Date.now())}`;
  if (table.remainingGames != null) return `Occupée · ${table.remainingGames} parties`;
  if (table.expiresAt) return `Occupée · ${moneyClock(table.expiresAt - Date.now())}`;
  return 'Occupée';
}

function profile(db: Db, actions: Actions): HTMLElement {
  const playerId = actions.account?.playerId ?? null;
  const player = playerId ? db.players.find((p) => p.id === playerId) : undefined;
  if (!player) {
    return el('div', {}, el('h1', {}, 'Profil'), el('p', { class: 'fine' }, 'Aucun joueur lié à ce compte.'));
  }
  const active = db.tables.filter((t) => t.playerId === player.id && t.status !== 'FREE');
  const loyalties = db.loyalty.filter((l) => l.playerId === player.id);
  const year = new Date().getFullYear();
  const salleId = homeVenueId(db, player.id, year);
  const salle = salleId ? db.venues.find((v) => v.id === salleId) : undefined;
  const noSalle = actions.rank === 'salle' && !salleId;
  const filter =
    actions.rank === 'salle'
      ? { venueId: salleId ?? 'aucune', year }
      : actions.rank === 'region'
        ? { region: player.region, year }
        : { year };
  const rows = noSalle ? [] : rankRows(db, filter);
  const mine = rows.findIndex((r) => r.playerId === player.id);
  const phoneText = player.phone.replace(/(\d{3})(\d{2})(\d{2})(\d{2})/, '$1 $2 $3 $4');
  return el(
    'div',
    {},
    el('h1', {}, player.nickname),
    player.isVerifiedPro ? el('span', { class: 'pro' }, 'Licencié Pro') : null,
    el(
      'p',
      { class: 'identity tnum' },
      [player.fullName, phoneText, player.city, player.region].filter((part) => part.trim()).join(' · '),
    ),
    el(
      'section',
      { class: 'section' },
      el('h2', {}, 'Table en cours'),
      active.length
        ? el(
            'div',
            { class: 'stack' },
            ...active.map((t) => {
              const venue = db.venues.find((v) => v.id === t.venueId);
              return el(
                'article',
                {},
                el('p', { class: 'active-name' }, t.name),
                el('p', { class: 'meta' }, `${venue?.name ?? ''} · ${statusLabel(t)}`.replace(/^ · /, '')),
              );
            }),
          )
        : el('p', { class: 'fine' }, 'Aucun ticket actif.'),
    ),
    el(
      'section',
      { class: 'section' },
      el('h2', {}, 'Fidélité'),
      loyalties.length
        ? null
        : el(
            'p',
            { class: 'fine' },
            'Pas encore de ticket. La fidélité commence au premier ticket acheté en salle.',
          ),
      ...loyalties.map((l, index) => {
        const venue = db.venues.find((v) => v.id === l.venueId);
        const threshold = venue?.loyaltyThreshold ?? 10;
        const width = Math.max(0, Math.min(100, (l.ticketsCount / threshold) * 100));
        return el(
          'article',
          { class: index ? 'card' : '' },
          el('p', { class: 'meta' }, venue?.name ?? l.venueId),
          el(
            'div',
            { class: 'loyalty' },
            el(
              'div',
              { class: index ? 'count tnum' : 'count accent tnum' },
              String(l.ticketsCount),
              el('span', { class: 'muted' }, ` / ${threshold}`),
            ),
            el(
              'p',
              { class: 'meta' },
              l.rewardsAvailable === 1 ? '1 ticket offert' : `${l.rewardsAvailable} tickets offerts`,
            ),
          ),
          el('div', { class: 'gauge', 'aria-hidden': 'true' }, el('span', { style: `width:${width}%` })),
        );
      }),
    ),
    el(
      'section',
      { class: 'section' },
      el('h2', {}, 'Classement'),
      el('p', { class: 'fine' }, 'Points de salle, non officiels. Ce n’est pas le classement de la FECABI.'),
      actions.rank === 'salle' && salle ? el('p', { class: 'meta' }, salle.name) : null,
      el(
        'div',
        { class: 'chips' },
        ...(['salle', 'region', 'national'] as const).map((id) =>
          el(
            'button',
            {
              class: actions.rank === id ? 'chip on' : 'chip',
              type: 'button',
              onclick: () => actions.setRank(id),
            },
            id === 'salle' ? 'Salle' : id === 'region' ? 'Région' : 'National',
          ),
        ),
      ),
      el(
        'p',
        { class: 'rankline tnum' },
        noSalle
          ? 'Aucune salle liée à ce profil.'
          : mine >= 0
            ? `#${mine + 1} · ${rows[mine]!.points} pts`
            : 'Pas encore de points cette saison.',
      ),
    ),
    el(
      'form',
      {
        class: 'section',
        onsubmit: (ev: Event) => {
          ev.preventDefault();
          const data = new FormData(ev.target as HTMLFormElement);
          const name = String(data.get('name') ?? '').trim();
          if (!name) {
            actions.flash('Indiquez votre nom.');
            return;
          }
          void savePlayer(db, actions, player, { nickname: name, fullName: name });
        },
      },
      el(
        'label',
        { class: 'field' },
        'Nom',
        el('input', {
          id: 'profile-name',
          name: 'name',
          maxlength: '40',
          placeholder: 'Votre nom en salle',
          value: player.nickname === player.phone ? '' : player.nickname,
        }),
      ),
      el('button', { class: 'btn line block', type: 'submit' }, 'Enregistrer le nom'),
    ),
    el(
      'form',
      {
        class: 'section',
        onsubmit: (ev: Event) => {
          ev.preventDefault();
          const data = new FormData(ev.target as HTMLFormElement);
          void savePlayer(db, actions, player, { fecabiLicense: String(data.get('license') ?? '').trim() });
        },
      },
      el(
        'label',
        { class: 'field' },
        'Licence FECABI',
        el('input', { name: 'license', value: player.fecabiLicense, maxlength: '24' }),
      ),
      el('button', { class: 'btn line block', type: 'submit' }, 'Enregistrer la licence'),
      el(
        'p',
        { class: 'fine' },
        'Numéro affiché tel que vous l’avez saisi. CueSync ne le vérifie pas auprès de la FECABI.',
      ),
      el(
        'a',
        { class: 'textlink', href: 'https://fecabi.org', target: '_blank', rel: 'noopener noreferrer' },
        'Portail FECABI',
      ),
    ),
  );
}

function news(db: Db, actions: Actions): HTMLElement {
  const note =
    actions.fecabi === 'live'
      ? 'Articles lus sur fecabi.org.'
      : actions.fecabi === 'loading' || actions.fecabi === 'idle'
        ? 'Lecture de fecabi.org…'
        : actions.fecabiMessage ||
          'Les derniers articles sont sur fecabi.org. Les annonces ci-dessous sont celles déjà enregistrées. Le bouton ouvre le site.';
  const openSite = actions.fecabi === 'down';
  return el(
    'div',
    {},
    el('h1', {}, 'Billard Cameroun'),
    el('p', { class: 'fine' }, note),
    el(
      'a',
      {
        class: openSite ? 'btn primary' : 'btn line',
        href: 'https://fecabi.org',
        target: '_blank',
        rel: 'noopener noreferrer',
      },
      'Ouvrir fecabi.org',
    ),
    el(
      'button',
      {
        class: 'btn line',
        type: 'button',
        disabled: actions.fecabi === 'loading',
        onclick: () => actions.refreshFecabi(),
      },
      'Actualiser fecabi.org',
    ),
    db.news.length
      ? null
      : el('p', { class: 'fine' }, 'Aucun article enregistré sur cet appareil. Le bouton ouvre fecabi.org.'),
    ...db.news.map((post) =>
      el(
        'article',
        { class: 'card news', style: 'margin-top:10px' },
        el(
          'div',
          { class: 'fine with-ico' },
          icon(post.tag === 'TOURNOI' ? 'bracket' : 'federation'),
          `${post.tag} · ${post.publishedAt}`,
        ),
        el('h2', {}, post.title),
        el('p', {}, post.summary),
        el(
          'a',
          { class: 'btn line', href: post.externalUrl, target: '_blank', rel: 'noopener noreferrer' },
          'Lire sur fecabi.org',
        ),
      ),
    ),
  );
}

function rememberBoardNames(db: Db, board: PublicBoard): void {
  for (const person of board.players) {
    if (db.players.some((item) => item.id === person.id)) continue;
    upsertPlayer(db, {
      id: person.id,
      phone: '',
      fullName: person.nickname,
      nickname: person.nickname,
      city: '',
      region: '',
      fecabiLicense: '',
      isVerifiedPro: false,
    });
  }
}

function tableau(db: Db, code: string | null, actions: Actions): HTMLElement {
  if (!code) {
    return el(
      'div',
      {},
      el('h1', {}, 'Tableaux'),
      el(
        'p',
        { class: 'fine' },
        'Élimination directe. Vous suivez les matchs. Vous ne pouvez pas les modifier.',
      ),
      el(
        'div',
        { class: 'card' },
        el('p', {}, 'Ouvrez le lien donné par la salle.'),
        el(
          'p',
          { class: 'fine' },
          'L’adresse ne contient pas de numéro de téléphone. Le classement affiché est celui de la salle, et il n’est pas officiel.',
        ),
      ),
    );
  }
  const board = actions.board;
  if (!board) {
    return el(
      'div',
      {},
      el('h1', {}, 'Tableaux'),
      el(
        'p',
        { class: 'fine' },
        actions.boardOffline ? 'Hors ligne. Ce tableau n’a pas pu être lu.' : 'Lecture du tableau…',
      ),
    );
  }
  rememberBoardNames(db, board);
  const players = playersIn(board.matches);
  const text = posterText({
    title: board.tournament.title,
    venue: board.venueName,
    date: board.tournament.startDate,
    players,
    rows: posterRows(db, board.matches),
  });
  const state = board.tournament.status === 'COMPLETED' ? 'Terminé' : 'En cours';
  const totals = new Map<string, number>();
  for (const score of board.scores)
    totals.set(score.playerId, (totals.get(score.playerId) ?? 0) + score.points);
  const ranks = [...totals.entries()].sort((a, b) => b[1] - a[1]);
  return el(
    'div',
    {},
    el('h1', {}, 'Tableaux'),
    actions.boardOffline ? el('p', { class: 'fine' }, 'Hors ligne. Ce tableau peut être ancien.') : null,
    el(
      'p',
      { class: 'fine' },
      'Élimination directe. Vous suivez les matchs. Vous ne pouvez pas les modifier.',
    ),
    el(
      'article',
      { class: 'poster' },
      el('p', { class: 'poster-kicker' }, 'Élimination directe'),
      el('h2', {}, board.tournament.title),
      el(
        'p',
        { class: 'meta' },
        [board.venueName, board.tournament.startDate, state].filter(Boolean).join(' · '),
      ),
      el('p', { class: 'fine' }, `${players} ${players === 1 ? 'joueur' : 'joueurs'}`),
      bracketTree(db, board.matches, false, () => undefined),
      el(
        'a',
        { class: 'btn line', href: whatsAppShareUrl(text), target: '_blank', rel: 'noopener noreferrer' },
        'Partager l’affiche sur WhatsApp',
      ),
    ),
    el(
      'section',
      { class: 'section' },
      el('h2', {}, 'Classement de la salle'),
      el('p', { class: 'fine' }, 'Points de salle, non officiels. Ce n’est pas le classement de la FECABI.'),
      ranks.length
        ? el(
            'div',
            {},
            ...ranks.map(([playerId, points], index) =>
              el(
                'p',
                { class: 'rankline tnum' },
                `#${index + 1} · ${playerName(db, playerId)} · ${points} pts`,
              ),
            ),
          )
        : el('p', { class: 'fine' }, 'Pas encore de points cette saison.'),
    ),
  );
}

async function savePlayer(
  db: Db,
  actions: Actions,
  player: Player,
  patch: { nickname?: string; fullName?: string; fecabiLicense?: string },
): Promise<void> {
  const token = readToken();
  if (!token) {
    actions.flash(
      'Le serveur des comptes est injoignable. Aucun compte partagé n’est ouvert sur cet appareil.',
    );
    return;
  }
  try {
    const me = await saveProfile(token, patch);
    applyMe(db, me);
    actions.flash(patch.fecabiLicense != null ? 'Numéro enregistré.' : 'Nom enregistré.', true);
    actions.commit();
  } catch (error) {
    actions.flash(
      error instanceof ApiError
        ? error.message
        : 'Le serveur des comptes est injoignable. Aucun compte partagé n’est ouvert sur cet appareil.',
    );
  }
}

function playersIn(matches: TMatch[]): number {
  return new Set(matches.flatMap((m) => [m.player1Id, m.player2Id]).filter((id): id is string => Boolean(id)))
    .size;
}

let deskPay: Pay = 'CASH';
let guestPhone = '';
const DRAW_MIN = 2;
const DRAW_MAX = 64;
let drawCount = 8;
const drawNames: string[] = Array.from({ length: drawCount }, () => '');

function resizeDrawNames(count: number): void {
  const next = Number.isFinite(count) ? Math.min(DRAW_MAX, Math.max(DRAW_MIN, Math.trunc(count))) : DRAW_MIN;
  drawCount = next;
  if (drawNames.length > drawCount) drawNames.length = drawCount;
  while (drawNames.length < drawCount) drawNames.push('');
}

/** A one-digit count can still grow (6 → 64). Two digits, or 7–9, are complete. */
function typedDrawCount(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d{1,2}$/.test(trimmed)) return null;
  const count = Number(trimmed);
  if (count < DRAW_MIN || count > DRAW_MAX) return null;
  if (trimmed.length === 1 && count <= 6) return null;
  return count;
}

function enteredNames(names: string[]): string[] {
  const picked: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    const key = name.toLocaleLowerCase('fr');
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(name);
  }
  return picked;
}

const PAYS: { id: Pay; label: string; mark: IconName; note?: string }[] = [
  { id: 'CASH', label: 'Espèces', mark: 'cash' },
  { id: 'ORANGE', label: 'Orange', mark: 'orange', note: 'Note le moyen. Ne débite pas.' },
  { id: 'MTN', label: 'MTN', mark: 'mtn', note: 'Note le moyen. Ne débite pas.' },
  { id: 'LOYALTY', label: 'Fidélité', mark: 'gift' },
];

function deskVenue(db: Db, actions: Actions): Venue | undefined {
  const id = actions.account?.venueId;
  if (!id) return undefined;
  return db.venues.find((venue) => venue.id === id && venue.sample !== true);
}

function serverText(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return 'Le serveur est injoignable. Rien n’a été enregistré comme caisse partagée.';
}

async function withMe(
  db: Db,
  actions: Actions,
  work: (token: string) => Promise<Parameters<typeof applyMe>[1]>,
  done: string,
): Promise<void> {
  const token = readToken();
  if (!token) {
    actions.flash(
      'Le serveur des comptes est injoignable. Aucun compte partagé n’est ouvert sur cet appareil.',
    );
    return;
  }
  try {
    const me = await work(token);
    applyMe(db, me);
    actions.flash(done, true);
    actions.commit();
  } catch (error) {
    actions.flash(serverText(error));
  }
}

function knownPlayer(db: Db): { id: string; nickname: string } | null {
  const phone = guestPhone.replace(/\s/g, '');
  if (!/^6\d{8}$/.test(phone)) return null;
  const player = db.players.find((item) => item.phone === phone);
  return player ? { id: player.id, nickname: player.nickname || player.fullName } : null;
}

function loyaltyHint(db: Db, venueId: string): string {
  const phone = guestPhone.replace(/\s/g, '');
  if (!phone) return 'Téléphone facultatif. Sans numéro, la vente est au comptoir.';
  if (!/^6\d{8}$/.test(phone)) return 'Numéro camerounais à 9 chiffres, commençant par 6, ou laissez vide.';
  const player = knownPlayer(db);
  if (!player) return 'Numéro pas encore vu ici. La vente demande au serveur s’il a un compte.';
  const row = db.loyalty.find((item) => item.venueId === venueId && item.playerId === player.id);
  const rewards = row?.rewardsAvailable ?? 0;
  if (rewards > 0)
    return `${player.nickname} · ${rewards === 1 ? '1 ticket offert' : `${rewards} tickets offerts`}.`;
  const count = row?.ticketsCount ?? 0;
  return `${player.nickname} · ${count === 1 ? '1 ticket' : `${count} tickets`} sur la carte.`;
}

function countWord(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function dayStart(now = new Date()): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

function monthStart(now = new Date()): number {
  return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
}

function payLabel(pay: Pay): string {
  if (pay === 'CASH') return 'Espèces';
  if (pay === 'ORANGE') return 'Orange';
  if (pay === 'MTN') return 'MTN';
  return 'Fidélité';
}

function txLabel(type: Db['txs'][number]['type']): string {
  if (type === 'TICKET_GAMES') return 'Parties';
  if (type === 'TICKET_TIME') return 'Temps';
  return 'Tournoi';
}

function csvCell(value: string): string {
  return /[;"\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function deskShell(db: Db, tab: DeskTab, actions: Actions, banner: HTMLElement | null): HTMLElement {
  const venue = deskVenue(db, actions);
  return el(
    'div',
    { class: 'phone desk' },
    deskTop(db, actions),
    banner,
    venue ? el('p', { class: 'meta desk-venue' }, venue.name) : null,
    deskTabs(tab, actions.go),
    venue
      ? deskPage(db, venue, tab, actions)
      : tab === 'salle'
        ? deskCreate(db, actions)
        : deskNeedHall(actions),
  );
}

function deskNeedHall(actions: Actions): HTMLElement {
  return el(
    'div',
    {},
    el('h1', {}, 'Salle'),
    el('p', { class: 'fine' }, 'Créez d’abord la fiche de la salle. Elle sera visible dans le catalogue.'),
    el(
      'button',
      { class: 'btn primary block', type: 'button', onclick: () => actions.go('#gestion/salle') },
      'Créer la fiche',
    ),
  );
}

function deskTabs(tab: DeskTab, go: (hash: string) => void): HTMLElement {
  const item = (id: DeskTab, label: string, mark: IconName) =>
    el(
      'button',
      {
        type: 'button',
        class: tab === id ? 'on' : '',
        'aria-current': tab === id ? 'page' : false,
        onclick: () => go(`#gestion/${id}`),
      },
      icon(mark),
      label,
    );
  return el(
    'div',
    { class: 'desk-tabs', role: 'tablist', 'aria-label': 'Salle' },
    item('caisse', 'Caisse', 'cash'),
    item('comptes', 'Comptes', 'list'),
    item('salle', 'Salle', 'table'),
    item('tableau', 'Tableau', 'bracket'),
  );
}

function deskPage(db: Db, venue: Venue, tab: DeskTab, actions: Actions): HTMLElement {
  if (tab === 'comptes') return deskAccounts(db, venue, actions);
  if (tab === 'salle') return deskHall(db, venue, actions);
  if (tab === 'tableau') return deskDraw(db, venue, actions);
  return deskTill(db, venue, actions);
}

function deskTill(db: Db, venue: Venue, actions: Actions): HTMLElement {
  const tables = db.tables.filter((table) => table.venueId === venue.id);
  const free = tables.filter((table) => table.status === 'FREE');
  const busy = tables.filter((table) => table.status !== 'FREE');
  const take = (table: Table) => {
    const phone = guestPhone.replace(/\s/g, '');
    if (phone && !/^6\d{8}$/.test(phone)) {
      actions.flash('Numéro camerounais à 9 chiffres, commençant par 6, ou laissez vide.');
      return;
    }
    if (deskPay === 'LOYALTY' && !phone) {
      actions.flash('La fidélité demande un joueur connu.');
      return;
    }
    const known = knownPlayer(db);
    const before = known
      ? (db.loyalty.find((row) => row.venueId === venue.id && row.playerId === known.id)?.rewardsAvailable ??
        0)
      : 0;
    void withMe(
      db,
      actions,
      (token) =>
        sellOnServer(token, venue.id, {
          tableId: table.id,
          payment: deskPay,
          ...(phone ? { playerPhone: phone } : {}),
        }),
      before >= 0 ? 'Encaissé.' : 'Encaissé.',
    ).then(() => {
      const id = knownPlayer(db)?.id;
      if (!id) return;
      const after =
        db.loyalty.find((row) => row.venueId === venue.id && row.playerId === id)?.rewardsAvailable ?? 0;
      if (after > before) actions.flash('Encaissé. Un ticket offert est débloqué.', true);
    });
  };
  return el(
    'div',
    {},
    el('h1', {}, 'Caisse'),
    el(
      'p',
      { class: 'fine' },
      'Un paiement, puis un toucher sur la table libre. Les écritures sont celles du serveur : vider cet appareil ne les efface pas.',
    ),
    el(
      'p',
      { class: 'fine' },
      'Orange et MTN notent le moyen de paiement. Ils ne débitent pas le téléphone. La fidélité est un tampon, pas un débit.',
    ),
    el(
      'div',
      { class: 'pay-row' },
      ...PAYS.map((pay) =>
        el(
          'button',
          {
            class: deskPay === pay.id ? 'pay-btn on' : 'pay-btn',
            type: 'button',
            'aria-pressed': deskPay === pay.id ? 'true' : 'false',
            onclick: () => {
              deskPay = pay.id;
              actions.go(location.hash);
            },
          },
          icon(pay.mark),
          pay.label,
          pay.note ? el('small', {}, pay.note) : null,
        ),
      ),
    ),
    el(
      'label',
      { class: 'field' },
      'Téléphone',
      el('input', {
        id: 'guest-phone',
        type: 'tel',
        inputmode: 'tel',
        placeholder: 'Facultatif',
        'aria-label': 'Téléphone facultatif',
        autocomplete: 'off',
        value: guestPhone,
        oninput: (ev: Event) => {
          guestPhone = (ev.target as HTMLInputElement).value;
          const hint = document.getElementById('loyalty-hint');
          if (hint) hint.textContent = loyaltyHint(db, venue.id);
        },
      }),
    ),
    el('p', { id: 'loyalty-hint', class: 'fine' }, loyaltyHint(db, venue.id)),
    !tables.length ? el('p', { class: 'fine' }, 'Aucune table enregistrée dans cette salle.') : null,
    el('h2', {}, 'Libres'),
    free.length
      ? el(
          'div',
          { class: 'tiles' },
          ...free.map((table) =>
            el(
              'article',
              { class: 'sale' },
              el('div', { class: 'felt' }, icon(table.dimension === 'NORMAL' ? 'ball' : 'stripe')),
              el(
                'div',
                {},
                el('h3', {}, table.name),
                el('p', { class: 'price tnum' }, fcfa(table.unitPrice)),
                el(
                  'p',
                  { class: 'meta' },
                  table.dimension === 'NORMAL'
                    ? `${table.unitQuantity} parties`
                    : `${table.unitQuantity} min`,
                ),
              ),
              el(
                'button',
                { class: 'btn primary block', type: 'button', onclick: () => take(table) },
                'Encaisser',
              ),
            ),
          ),
        )
      : tables.length
        ? el('p', { class: 'fine' }, 'Aucune table libre.')
        : null,
    el('h2', {}, 'En cours'),
    busy.length
      ? el(
          'div',
          {},
          ...busy.map((table) =>
            el(
              'article',
              { class: 'occ' },
              el(
                'div',
                { class: 'between' },
                el(
                  'span',
                  { class: 'who' },
                  icon(table.dimension === 'NORMAL' ? 'ball' : 'stripe'),
                  table.name,
                ),
                el('span', { class: table.expiresAt ? 'status tnum' : 'status' }, statusLabel(table)),
              ),
              el('p', { class: 'meta' }, playerName(db, table.playerId)),
              table.status === 'TOURNAMENT'
                ? null
                : table.dimension === 'NORMAL'
                  ? el(
                      'button',
                      {
                        class: 'btn line',
                        type: 'button',
                        onclick: () => {
                          void withMe(
                            db,
                            actions,
                            (token) => frameOnServer(token, venue.id, table.id),
                            'Partie jouée.',
                          );
                        },
                      },
                      'Partie jouée',
                    )
                  : el(
                      'button',
                      {
                        class: 'btn line',
                        type: 'button',
                        onclick: () => {
                          void withMe(
                            db,
                            actions,
                            (token) => extendOnServer(token, venue.id, table.id, deskPay),
                            `+${table.unitQuantity} min.`,
                          );
                        },
                      },
                      `+${table.unitQuantity} min`,
                    ),
            ),
          ),
        )
      : tables.length
        ? el('p', { class: 'fine' }, 'Aucune table occupée.')
        : null,
  );
}

function periodBlock(title: string, row: ReturnType<typeof totals>): HTMLElement {
  const sum = row.normal + row.twelve + row.fees;
  return el(
    'section',
    { class: 'card stat' },
    el('p', { class: 'kicker' }, title),
    el('b', { class: 'tnum' }, fcfa(sum)),
    sum === 0 ? el('p', { class: 'fine' }, 'Aucune écriture sur cette période.') : null,
    el(
      'p',
      { class: 'meta' },
      `Normales ${fcfa(row.normal)} · 12 pieds ${fcfa(row.twelve)} · Tournois ${fcfa(row.fees)}`,
    ),
    el(
      'p',
      { class: 'meta' },
      `Espèces ${fcfa(row.byPay.CASH)} · Orange ${fcfa(row.byPay.ORANGE)} · MTN ${fcfa(row.byPay.MTN)} · Fidélité ${fcfa(row.byPay.LOYALTY)}`,
    ),
  );
}

function exportCsv(db: Db, venue: Venue, actions: Actions): void {
  const rows = db.txs.filter((tx) => tx.venueId === venue.id);
  if (!rows.length) {
    actions.flash('Aucune écriture à exporter.');
    return;
  }
  const header = 'date;table;type;paiement;montant';
  const lines = rows.map((tx) => {
    const table = db.tables.find((item) => item.id === tx.tableId)?.name ?? '';
    const date = new Date(tx.createdAt).toLocaleString('fr-FR');
    return [date, table, txLabel(tx.type), payLabel(tx.payment), String(tx.amount)].map(csvCell).join(';');
  });
  const blob = new Blob([`\uFEFF${[header, ...lines].join('\n')}`], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'cuesync-caisse.csv';
  link.click();
  URL.revokeObjectURL(link.href);
}

function deskAccounts(db: Db, venue: Venue, actions: Actions): HTMLElement {
  const shift = db.shifts.find((item) => item.venueId === venue.id && item.closedAt == null);
  const expected = shift ? expectedSince(db, venue.id, shift.openedAt) : 0;
  return el(
    'div',
    {},
    el('h1', {}, 'Comptes'),
    el(
      'p',
      { class: 'fine' },
      'Jour, mois et clôture viennent du serveur. Un autre navigateur de cette salle voit les mêmes écritures. Le CSV reste un fichier texte.',
    ),
    el(
      'div',
      { class: 'tiles' },
      periodBlock('Aujourd’hui', totals(db, venue.id, dayStart())),
      periodBlock('Ce mois', totals(db, venue.id, monthStart())),
    ),
    el('h2', {}, 'Service'),
    shift
      ? el(
          'form',
          {
            onsubmit: (ev: Event) => {
              ev.preventDefault();
              const data = new FormData(ev.target as HTMLFormElement);
              const declared = Number(
                String(data.get('declared') ?? '')
                  .replace(',', '.')
                  .trim(),
              );
              if (!Number.isFinite(declared) || declared < 0) {
                actions.flash('Indiquez le montant compté en caisse.');
                return;
              }
              void withMe(
                db,
                actions,
                (token) =>
                  closeService(token, venue.id, Math.round(declared), String(data.get('notes') ?? '').trim()),
                'Service clôturé.',
              );
            },
          },
          el(
            'p',
            { class: 'meta' },
            `Ouvert à ${new Date(shift.openedAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`,
          ),
          el('p', { class: 'big-num tnum' }, fcfa(expected)),
          el('p', { class: 'fine' }, 'Attendu depuis l’ouverture.'),
          el(
            'label',
            { class: 'field' },
            'Montant compté',
            el('input', {
              id: 'shift-declared',
              name: 'declared',
              inputmode: 'decimal',
              placeholder: '0',
              required: true,
            }),
          ),
          el(
            'label',
            { class: 'field' },
            'Note',
            el('input', { id: 'shift-notes', name: 'notes', maxlength: '160', placeholder: 'Facultatif' }),
          ),
          el('button', { class: 'btn primary block', type: 'submit' }, 'Clôturer le service'),
        )
      : el(
          'div',
          { class: 'card' },
          el('p', {}, 'Aucun service ouvert.'),
          el(
            'button',
            {
              class: 'btn primary block',
              type: 'button',
              onclick: () => {
                void withMe(db, actions, (token) => openService(token, venue.id), 'Service ouvert.');
              },
            },
            'Ouvrir le service',
          ),
        ),
    el('h2', {}, 'Export'),
    el('p', { class: 'fine' }, 'Toutes les écritures de cette salle, en CSV.'),
    el(
      'button',
      { class: 'btn line', type: 'button', onclick: () => exportCsv(db, venue, actions) },
      'Exporter le CSV',
    ),
  );
}

function readPlan(data: FormData, actions: Actions) {
  const num = (name: string, fallback: number) => {
    const raw = String(data.get(name) ?? '').trim();
    if (!raw) return fallback;
    const value = Number(raw);
    return Number.isFinite(value) ? Math.trunc(value) : Number.NaN;
  };
  const plan = {
    normalCount: num('normalCount', 1),
    twelveCount: num('twelveCount', 0),
    normalPrice: num('normalPrice', 1000),
    twelvePrice: num('twelvePrice', 2000),
    normalGames: num('normalGames', 3),
    twelveMinutes: num('twelveMinutes', 30),
  };
  const values = Object.values(plan);
  if (values.some((value) => !Number.isFinite(value) || value < 0)) {
    actions.flash('Vérifiez les tables et les prix.');
    return null;
  }
  if (plan.normalCount + plan.twelveCount < 1) {
    actions.flash('Ajoutez au moins une table.');
    return null;
  }
  if (plan.normalCount > 40 || plan.twelveCount > 40 || plan.normalGames < 1 || plan.twelveMinutes < 1) {
    actions.flash('Vérifiez les tables et les prix.');
    return null;
  }
  return plan;
}

function deskCreate(db: Db, actions: Actions): HTMLElement {
  return el(
    'div',
    {},
    el('h1', {}, 'Nouvelle salle'),
    el(
      'p',
      { class: 'fine' },
      'Cette fiche est la vôtre. Elle apparaît dans le catalogue. Laissez l’adresse vide si vous n’en avez pas : elle ne sera pas inventée.',
    ),
    el(
      'form',
      {
        onsubmit: (ev: Event) => {
          ev.preventDefault();
          const data = new FormData(ev.target as HTMLFormElement);
          const name = String(data.get('name') ?? '').trim();
          const city = String(data.get('city') ?? '').trim();
          if (!name || !city) {
            actions.flash('Indiquez le nom et la ville.');
            return;
          }
          const plan = readPlan(data, actions);
          if (!plan) return;
          const address = String(data.get('address') ?? '').trim();
          void withMe(
            db,
            actions,
            (token) =>
              createHall(token, {
                name,
                city,
                neighborhood: String(data.get('neighborhood') ?? '').trim(),
                hours: String(data.get('hours') ?? '').trim(),
                ...(address ? { address } : {}),
                ...(!actions.hereApprox ? { lat: actions.here.lat, lng: actions.here.lng } : {}),
                plan,
              }),
            'Salle créée.',
          );
        },
      },
      el('label', { class: 'field' }, 'Nom', el('input', { name: 'name', maxlength: '80', required: true })),
      el(
        'label',
        { class: 'field' },
        'Ville',
        el('input', { name: 'city', maxlength: '40', required: true }),
      ),
      el('label', { class: 'field' }, 'Quartier', el('input', { name: 'neighborhood', maxlength: '80' })),
      el(
        'label',
        { class: 'field' },
        'Horaires',
        el('input', { name: 'hours', maxlength: '80', placeholder: '14h – minuit' }),
      ),
      el(
        'label',
        { class: 'field' },
        'Adresse, seulement si vous voulez l’afficher',
        el('input', { name: 'address', maxlength: '160' }),
      ),
      el(
        'label',
        { class: 'field' },
        'Tables normales',
        el('input', { name: 'normalCount', type: 'number', min: '0', max: '40', value: '1' }),
      ),
      el(
        'label',
        { class: 'field' },
        'Prix normale (FCFA)',
        el('input', { name: 'normalPrice', type: 'number', min: '0', value: '1000' }),
      ),
      el(
        'label',
        { class: 'field' },
        'Parties par ticket',
        el('input', { name: 'normalGames', type: 'number', min: '1', value: '3' }),
      ),
      el(
        'label',
        { class: 'field' },
        'Tables 12 pieds',
        el('input', { name: 'twelveCount', type: 'number', min: '0', max: '40', value: '0' }),
      ),
      el(
        'label',
        { class: 'field' },
        'Prix 12 pieds (FCFA)',
        el('input', { name: 'twelvePrice', type: 'number', min: '0', value: '2000' }),
      ),
      el(
        'label',
        { class: 'field' },
        'Minutes par ticket',
        el('input', { name: 'twelveMinutes', type: 'number', min: '1', value: '30' }),
      ),
      el('button', { class: 'btn primary block', type: 'submit' }, 'Créer la salle'),
    ),
  );
}

function deskHall(db: Db, venue: Venue, actions: Actions): HTMLElement {
  const tables = db.tables.filter((table) => table.venueId === venue.id);
  const normal = tables.filter((table) => table.dimension === 'NORMAL').length;
  const twelve = tables.filter((table) => table.dimension === 'TWELVE_FEET').length;
  const free = tables.filter((table) => table.status === 'FREE').length;
  const busy = tables.length - free;
  return el(
    'div',
    {},
    el('h1', {}, venue.name),
    el('p', { class: 'meta' }, venue.hours),
    el('p', { class: 'fine' }, `${venue.neighborhood}, ${venue.city}`),
    tables.length
      ? el(
          'div',
          {},
          el(
            'p',
            {},
            `${countWord(normal, 'table normale', 'tables normales')} · ${countWord(twelve, 'table 12 pieds', 'tables 12 pieds')}`,
          ),
          el('p', {}, `${countWord(free, 'libre', 'libres')} · ${countWord(busy, 'occupée', 'occupées')}`),
        )
      : el('p', { class: 'fine' }, 'Aucune table enregistrée.'),
    tables.length
      ? el(
          'div',
          {},
          ...tables.map((table) =>
            el(
              'div',
              { class: 'table-line' },
              el(
                'span',
                { class: 'who' },
                icon(table.dimension === 'NORMAL' ? 'ball' : 'stripe'),
                table.name,
              ),
              el('span', { class: table.expiresAt ? 'status tnum' : 'status' }, statusLabel(table)),
            ),
          ),
        )
      : null,
    el(
      'form',
      {
        class: 'section',
        onsubmit: (ev: Event) => {
          ev.preventDefault();
          const data = new FormData(ev.target as HTMLFormElement);
          const plan = readPlan(data, actions);
          if (!plan) return;
          void withMe(
            db,
            actions,
            (token) =>
              saveHall(token, venue.id, {
                name: String(data.get('name') ?? '').trim(),
                city: String(data.get('city') ?? '').trim(),
                hours: String(data.get('hours') ?? '').trim(),
                neighborhood: String(data.get('neighborhood') ?? '').trim(),
                liveUrl: String(data.get('liveUrl') ?? '').trim(),
                liveOn: data.get('liveOn') != null,
                plan,
              }),
            'Salle enregistrée.',
          );
        },
      },
      el('h2', {}, 'Fiche'),
      el(
        'label',
        { class: 'field' },
        'Nom',
        el('input', { name: 'name', value: venue.name, maxlength: '80', required: true }),
      ),
      el(
        'label',
        { class: 'field' },
        'Ville',
        el('input', { name: 'city', value: venue.city, maxlength: '40', required: true }),
      ),
      el(
        'label',
        { class: 'field' },
        'Horaires',
        el('input', { name: 'hours', value: venue.hours, maxlength: '80' }),
      ),
      el(
        'label',
        { class: 'field' },
        'Quartier',
        el('input', { name: 'neighborhood', value: venue.neighborhood, maxlength: '80' }),
      ),
      el(
        'label',
        { class: 'field' },
        'Tables normales',
        el('input', {
          name: 'normalCount',
          type: 'number',
          min: '0',
          max: '40',
          value: String(normal),
        }),
      ),
      el(
        'label',
        { class: 'field' },
        'Prix normale (FCFA)',
        el('input', {
          name: 'normalPrice',
          type: 'number',
          min: '0',
          value: String(tables.find((table) => table.dimension === 'NORMAL')?.unitPrice ?? 1000),
        }),
      ),
      el(
        'label',
        { class: 'field' },
        'Parties par ticket',
        el('input', {
          name: 'normalGames',
          type: 'number',
          min: '1',
          value: String(tables.find((table) => table.dimension === 'NORMAL')?.unitQuantity ?? 3),
        }),
      ),
      el(
        'label',
        { class: 'field' },
        'Tables 12 pieds',
        el('input', {
          name: 'twelveCount',
          type: 'number',
          min: '0',
          max: '40',
          value: String(twelve),
        }),
      ),
      el(
        'label',
        { class: 'field' },
        'Prix 12 pieds (FCFA)',
        el('input', {
          name: 'twelvePrice',
          type: 'number',
          min: '0',
          value: String(tables.find((table) => table.dimension === 'TWELVE_FEET')?.unitPrice ?? 2000),
        }),
      ),
      el(
        'label',
        { class: 'field' },
        'Minutes par ticket',
        el('input', {
          name: 'twelveMinutes',
          type: 'number',
          min: '1',
          value: String(tables.find((table) => table.dimension === 'TWELVE_FEET')?.unitQuantity ?? 30),
        }),
      ),
      el(
        'label',
        { class: 'field' },
        'Lien du direct',
        el('input', { name: 'liveUrl', type: 'url', value: venue.liveUrl, placeholder: 'https://' }),
      ),
      el(
        'label',
        { class: 'check' },
        el('input', { type: 'checkbox', name: 'liveOn', checked: venue.liveOn === true }),
        'Direct en cours',
      ),
      el(
        'p',
        { class: 'fine' },
        'Les joueurs voient « Live en cours » seulement si le direct est allumé et que le lien est Facebook, YouTube ou TikTok.',
      ),
      el('button', { class: 'btn primary block', type: 'submit' }, 'Enregistrer la salle'),
    ),
  );
}

function venueBoard(db: Db, venueId: string) {
  const mine = db.tournaments.filter((tournament) => tournament.venueId === venueId);
  return mine.find((tournament) => tournament.status !== 'COMPLETED') ?? mine[mine.length - 1];
}

function deskDraw(db: Db, venue: Venue, actions: Actions): HTMLElement {
  const tournament = venueBoard(db, venue.id);
  const matches = tournament ? db.matches.filter((match) => match.tournamentId === tournament.id) : [];
  const applyCount = (raw: string, force: boolean) => {
    const typed = typedDrawCount(raw);
    if (typed == null && !force) return;
    const before = drawCount;
    resizeDrawNames(typed ?? Number(raw));
    if (drawCount !== before) actions.commit();
  };
  const draw = () => {
    const names = enteredNames(drawNames);
    if (names.length < 2) {
      actions.flash('Entrez au moins deux noms.');
      return;
    }
    void withMe(db, actions, (token) => drawOnServer(token, venue.id, names), 'Tableau tiré.');
  };
  const onWin = (match: TMatch, winnerId: string) => {
    if (!tournament || tournament.status === 'COMPLETED') return;
    void withMe(
      db,
      actions,
      (token) => winOnServer(token, venue.id, match.id, winnerId),
      'Vainqueur enregistré.',
    );
  };
  return el(
    'div',
    {},
    el('h1', {}, 'Tableau'),
    el('p', { class: 'fine' }, 'Entrez les noms, puis tirez le tableau. Élimination directe seulement.'),
    el(
      'p',
      { class: 'fine' },
      'Le lien joueur ne contient pas de numéro de téléphone. Le classement reste non officiel.',
    ),
    tournament?.publicId
      ? el(
          'p',
          { class: 'meta' },
          `Lien : ${location.origin}${location.pathname}#tableau/${tournament.publicId}`,
        )
      : null,
    el(
      'div',
      {},
      el(
        'label',
        { class: 'field' },
        'Nombre de joueurs',
        el('input', {
          type: 'number',
          min: String(DRAW_MIN),
          max: String(DRAW_MAX),
          inputmode: 'numeric',
          value: String(drawCount),
          oninput: (ev: Event) => applyCount((ev.target as HTMLInputElement).value, false),
          onchange: (ev: Event) => applyCount((ev.target as HTMLInputElement).value, true),
        }),
      ),
      ...drawNames.map((name, index) =>
        el(
          'label',
          { class: 'field' },
          `Joueur ${index + 1}`,
          el('input', {
            type: 'text',
            id: `draw-name-${index}`,
            value: name,
            maxlength: '40',
            autocomplete: 'off',
            placeholder: 'Nom',
            oninput: (ev: Event) => {
              drawNames[index] = (ev.target as HTMLInputElement).value;
            },
          }),
        ),
      ),
      el('button', { class: 'btn primary block', type: 'button', onclick: draw }, 'Tirer le tableau'),
    ),
    tournament
      ? el(
          'article',
          { class: 'poster' },
          el('h2', {}, tournament.title),
          el(
            'p',
            { class: 'meta' },
            `${tournament.startDate} · ${tournament.status === 'COMPLETED' ? 'Terminé' : 'En cours'} · ${countWord(playersIn(matches), 'joueur', 'joueurs')}`,
          ),
          bracketTree(db, matches, tournament.status !== 'COMPLETED', onWin),
        )
      : el(
          'div',
          { class: 'card' },
          el('p', {}, 'Pas encore de tableau.'),
          el('p', { class: 'fine' }, 'Le tirage apparaît ici, puis dans l’espace joueur.'),
        ),
  );
}

function hallLive(venue: { liveUrl: string; liveOn?: boolean }): HTMLElement | null {
  const live = venueOnAir(venue);
  if (!live) return null;
  const name = live === 'tiktok' ? 'TikTok' : live === 'youtube' ? 'YouTube' : 'Facebook';
  return el(
    'a',
    { class: 'ext', href: venue.liveUrl, target: '_blank', rel: 'noopener noreferrer' },
    `Live en cours · ${name}`,
  );
}
