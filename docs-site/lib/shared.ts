export const appName = 'Captiva';
export const basePath = process.env.NEXT_PUBLIC_BASE_PATH!;
export const docsRoute = '/docs';
export const docsImageRoute = '/og/docs';
export const docsContentRoute = '/llms.mdx/docs';

export const githubRepoUrl = 'https://github.com/energee/art-files';

const siteUrl = process.env.SITE_URL ?? 'https://energ.ee';

export function getSiteUrl(path: string): string {
  return new URL(`${basePath}${path}`, siteUrl).toString();
}
