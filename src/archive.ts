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
 * Install OpenModelica from the portable CLI archives on
 * build.openmodelica.org. They contain omc, the simulation runtimes and
 * OMSimulator, and need no package manager and no administrator rights.
 */

import * as cache from '@actions/cache'
import * as core from '@actions/core'
import * as exec from '@actions/exec'
import * as tc from '@actions/tool-cache'

import * as crypto from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const buildServer = 'https://build.openmodelica.org'

/**
 * Versions with a portable archive, mapped to their directory on the build
 * server. `latest` is built from the master branch every night.
 */
const archiveChannels: Record<string, string> = {
  nightly: 'latest'
}

/**
 * @param versionInput  Value of the `version` input.
 * @returns True if versionInput is installed from a portable archive.
 */
export function hasArchive(versionInput: string): boolean {
  return Object.hasOwn(archiveChannels, versionInput)
}

/**
 * @param versionInput  Version with a portable archive, e.g. "nightly".
 * @param platform      Node.js platform, e.g. "linux".
 * @param arch          Node.js CPU architecture, e.g. "x64".
 * @returns URL of the CLI archive for the platform and architecture.
 */
export function archiveUrl(
  versionInput: string,
  platform: string = os.platform(),
  arch: string = os.arch()
): string {
  if (!hasArchive(versionInput)) {
    throw new Error(`No portable archive for OpenModelica ${versionInput}.`)
  }
  const channel = archiveChannels[versionInput]

  switch (platform) {
    case 'linux': {
      const cpu = {x64: 'x86_64', arm64: 'aarch64'}[arch]
      if (cpu) {
        return `${buildServer}/omc/builds/linux/${channel}/OpenModelica-CLI-${channel}-${cpu}-linux.tar.gz`
      }
      break
    }
    case 'win32':
      if (arch === 'x64') {
        return `${buildServer}/omc/builds/windows/${channel}/OpenModelica-CLI-${channel}-x86_64-windows.zip`
      }
      break
    case 'darwin':
      if (arch === 'x64' || arch === 'arm64') {
        return `${buildServer}/mac/binaries/${channel}/OpenModelica-CLI-${channel}-macos-universal.tar.gz`
      }
      break
  }
  throw new Error(
    `No portable archive of OpenModelica ${versionInput} for ${platform} ${arch}.`
  )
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
  const url = archiveUrl(versionInput)
  const channel = archiveChannels[versionInput]

  // Nightly archives keep their file name, so the cache key comes from the
  // ETag, which changes with every new build.
  const head = await fetch(url, {method: 'HEAD'})
  if (!head.ok) {
    throw new Error(`Could not find ${url}: HTTP ${head.status}`)
  }
  const stamp =
    head.headers.get('etag') ?? head.headers.get('last-modified') ?? ''
  const buildId = crypto
    .createHash('sha256')
    .update(`${url}\n${stamp}`)
    .digest('hex')
    .slice(0, 16)
  const key = `setup-openmodelica-${os.platform()}-${os.arch()}-${channel}-${buildId}`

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
    fs.rmSync(home, {recursive: true, force: true})
    core.info(`Downloading ${url}`)
    const file = await tc.downloadTool(url)
    core.info(`Extracting to ${home}`)
    if (url.endsWith('.zip')) {
      await tc.extractZip(file, home)
    } else {
      await tc.extractTar(file, home)
    }
    fs.rmSync(file, {force: true})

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
    throw new Error(`The archive ${url} has no bin directory.`)
  }
  core.info(`Adding ${bin} to PATH`)
  core.addPath(bin)
  core.exportVariable('OPENMODELICAHOME', home)
  core.setOutput('cache-hit', cacheHit)

  return home
}

/**
 * Python packages that OMSimulator needs. Since 2.0, bin/OMSimulator runs the
 * OMSimulator Python package with the python3 (python on Windows) on PATH.
 */
const omsimulatorPythonPackages = ['lxml', 'numpy', 'scipy']

/**
 * Install the Python packages for OMSimulator into a separate directory and
 * add it to PYTHONPATH. The Python environment of the runner stays unchanged.
 */
export async function installOMSimulatorDeps(): Promise<void> {
  const python = os.platform() === 'win32' ? 'python' : 'python3'
  const toolCache = process.env['RUNNER_TOOL_CACHE'] || os.tmpdir()
  const target = path.join(toolCache, 'OpenModelica', 'python-packages')

  core.info(
    `Installing ${omsimulatorPythonPackages.join(', ')} for OMSimulator to ${target}`
  )
  await exec.exec(python, [
    '-m',
    'pip',
    'install',
    '--quiet',
    '--disable-pip-version-check',
    '--upgrade',
    '--target',
    target,
    ...omsimulatorPythonPackages
  ])

  const pythonPath = process.env['PYTHONPATH']
  core.exportVariable(
    'PYTHONPATH',
    pythonPath ? `${target}${path.delimiter}${pythonPath}` : target
  )
}
