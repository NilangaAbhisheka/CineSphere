import { Application, Sprite, Texture } from 'pixi.js';
import type { UniverseItem } from '@cinesphere/shared';
import { fit, nearest, zoom, type Layout } from './map';

export interface Scene {
  visible: UniverseItem[];
  matches: Set<string> | null;
  selected?: UniverseItem;
  overlay: boolean;
}

export interface MapControls {
  update: (scene: Scene) => void;
  zoomBy: (factor: number) => void;
  reset: () => void;
  dispose: () => void;
}

export async function mountMap(
  host: HTMLDivElement,
  layout: Layout,
  onSelect: (item: UniverseItem) => void,
  onHover: (item?: UniverseItem) => void,
): Promise<MapControls> {
  const app = new Application();
  await app.init({
    backgroundAlpha: 0,
    autoStart: false,
    autoDensity: true,
    resolution: Math.min(devicePixelRatio, 2),
    preference: 'webgl',
  });
  const canvas = app.canvas;
  host.appendChild(canvas);
  canvas.style.touchAction = 'none';
  canvas.style.cursor = 'grab';
  canvas.setAttribute('aria-hidden', 'true');
  // Shared, tintable circle textures keep the scene in one sprite batch.
  function texture(ring: boolean): Texture {
    const c = document.createElement('canvas');
    c.width = c.height = 48;
    const ctx = c.getContext('2d')!;
    ctx.beginPath();
    ctx.arc(24, 24, ring ? 20 : 23, 0, Math.PI * 2);
    ctx.fillStyle = ctx.strokeStyle = 'white';
    ctx.lineWidth = 4;
    if (ring) ctx.stroke();
    else ctx.fill();
    return Texture.from(c);
  }
  const dot = texture(false),
    ring = texture(true);
  const colours = new Map(layout.legend.clusters.map((c) => [c.number, c.colour]));
  const points = layout.items.map((item) => {
    const sprite = new Sprite(dot);
    sprite.anchor.set(0.5);
    sprite.tint = colours.get(item.cluster ?? 0) ?? layout.legend.noise.colour;
    app.stage.addChild(sprite);
    return { item, sprite };
  });
  const marks = new Map<string, Sprite>();
  for (const { item } of points) {
    if (!item.libraryStatus) continue;
    const mark = new Sprite(ring);
    mark.anchor.set(0.5);
    mark.tint = '#67e8f9';
    marks.set(item.id, mark);
    app.stage.addChild(mark);
  }
  const focus = new Sprite(ring);
  focus.anchor.set(0.5);
  app.stage.addChild(focus);
  let scene: Scene = { visible: layout.items, overlay: false, matches: null };
  let camera = fit(layout.items, 1, 1),
    base = 1,
    frame = 0;
  const render = (): void => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const size = Math.min(14, 6 * Math.sqrt(camera.scale / base));
      for (const { item, sprite } of points) {
        if (!sprite.visible) continue;
        sprite.position.set(item.x * camera.scale + camera.x, item.y * camera.scale + camera.y);
        const d = size * (scene.matches?.has(item.id) ? 1.65 : item.cluster === null ? 0.68 : 1);
        sprite.width = sprite.height = d;
        const mark = marks.get(item.id);
        if (mark?.visible) {
          mark.position.copyFrom(sprite.position);
          mark.width = mark.height = d + 8;
        }
      }
      const p = scene.selected;
      focus.visible = !!p;
      if (p) {
        focus.position.set(p.x * camera.scale + camera.x, p.y * camera.scale + camera.y);
        focus.width = focus.height = size + 18;
      }
      app.render();
    });
  };
  const reset = (): void => {
    camera = fit(layout.items, app.screen.width, app.screen.height);
    base = camera.scale;
    onHover();
    render();
  };
  const resize = new ResizeObserver(() => {
    app.renderer.resize(Math.max(1, host.clientWidth), Math.max(1, host.clientHeight));
    reset();
  });
  resize.observe(host);
  const update = (next: Scene): void => {
    const changed = next.selected !== scene.selected;
    scene = next;
    const shown = new Set(next.visible);
    for (const { item, sprite } of points) {
      sprite.visible = shown.has(item);
      sprite.alpha =
        scene.matches && !scene.matches.has(item.id) ? 0.09 : item.cluster === null ? 0.68 : 1;
      const mark = marks.get(item.id);
      if (mark) {
        mark.visible = sprite.visible && scene.overlay;
        mark.alpha = sprite.alpha;
      }
    }
    if (changed && scene.selected) {
      const scale = Math.max(camera.scale, base * 3);
      camera = {
        scale,
        x: app.screen.width / 2 - scene.selected.x * scale,
        y: app.screen.height / 2 - scene.selected.y * scale,
      };
    }
    onHover();
    render();
  };
  function zoomBy(factor: number, x = app.screen.width / 2, y = app.screen.height / 2): void {
    camera = zoom(camera, x, y, factor, base);
    onHover();
    render();
  }
  canvas.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      zoomBy(Math.exp(-Math.sign(event.deltaY) * 0.2), event.offsetX, event.offsetY);
    },
    { passive: false },
  );
  let drag:
    | { id: number; x: number; y: number; startX: number; startY: number; moved: boolean }
    | undefined;
  function hit(e: PointerEvent): UniverseItem | undefined {
    return nearest(
      scene.visible,
      camera,
      e.offsetX,
      e.offsetY,
      e.pointerType === 'touch' ? 16 : 10,
    );
  }
  canvas.onpointerdown = (e) => {
    if (drag || e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    drag = {
      id: e.pointerId,
      x: e.offsetX,
      y: e.offsetY,
      startX: e.offsetX,
      startY: e.offsetY,
      moved: false,
    };
    canvas.style.cursor = 'grabbing';
    onHover();
  };
  canvas.onpointermove = (e) => {
    if (!drag) {
      const p = hit(e);
      canvas.style.cursor = p ? 'pointer' : 'grab';
      onHover(p);
      return;
    }
    if (e.pointerId !== drag.id) return;
    drag.moved ||= Math.hypot(e.offsetX - drag.startX, e.offsetY - drag.startY) > 4;
    if (!drag.moved) return;
    camera.x += e.offsetX - drag.x;
    camera.y += e.offsetY - drag.y;
    drag.x = e.offsetX;
    drag.y = e.offsetY;
    render();
  };
  canvas.onpointerup = (e) => {
    if (drag?.id !== e.pointerId) return;
    const p = !drag.moved && hit(e);
    if (p) onSelect(p);
  };
  canvas.onlostpointercapture = () => {
    drag = undefined;
    canvas.style.cursor = 'grab';
  };
  canvas.onpointerleave = () => onHover();
  return {
    update,
    zoomBy,
    reset,
    dispose() {
      resize.disconnect();
      cancelAnimationFrame(frame);
      app.destroy(true, { children: true });
      dot.destroy(true);
      ring.destroy(true);
    },
  };
}
