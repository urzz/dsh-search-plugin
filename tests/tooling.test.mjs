import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse, parseAllDocuments } from 'yaml'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const manifest = JSON.parse(read('package.json'))

test('package manager and release age match the frozen tooling lock', () => {
  assert.equal(manifest.packageManager, 'pnpm@12.29.0')
  assert.equal(parse(read('pnpm-workspace.yaml')).minimumReleaseAge, 0)
  const documents = parseAllDocuments(read('pnpm-lock.yaml'))
  for (const document of documents) assert.deepEqual(document.errors, [])
  const tooling = documents.map(document => document.toJS()).find(lock => lock.importers?.['.']?.packageManagerDependencies)
  assert.equal(tooling.importers['.'].packageManagerDependencies.pnpm.version, manifest.packageManager.slice(5))
})

test('CI and publishing bootstrap Node before pnpm and validate the npm package', () => {
  for (const file of ['ci.yml', 'publish.yml']) {
    const workflow = parse(read(`.github/workflows/${file}`))
    assert.deepEqual(workflow.permissions, { contents: 'read' })
    for (const job of Object.values(workflow.jobs)) {
      const steps = job.steps
      const pnpmIndex = steps.findIndex(step => step.uses === 'pnpm/action-setup@v4')
      assert.ok(pnpmIndex > 0)
      assert.equal(steps[pnpmIndex].with?.version, undefined)
      assert.ok(steps.slice(0, pnpmIndex).some(step => step.uses === 'actions/setup-node@v4' && step.with?.['node-version'] === '24'))
      assert.ok(steps.some(step => step.uses === 'actions/setup-node@v4' && step.with?.cache === 'pnpm' && step.with?.['node-version'] === '24'))
      for (const command of ['pnpm install --frozen-lockfile --ignore-scripts', 'pnpm check', 'pnpm build', 'npm pack --dry-run']) {
        assert.ok(steps.some(step => step.run === command), `${file}: ${command}`)
      }
    }
  }
})

test('pull requests have read-only CI while only version tags can publish with OIDC', () => {
  const ci = parse(read('.github/workflows/ci.yml'))
  assert.ok(Object.hasOwn(ci.on, 'pull_request'))
  assert.deepEqual(ci.on.push.branches, ['main'])
  for (const job of Object.values(ci.jobs)) {
    assert.equal(job.permissions, undefined)
    assert.ok(job.steps.every(step => !step.run?.includes('npm publish')))
  }
  const publish = parse(read('.github/workflows/publish.yml'))
  assert.deepEqual(publish.on, { push: { tags: ['v*'] } })
  assert.deepEqual(publish.jobs.publish.permissions, { contents: 'read', 'id-token': 'write' })
  assert.ok(publish.jobs.publish.steps.some(step => step.run === 'npm publish --access public --provenance --tag "${{ steps.version.outputs.dist_tag }}"'))
  assert.equal(manifest.scripts.prepack, 'pnpm build')
})
