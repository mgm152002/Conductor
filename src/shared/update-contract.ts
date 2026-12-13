import { z } from 'zod';

// Compatible releases use signed bundles. Full desktop upgrades use the DMG.
export interface UpdateStatus {
  currentVersion: string;
  target?: 'cloud' | 'desktop';
  kind?: 'patch' | 'full';
  downloadBytes?: number;
  /** Newest published version, when the check succeeded. */
  latestVersion?: string;
  updateAvailable: boolean;
  /** Release notes (markdown) of the newest version. */
  notes?: string;
  /** Release page, for manual download. */
  releaseUrl?: string;
  /** Why an update cannot be installed in place (dev build, read-only install…). */
  installBlockedReason?: string;
}

export const UPDATE_SCHEMAS = {
  'update.check': z.void(),
  'update.install': z.void(),
} as const;

export interface UpdateBridge {
  check(): Promise<UpdateStatus>;
  /** Downloads the update, then quits and relaunches the app on the new version. */
  install(): Promise<void>;
}
