import type { AppEnvironment } from './environment.model';
import { environment as pages } from './environment.github-pages';

/** Explicit browser validation only. Never selected by the public deployment. */
export const environment: AppEnvironment = {
  ...pages,
  backupValidation: true,
  dropboxSync: {
    ...pages.dropboxSync,
    webPilot: true,
  },
};
