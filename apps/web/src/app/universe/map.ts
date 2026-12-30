import type { UniverseItem, UniverseLegend } from '@cinesphere/shared';
import { apiClient } from '../../lib/api-client';

export interface Layout {
  legend: UniverseLegend;
  items: UniverseItem[];
}

export async function loadLayout(signal: AbortSignal): Promise<Layout> {
  const legend = await apiClient.universeLegend(signal);
  const items: UniverseItem[] = [];
  const seen = new Set<string>();
  let total: number | undefined;
  for (let page = 1; ; page++) {
    const data = await apiClient.universePage(legend.version, page, signal);
    total ??= data.total;
    if (
      data.version !== legend.version ||
      data.page !== page ||
      data.total !== total ||
      !Number.isInteger(total) ||
      total < 0 ||
      total > 10000 ||
      data.items.length !== Math.min(500, total - items.length)
    )
      throw new Error('Layout changed during loading');
    for (const p of data.items) {
      if (seen.has(p.id) || !Number.isFinite(p.x) || !Number.isFinite(p.y))
        throw new Error('Invalid map point');
      seen.add(p.id);
      items.push(p);
    }
    if (items.length === total) return { legend, items };
  }
}

export interface Camera {
  x: number;
  y: number;
  scale: number;
}

export function fit(items: UniverseItem[], width: number, height: number): Camera {
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (const p of items) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  if (!items.length) return { x: 0, y: 0, scale: 1 };
  const scale = Math.min(
    Math.max(1, width - 76) / (maxX - minX || 1),
    Math.max(1, height - 96) / (maxY - minY || 1),
  );
  return { scale, x: (width - (minX + maxX) * scale) / 2, y: (height - (minY + maxY) * scale) / 2 };
}

export function zoom(camera: Camera, x: number, y: number, factor: number, base: number): Camera {
  const scale = Math.max(base / 2, Math.min(base * 128, camera.scale * factor));
  return {
    scale,
    x: x + ((camera.x - x) * scale) / camera.scale,
    y: y + ((camera.y - y) * scale) / camera.scale,
  };
}

export function nearest(
  items: UniverseItem[],
  camera: Camera,
  x: number,
  y: number,
  radius: number,
): UniverseItem | undefined {
  let best = radius * radius,
    hit: UniverseItem | undefined;
  for (const item of items) {
    const d =
      (item.x * camera.scale + camera.x - x) ** 2 + (item.y * camera.scale + camera.y - y) ** 2;
    if (d < best) {
      best = d;
      hit = item;
    }
  }
  return hit;
}
