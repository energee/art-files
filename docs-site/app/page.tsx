import type { Metadata } from 'next';
import Link from 'next/link';
import { basePath, docsRoute, getSiteUrl } from '@/lib/shared';

export const metadata: Metadata = {
  alternates: { canonical: getSiteUrl(`${docsRoute}/`) },
  robots: { index: false, follow: true },
};

export default function Page() {
  return (
    <main id="nd-page" className="p-8">
      <meta httpEquiv="refresh" content={`0;url=${basePath}${docsRoute}/`} />
      <Link href={docsRoute}>Open the Captiva user guide</Link>
    </main>
  );
}
