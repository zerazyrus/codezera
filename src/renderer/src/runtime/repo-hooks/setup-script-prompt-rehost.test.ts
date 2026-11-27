import { describe, expect, it } from 'vitest'
import {
  getSetupScriptPromptDismissalKey,
  isSetupScriptPromptDismissed,
  rehostSetupScriptPromptDismissals
} from './setup-script-prompt'

const RUNTIME = 'runtime:env-1'

describe('rehostSetupScriptPromptDismissals', () => {
  it('lets a paired client see a dismissal made on the host desktop', () => {
    const host = [getSetupScriptPromptDismissalKey('local\0repo-a')]
    const client = rehostSetupScriptPromptDismissals(host, 'local', RUNTIME)
    expect(isSetupScriptPromptDismissed(`${RUNTIME}\0repo-a`, client)).toBe(true)
  })

  it('treats legacy bare keys as the host itself', () => {
    const client = rehostSetupScriptPromptDismissals(
      [getSetupScriptPromptDismissalKey('repo-a')],
      'local',
      RUNTIME
    )
    expect(isSetupScriptPromptDismissed(`${RUNTIME}\0repo-a`, client)).toBe(true)
  })

  it('round-trips a client dismissal back to the host key, leaving other hosts alone', () => {
    const ssh = getSetupScriptPromptDismissalKey('ssh:box\0repo-b')
    const client = [getSetupScriptPromptDismissalKey(`${RUNTIME}\0repo-a`), ssh]
    const host = rehostSetupScriptPromptDismissals(client, RUNTIME, 'local')
    expect(host).toEqual([getSetupScriptPromptDismissalKey('local\0repo-a'), ssh])
  })

  it('collapses duplicates created by the rewrite', () => {
    const entries = [
      getSetupScriptPromptDismissalKey('local\0repo-a'),
      getSetupScriptPromptDismissalKey(`${RUNTIME}\0repo-a`)
    ]
    expect(rehostSetupScriptPromptDismissals(entries, 'local', RUNTIME)).toEqual([
      getSetupScriptPromptDismissalKey(`${RUNTIME}\0repo-a`)
    ])
  })
})
