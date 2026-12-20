// Serves /robots.txt: the whole guide is public, and it points crawlers at the sitemap.
import type { MetadataRoute } from 'next';
import { basePath, getSiteUrl } from '@/lib/shared';

export const dynamic = 'force-static';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: `${basePath}/` },
    sitemap: getSiteUrl('/sitemap.xml'),
  };
}
