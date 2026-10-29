import { nikonModelMarkProvider } from './nikonTypography';
import { coolpixModelMarkProvider } from './coolpixModelMark';

/**
 * Model marks are the small official model badges some brands print on their
 * camera bodies (Nikon's D5600 and Z 6II, and whatever else gets added later).
 *
 * A provider owns one brand: it claims a camera and renders its mark as an SVG
 * image. The rest of the renderer only ever asks "is there a mark for this
 * camera?" — a provider that cannot build one returns null and the label falls
 * back to typeset text. Adding a brand therefore means adding one provider plus
 * its own lazily loaded glyph data; no template has to change.
 */
export interface ModelMarkProvider {
  id: string;
  /** Claim this camera. brandId is the brand the user pinned, if any. */
  matches(make: string | undefined, model: string | undefined, brandId?: string | null): boolean;
  /** Draw the mark, or null to fall back to typeset text. */
  load(model: string, make: string, isDarkTheme: boolean): Promise<HTMLImageElement | null>;
  /** Optional clean-up of the model string for the text fallback. */
  formatModelText?(model: string): string;
}

/** Registered brands. First match wins, so claims must stay disjoint: the
 *  COOLPIX provider must sit ahead of the Nikon one, which claims every Nikon
 *  camera but can only draw D/Z bodies (other COOLPIX fall through to it and
 *  return null → typeset text). */
const PROVIDERS: ModelMarkProvider[] = [coolpixModelMarkProvider, nikonModelMarkProvider];

function providerFor(
  make?: string,
  model?: string,
  brandId?: string | null
): ModelMarkProvider | null {
  return PROVIDERS.find((provider) => provider.matches(make, model, brandId)) || null;
}

/** Does any provider claim this camera? Gate this before loading anything. */
export function hasModelMark(brandId: string | null, make?: string, model?: string): boolean {
  return providerFor(make, model, brandId) !== null;
}

/** The camera's model mark, or null when the brand is unknown or cannot draw it. */
export async function loadModelMark(
  brandId: string | null,
  make: string | undefined,
  model: string | undefined,
  isDarkTheme: boolean
): Promise<HTMLImageElement | null> {
  const provider = providerFor(make, model, brandId);
  if (!provider) return null;
  return provider.load(model || '', make || '', isDarkTheme);
}

/** Corporate words that say nothing on a label. */
const BRAND_SUFFIX = /(\s+(CORPORATION|CORP\.?|INCORPORATED|INC\.?|LTD\.?|CO\.?|GMBH|AG|IMAGING|OPTICAL|PRECISION))+$/i;

function brandTokens(make?: string): string[] {
  if (!make) return [];
  return make
    .toUpperCase()
    .replace(BRAND_SUFFIX, '')
    .split(/[\s,._-]+/)
    .filter((token) => token.length > 1);
}

/**
 * The typeset stand-in for a model mark: upper-cased the way the printed marks
 * are, with the corporate tail dropped and — when the brand wordmark already
 * sits next to it — a duplicated brand prefix removed, so a Canon EOS R5 does
 * not read "Canon   CANON EOS R5".
 */
export function modelMarkText(
  make: string | undefined,
  model: string | undefined,
  brandShown: boolean
): string {
  const raw = (model || make || '').trim();
  if (!raw) return '';
  const provider = providerFor(make, model, null);
  const formatted = provider && provider.formatModelText ? provider.formatModelText(raw) : raw;
  const tokens = formatted.replace(/\s+/g, ' ').trim().toUpperCase().split(' ');

  if (brandShown) {
    const brand = brandTokens(make);
    while (tokens.length > 1 && brand.includes(tokens[0])) tokens.shift();
  }
  const text = tokens.join(' ');
  return text.replace(BRAND_SUFFIX, '').trim() || text;
}
