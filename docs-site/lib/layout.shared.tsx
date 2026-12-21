import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
import { appName, basePath, docsRoute, githubRepoUrl } from './shared';

export const baseOptions: BaseLayoutProps = {
  nav: {
    url: docsRoute,
    title: (
      <>
        <img src={`${basePath}/logo.png`} alt="" width={24} height={24} />
        {appName}
      </>
    ),
  },
  githubUrl: githubRepoUrl,
};
