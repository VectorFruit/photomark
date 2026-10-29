import type { ModelMarkProvider } from './modelMarks';

/**
 * COOLPIX P950 as a model-mark provider — see modelMarks.ts for the contract.
 *
 * The mark is the official "COOLPIX P950" wordmark shipped as static SVG
 * variants under /logos/ (the -b/-w ink convention shared with brand logos),
 * so loading is a plain image load with no runtime recoloring. Other COOLPIX
 * models are not claimed here and keep the typeset text fallback via the
 * Nikon provider.
 */

const imageCache: Map<string, HTMLImageElement> = new Map();

function isCoolpixP950(make?: string, model?: string): boolean {
  const text = `${make || ''} ${model || ''}`.toUpperCase().replace(/[\s_-]+/g, '');
  return text.includes('COOLPIX') && text.includes('P950');
}

export const coolpixModelMarkProvider: ModelMarkProvider = {
  id: 'coolpix',
  matches: (make, model) => isCoolpixP950(make, model),
  load: (model, make, isDarkTheme) => loadCoolpixModelMarkImage(model, make, isDarkTheme),
};

async function loadCoolpixModelMarkImage(
  rawModel?: string,
  rawMake?: string,
  isDarkTheme: boolean = false
): Promise<HTMLImageElement | null> {
  if (!isCoolpixP950(rawMake, rawModel)) return null;

  // Dark chrome needs the light ink wordmark, light chrome the dark ink —
  // the same variant rule the brand logos follow.
  const url = isDarkTheme ? '/logos/coolpix-p950-w.svg' : '/logos/coolpix-p950-b.svg';
  if (imageCache.has(url)) {
    return imageCache.get(url)!;
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      imageCache.set(url, img);
      resolve(img);
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}
