import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  closeShift,
  createVenue,
  drawBoard,
  emptyBook,
  extendTime,
  hallView,
  openShift,
  playFrame,
  publicBoard,
  publicHalls,
  refreshCover,
  resizeTables,
  sell,
  settleTables,
  winMatch,
  type Book,
  type HallBook,
  type Pay,
  type Player,
  type PublicBoard,
  type TablePlan,
  type Venue,
} from './ledger';
import { DUMMY, hashPassword, verifyPassword } from './passwords';

export interface AccountRec {
  id: string;
  phone: string;
  playerId: string;
  venueId: string | null;
  salt: string;
  hash: string;
  createdAt: number;
}

interface SessionRec {
  hash: string;
  accountId: string;
  createdAt: number;
}

export interface ComptoirState {
  accounts: AccountRec[];
  sessions: SessionRec[];
  book: Book;
}

export interface PublicAccount {
  id: string;
  phone: string;
  playerId: string;
  venueId: string | null;
}

export interface Me {
  account: PublicAccount;
  player: Player;
  loyalty: Book['loyalty'];
  activeTables: Book['tables'];
  relatedVenues: Venue[];
  cahier: HallBook | null;
}

export type Result<T> = { ok: true; value: T } | { ok: false; status: number; message: string };

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function fail(status: number, message: string): Result<never> {
  return { ok: false, status, message };
}

export class ComptoirStore {
  protected accounts: AccountRec[] = [];
  protected sessions: SessionRec[] = [];
  protected book: Book = emptyBook();

  constructor(private readonly file?: string) {}

  async load(): Promise<void> {
    if (!this.file) return;
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8')) as ComptoirState;
      this.accounts = parsed.accounts ?? [];
      this.sessions = parsed.sessions ?? [];
      this.book = parsed.book ?? emptyBook();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
  }

  protected async save(): Promise<void> {
    if (!this.file) return;
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    const payload = this.exportState();
    await writeFile(tmp, JSON.stringify(payload));
    await rename(tmp, this.file);
  }

  exportState(): ComptoirState {
    return { accounts: this.accounts, sessions: this.sessions, book: this.book };
  }

  protected importState(state: ComptoirState): void {
    this.accounts = state.accounts;
    this.sessions = state.sessions;
    this.book = state.book;
  }

  async beginRequest(_requestId: string): Promise<void> {}

  async commitRequest(_requestId: string): Promise<void> {}

  async rollbackRequest(_requestId: string): Promise<void> {}

  async ready(): Promise<boolean> {
    return true;
  }

  private touch(): void {
    settleTables(this.book);
  }

  private publicAccount(account: AccountRec): PublicAccount {
    return { id: account.id, phone: account.phone, playerId: account.playerId, venueId: account.venueId };
  }

  private playerOf(account: AccountRec): Player | undefined {
    return this.book.players.find((item) => item.id === account.playerId);
  }

  me(account: AccountRec): Me {
    this.touch();
    const player = this.playerOf(account);
    const loyalty = this.book.loyalty.filter((item) => item.playerId === account.playerId);
    const activeTables = this.book.tables.filter(
      (item) => item.playerId === account.playerId && item.status !== 'FREE',
    );
    const venueIds = new Set<string>([
      ...loyalty.map((item) => item.venueId),
      ...activeTables.map((item) => item.venueId),
      ...(account.venueId ? [account.venueId] : []),
    ]);
    return {
      account: this.publicAccount(account),
      player: player ?? {
        id: account.playerId,
        phone: account.phone,
        fullName: account.phone,
        nickname: account.phone,
        city: '',
        region: '',
        fecabiLicense: '',
        isVerifiedPro: false,
      },
      loyalty,
      activeTables,
      relatedVenues: this.book.venues.filter((item) => venueIds.has(item.id)).map((item) => ({ ...item, sample: false })),
      cahier: account.venueId ? hallView(this.book, account.venueId, account.playerId) : null,
    };
  }

  accountForToken(token: string): AccountRec | undefined {
    const hash = tokenHash(token);
    const session = this.sessions.find((item) => item.hash === hash);
    if (!session) return undefined;
    return this.accounts.find((item) => item.id === session.accountId);
  }

  async register(phone: string, password: string): Promise<Result<{ token: string } & Me>> {
    if (this.accounts.some((item) => item.phone === phone)) {
      return fail(409, 'Ce numéro a déjà un compte. Connectez-vous.');
    }
    const { salt, hash } = await hashPassword(password);
    const player: Player = {
      id: `p-${randomUUID().slice(0, 8)}`,
      phone,
      fullName: phone,
      nickname: phone,
      city: '',
      region: '',
      fecabiLicense: '',
      isVerifiedPro: false,
    };
    const account: AccountRec = {
      id: randomUUID(),
      phone,
      playerId: player.id,
      venueId: null,
      salt,
      hash,
      createdAt: Date.now(),
    };
    this.book.players.push(player);
    this.accounts.push(account);
    const token = this.issue(account.id);
    await this.save();
    return { ok: true, value: { token, ...this.me(account) } };
  }

  async login(phone: string, password: string): Promise<Result<{ token: string } & Me>> {
    const account = this.accounts.find((item) => item.phone === phone);
    const ok = await verifyPassword(password, account ?? DUMMY);
    if (!account || !ok) return fail(401, 'Téléphone ou mot de passe incorrect.');
    const token = this.issue(account.id);
    await this.save();
    return { ok: true, value: { token, ...this.me(account) } };
  }

  private issue(accountId: string): string {
    const token = randomBytes(32).toString('hex');
    this.sessions.push({ hash: tokenHash(token), accountId, createdAt: Date.now() });
    return token;
  }

  async revoke(token: string): Promise<void> {
    const hash = tokenHash(token);
    const before = this.sessions.length;
    this.sessions = this.sessions.filter((item) => item.hash !== hash);
    if (this.sessions.length !== before) await this.save();
  }

  async updatePlayer(
    account: AccountRec,
    patch: { nickname?: string; fullName?: string; city?: string; region?: string; fecabiLicense?: string },
  ): Promise<Result<Me>> {
    const player = this.playerOf(account);
    if (!player) return fail(404, 'Joueur introuvable.');
    if (patch.nickname != null) player.nickname = patch.nickname;
    if (patch.fullName != null) player.fullName = patch.fullName;
    if (patch.city != null) player.city = patch.city;
    if (patch.region != null) player.region = patch.region;
    if (patch.fecabiLicense != null) player.fecabiLicense = patch.fecabiLicense;
    player.isVerifiedPro = false;
    await this.save();
    return { ok: true, value: this.me(account) };
  }

  listPublic(): { venue: Venue; tables: Book['tables'] }[] {
    this.touch();
    return publicHalls(this.book);
  }

  board(code: string): PublicBoard | null {
    this.touch();
    return publicBoard(this.book, code);
  }

  async createHall(
    account: AccountRec,
    input: Parameters<typeof createVenue>[2],
  ): Promise<Result<Me>> {
    if (account.venueId) return fail(409, 'Ce compte a déjà une salle.');
    const created = createVenue(this.book, account.id, input);
    if (!created.ok) return fail(400, created.message);
    account.venueId = created.venue.id;
    await this.save();
    return { ok: true, value: this.me(account) };
  }

  private owned(account: AccountRec, venueId: string): Venue | undefined {
    return this.book.venues.find((item) => item.id === venueId && item.ownerId === account.id);
  }

  async patchHall(
    account: AccountRec,
    venueId: string,
    patch: {
      name?: string;
      city?: string;
      region?: string;
      neighborhood?: string;
      hours?: string;
      liveUrl?: string;
      liveOn?: boolean;
      address?: string;
      phone?: string;
      plan?: TablePlan;
    },
  ): Promise<Result<Me>> {
    const venue = this.owned(account, venueId);
    if (!venue) return fail(404, 'Salle introuvable.');
    if (patch.name != null) venue.name = patch.name;
    if (patch.city != null) venue.city = patch.city;
    if (patch.region != null) venue.region = patch.region;
    if (patch.neighborhood != null) venue.neighborhood = patch.neighborhood;
    if (patch.hours != null) venue.hours = patch.hours;
    if (patch.liveUrl != null) venue.liveUrl = patch.liveUrl;
    if (patch.liveOn != null) venue.liveOn = patch.liveOn;
    if (patch.address != null) {
      if (patch.address) venue.address = patch.address;
      else delete venue.address;
    }
    if (patch.phone != null) {
      if (patch.phone) venue.phone = patch.phone;
      else delete venue.phone;
    }
    if (patch.plan) {
      const sized = resizeTables(this.book, venue.id, patch.plan);
      if (!sized.ok) return fail(400, sized.message);
      refreshCover(this.book, venue);
    }
    await this.save();
    return { ok: true, value: this.me(account) };
  }

  private playerIdForPhone(phone: string): Result<string | null> {
    if (!phone) return { ok: true, value: null };
    const player = this.book.players.find((item) => item.phone === phone);
    if (!player) return fail(404, 'Aucun joueur pour ce numéro. Laissez vide pour une vente au comptoir.');
    return { ok: true, value: player.id };
  }

  async sellTicket(
    account: AccountRec,
    venueId: string,
    input: { tableId: string; payment: Pay; playerPhone: string },
  ): Promise<Result<Me>> {
    if (!this.owned(account, venueId)) return fail(404, 'Salle introuvable.');
    this.touch();
    const player = this.playerIdForPhone(input.playerPhone);
    if (!player.ok) return player;
    if (input.payment === 'LOYALTY' && !player.value) {
      return fail(400, 'La fidélité demande un joueur connu.');
    }
    const sold = sell(this.book, {
      venueId,
      tableId: input.tableId,
      playerId: player.value,
      payment: input.payment,
    });
    if (!sold.ok) return fail(409, sold.message);
    await this.save();
    return { ok: true, value: this.me(account) };
  }

  async markFrame(account: AccountRec, venueId: string, tableId: string): Promise<Result<Me>> {
    if (!this.owned(account, venueId)) return fail(404, 'Salle introuvable.');
    const played = playFrame(this.book, venueId, tableId);
    if (!played.ok) return fail(409, played.message);
    await this.save();
    return { ok: true, value: this.me(account) };
  }

  async prolong(
    account: AccountRec,
    venueId: string,
    tableId: string,
    payment: Pay,
  ): Promise<Result<Me>> {
    if (!this.owned(account, venueId)) return fail(404, 'Salle introuvable.');
    const extended = extendTime(this.book, venueId, tableId, payment);
    if (!extended.ok) return fail(409, extended.message);
    await this.save();
    return { ok: true, value: this.me(account) };
  }

  async openService(account: AccountRec, venueId: string): Promise<Result<Me>> {
    if (!this.owned(account, venueId)) return fail(404, 'Salle introuvable.');
    openShift(this.book, venueId);
    await this.save();
    return { ok: true, value: this.me(account) };
  }

  async closeService(
    account: AccountRec,
    venueId: string,
    declared: number,
    notes: string,
  ): Promise<Result<Me>> {
    if (!this.owned(account, venueId)) return fail(404, 'Salle introuvable.');
    const closed = closeShift(this.book, venueId, declared, notes);
    if (!closed.ok) return fail(409, closed.message);
    await this.save();
    return { ok: true, value: this.me(account) };
  }

  async draw(account: AccountRec, venueId: string, names: string[]): Promise<Result<Me>> {
    const venue = this.owned(account, venueId);
    if (!venue) return fail(404, 'Salle introuvable.');
    const drawn = drawBoard(this.book, venue, names);
    if (!drawn.ok) return fail(400, drawn.message);
    await this.save();
    return { ok: true, value: this.me(account) };
  }

  async winner(account: AccountRec, venueId: string, matchId: string, winnerId: string): Promise<Result<Me>> {
    if (!this.owned(account, venueId)) return fail(404, 'Salle introuvable.');
    const won = winMatch(this.book, venueId, matchId, winnerId);
    if (!won.ok) return fail(409, won.message);
    await this.save();
    return { ok: true, value: this.me(account) };
  }
}
