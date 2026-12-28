import { app } from 'electron'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import type { QuitAndInstallAdmission } from '../../../shared/updater/update-status-types'
import type { UpdaterCollaborators } from '../updater-collaborators'
import { withInstallFailureCause } from './install-failure-message'
import { releaseSessionsForInstaller } from './updater-installer-session-release'
import type { UpdateInstallTrigger } from './updater-state'
import {
  canReplaceBundle,
  downloadUnsignedMacUpdate,
  getRunningAppBundlePath,
  isUnsignedMacApp,
  launchUnsignedMacSwap
} from '../codezera-unsigned-mac-update'

/** Codezera: routes download/install through a self-managed bundle swap on unsigned macOS builds. */
class UpdaterUnsignedMac {
  private unsignedMacDownload: Promise<void> | null = null
  private unsignedMacStaged: { version: string; appPath: string } | null = null

  constructor(private readonly updater: UpdaterCollaborators) {}

  downloadUpdate(automatic = false): void {
    if (this.unsignedMacDownload || this.updater.handoff.isInProgress) {
      return
    }
    const { status, available } = this.updater
    const version =
      status.current.state === 'available'
        ? status.current.version
        : status.current.state === 'error' && available.isInstallable()
          ? available.version
          : null
    if (!version) {
      return
    }
    available.beginDownload(version, automatic)
    this.unsignedMacDownload = this.runUnsignedMacDownload(version).finally(() => {
      this.unsignedMacDownload = null
    })
  }

  private async runUnsignedMacDownload(version: string): Promise<void> {
    const { status, downloads } = this.updater
    recordUpdaterLifecycle('codezera_unsigned_mac_download_started', { version })
    status.send({ state: 'downloading', percent: 0, version })
    try {
      const appPath = await downloadUnsignedMacUpdate(version, (percent) =>
        status.send({ state: 'downloading', percent, version })
      )
      this.unsignedMacStaged = { version, appPath }
      downloads.publishProgress({ state: 'downloaded', version })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      recordUpdaterLifecycle(
        'codezera_unsigned_mac_download_failed',
        { version },
        { level: 'warn', message }
      )
      status.sendError(`Could not download Codezera ${version}: ${message}`)
    }
  }

  quitAndInstall(
    trigger: UpdateInstallTrigger = 'manual',
    isCurrentTeamRestart?: () => boolean
  ): QuitAndInstallAdmission {
    const { status, handoff, preparation } = this.updater
    if (handoff.isInProgress) {
      return { accepted: true, deferred: true }
    }
    const staged = this.unsignedMacStaged
    if (!staged) {
      status.notifyWindow('updater:quitAndInstallAborted')
      return { accepted: false, reason: 'version-mismatch' }
    }
    if (isCurrentTeamRestart && !isCurrentTeamRestart()) {
      preparation.cancelAutomaticInstall(staged.version)
      status.notifyWindow('updater:quitAndInstallAborted')
      return { accepted: false, reason: 'team-policy' }
    }
    if (!preparation.canProceed(staged.version, trigger)) {
      return { accepted: false, reason: 'team-policy' }
    }
    void this.runUnsignedMacInstall(staged)
    return { accepted: true }
  }

  private async runUnsignedMacInstall(staged: { version: string; appPath: string }): Promise<void> {
    const { check, status, handoff, preparation, requiredRestart } = this.updater
    const target = getRunningAppBundlePath()
    if (!(await canReplaceBundle(target))) {
      status.notifyWindow('updater:quitAndInstallAborted')
      requiredRestart.sendInstallFailure({
        state: 'error',
        message: `Codezera cannot replace itself in ${target}. Download ${staged.version} from thezera.net and install it manually.`,
        version: staged.version
      })
      return
    }
    check.stop()
    // Blocks dock re-activation of the old bundle while the swap runs.
    handoff.begin()
    status.send({ state: 'downloaded', version: staged.version, installing: true }, { force: true })
    try {
      await preparation.runBeforeQuitCleanup()
      await launchUnsignedMacSwap(staged.appPath, target)
    } catch (error) {
      handoff.reset()
      status.notifyWindow('updater:quitAndInstallAborted')
      requiredRestart.sendInstallFailure({
        state: 'error',
        message: withInstallFailureCause('Could not start the update.', error),
        version: staged.version
      })
      return
    }
    recordUpdaterLifecycle('codezera_unsigned_mac_swap_launched', { version: staged.version })
    // The swap script now waits for this process; mirror the native path's commit + exit watchdog.
    handoff.commit()
    releaseSessionsForInstaller()
    app.quit()
  }
}

/** Hooks unsigned macOS bundle-swap download/install onto the updater collaborators. */
export function installUnsignedMacHooks(updater: UpdaterCollaborators): UpdaterCollaborators {
  const unsignedMac = new UpdaterUnsignedMac(updater)
  const originalDownload = updater.downloads.download.bind(updater.downloads)
  updater.downloads.download = (automatic = false) => {
    if (isUnsignedMacApp()) {
      unsignedMac.downloadUpdate(automatic)
      return
    }
    originalDownload(automatic)
  }
  const originalRequest = updater.installs.request.bind(updater.installs)
  updater.installs.request = (trigger, isCurrentTeamRestart) => {
    if (isUnsignedMacApp()) {
      return unsignedMac.quitAndInstall(trigger, isCurrentTeamRestart)
    }
    return originalRequest(trigger, isCurrentTeamRestart)
  }
  return updater
}
