/**
 * Company glyphs drawn on the map markers and the Wrapped podiums.
 * Each is SVG markup for a 24×24 viewBox, white on the company colour
 * (COMPANY_COLORS in office-locations.ts).
 */
import type { DestinationCompany } from "./database.types";

/**
 * Company logo SVG paths (simple, recognisable glyphs).
 * Rendered inside a 24×24 white circle with the company brand color bg.
 */
export const COMPANY_ICON_SVGS: Record<DestinationCompany, string> = {
  netflix: `<text x="12" y="17" font-family="Arial,sans-serif" font-weight="900" font-size="16" fill="white" text-anchor="middle">N</text>`,
  google: `<text x="12" y="17" font-family="Arial,sans-serif" font-weight="900" font-size="16" fill="white" text-anchor="middle">G</text>`,
  apple: `<text x="12" y="17" font-family="Arial,sans-serif" font-size="16" fill="white" text-anchor="middle">&#xf8ff;</text>`,
  meta: `<text x="12" y="17" font-family="Arial,sans-serif" font-weight="900" font-size="14" fill="white" text-anchor="middle">M</text>`,
  nvidia: `<text x="12" y="17" font-family="Arial,sans-serif" font-weight="900" font-size="12" fill="white" text-anchor="middle">NV</text>`,
  stanford: `<text x="12" y="17" font-family="Arial,sans-serif" font-weight="900" font-size="16" fill="white" text-anchor="middle">S</text>`,
  tesla: `<text x="12" y="17" font-family="Arial,sans-serif" font-weight="900" font-size="16" fill="white" text-anchor="middle">T</text>`,
};
