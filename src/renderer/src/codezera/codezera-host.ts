import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

/**
 * Whether this window's host runs Codezera's own features (PMS, SFTP, Ckit, which read this
 * computer's files and credentials): the desktop app, or the Zerux shell, whose host answers
 * `codezera.invoke`. Other web clients and paired windows reach a host without them.
 */
export function codezeraHostFeaturesAvailable(): boolean {
  if (isPairedWebClientWindow()) {
    return false
  }
  return !isWebClientLocation() || ('__ZERUX__' in window && window.__ZERUX__ === true)
}
