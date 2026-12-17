import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

export const repoRoot = path.resolve(__dirname, '..')
export const defaultConfigPath = path.join(repoRoot, 'config', 'source-index-poc.json')
export const defaultSourcesRoot = path.join(repoRoot, 'data', 'processed', 'source_indexes', 'sources')

const REQUIRED_CITATION_FIELDS = ['pageReference', 'sectionReference', 'sourceReference']

// First locator token in a pageReference is the primary locator, e.g.
// "PDF pp. 143-143; printed VM-21 pp. 21-1 to 21-1" -> primary is "pp. 143-143".
const PRIMARY_LOCATOR_PATTERN = /\bpp?\.\s*\d+(?:\s*[-–—]\s*\d+)?/i
const PRIMARY_LOCATOR_PARTS = /^(pp?)\.\s*(\d+)(?:\s*[-–—]\s*(\d+))?$/i

const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0

/**
 * Parse the primary page locator from a citation pageReference.
 * Accepts "p. N" (single page) or "pp. N-M" (inclusive range).
 * Returns { raw, start, end } or null when no parsable primary locator exists.
 */
export function parsePrimaryPageLocator(pageReference) {
  if (!isNonEmptyString(pageReference)) return null
  const match = PRIMARY_LOCATOR_PATTERN.exec(pageReference)
  if (!match) return null
  const parts = PRIMARY_LOCATOR_PARTS.exec(match[0].trim())
  if (!parts) return null
  const prefix = parts[1].toLowerCase()
  const start = Number.parseInt(parts[2], 10)
  const hasRange = parts[3] !== undefined
  if (!Number.isSafeInteger(start)) return null
  if (prefix === 'p') {
    if (hasRange) return null
    return { raw: match[0], start, end: start }
  }
  if (!hasRange) return null
  const end = Number.parseInt(parts[3], 10)
  if (!Number.isSafeInteger(end)) return null
  return { raw: match[0], start, end }
}

const getPackage = (packages, sourceId) => {
  if (packages instanceof Map) return packages.get(sourceId)
  if (packages && typeof packages === 'object') return packages[sourceId]
  return undefined
}

const compareText = (left, right) => (left < right ? -1 : left > right ? 1 : 0)

const compareFindings = (left, right) =>
  compareText(left.sourceId ?? '', right.sourceId ?? '') ||
  compareText(left.chunkId ?? '', right.chunkId ?? '') ||
  (left.citationIndex ?? -1) - (right.citationIndex ?? -1) ||
  compareText(left.field ?? '', right.field ?? '') ||
  compareText(left.reason ?? '', right.reason ?? '')

/**
 * Validate edition-aware citation locators across a configured source-index corpus.
 *
 * @param {object} input
 * @param {Array<{ sourceId: string }>} input.sources configured source entries
 * @param {Map<string, object>|Record<string, object>} input.packages package JSON keyed by sourceId
 * @returns {{ ok: boolean, counts: { sources: number, chunks: number, citations: number }, findings: Array<object> }}
 */
export function validateSourceIndexCitations({ sources, packages }) {
  const findings = []
  const counts = { sources: 0, chunks: 0, citations: 0 }
  const sourceList = Array.isArray(sources) ? sources : []

  const addFinding = ({ sourceId, chunkId, citationIndex, field, reason }) => {
    findings.push({
      sourceId: sourceId ?? null,
      chunkId: chunkId ?? null,
      citationIndex: citationIndex ?? null,
      field,
      reason
    })
  }

  if (sourceList.length === 0) {
    addFinding({
      sourceId: null,
      chunkId: null,
      citationIndex: null,
      field: 'config.sources',
      reason: 'config must list at least one source package'
    })
  }

  for (let sourcePosition = 0; sourcePosition < sourceList.length; sourcePosition += 1) {
    const source = sourceList[sourcePosition]
    counts.sources += 1
    const sourceId = source?.sourceId
    if (!isNonEmptyString(sourceId)) {
      addFinding({
        sourceId: null,
        chunkId: null,
        citationIndex: null,
        field: `config.sources[${sourcePosition}].sourceId`,
        reason: 'configured sourceId must be a non-empty string'
      })
      continue
    }

    const pkg = getPackage(packages, sourceId)
    if (!pkg || typeof pkg !== 'object') {
      addFinding({
        sourceId,
        chunkId: null,
        citationIndex: null,
        field: 'package',
        reason: `source package for ${sourceId} is missing or unreadable`
      })
      continue
    }
    if (typeof pkg.__loadError === 'string') {
      addFinding({
        sourceId,
        chunkId: null,
        citationIndex: null,
        field: 'package',
        reason: pkg.__loadError
      })
      continue
    }

    const packageSourceId = pkg.source?.sourceId
    if (packageSourceId !== sourceId) {
      addFinding({
        sourceId,
        chunkId: null,
        citationIndex: null,
        field: 'source.sourceId',
        reason: `package source.sourceId "${packageSourceId ?? ''}" does not match configured sourceId "${sourceId}"`
      })
    }

    const expectedSourceReference = pkg.source?.sourceReference
    if (!isNonEmptyString(expectedSourceReference)) {
      addFinding({
        sourceId,
        chunkId: null,
        citationIndex: null,
        field: 'source.sourceReference',
        reason: 'package source.sourceReference must be a non-empty string for edition/title binding'
      })
    }

    const chunks = pkg.chunks
    if (!Array.isArray(chunks)) {
      addFinding({
        sourceId,
        chunkId: null,
        citationIndex: null,
        field: 'chunks',
        reason: 'package chunks must be an array'
      })
      continue
    }

    for (let chunkPosition = 0; chunkPosition < chunks.length; chunkPosition += 1) {
      const chunk = chunks[chunkPosition]
      counts.chunks += 1
      const chunkId = chunk?.chunkId ?? null
      if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk)) {
        addFinding({
          sourceId,
          chunkId,
          citationIndex: null,
          field: 'chunk',
          reason: `chunk at index ${chunkPosition} must be an object`
        })
        continue
      }

      const citations = chunk.citations
      if (!Array.isArray(citations)) {
        addFinding({
          sourceId,
          chunkId,
          citationIndex: null,
          field: 'citations',
          reason: 'chunk citations must be a non-empty array (missing or not an array)'
        })
        continue
      }
      if (citations.length === 0) {
        addFinding({
          sourceId,
          chunkId,
          citationIndex: null,
          field: 'citations',
          reason: 'chunk citations array must not be empty'
        })
        continue
      }

      for (let citationIndex = 0; citationIndex < citations.length; citationIndex += 1) {
        const citation = citations[citationIndex]
        counts.citations += 1

        if (!citation || typeof citation !== 'object' || Array.isArray(citation)) {
          addFinding({
            sourceId,
            chunkId,
            citationIndex,
            field: 'citation',
            reason: 'citation must be an object'
          })
          continue
        }

        for (const field of REQUIRED_CITATION_FIELDS) {
          if (!isNonEmptyString(citation[field])) {
            addFinding({
              sourceId,
              chunkId,
              citationIndex,
              field: `citation.${field}`,
              reason: `citation.${field} must be a non-empty string`
            })
          }
        }

        if (
          isNonEmptyString(citation.sourceReference) &&
          isNonEmptyString(expectedSourceReference) &&
          citation.sourceReference !== expectedSourceReference
        ) {
          addFinding({
            sourceId,
            chunkId,
            citationIndex,
            field: 'citation.sourceReference',
            reason: `citation.sourceReference does not match package source.sourceReference (edition/title binding): citation="${citation.sourceReference}" expected="${expectedSourceReference}"`
          })
        }

        if (!isNonEmptyString(citation.pageReference)) continue

        const locator = parsePrimaryPageLocator(citation.pageReference)
        if (!locator) {
          addFinding({
            sourceId,
            chunkId,
            citationIndex,
            field: 'citation.pageReference',
            reason: `pageReference has no parsable primary page locator matching p. N or pp. N-M (found "${citation.pageReference}")`
          })
          continue
        }

        const boundsNumeric = Number.isInteger(chunk.pageStart) && Number.isInteger(chunk.pageEnd)
        if (!boundsNumeric) {
          addFinding({
            sourceId,
            chunkId,
            citationIndex,
            field: 'chunk.pageStart',
            reason: `chunk page bounds must be integers to verify locator overlap (found pageStart=${JSON.stringify(chunk.pageStart)}, pageEnd=${JSON.stringify(chunk.pageEnd)})`
          })
          continue
        }
        if (chunk.pageStart > chunk.pageEnd) {
          addFinding({
            sourceId,
            chunkId,
            citationIndex,
            field: 'chunk.pageStart',
            reason: `chunk pageStart (${chunk.pageStart}) must not exceed pageEnd (${chunk.pageEnd})`
          })
          continue
        }
        if (locator.end < locator.start) {
          addFinding({
            sourceId,
            chunkId,
            citationIndex,
            field: 'citation.pageReference',
            reason: `primary page span "${locator.raw}" is inverted (${locator.start}-${locator.end})`
          })
          continue
        }
        if (locator.start > chunk.pageEnd || locator.end < chunk.pageStart) {
          addFinding({
            sourceId,
            chunkId,
            citationIndex,
            field: 'citation.pageReference',
            reason: `primary page span ${locator.start}-${locator.end} does not intersect chunk pages ${chunk.pageStart}-${chunk.pageEnd}`
          })
        }
      }
    }
  }

  findings.sort(compareFindings)

  return {
    ok: findings.length === 0,
    counts,
    findings
  }
}

/**
 * Load the configured source-index corpus and its package JSON files (read-only).
 */
export function loadCitationCorpus({ configPath = defaultConfigPath, sourcesRoot = defaultSourcesRoot } = {}) {
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  const sources = Array.isArray(config?.sources) ? config.sources : []
  const packages = new Map()
  for (const source of sources) {
    const sourceId = source?.sourceId
    if (!isNonEmptyString(sourceId)) continue
    const filePath = path.join(sourcesRoot, `${sourceId}.json`)
    try {
      packages.set(sourceId, JSON.parse(fs.readFileSync(filePath, 'utf8')))
    } catch (error) {
      const reason = error?.code === 'ENOENT'
        ? `missing source package file: ${path.relative(repoRoot, filePath)}`
        : `unreadable source package JSON: ${error?.message ?? String(error)}`
      packages.set(sourceId, { __loadError: reason })
    }
  }
  return { sources, packages, config }
}

const formatFinding = (finding) =>
  `- sourceId=${finding.sourceId ?? '<none>'} chunkId=${finding.chunkId ?? '<none>'} citationIndex=${finding.citationIndex ?? '<none>'} field=${finding.field} reason=${finding.reason}`

const main = () => {
  const corpus = loadCitationCorpus()
  const result = validateSourceIndexCitations(corpus)
  if (!result.ok) {
    console.log(`FAIL: ${result.findings.length} citation validation finding(s) across ${result.counts.sources} source packages, ${result.counts.chunks} chunks, ${result.counts.citations} citations.`)
    for (const finding of result.findings) {
      console.log(formatFinding(finding))
    }
    process.exitCode = 1
    return
  }
  console.log(`PASS: ${result.counts.sources} source packages, ${result.counts.chunks} chunks, ${result.counts.citations} citations validated.`)
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : null
const currentPath = path.resolve(__filename)
const isDirectRun =
  invokedPath !== null &&
  (process.platform === 'win32'
    ? invokedPath.toLowerCase() === currentPath.toLowerCase()
    : invokedPath === currentPath)

if (isDirectRun) {
  try {
    main()
  } catch (error) {
    console.log(`FAIL: citation validation could not run: ${error?.message ?? String(error)}`)
    process.exitCode = 1
  }
}
