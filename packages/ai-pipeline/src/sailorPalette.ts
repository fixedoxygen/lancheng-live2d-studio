/**
 * Semantic color classifiers for anime sailor-uniform clean-plate refinement.
 * Extracted from decomposer.ts to separate reusable palette rules from core geometry.
 */
export function isSailorCreamCollar(r: number, g: number, b: number): boolean {
  const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
  return r >= b + 4 && lum >= 0.48 && r - g <= 28 && r - b <= 38;
}

export function isSailorNavyLapel(r: number, g: number, b: number): boolean {
  const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
  return b >= r + 6 && r < 115 && lum < 0.48 && (g - r <= 9 || lum < 0.32);
}

export function isShoulderBackHairLeak(r: number, g: number, b: number): boolean {
  const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
  return lum > 0.48 && !(b - g >= 10 && lum < 0.56) && ((g >= r + 6 && b >= r + 6) || (lum > 0.72 && Math.abs(b - r) <= 10));
}
