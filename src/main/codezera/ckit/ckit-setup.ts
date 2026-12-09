import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { Document, isMap, parseDocument, Scalar } from 'yaml'
import { z } from 'zod'
import {
  CKIT_CLAUDE_BASE_URL,
  CKIT_PROVIDER,
  getCkitBinaryPath,
  getCkitModelsPath
} from './ckit-quota'
import { importGatewayKeyIntoOmp, usesOmpCredentialStore } from './ckit-omp-credentials'

const REQUEST_TIMEOUT_MS = 15_000
const CKIT_COMMAND_TIMEOUT_MS = 30_000
// The /llm/ routes only; ckit's seeded 9router entries sit on the bare host with a placeholder key.
const CKIT_GATEWAY_ORIGIN = 'https://ai-gateway.cloudgo.vn/llm/'

// CloudGO team routing (same as the maintainer's machine); each role takes the first model the gateway serves.
const OPUS_HIGH = {
  models: ['claude-opus-4-8', 'claude-opus-5-5', 'claude-opus-5'],
  effort: 'high'
}
const HAIKU = { models: ['claude-haiku-4-5-20251001', 'claude-haiku-5-5'], effort: 'medium' }
const TEAM_MODEL_ROLES: Record<string, { models: string[]; effort: string }> = {
  default: { models: ['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5'], effort: 'medium' },
  plan: OPUS_HIGH,
  slow: OPUS_HIGH,
  designer: OPUS_HIGH,
  advisor: { models: ['claude-sonnet-5', 'claude-sonnet-4-6'], effort: 'medium' },
  smol: HAIKU,
  tiny: HAIKU,
  commit: HAIKU
}

// Team omp settings. Applied when absent or still on the value ckit setup (or an older Codezera)
// seeds (`replaces`), so anything the user changed by hand stays. Compaction follows the team lead's
// guidance: a fixed 300k trigger (wins over ckit's thresholdPercent) and an idle compact before the
// 5-minute prompt cache expires. Capture-at-stop and the advisor are off to cut per-turn cost.
const TEAM_OMP_SETTINGS: { path: string[]; value: unknown; replaces?: unknown }[] = [
  { path: ['memory', 'backend'], value: 'mnemopi' },
  { path: ['mnemopi', 'scoping'], value: 'per-project', replaces: 'per-project-tagged' },
  { path: ['mnemopi', 'llmMode'], value: 'smol' },
  { path: ['mnemopi', 'noEmbeddings'], value: false, replaces: true },
  { path: ['mnemopi', 'polyphonicRecall'], value: true },
  { path: ['mnemopi', 'enhancedRecall'], value: true },
  { path: ['mnemopi', 'embeddingVariant'], value: 'multilingual' },
  { path: ['compaction', 'thresholdTokens'], value: 300_000 },
  { path: ['compaction', 'idleEnabled'], value: true },
  { path: ['compaction', 'idleThresholdTokens'], value: 250_000 },
  { path: ['compaction', 'idleTimeoutSeconds'], value: 260 },
  { path: ['autolearn', 'enabled'], value: true },
  { path: ['autolearn', 'autoContinue'], value: false, replaces: true },
  { path: ['advisor', 'enabled'], value: false },
  // Quoted like omp writes it; a bare `off` is a boolean to YAML 1.1 readers.
  {
    path: ['task', 'agentAdvisor', 'task'],
    value: Object.assign(new Scalar('off'), { type: Scalar.QUOTE_DOUBLE })
  },
  { path: ['commands', 'enableClaudeUser'], value: false },
  { path: ['commands', 'enableClaudeProject'], value: false },
  { path: ['commands', 'enableOpencodeUser'], value: false },
  { path: ['commands', 'enableOpencodeProject'], value: false },
  { path: ['contextPromotion', 'enabled'], value: false },
  { path: ['ttsr', 'builtinRules'], value: true },
  { path: ['browser', 'relay'], value: true }
]

function getOmpConfigPath(): string {
  return join(homedir(), '.omp', 'agent', 'config.yml')
}

const ModelsResponse = z.object({
  data: z.array(z.object({ id: z.string(), max_input_tokens: z.number().optional() }))
})

type GatewayModel = { id: string; contextWindow: number }

async function gatewayGet(path: string, apiKey: string): Promise<Response> {
  return fetch(`${CKIT_CLAUDE_BASE_URL}${path}`, {
    headers: { 'x-api-key': apiKey, authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
}

/** Proves the key works (quota is per key) and returns the Claude models the gateway serves. */
async function verifyKey(apiKey: string): Promise<GatewayModel[]> {
  const quota = await gatewayGet('/quota', apiKey)
  await quota.body?.cancel()
  if (quota.status === 401 || quota.status === 403) {
    throw new Error('The gateway rejected this key. Check it and try again.')
  }
  if (!quota.ok) {
    throw new Error(`Could not verify the key (gateway answered ${quota.status}).`)
  }
  const models = await gatewayGet('/models', apiKey)
  if (!models.ok) {
    await models.body?.cancel()
    throw new Error(`Could not list gateway models (${models.status}).`)
  }
  // "[1m]" ids are context-size aliases of the same model.
  return ModelsResponse.parse(await models.json())
    .data.filter((m) => !m.id.includes('['))
    .map((m) => ({ id: m.id, contextWindow: m.max_input_tokens ?? 200_000 }))
}

// Mirrors the cloudgo-cc block ckit users run today; budget-effort thinking is what the gateway accepts.
function providerModelEntry(model: GatewayModel): Record<string, unknown> {
  const cheap = model.id.includes('haiku')
  return {
    id: model.id,
    name: model.id,
    reasoning: true,
    input: ['text', 'image'],
    contextWindow: model.contextWindow,
    maxTokens: cheap ? 64_000 : 128_000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    thinking: {
      mode: 'anthropic-budget-effort',
      efforts: ['minimal', 'low', 'medium', 'high'],
      defaultLevel: cheap ? 'minimal' : 'medium'
    }
  }
}

async function readDocument(path: string): Promise<Document> {
  const text = existsSync(path) ? await readFile(path, 'utf8') : ''
  const doc = parseDocument(text)
  if (doc.errors.length > 0 || (doc.contents !== null && !isMap(doc.contents))) {
    throw new Error(`${path} is not valid YAML; fix it or remove it, then try again.`)
  }
  return doc.contents === null ? new Document({}) : doc
}

async function writeDocument(path: string, doc: Document): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  if (existsSync(path)) {
    await copyFile(path, `${path}.codezera-bak`)
  }
  // No padding inside [] / {} so a key rotation leaves ckit's file otherwise byte-identical.
  await writeFile(path, doc.toString({ flowCollectionPadding: false }), {
    encoding: 'utf8',
    mode: 0o600
  })
}

// ckit setup seeds 9router-cc/9router-cx from a template whose URL/key placeholders only
// `ckit harness gateway apply` fills; left as-is, omp lists their models but none can answer.
const SEEDED_PLACEHOLDER = '__NINE_ROUTER_'

const ProvidersFile = z.object({
  providers: z.record(
    z.string(),
    z
      .object({
        baseUrl: z.unknown(),
        apiKey: z.unknown(),
        models: z.array(z.object({ id: z.string() })).catch([])
      })
      .catch({ baseUrl: undefined, apiKey: undefined, models: [] })
  )
})

function readProviders(doc: Document): z.infer<typeof ProvidersFile>['providers'] {
  const parsed = ProvidersFile.safeParse(doc.toJS())
  return parsed.success ? parsed.data.providers : {}
}

function dropSeededPlaceholderProviders(doc: Document): boolean {
  const seeded = Object.entries(readProviders(doc))
    .filter(([, { baseUrl, apiKey }]) =>
      [baseUrl, apiKey].some((v) => typeof v === 'string' && v.includes(SEEDED_PLACEHOLDER))
    )
    .map(([name]) => name)
  for (const name of seeded) {
    doc.deleteIn(['providers', name])
  }
  return seeded.length > 0
}

/** Existing gateway providers (cloudgo-cc, cloudgo-cx, …) keep their tuned models; only the key rotates. */
async function saveProvider(apiKey: string, models: GatewayModel[]): Promise<void> {
  const path = getCkitModelsPath()
  const doc = await readDocument(path)
  dropSeededPlaceholderProviders(doc)
  const parsed = z
    .object({
      providers: z.record(z.string(), z.object({ baseUrl: z.string() }).catch({ baseUrl: '' }))
    })
    .safeParse(doc.toJS())
  const gatewayProviders = Object.entries(parsed.success ? parsed.data.providers : {})
    .filter(([, conf]) => conf.baseUrl.startsWith(CKIT_GATEWAY_ORIGIN))
    .map(([name]) => name)
  for (const name of gatewayProviders) {
    doc.setIn(['providers', name, 'apiKey'], apiKey)
  }
  if (!gatewayProviders.includes(CKIT_PROVIDER)) {
    doc.setIn(
      ['providers', CKIT_PROVIDER],
      doc.createNode({
        baseUrl: CKIT_CLAUDE_BASE_URL,
        apiKey,
        api: 'anthropic-messages',
        authHeader: true,
        models: models.map(providerModelEntry)
      })
    )
  }
  await writeDocument(path, doc)
}

// ckit setup seeds roles on its 9router catalog, which this gateway does not serve. Those roles
// and missing team roles move to the team routing on cloudgo-cc; roles the user picked stay.
function routeModelRoles(doc: Document, modelIds: string[]): boolean {
  const ids = new Set(modelIds)
  const parsed = z
    .object({ modelRoles: z.record(z.string(), z.unknown()).optional() })
    .safeParse(doc.toJS())
  const current = parsed.success ? (parsed.data.modelRoles ?? {}) : {}
  const roles = new Set([...Object.keys(TEAM_MODEL_ROLES), ...Object.keys(current)])
  let changed = false
  for (const role of roles) {
    const value = current[role]
    const replaceable =
      value === undefined || (typeof value === 'string' && value.startsWith('9router-'))
    const preset = TEAM_MODEL_ROLES[role] ?? TEAM_MODEL_ROLES.default
    const model = preset.models.find((id) => ids.has(id)) ?? modelIds[0]
    if (!replaceable || !model) {
      continue
    }
    doc.setIn(['modelRoles', role], `${CKIT_PROVIDER}/${model}:${preset.effort}`)
    changed = true
  }
  return changed
}

function applyTeamSettings(doc: Document, autoApprove: boolean): boolean {
  let changed = false
  for (const { path, value, replaces } of TEAM_OMP_SETTINGS) {
    const current = doc.getIn(path)
    if (current === undefined || (replaces !== undefined && current === replaces)) {
      doc.setIn(path, value)
      changed = true
    }
  }
  // Auto-approving every tool call is a per-person choice, so it is only ever switched on here.
  if (autoApprove && doc.getIn(['tools', 'approvalMode']) !== 'yolo') {
    doc.setIn(['tools', 'approvalMode'], 'yolo')
    changed = true
  }
  return changed
}

async function turnOffCkitAdvisor(): Promise<void> {
  const bin = getCkitBinaryPath()
  if (
    !(await access(bin).then(
      () => true,
      () => false
    ))
  ) {
    return
  }
  // ckit reads this path on every OS and ships `advisor = true`, adding omp `--advisor` to each launch.
  const path = join(homedir(), '.config', 'ckit', 'models.toml')
  const text = await readFile(path, 'utf8').catch(() => '')
  // Only a top-level key counts; ckit ignores `advisor` inside a [section].
  const topLevel = text.split(/^\s*\[/m)[0]
  if (/^\s*advisor\s*=\s*false\b/m.test(topLevel)) {
    return
  }
  // ckit owns the TOML format and refuses to rewrite a file it cannot parse.
  const result = await runProcess(
    {
      program: bin,
      args: ['harness', 'model', 'advisor', 'off'],
      timeoutMs: CKIT_COMMAND_TIMEOUT_MS
    },
    'tail'
  )
  if (result.code !== 0) {
    throw new Error(`ckit harness model advisor off failed: ${result.stderr.trim()}`)
  }
}

async function fileExists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

/** Brings an existing ckit install up to the team settings; runs on launch and after a ckit update. */
export async function applyCkitTeamSettings(): Promise<void> {
  let teamModelIds: string[] = []
  const modelsPath = getCkitModelsPath()
  if (await fileExists(modelsPath)) {
    const models = await readDocument(modelsPath)
    if (dropSeededPlaceholderProviders(models)) {
      await writeDocument(modelsPath, models)
    }
    teamModelIds = readProviders(models)[CKIT_PROVIDER]?.models.map((m) => m.id) ?? []
  }
  const path = getOmpConfigPath()
  if (await fileExists(path)) {
    const doc = await readDocument(path)
    // Without a cloudgo-cc catalog there is nothing to route 9router roles to yet.
    const rolesChanged = teamModelIds.length > 0 && routeModelRoles(doc, teamModelIds)
    if (applyTeamSettings(doc, false) || rolesChanged) {
      await writeDocument(path, doc)
    }
  }
  await turnOffCkitAdvisor()
}

export async function saveCkitApiKey(rawKey: unknown, rawOptions: unknown): Promise<void> {
  if (typeof rawKey !== 'string' || !rawKey.trim()) {
    throw new Error('Enter your CloudGO gateway API key.')
  }
  const { autoApprove } = z
    .object({ autoApprove: z.boolean() })
    .catch({ autoApprove: false })
    .parse(rawOptions)
  const apiKey = rawKey.trim()
  const models = await verifyKey(apiKey)
  // With the cloudgo-gateway extension omp keeps the key; ckit strips gateway blocks from models.yml.
  await (usesOmpCredentialStore() ? importGatewayKeyIntoOmp(apiKey) : saveProvider(apiKey, models))
  // One write so the .codezera-bak backup holds the file as it was before Codezera touched it.
  const path = getOmpConfigPath()
  const doc = await readDocument(path)
  const rolesChanged = routeModelRoles(
    doc,
    models.map((m) => m.id)
  )
  if (applyTeamSettings(doc, autoApprove) || rolesChanged) {
    await writeDocument(path, doc)
  }
  await turnOffCkitAdvisor()
}
