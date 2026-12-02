const NS = 'http://www.w3.org/2000/svg';

export type IconName =
  | 'pin'
  | 'person'
  | 'bracket'
  | 'federation'
  | 'cash'
  | 'orange'
  | 'mtn'
  | 'gift'
  | 'table'
  | 'ball'
  | 'stripe'
  | 'clock'
  | 'list';

/** Line icons, currentColor, 24 viewBox. Decorative: aria-hidden. */
export function icon(name: IconName): SVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'ico');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  for (const part of parts(name)) svg.append(part);
  return svg;
}

function path(d: string, fill = false): SVGPathElement {
  const node = document.createElementNS(NS, 'path');
  node.setAttribute('d', d);
  if (fill) {
    node.setAttribute('fill', 'currentColor');
    node.setAttribute('stroke', 'none');
  }
  return node;
}

function circle(cx: number, cy: number, r: number, fill = false): SVGCircleElement {
  const node = document.createElementNS(NS, 'circle');
  node.setAttribute('cx', String(cx));
  node.setAttribute('cy', String(cy));
  node.setAttribute('r', String(r));
  if (fill) {
    node.setAttribute('fill', 'currentColor');
    node.setAttribute('stroke', 'none');
  }
  return node;
}

function line(x1: number, y1: number, x2: number, y2: number): SVGLineElement {
  const node = document.createElementNS(NS, 'line');
  node.setAttribute('x1', String(x1));
  node.setAttribute('y1', String(y1));
  node.setAttribute('x2', String(x2));
  node.setAttribute('y2', String(y2));
  return node;
}

function rect(x: number, y: number, w: number, h: number, rx = 0): SVGRectElement {
  const node = document.createElementNS(NS, 'rect');
  node.setAttribute('x', String(x));
  node.setAttribute('y', String(y));
  node.setAttribute('width', String(w));
  node.setAttribute('height', String(h));
  node.setAttribute('rx', String(rx));
  return node;
}

function parts(name: IconName): SVGElement[] {
  switch (name) {
    case 'pin':
      return [path('M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z'), circle(12, 10, 2.2)];
    case 'person':
      return [circle(12, 8, 3), path('M5 19c1.4-3 3.8-4.5 7-4.5S17.6 16 19 19')];
    case 'bracket':
      return [
        rect(3, 3, 6, 4, 1),
        rect(3, 10, 6, 4, 1),
        rect(3, 17, 6, 4, 1),
        rect(13, 6.5, 6, 4, 1),
        rect(13, 14, 6, 4, 1),
        path('M9 5h2v4H9M9 12h2v2H9M9 19h2v-3H9M11 8.5H13M11 16H13'),
      ];
    case 'federation':
      return [path('M12 3l2.2 4.6L19 8.4l-3.5 3.4.8 4.8L12 14.4 7.7 16.6l.8-4.8L5 8.4l4.8-.8L12 3z')];
    case 'cash':
      return [rect(3, 6, 18, 12, 2), circle(12, 12, 2.4), path('M6 9.5h.01M18 14.5h.01')];
    case 'orange':
      return [circle(12, 12, 7.5, true)];
    case 'mtn':
      return [path('M4 17V7l8 7 8-7v10')];
    case 'gift':
      return [rect(4, 11, 16, 9, 1.5), path('M12 11v9M4 14.5h16M12 11c-2 0-3.5-2-2.2-3.4S12 8.2 12 11c0-2.8 2.6-3.6 3.8-2.4S14 11 12 11')];
    case 'table':
      return [
        rect(3, 6, 18, 12, 2),
        circle(5, 8, 1.1, true),
        circle(12, 7.2, 1.1, true),
        circle(19, 8, 1.1, true),
        circle(5, 16, 1.1, true),
        circle(12, 16.8, 1.1, true),
        circle(19, 16, 1.1, true),
      ];
    case 'ball':
      return [circle(12, 12, 7.5, true)];
    case 'stripe':
      return [circle(12, 12, 8), path('M4.8 12h14.4')];
    case 'clock':
      return [circle(12, 12, 8), path('M12 8v4.5l3 2')];
    case 'list':
      return [path('M8 7h12M8 12h12M8 17h12'), circle(4.5, 7, 1, true), circle(4.5, 12, 1, true), circle(4.5, 17, 1, true)];
  }
}
