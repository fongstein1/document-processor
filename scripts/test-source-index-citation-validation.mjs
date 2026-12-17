import { validateSourceIndexCitations, loadCitationCorpus } from './validate-source-index-citations.mjs'

const corpus = loadCitationCorpus()

const ensure = (condition, message) => {
  if (!condition) throw new Error(message)
}

const findBase = () => {
  for (const source of corpus.sources) {
    const pkg = corpus.packages.get(source?.sourceId)
    if (!pkg || !Array.isArray(pkg.chunks)) continue
    const chunkIndex = pkg.chunks.findIndex((chunk) => Array.isArray(chunk?.citations) && chunk.citations.length > 0)
    if (chunkIndex >= 0) {
      const chunk = pkg.chunks[chunkIndex]
      return {
        source,
        sourceId: source.sourceId,
        pkg,
        chunkIndex,
        chunkId: chunk.chunkId
      }
    }
  }
  throw new Error('live corpus has no chunk with a citation to use as a test fixture base')
}

const runFixture = (mutate) => {
  const base = findBase()
  const pkg = structuredClone(base.pkg)
  const chunk = pkg.chunks[base.chunkIndex]
  const citation = chunk.citations[0]
  mutate({ pkg, chunk, citation, base })
  const fixturePackage = { ...pkg, chunks: [chunk] }
  const result = validateSourceIndexCitations({
    sources: [base.source],
    packages: new Map([[base.source.sourceId, fixturePackage]])
  })
  return { result, base }
}

const expectRejected = (result, { sourceId, chunkId, citationIndex, field, reasonIncludes }) => {
  ensure(result && result.ok === false, 'expected validation to reject the fixture but it passed')
  ensure(result.counts.sources === 1 && result.counts.chunks === 1, `expected fixture to exercise 1 source and 1 chunk, got ${JSON.stringify(result.counts)}`)
  ensure(Array.isArray(result.findings) && result.findings.length > 0, 'expected at least one deterministic finding')
  const match = result.findings.find((finding) =>
    finding.sourceId === sourceId &&
    finding.chunkId === chunkId &&
    (citationIndex === undefined || finding.citationIndex === citationIndex) &&
    finding.field === field &&
    String(finding.reason).toLowerCase().includes(reasonIncludes.toLowerCase()))
  ensure(Boolean(match), `expected finding with field="${field}" and reason containing "${reasonIncludes}", got ${JSON.stringify(result.findings)}`)
  return match
}

const tests = []
const test = (name, run) => tests.push({ name, run })

test('live corpus passes edition-aware citation validation (25 sources, 749 chunks, 749 citations)', () => {
  const result = validateSourceIndexCitations(corpus)
  ensure(result.ok === true, `expected live corpus to pass, got findings: ${JSON.stringify(result.findings.slice(0, 5))}`)
  ensure(result.findings.length === 0, `expected zero findings on live corpus, got ${result.findings.length}`)
  ensure(result.counts.sources === 25, `expected 25 source packages, got ${result.counts.sources}`)
  ensure(result.counts.chunks === 749, `expected 749 chunks, got ${result.counts.chunks}`)
  ensure(result.counts.citations === 749, `expected 749 citations, got ${result.counts.citations}`)
})

test('negative: missing citations array is rejected', () => {
  const { result, base } = runFixture(({ chunk }) => {
    delete chunk.citations
  })
  expectRejected(result, {
    sourceId: base.sourceId,
    chunkId: base.chunkId,
    citationIndex: null,
    field: 'citations',
    reasonIncludes: 'non-empty array'
  })
})

test('negative: empty citations array is rejected', () => {
  const { result, base } = runFixture(({ chunk }) => {
    chunk.citations = []
  })
  expectRejected(result, {
    sourceId: base.sourceId,
    chunkId: base.chunkId,
    citationIndex: null,
    field: 'citations',
    reasonIncludes: 'must not be empty'
  })
})

test('negative: blank pageReference is rejected', () => {
  const { result, base } = runFixture(({ citation }) => {
    citation.pageReference = '   '
  })
  expectRejected(result, {
    sourceId: base.sourceId,
    chunkId: base.chunkId,
    citationIndex: 0,
    field: 'citation.pageReference',
    reasonIncludes: 'non-empty string'
  })
})

test('negative: blank sectionReference is rejected', () => {
  const { result, base } = runFixture(({ citation }) => {
    citation.sectionReference = ''
  })
  expectRejected(result, {
    sourceId: base.sourceId,
    chunkId: base.chunkId,
    citationIndex: 0,
    field: 'citation.sectionReference',
    reasonIncludes: 'non-empty string'
  })
})

test('negative: citation.sourceReference wrong edition/title is rejected', () => {
  const { result, base } = runFixture(({ citation, pkg }) => {
    citation.sourceReference = `${pkg.source.sourceReference} (2005 edition)`
  })
  expectRejected(result, {
    sourceId: base.sourceId,
    chunkId: base.chunkId,
    citationIndex: 0,
    field: 'citation.sourceReference',
    reasonIncludes: 'does not match'
  })
})

test('negative: primary page span outside chunk pageStart..pageEnd is rejected', () => {
  const { result, base } = runFixture(({ chunk, citation }) => {
    citation.pageReference = `pp. ${chunk.pageEnd + 50}-${chunk.pageEnd + 51}`
  })
  expectRejected(result, {
    sourceId: base.sourceId,
    chunkId: base.chunkId,
    citationIndex: 0,
    field: 'citation.pageReference',
    reasonIncludes: 'does not intersect'
  })
})

test('negative: pageReference without a parsable primary p./pp. locator is rejected', () => {
  const { result, base } = runFixture(({ citation }) => {
    citation.pageReference = 'no page locator provided'
  })
  expectRejected(result, {
    sourceId: base.sourceId,
    chunkId: base.chunkId,
    citationIndex: 0,
    field: 'citation.pageReference',
    reasonIncludes: 'no parsable primary page locator'
  })
})

test('findings are deterministic and sorted by sourceId, chunkId, citation index', () => {
  const base = findBase()
  const build = () => {
    const pkg = structuredClone(base.pkg)
    const chunk = pkg.chunks[base.chunkIndex]
    const original = chunk.citations[0]
    chunk.citations = [
      { ...original, pageReference: '   ' },
      { ...original, sectionReference: '' }
    ]
    return validateSourceIndexCitations({
      sources: [base.source],
      packages: new Map([[base.source.sourceId, pkg]])
    })
  }
  const first = build()
  const second = build()
  ensure(first.ok === false, 'expected fixture to be rejected')
  ensure(first.findings.length >= 2, `expected at least 2 findings, got ${first.findings.length}`)
  ensure(JSON.stringify(first) === JSON.stringify(second), 'expected repeated validation runs to return identical findings')
  const indexes = first.findings.map((finding) => finding.citationIndex)
  ensure(
    JSON.stringify(indexes) === JSON.stringify([...indexes].sort((left, right) => left - right)),
    `expected findings ordered by citation index, got ${JSON.stringify(indexes)}`
  )
  ensure(indexes.includes(0) && indexes.includes(1), `expected findings for citation indexes 0 and 1, got ${JSON.stringify(indexes)}`)
})

let passed = 0
const failures = []
for (const { name, run } of tests) {
  try {
    run()
    passed += 1
  } catch (error) {
    failures.push({ name, message: error?.message ?? String(error) })
  }
}

if (failures.length > 0) {
  for (const failure of failures) {
    console.log(`FAIL: ${failure.name}: ${failure.message}`)
  }
  console.log(`FAIL: ${passed}/${tests.length} citation validation tests passed.`)
  process.exitCode = 1
} else {
  console.log(`PASS: ${passed}/${tests.length} citation validation tests passed.`)
}
