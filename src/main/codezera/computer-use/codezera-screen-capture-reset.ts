import { dirname } from 'node:path'
import { RuntimeClientError } from '../../computer/runtime-client-error'
import { readMacosBundleId, resetMacosTccPermission } from '../../macos-permissions/macos-tcc-reset'

// An agent helper spawned by Codezera has its screenshots charged to Codezera, so a grant recorded
// under an earlier Codezera signature keeps failing while its toggle still reads on.
export async function resetCodezeraScreenCaptureGrant(): Promise<void> {
  const appBundlePath = dirname(dirname(process.resourcesPath))
  const bundleId = await readMacosBundleId(appBundlePath)
  if (!bundleId) {
    throw new RuntimeClientError(
      'accessibility_error',
      `Could not read the bundle id of ${appBundlePath}`
    )
  }
  const result = await resetMacosTccPermission('ScreenCapture', bundleId)
  if (!result.ok) {
    throw new RuntimeClientError(
      'accessibility_error',
      `Could not reset ScreenCapture for ${bundleId}: ${result.detail}`
    )
  }
}
