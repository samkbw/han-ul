const { readFileSync, writeFileSync, readdirSync } = require('node:fs')
const { join, dirname, basename } = require('node:path')
const { listPackage, extractFile } = require('@electron/asar')

const packageManifest = /(?:^|[\\/])node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+[\\/]package\.json$/
const licenseFile = /^(licen[sc]es?|copying|notice|copyright|third[._ -]?party[._ -]?notices?)(?:[._ -]|$)/i
const bundleManifest = /(?:^|[\\/])bundled-licenses-[a-f0-9]+\.json$/

function collectBundledPackages(moduleIds) {
  const roots = new Set()
  for (const id of moduleIds) {
    if (id.startsWith('\0')) continue
    const path = id.split('?')[0].replace(/\\/g, '/')
    const root = path.match(/^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//)
    if (root) roots.add(root[1])
  }
  return [...roots].map(root => ({
    metadata: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')),
    texts: readdirSync(root, { withFileTypes: true })
      .filter(file => file.isFile() && licenseFile.test(file.name))
      .map(file => ({ file: file.name, text: readFileSync(join(root, file.name), 'utf8') }))
  }))
}

function collectLicenses(archive, mitText) {
  const paths = listPackage(archive).map(path => path.slice(1))
  const packages = paths.filter(path => packageManifest.test(path)).map(path => {
    const metadata = JSON.parse(extractFile(archive, path).toString('utf8'))
    const files = paths.filter(file => dirname(file) === dirname(path) && licenseFile.test(basename(file)))
    return { metadata, texts: files.map(file => ({ file: basename(file), text: extractFile(archive, file).toString('utf8') })) }
  })
  for (const path of paths.filter(path => bundleManifest.test(path))) {
    packages.push(...JSON.parse(extractFile(archive, path).toString('utf8')))
  }
  return formatLicenses(packages, mitText)
}

function formatLicenses(packages, mitText) {
  const unique = new Map()
  for (const pkg of packages) {
    const key = `${pkg.metadata.name}@${pkg.metadata.version}`
    const existing = unique.get(key)
    if (existing) {
      for (const doc of pkg.texts) {
        if (!existing.texts.some(text => text.file === doc.file && text.text === doc.text)) existing.texts.push(doc)
      }
    } else unique.set(key, pkg)
  }
  packages = [...unique.values()]
  return packages.map(({ metadata, texts }) => {
    const { name, version, license, repository, author } = metadata
    const repositoryUrl = typeof repository === 'string' ? repository : repository?.url
    let documents = texts
    if (!documents.length && repositoryUrl) {
      const related = packages.find(pkg => pkg.metadata.version === version && pkg.metadata.license === license &&
        (typeof pkg.metadata.repository === 'string' ? pkg.metadata.repository : pkg.metadata.repository?.url) === repositoryUrl && pkg.texts.length)
      if (related) documents = related.texts.map(doc => ({ ...doc, file: `${related.metadata.name}/${doc.file}` }))
    }
    if (!documents.length && license === 'MIT') {
      // Some npm packages declare MIT but omit the license file, including upstream.
      // Preserve the published author and supply the standard terms without inventing a copyright notice.
      const authorName = typeof author === 'string' ? author : author?.name
      documents = [{ file: 'MIT (표준 전문, 원본 LICENSE 미제공)', text: `${authorName ? `패키지 작성자: ${authorName}\n\n` : ''}${mitText}` }]
      console.warn(`[라이선스] ${name}@${version}: 원본 LICENSE 미제공, MIT 표준 전문 사용`)
    }
    if (!documents.length) throw new Error(`${name}@${version}: license text missing`)
    const declared = license ?? (documents.some(doc => /\bMIT License\b/i.test(doc.text)) ? 'MIT' : '미표기')
    return { name, version, license: declared, documents }
  }).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
}

async function afterPack({ appOutDir }) {
  const started = performance.now()
  console.info('[라이선스] 설치 패키지 고지 생성 시작')
  try {
    const resources = join(appOutDir, 'resources')
    const mitText = readFileSync(join(resources, 'LICENSE'), 'utf8').replace(/^Copyright \(c\) 2026 samkbw\r?\n\r?\n/m, '')
    const licenses = collectLicenses(join(resources, 'app.asar'), mitText)
    writeFileSync(join(resources, 'npm-licenses.json'), JSON.stringify(licenses, null, 2), 'utf8')
    console.info(`[라이선스] ${licenses.length}개 고지 생성 완료 ${Math.round(performance.now() - started)}ms`)
  } catch (error) {
    console.error(`[라이선스] 생성 오류 ${Math.round(performance.now() - started)}ms`, error)
    throw error
  }
}
module.exports = afterPack
module.exports.collectLicenses = collectLicenses
module.exports.collectBundledPackages = collectBundledPackages
module.exports.formatLicenses = formatLicenses
