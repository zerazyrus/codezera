import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { installedManagedAgentCommand } from '../../managed-agent-cli/managed-agent-cli-registry'

const OMP_AUTH_TIMEOUT_MS = 30_000
// One gateway key serves both legs; the Claude leg is the one whose quota Codezera shows.
const GATEWAY_PROVIDERS = ['cloudgo-cc', 'cloudgo-cx'] as const

// ckit setup installs omp with curl on macOS/Linux and with `bun add -g` on Windows.
export function findUserOmpBinary(): string | undefined {
  const exe = process.platform === 'win32' ? 'omp.exe' : 'omp'
  return [join(homedir(), '.local', 'bin', exe), join(homedir(), '.bun', 'bin', exe)].find((p) =>
    existsSync(p)
  )
}

function ompCommand(): string | null {
  return findUserOmpBinary() ?? installedManagedAgentCommand('omp')
}

export function getOmpCredentialStorePath(): string {
  return join(homedir(), '.omp', 'agent', 'agent.db')
}

// ckit 0.1.85+ deploys this extension, moves the gateway key into omp's credential store and
// deletes the provider blocks from models.yml (keeping models.yml.bak).
export function usesOmpCredentialStore(): boolean {
  return existsSync(join(homedir(), '.omp', 'agent', 'extensions', 'cloudgo-gateway.ts'))
}

const ExportedCredential = lazyZodSchema(() =>
  z.object({
    provider: z.string(),
    credential: z.object({ type: z.literal('api_key'), key: z.string().trim().min(1) })
  })
)

/** The gateway key omp logged in with, or null when omp is missing or holds none. */
export async function readGatewayKeyFromOmp(): Promise<string | null> {
  const program = ompCommand()
  if (!program) {
    return null
  }
  const result = await runProcess({
    program,
    args: ['auth', 'export'],
    timeoutMs: OMP_AUTH_TIMEOUT_MS
  })
  if (result.code !== 0) {
    return null
  }
  let exported: unknown
  try {
    exported = JSON.parse(result.stdout)
  } catch {
    return null
  }
  const entries = z
    .object({ credentials: z.array(z.unknown()) })
    .catch({ credentials: [] })
    .parse(exported).credentials
  const keys = new Map<string, string>()
  for (const entry of entries) {
    const parsed = ExportedCredential.safeParse(entry)
    if (parsed.success) {
      keys.set(parsed.data.provider, parsed.data.credential.key)
    }
  }
  return GATEWAY_PROVIDERS.map((provider) => keys.get(provider)).find(Boolean) ?? null
}

/** Same import the cloudgo-gateway extension runs after /login, so omp and ckit see one login. */
export async function importGatewayKeyIntoOmp(apiKey: string): Promise<void> {
  const program = ompCommand()
  if (!program) {
    throw new Error('omp is not installed. Run ckit setup first, then save the key again.')
  }
  const result = await runProcess(
    {
      program,
      args: ['auth', 'import', '-'],
      input: JSON.stringify({
        version: 1,
        credentials: GATEWAY_PROVIDERS.map((provider) => ({
          provider,
          credential: { type: 'api_key', key: apiKey, source: 'login' }
        }))
      }),
      timeoutMs: OMP_AUTH_TIMEOUT_MS
    },
    'tail'
  )
  if (result.code !== 0) {
    throw new Error(`omp auth import failed: ${result.stderr.trim() || result.stdout.trim()}`)
  }
}
