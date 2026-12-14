/*
 * This file is part of OpenModelica.
 *
 * Copyright (c) 1998-2026, Open Source Modelica Consortium (OSMC),
 * c/o Linköpings universitet, Department of Computer and Information Science,
 * SE-58183 Linköping, Sweden.
 *
 * All rights reserved.
 *
 * THIS PROGRAM IS PROVIDED UNDER THE TERMS OF AGPL VERSION 3 LICENSE OR
 * THIS OSMC PUBLIC LICENSE (OSMC-PL) VERSION 1.8.
 * ANY USE, REPRODUCTION OR DISTRIBUTION OF THIS PROGRAM CONSTITUTES
 * RECIPIENT'S ACCEPTANCE OF THE OSMC PUBLIC LICENSE OR THE GNU AGPL
 * VERSION 3, ACCORDING TO RECIPIENTS CHOICE.
 *
 * The OpenModelica software and the OSMC (Open Source Modelica Consortium)
 * Public License (OSMC-PL) are obtained from OSMC, either from the above
 * address, from the URLs:
 * http://www.openmodelica.org or
 * https://github.com/OpenModelica/ or
 * http://www.ida.liu.se/projects/OpenModelica,
 * and in the OpenModelica distribution.
 *
 * GNU AGPL version 3 is obtained from:
 * https://www.gnu.org/licenses/licenses.html#GPL
 *
 * This program is distributed WITHOUT ANY WARRANTY; without
 * even the implied warranty of MERCHANTABILITY or FITNESS
 * FOR A PARTICULAR PURPOSE, EXCEPT AS EXPRESSLY SET FORTH
 * IN THE BY RECIPIENT SELECTED SUBSIDIARY LICENSE CONDITIONS OF OSMC-PL.
 *
 * See the full OSMC Public License conditions for more details.
 *
 */

/*
 * Install OpenModelica from the portable CLI archives that openmodelicaup
 * installs (https://github.com/OpenModelica/openmodelicaup). The channel
 * index on build.openmodelica.org lists, for each channel and platform, the
 * manifest of the newest build. The manifest names the zip and lists its
 * files and symbolic links. The archives contain omc, the simulation
 * runtimes and OMSimulator, and need no package manager and no
 * administrator rights.
 */

import * as cache from '@actions/cache'
import * as core from '@actions/core'
import * as tc from '@actions/tool-cache'

import * as crypto from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

export const indexUrl =
  'https://build.openmodelica.org/omc/builds/channels.json'

/** Channel index formats this action can read. */
const indexFormat = 2

/**
 * Versions with a portable archive, mapped to their openmodelicaup channel.
 * `latest` is built from the master branch every night.
 */
const archiveChannels: Record<string, string> = {
  nightly: 'latest'
}

/** A build in the channel index. */
export interface Build {
  manifest: string
  sha256: string
  version: string
}

/** The channel index: channel, then platform, then the build. */
export interface Index {
  format: number
  channels: Record<string, Record<string, Build>>
}

/** The manifest of a zip. Only the fields the action needs. */
interface Manifest {
  version: string
  zip: string
  zip_size: number
  files: Array<{path: string; exec?: boolean}>
  links?: Array<{path: string; target: string}>
}

/**
 * @param versionInput  Value of the `version` input.
 * @returns True if versionInput is installed from a portable archive.
 */
export function hasArchive(versionInput: string): boolean {
  return Object.hasOwn(archiveChannels, versionInput)
}

/**
 * @param platform  Node.js platform, e.g. "linux".
 * @param arch      Node.js CPU architecture, e.g. "x64".
 * @returns The platforms of the channel index for this computer, preferred
 *          first: the build without the GUI clients (-cli), then the full
 *          build.
 */
export function platformKeys(
  platform: string = os.platform(),
  arch: string = os.arch()
): string[] {
  let key: string | undefined
  switch (platform) {
    case 'linux': {
      const cpu = ({x64: 'x86_64', arm64: 'aarch64'} as Record<string, string>)[
        arch
      ]
      if (cpu) key = `${cpu}-linux`
      break
    }
    case 'win32':
      if (arch === 'x64') key = 'x86_64-windows'
      break
    case 'darwin':
      if (arch === 'x64' || arch === 'arm64') key = 'macos-universal'
      break
  }
  return key ? [`${key}-cli`, key] : []
}

/**
 * Resolve a URL relative to the URL of the document that names it.
 */
export function joinUrl(base: string, url: string): string {
  return new URL(url, base).toString()
}

/**
 * @param index         The channel index.
 * @param versionInput  Version with a portable archive, e.g. "nightly".
 * @param platform      Node.js platform, e.g. "linux".
 * @param arch          Node.js CPU architecture, e.g. "x64".
 * @returns The build of the channel for the platform and architecture.
 */
export function findBuild(
  index: Index,
  versionInput: string,
  platform: string = os.platform(),
  arch: string = os.arch()
): Build {
  if (!hasArchive(versionInput)) {
    throw new Error(`No portable archive for OpenModelica ${versionInput}.`)
  }
  if (index.format !== indexFormat) {
    throw new Error(
      `The OpenModelica channel index has format ${index.format}, expected ${indexFormat}.`
    )
  }
  const channel = archiveChannels[versionInput]
  const builds = index.channels?.[channel] ?? {}
  for (const key of platformKeys(platform, arch)) {
    if (builds[key]) return builds[key]
  }
  throw new Error(
    `No portable archive of OpenModelica ${versionInput} for ${platform} ${arch}.`
  )
}

async function fetchOk(url: string): Promise<Response> {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`Could not download ${url}: HTTP ${response.status}`)
  }
  return response
}

function sha256(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex')
}

/**
 * Check that a path from the manifest stays below the installation
 * directory.
 */
function safePath(home: string, p: string): string {
  const full = path.resolve(home, p)
  if (!full.startsWith(path.resolve(home) + path.sep)) {
    throw new Error(`Unsafe path ${p} in the OpenModelica manifest.`)
  }
  return full
}

/**
 * Give the files their executable bits and create the symbolic links of
 * the manifest, which the zip does not contain.
 */
function applyManifest(home: string, manifest: Manifest): void {
  if (os.platform() === 'win32') return
  for (const f of manifest.files) {
    if (f.exec) fs.chmodSync(safePath(home, f.path), 0o755)
  }
  for (const l of manifest.links ?? []) {
    const link = safePath(home, l.path)
    safePath(home, path.join(path.dirname(l.path), l.target))
    fs.rmSync(link, {force: true})
    fs.mkdirSync(path.dirname(link), {recursive: true})
    fs.symlinkSync(l.target, link)
  }
}

/**
 * Download the archive, or restore it from the GitHub Actions cache, extract
 * it, add its bin directory to PATH and set OPENMODELICAHOME.
 *
 * @param versionInput  Version with a portable archive, e.g. "nightly".
 * @param useCache      Use the GitHub Actions cache.
 * @returns The installation directory (OPENMODELICAHOME).
 */
export async function installArchive(
  versionInput: string,
  useCache: boolean
): Promise<string> {
  const index = (await (await fetchOk(indexUrl)).json()) as Index
  const build = findBuild(index, versionInput)
  const channel = archiveChannels[versionInput]
  core.info(`OpenModelica ${versionInput} is ${build.version}`)

  // The index has the SHA-256 of the manifest, which has the size of the zip
  // and the SHA-256 of every file in it, so it identifies the build.
  const key = `setup-openmodelica-${os.platform()}-${os.arch()}-${channel}-${build.sha256.slice(0, 16)}`

  const toolCache = process.env['RUNNER_TOOL_CACHE'] || os.tmpdir()
  const home = path.join(toolCache, 'OpenModelica', channel, os.arch())

  const cacheAvailable = useCache && cache.isFeatureAvailable()
  let cacheHit = false
  if (cacheAvailable) {
    try {
      cacheHit = (await cache.restoreCache([home], key)) !== undefined
    } catch (error) {
      core.warning(`Could not restore OpenModelica from the cache: ${error}`)
    }
  }

  if (cacheHit) {
    core.info(`Restored OpenModelica from the cache (key ${key})`)
  } else {
    const manifestUrl = joinUrl(indexUrl, build.manifest)
    const manifestBytes = Buffer.from(
      await (await fetchOk(manifestUrl)).arrayBuffer()
    )
    if (sha256(manifestBytes) !== build.sha256) {
      throw new Error(
        `${manifestUrl} does not have the SHA-256 the channel index gives.`
      )
    }
    const manifest = JSON.parse(manifestBytes.toString('utf8')) as Manifest
    // The versioned zip, not the -latest- one, which a new build replaces.
    const url = joinUrl(manifestUrl, manifest.zip)

    fs.rmSync(home, {recursive: true, force: true})
    core.info(`Downloading ${url}`)
    const file = await tc.downloadTool(url)
    const size = fs.statSync(file).size
    if (size !== manifest.zip_size) {
      throw new Error(
        `${url} has ${size} bytes, the manifest says ${manifest.zip_size}.`
      )
    }
    core.info(`Extracting to ${home}`)
    await tc.extractZip(file, home)
    fs.rmSync(file, {force: true})
    applyManifest(home, manifest)

    if (cacheAvailable) {
      try {
        await cache.saveCache([home], key)
      } catch (error) {
        // Another job of the same workflow run may have saved it already.
        core.warning(`Could not save OpenModelica to the cache: ${error}`)
      }
    }
  }

  const bin = path.join(home, 'bin')
  if (!fs.existsSync(bin)) {
    throw new Error(`The OpenModelica archive has no bin directory.`)
  }
  core.info(`Adding ${bin} to PATH`)
  core.addPath(bin)
  core.exportVariable('OPENMODELICAHOME', home)
  core.setOutput('cache-hit', cacheHit)

  return home
}
