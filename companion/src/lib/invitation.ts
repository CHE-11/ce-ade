export function invitation(value: string, origin: string) {
  try {
    const url = new URL(value);
    if (url.origin !== origin || url.pathname !== "/" || url.search || url.username || url.password) return "";
    const token = new URLSearchParams(url.hash.slice(1)).get("pair") ?? "";
    return /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(token) ? token : "";
  } catch {
    return "";
  }
}

// Fallback for cameras without BarcodeDetector. Connect draws a black, upright
// version 6-L or 9-L symbol with mask zero and two equal interleaved blocks.
// Keep the white margin inside the guide so we can measure the module grid.
export function readConnectFrame({ width, height, data }: ImageData) {
  const dark = (x: number, y: number) => data[(y * width + x) * 4 + 1] < 128;
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!dark(x, y)) continue;
      left = Math.min(x, left);
      right = Math.max(x, right);
      top = Math.min(y, top);
      bottom = Math.max(y, bottom);
    }
  }
  const w = right - left + 1, h = bottom - top + 1;
  if (w < 100 || Math.abs(w - h) > w * 0.12) return "";
  for (const size of [41, 53]) {
    const large = size === 53;
    const half = large ? 116 : 68;
    const words = new Uint8Array(half * 2);
    let i = 0, up = true;
    for (let col = size - 1; col > 0 && i < words.length * 8; col -= 2) {
      if (col === 6) col--;
      for (let row = 0; row < size; row++) {
        const y = up ? size - 1 - row : row;
        for (let x = col; x >= col - 1; x--) {
          if (x === 6 || y === 6 || (x < 9 && y < 9) ||
              (x >= size - 8 && y < 9) || (y >= size - 8 && x < 9)) continue;
          if (large && ((x >= size - 11 && y < 6) || (y >= size - 11 && x < 6))) continue;
          const alignment = (v: number) => Math.abs(v - size + 7) <= 2 || (large && Math.abs(v - 26) <= 2);
          if ((alignment(x) && alignment(y)) ||
              (large && ((Math.abs(x - 26) <= 2 && Math.abs(y - 6) <= 2) ||
                         (Math.abs(y - 26) <= 2 && Math.abs(x - 6) <= 2)))) continue;
          const pixel = dark(left + Math.floor((x + .5) * w / size), top + Math.floor((y + .5) * h / size));
          const index = (i >> 4) + ((i & 8) ? half : 0);
          if (i < words.length * 8 && pixel !== ((x + y) % 2 === 0)) words[index] |= 128 >> (i % 8);
          i++;
        }
      }
      up = !up;
    }
    const count = ((words[0] & 15) << 4) | (words[1] >> 4);
    if (words[0] >> 4 !== 4 || count > words.length - 2) continue;
    const bytes = Uint8Array.from({ length: count }, (_, n) => (words[n + 1] << 4) | (words[n + 2] >> 4));
    const url = new TextDecoder().decode(bytes);
    if (/^https?:\/\/.+\/#pair=/.test(url)) return url;
  }
  return "";
}
