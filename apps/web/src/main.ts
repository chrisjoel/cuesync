import './styles.css';
import {
  applyMe,
  applyPublicHalls,
  loadDb,
  refreshFecabiNews,
  saveDb,
  tickTables,
  upsertPlayer,
  type Account,
  type Db,
} from './domain';
import {
  ApiError,
  loadBoard,
  loadCatalog,
  loadMe,
  logoutAccount,
  readBoardCache,
  readPublicCache,
  readToken,
  writeBoardCache,
  writePublicCache,
  writeToken,
  type PublicBoard,
} from './remote';
import { canonicalHash, parseFace, shell, type Actions } from './screens';

const app = document.getElementById('app')!;
const db: Db = loadDb();
let message = '';
let ok = false;
let rank: Actions['rank'] = 'national';
let catalogQuery = '';
let nearMe = true;
let here = { lat: 3.8667, lng: 11.5167 };
let hereApprox = false;
let fecabi: Actions['fecabi'] = 'idle';
let fecabiMessage = '';
let account: Account | null = null;
let catalogOffline = false;
let catalogCached = false;
let accountOffline = false;
let board: PublicBoard | null = null;
let boardOffline = false;
let boardCode: string | null = null;

const cachedHalls = readPublicCache();
if (cachedHalls?.length) {
  applyPublicHalls(db, cachedHalls);
  catalogCached = true;
}

function refreshFecabi(manual = false): void {
  if (fecabi === 'loading') return;
  fecabi = 'loading';
  draw();
  void refreshFecabiNews().then((result) => {
    if (result.posts) {
      fecabi = 'live';
      fecabiMessage = '';
      db.news = result.posts;
      saveDb(db);
      if (manual) {
        message = 'Annonces FECABI mises à jour.';
        ok = true;
      }
    } else {
      fecabi = 'down';
      fecabiMessage = result.message;
      if (manual) {
        message = result.message;
        ok = false;
      }
    }
    draw();
  });
}

function face() {
  return parseFace(location.hash);
}

function commit(): void {
  saveDb(db);
  draw();
}

function draw(): void {
  const prev = document.activeElement;
  const restoreField =
    (prev instanceof HTMLInputElement || prev instanceof HTMLTextAreaElement) && prev.id
      ? { id: prev.id, start: prev.selectionStart, end: prev.selectionEnd }
      : null;
  const actions: Actions = {
    go: (hash) => {
      message = '';
      if (location.hash !== hash) location.hash = hash;
      else draw();
    },
    commit,
    account,
    signIn: (next) => {
      account = next;
      accountOffline = false;
      message = '';
      ok = false;
      saveDb(db);
      draw();
    },
    signOut: () => {
      const token = readToken();
      writeToken(null);
      account = null;
      accountOffline = false;
      message = '';
      ok = false;
      draw();
      if (token) void logoutAccount(token).catch(() => undefined);
    },
    flash: (text, good = false) => {
      message = text;
      ok = good;
      draw();
    },
    here,
    hereApprox,
    message,
    ok,
    rank,
    setRank: (next) => {
      rank = next;
      draw();
    },
    catalogQuery,
    setCatalogQuery: (query) => {
      catalogQuery = query;
      draw();
    },
    nearMe,
    setNearMe: (on) => {
      nearMe = on;
      draw();
    },
    fecabi,
    fecabiMessage,
    refreshFecabi: () => refreshFecabi(true),
    catalogOffline,
    catalogCached,
    accountOffline,
    board: boardCode && board?.tournament.publicId === boardCode ? board : null,
    boardOffline,
  };
  painted = viewSignature();
  app.replaceChildren(shell(db, face(), actions));
  if (!restoreField) return;
  const input = document.getElementById(restoreField.id);
  if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) return;
  input.focus();
  const start = restoreField.start ?? input.value.length;
  const end = restoreField.end ?? start;
  input.setSelectionRange(start, end);
}

function fieldFocused(): boolean {
  const node = document.activeElement;
  return (
    node instanceof HTMLInputElement ||
    node instanceof HTMLTextAreaElement ||
    node instanceof HTMLSelectElement
  );
}

function viewSignature(): string {
  return JSON.stringify({
    account: account?.id ?? '',
    venue: account?.venueId ?? '',
    txs: db.txs.map((tx) => tx.id).join(','),
    tables: db.tables.map((table) => `${table.id}:${table.status}:${table.expiresAt ?? ''}`).join(','),
    halls: db.venues.map((venue) => `${venue.id}:${venue.name}:${venue.hours}`).join(','),
    catalogOffline,
    catalogCached,
    accountOffline,
    board: board?.tournament.publicId ?? '',
    boardStatus: board?.tournament.status ?? '',
    boardOffline,
    message,
  });
}

let syncing = false;
let painted = '';

async function syncShared(): Promise<void> {
  if (syncing) return;
  syncing = true;
  try {
    const current = face();
    if (current.name === 'tableau') {
      boardCode = current.code;
      if (!current.code) board = null;
      else {
        try {
          const next = await loadBoard(current.code);
          board = next;
          boardOffline = false;
          writeBoardCache(next);
          for (const person of next.players) {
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
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) {
            board = null;
            boardOffline = false;
            message = error.message;
            ok = false;
          } else {
            board = readBoardCache(current.code);
            boardOffline = true;
          }
        }
      }
    }
    try {
      const halls = await loadCatalog();
      applyPublicHalls(db, halls, readToken() ? account?.venueId : null);
      writePublicCache(halls);
      catalogOffline = false;
      catalogCached = halls.length > 0;
    } catch {
      const cached = readPublicCache();
      if (cached?.length) {
        applyPublicHalls(db, cached, account?.venueId);
        catalogCached = true;
      } else {
        catalogCached = false;
      }
      catalogOffline = true;
    }
    const token = readToken();
    if (!token) {
      account = null;
      accountOffline = false;
    } else {
      try {
        const me = await loadMe(token);
        applyMe(db, me);
        account = me.account;
        accountOffline = false;
      } catch (error) {
        account = null;
        if (error instanceof ApiError && error.status === 401) {
          writeToken(null);
          accountOffline = false;
        } else {
          accountOffline = true;
        }
      }
    }
    if (!fieldFocused() && viewSignature() !== painted) draw();
  } finally {
    syncing = false;
  }
}

function land(): void {
  if (!location.hash) {
    history.replaceState(null, '', '#autour');
    return;
  }
  const next = canonicalHash(location.hash);
  if (next && next !== location.hash) history.replaceState(null, '', next);
}

addEventListener('hashchange', () => {
  message = '';
  const next = canonicalHash(location.hash);
  if (next && next !== location.hash) history.replaceState(null, '', next);
  draw();
  void syncShared();
  if (face().name === 'actus' && fecabi === 'idle') refreshFecabi();
});

function locate(): void {
  if (!navigator.geolocation) {
    hereApprox = true;
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      hereApprox = false;
      const name = face().name;
      if (name === 'autour' || name === 'salle') draw();
    },
    () => {
      hereApprox = true;
      const name = face().name;
      if (name === 'autour' || name === 'salle') draw();
    },
    { maximumAge: 120_000, timeout: 8_000 },
  );
}

setInterval(() => {
  const alerts = tickTables(db);
  if (alerts.length) {
    saveDb(db);
    if (face().name === 'gestion') {
      message = `Fin imminente : ${alerts.map((t) => t.name).join(', ')}`;
      ok = false;
      beep();
    }
    draw();
    return;
  }
  const current = face();
  const showClock =
    current.name === 'profil' ||
    current.name === 'salle' ||
    (current.name === 'gestion' && current.tab === 'caisse');
  if (showClock && db.tables.some((t) => t.expiresAt && t.status !== 'FREE')) draw();
}, 1000);

function beep(): void {
  const Ctx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return;
  const ctx = new Ctx();
  const osc = ctx.createOscillator();
  osc.frequency.value = 880;
  osc.connect(ctx.destination);
  osc.start();
  osc.stop(ctx.currentTime + 0.18);
}

land();
locate();
draw();
void syncShared();
setInterval(() => void syncShared(), 5_000);
if (face().name === 'actus' && fecabi === 'idle') refreshFecabi();
