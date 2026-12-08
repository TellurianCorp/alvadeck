import { useMemo } from "react";
import QRCode from "qrcode";
import { AlvaAppIconGroup } from "./BrandMark";

export const SHARE_ORIGIN = "https://www.alvanista.com";

/**
 * The app icon's share of the QR's side (Alvanista spec D11): 17.6% of the
 * full viewBox stays under 22% of the symbol from QR version 4 up.
 */
export const BRANDED_QR_ICON_FRACTION = 0.176;
export const BRANDED_QR_MARGIN = 4;

/** Canonical GamerCard share URL (exact same encoding as alvanista.com). */
export function buildGamerCardUrl(username: string, fallbackId = ""): string {
  const clean = username.trim();
  if (clean) {
    return `${SHARE_ORIGIN}/u/${encodeURIComponent(clean)}`;
  }
  return `alvanista://${fallbackId.trim()}`;
}

export interface BrandedQrModel {
  total: number;
  symbolSize: number;
  iconSize: number;
  iconOffset: number;
  pathD: string;
}

/**
 * Generates an ECC-H QR SVG path with a 4-module quiet zone and the center
 * modules under the Alvanista app icon cleanly excavated.
 */
export function buildBrandedQrModel(value: string): BrandedQrModel {
  const qr = QRCode.create(value, { errorCorrectionLevel: "H" });
  const n = qr.modules.size;
  const total = n + BRANDED_QR_MARGIN * 2;
  const iconSize = total * BRANDED_QR_ICON_FRACTION;
  const iconOffset = (total - iconSize) / 2;

  // Excavate every module cell overlapping the center icon box (in symbol coordinates)
  const holeStart = Math.floor(iconOffset - BRANDED_QR_MARGIN);
  const holeEnd = Math.ceil(iconOffset + iconSize - BRANDED_QR_MARGIN);

  const commands: string[] = [];
  for (let row = 0; row < n; row++) {
    let col = 0;
    while (col < n) {
      const inHole = row >= holeStart && row < holeEnd && col >= holeStart && col < holeEnd;
      if (inHole || !qr.modules.get(row, col)) {
        col++;
        continue;
      }
      const startCol = col;
      while (col < n) {
        const nextInHole = row >= holeStart && row < holeEnd && col >= holeStart && col < holeEnd;
        if (nextInHole || !qr.modules.get(row, col)) break;
        col++;
      }
      const runLen = col - startCol;
      const x = startCol + BRANDED_QR_MARGIN;
      const y = row + BRANDED_QR_MARGIN;
      commands.push(`M${x} ${y}h${runLen}v1H${x}z`);
    }
  }

  return {
    total,
    symbolSize: n,
    iconSize,
    iconOffset,
    pathD: commands.join(""),
  };
}

interface BrandedQRProps {
  value: string;
  size?: number;
  title?: string;
}

/**
 * Alvanista GamerCard BrandedQR (spec D11):
 * - Error correction level H
 * - 4-module quiet zone
 * - #121212 modules on a #FFFFFF plate in every theme
 * - Alvanista app icon centered with modules beneath excavated
 */
export function BrandedQR({ value, size = 168, title }: BrandedQRProps) {
  const model = useMemo(() => buildBrandedQrModel(value), [value]);

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${model.total} ${model.total}`}
      role="img"
      aria-label={title ?? value}
      style={{ display: "block", borderRadius: 8 }}
    >
      {title && <title>{title}</title>}
      <rect width={model.total} height={model.total} fill="#FFFFFF" />
      <path fill="#121212" d={model.pathD} shapeRendering="crispEdges" />
      <AlvaAppIconGroup x={model.iconOffset} y={model.iconOffset} size={model.iconSize} />
    </svg>
  );
}
