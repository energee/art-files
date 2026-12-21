// Serves /sitemap.xml: one absolute URL per guide page.
import type { MetadataRoute } from 'next';
import { getSiteUrl } from '@/lib/shared';
import { source } from '@/lib/source';

export const dynamic = 'force-static';

export default function sitemap(): MetadataRoute.Sitemap {
  return source.getPages().map((page) => ({ url: getSiteUrl(`${page.url}/`) }));
}
