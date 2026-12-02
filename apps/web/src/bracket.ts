import { playerName, type Db, type TMatch } from './domain';
import { el } from './dom';

const BOX_W = 168;
const BOX_H = 58;
const COL = 56;
const ROW = 18;
const LABEL = 28;

export function bracketTree(
  db: Db,
  matches: TMatch[],
  interactive: boolean,
  onWin: (match: TMatch, playerId: string) => void,
): HTMLElement {
  if (!matches.length) return el('p', { class: 'fine' }, 'Pas encore de tableau.');
  const rounds = Math.max(...matches.map((m) => m.round));
  const first = matches.filter((m) => m.round === 1).sort((a, b) => a.order - b.order);
  const unit = BOX_H + ROW;
  const height = Math.max(BOX_H, first.length * unit - ROW) + LABEL;
  const width = rounds * BOX_W + (rounds - 1) * COL;

  const place = (round: number, order: number) => {
    const span = unit * 2 ** (round - 1);
    return {
      x: (round - 1) * (BOX_W + COL),
      y: LABEL + order * span + (span - BOX_H) / 2,
    };
  };

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'bracket-lines');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('aria-hidden', 'true');
  for (const match of matches) {
    const next = matches.find((m) => m.round === match.round + 1 && m.order === Math.floor(match.order / 2));
    if (!next) continue;
    const from = place(match.round, match.order);
    const to = place(next.round, next.order);
    const x1 = from.x + BOX_W;
    const y1 = from.y + BOX_H / 2;
    const x2 = to.x;
    const y2 = to.y + BOX_H / 2;
    const mid = x1 + COL / 2;
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    line.setAttribute('d', `M${x1} ${y1}H${mid}V${y2}H${x2}`);
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', '#141414');
    line.setAttribute('stroke-width', '1.5');
    svg.append(line);
  }

  const board = el('div', { class: 'bracket', style: `width:${width}px;height:${height}px` });
  board.append(svg);
  for (let round = 1; round <= rounds; round++) {
    const count = matches.filter((m) => m.round === round).length;
    const head = place(round, 0);
    board.append(
      el(
        'p',
        { class: 'round-label', style: `left:${head.x}px;top:0` },
        roundName(count),
      ),
    );
  }
  for (const match of matches) {
    const { x, y } = place(match.round, match.order);
    board.append(matchBox(db, match, x, y, interactive, onWin));
  }

  return el(
    'div',
    { class: 'bracket-scroll' },
    el('div', { class: 'bracket-pad', style: `width:${width}px` }, board),
  );
}

function roundName(matchesInRound: number): string {
  if (matchesInRound === 1) return 'Finale';
  if (matchesInRound === 2) return 'Demies';
  if (matchesInRound === 4) return 'Quarts';
  if (matchesInRound === 8) return '8e';
  return `${matchesInRound * 2}`;
}

function matchBox(
  db: Db,
  match: TMatch,
  x: number,
  y: number,
  interactive: boolean,
  onWin: (match: TMatch, playerId: string) => void,
): HTMLElement {
  return el(
    'div',
    { class: 'bmatch', style: `left:${x}px;top:${y}px;width:${BOX_W}px;height:${BOX_H}px` },
    slot(db, match, match.player1Id, interactive, onWin),
    slot(db, match, match.player2Id, interactive, onWin),
  );
}

function slot(
  db: Db,
  match: TMatch,
  playerId: string | null,
  interactive: boolean,
  onWin: (match: TMatch, playerId: string) => void,
): HTMLElement {
  const label = playerId ? playerName(db, playerId) : 'Exempt';
  const won = Boolean(playerId && match.winnerId === playerId);
  const ready = interactive && match.status === 'READY' && Boolean(playerId);
  const className = won ? 'bslot win' : 'bslot';
  if (!ready || !playerId) return el('div', { class: className }, label);
  return el(
    'button',
    {
      class: className,
      type: 'button',
      onclick: () => onWin(match, playerId),
    },
    label,
  );
}
