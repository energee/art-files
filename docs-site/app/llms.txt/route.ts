import { source } from '@/lib/source';
import { getSiteUrl } from '@/lib/shared';
import { llms } from 'fumadocs-core/source';

export const dynamic = 'force-static';

export async function GET() {
  const index = await llms(source).index();
  return new Response(
    index.replaceAll(/\]\((\/[^)]*)\)/g, (_match, path: string) =>
      `](${getSiteUrl(`${path}/`)})`,
    ),
  );
}
