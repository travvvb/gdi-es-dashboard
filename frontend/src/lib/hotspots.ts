/**
 * MyFireWatch hotspot raster analysis.
 *
 * The backend renders Landgate's WMS layer as a transparent PNG over the 100 km
 * YKDD bbox. The browser clips it to the true range ring and, in the same pass,
 * locates coloured hotspot pixels so the alert engine can raise a 60 km warning
 * without a vector hotspot feed.
 */
import type { Bbox } from './geo';
import { circlePolygon, haversineKm, SCOPE_RADIUS_KM, YKDD } from './geo';
import type { LatLon } from './geo';

export interface HotspotCluster extends LatLon {
  /** Distance from YKDD, kilometres. */
  km: number;
  /** Number of coloured source pixels in the cluster. */
  pixels: number;
  /** Overlay fetch/render timestamp (ISO). Source has no per-hotspot detection timestamp. */
  detectedAt?: string | null;
}

export interface HotspotOverlay {
  /** Data URL of the raster clipped to the 100 km ring. */
  url: string;
  clusters: HotspotCluster[];
}

function mercatorY(lat: number): number {
  return Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
}

/** Hot pixels use an opaque red/orange/yellow ramp; drop basemap grey. */
function isHotPixel(r: number, g: number, b: number, a: number): boolean {
  if (a < 96) return false;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  // Yellow is a valid fire-ramp colour, so red only has to match green,
  // while blue stays clearly suppressed to reject neutral imagery.
  return r >= 140 && r >= g * 0.98 && r >= b * 1.3 && max - min >= 40;
}

interface Cell {
  n: number;
  sx: number;
  sy: number;
}

function clusterPixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  channels: number
): Array<{ x: number; y: number; n: number }> {
  const cellSize = 40;
  const margin = 10;
  const cells = new Map<string, Cell>();

  for (let y = margin; y < height - margin; y += 1) {
    for (let x = margin; x < width - margin; x += 1) {
      const index = (y * width + x) * channels;
      if (!isHotPixel(data[index], data[index + 1], data[index + 2], data[index + 3] ?? 255)) {
        continue;
      }
      const key = `${Math.floor(x / cellSize)},${Math.floor(y / cellSize)}`;
      const cell = cells.get(key) ?? { n: 0, sx: 0, sy: 0 };
      cell.n += 1;
      cell.sx += x;
      cell.sy += y;
      cells.set(key, cell);
    }
  }

  return [...cells.values()]
    .filter((cell) => cell.n >= 2)
    .map((cell) => ({ x: cell.sx / cell.n, y: cell.sy / cell.n, n: cell.n }));
}

function mergeNearby(
  clusters: HotspotCluster[],
  thresholdKm = 12
): HotspotCluster[] {
  const merged: HotspotCluster[] = [];
  for (const cluster of clusters.slice().sort((a, b) => b.pixels - a.pixels)) {
    const near = merged.find(
      (candidate) =>
        haversineKm(cluster, candidate) <= thresholdKm
    );
    if (!near) {
      merged.push(cluster);
      continue;
    }
    const total = near.pixels + cluster.pixels;
    near.lat = (near.lat * near.pixels + cluster.lat * cluster.pixels) / total;
    near.lon = (near.lon * near.pixels + cluster.lon * cluster.pixels) / total;
    near.pixels = total;
    near.km = haversineKm(YKDD, near);
  }
  return merged;
}

export async function renderHotspotOverlay(
  blob: Blob,
  bbox: Bbox,
  detectedAt: string | null = null
): Promise<HotspotOverlay> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Hotspot image decode failed'));
      img.src = objectUrl;
    });

    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height) throw new Error('Hotspot image is empty');

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable');
    ctx.drawImage(image, 0, 0);

    const pixels = ctx.getImageData(0, 0, width, height);
    const top = mercatorY(bbox.north);
    const bottom = mercatorY(bbox.south);

    const pixelToLatLon = (x: number, y: number): LatLon => {
      const lon = bbox.west + (x / width) * (bbox.east - bbox.west);
      const merc = top - (y / height) * (top - bottom);
      const lat = (Math.atan(Math.sinh(merc)) * 180) / Math.PI;
      return { lat, lon };
    };

    const clusters = mergeNearby(
      clusterPixels(pixels.data, width, height, pixels.data.length / (width * height)).map(
        (point) => {
          const latLon = pixelToLatLon(point.x, point.y);
          return {
            ...latLon,
            km: haversineKm(YKDD, latLon),
            pixels: point.n,
            detectedAt,
          };
        }
      )
    )
      .filter((cluster) => cluster.km <= SCOPE_RADIUS_KM)
      .sort((a, b) => a.km - b.km);

    // Clip the overlay to the true 100 km ring by masking the alpha channel.
    const project = ([lon, lat]: [number, number]): [number, number] => [
      ((lon - bbox.west) / (bbox.east - bbox.west)) * width,
      ((top - mercatorY(lat)) / (top - bottom)) * height,
    ];
    const ring = circlePolygon(YKDD, SCOPE_RADIUS_KM, 256)
      .coordinates[0] as [number, number][];

    ctx.globalCompositeOperation = 'destination-in';
    ctx.beginPath();
    ring.forEach((position, index) => {
      const [x, y] = project(position);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    return { url: canvas.toDataURL('image/png'), clusters };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
