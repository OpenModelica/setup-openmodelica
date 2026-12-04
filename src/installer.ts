/*
 * This file is part of OpenModelica.
 *
 * Copyright (c) 1998-2024, Open Source Modelica Consortium (OSMC),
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

import * as core from '@actions/core'
import * as exec from '@actions/exec'

import {cwd} from 'process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as semver from 'semver'
import * as util from './util.js'
import json from './versions.json' with {type: 'json'}

export type VersionType = {
  version: string
  aptname?: string
  type: string
  arch?: string
  address: string
}

// Store information about the environment
const osPlat = os.platform() // possible values: win32 (Windows), linux (Linux), darwin (macOS)
core.debug(`platform: ${osPlat}`)

/**
 * @returns An array of all OpenModelica versions available for download / install
 */
export function getOMVersions(): string[] {
  // Get versions
  const versions: string[] = []

  let osVersionLst: VersionType[] = []
  switch (osPlat) {
    case 'linux':
      osVersionLst = json.linux
      break
    case 'win32':
      osVersionLst = json.windows
      break
    default:
    // Array stays empty
  }

  for (const ver of osVersionLst) {
    versions.push(ver.version)
  }

  core.debug(`Available versions: ${versions.toString()}`)
  return versions
}

/**
 * @param versionInput Version to find
 * @returns Highest available version matching versionInput.
 */
export function getOMVersion(versionInput: string): VersionType {
  if (osPlat !== 'linux' && osPlat !== 'win32') {
    throw new Error(`getOMVersion: OS ${osPlat} not supported.`)
  }

  let maxVersion: string | null

  if (
    versionInput === 'nightly' ||
    versionInput === 'stable' ||
    versionInput === 'release'
  ) {
    maxVersion = versionInput
  } else {
    // Use the highest available version that matches versionInput
    const availableReleases = getOMVersions()
    core.debug(`Available versions ${availableReleases}`)
    maxVersion = semver.maxSatisfying(availableReleases, versionInput)
    if (maxVersion == null) {
      throw new Error(
        `Could not find a OpenModelica version that matches ${versionInput}`
      )
    }
  }
  core.debug(`Searching for ${versionInput}, found max version: ${maxVersion}`)

  // Return highest version from versions.json
  let osVersionLst: VersionType[] = []
  switch (osPlat) {
    case 'linux':
      osVersionLst = json.linux
      break
    case 'win32':
      osVersionLst = json.windows
      break
    default:
    // Array stays empty
  }
  for (const ver of osVersionLst) {
    if (ver.version === maxVersion) {
      return ver
    }
  }
  throw new Error(`Could not find version ${maxVersion} in database.`)
}

/**
 * Install OpenModelica packages with apt.
 *
 * @param packages      APT packages to install.
 * @param version       Version object to install.
 * @param bit           String specifying 32 or 64 bit version.
 * @param useSudo       true if root rights are required.
 */
async function aptInstallOM(
  packages: string[],
  version: VersionType,
  bit: string,
  useSudo: boolean
): Promise<void> {
  let sudo: string
  if (useSudo) {
    sudo = 'sudo'
  } else {
    sudo = ''
  }

  // Get architecture
  let out = await exec.getExecOutput(`/bin/bash -c "dpkg --print-architecture"`)
  let arch = out.stdout.trim()
  switch (arch) {
    case 'amd64':
      if (bit === '32') arch = 'i386'
      break
    case 'arm64':
      if (bit === '32') arch = 'armhf'
      break
    case 'armhf':
      if (bit === '64')
        throw new Error(`Architecture is "armhf", 64bit not supported.`)
      break
    case 'i386':
      if (bit === '64')
        throw new Error(`Architecture is "i386", 64bit not supported.`)
      break
    default:
      throw new Error(`Unknown architecture ${arch}.`)
  }

  // Check if distribution is available
  out = await exec.getExecOutput(`/bin/bash -c "lsb_release -cs"`)
  const distro = out.stdout.trim()
  if (
    version.version !== 'nightly' &&
    version.version !== 'stable' &&
    version.version !== 'release'
  ) {
    const response = await fetch(`${version.address}dists/${distro}`)
    if (response.status === 404) {
      throw new Error(
        `Distribution ${distro} not available for OpenModelica version ${version.version}.`
      )
    }
  }

  // Remove old previous openmodelica.list
  await exec.exec(
    `/bin/bash -c "${sudo} rm -f /etc/apt/sources.list.d/openmodelica.list /usr/share/keyrings/openmodelica-keyring.gpg"`
  )

  // Add OpenModelica PGP public key
  await exec.exec(
    `/bin/bash -c "curl -fsSL http://build.openmodelica.org/apt/openmodelica.asc ${'|'} ${sudo} gpg --dearmor -o /usr/share/keyrings/openmodelica-keyring.gpg"`
  )

  await exec.exec(
    `/bin/bash -c "echo deb [arch=${arch} signed-by=/usr/share/keyrings/openmodelica-keyring.gpg] \
    ${version.address} ${distro} ${version.type} \
    ${'|'} ${sudo} tee /etc/apt/sources.list.d/openmodelica.list"`
  )

  // Install OpenModelica packages
  core.info(`Running apt-get install`)
  await exec.exec(`${sudo} apt-get clean`)
  await exec.exec(`${sudo} apt-get update`)
  for (const pkg of packages) {
    if (version.type === 'nightly' || !version.aptname) {
      core.debug(`Running: /bin/bash -c "${sudo} apt-get install ${pkg} -qy"`)
      await exec.exec(`/bin/bash -c "${sudo} apt-get install ${pkg} -qy"`)
    } else {
      core.debug(
        `/bin/bash -c "${sudo} apt-get install ${pkg}=${version.aptname} -V -qy`
      )
      await exec.exec(
        `/bin/bash -c "${sudo} apt-get install ${pkg}=${version.aptname} -V -qy"`
      )
    }
  }
}

/**
 * Install omc using the Windows installer executable.
 *
 * @param version       Version object to install.
 * @param bit           String specifying 32 or 64 bit version.
 */
async function winInstallOM(version: VersionType, bit: string): Promise<void> {
  // Download OpenModelica installer to tmp/
  const installer = await util.downloadCachedSync(
    version.address,
    'tmp',
    version.version === 'nightly'
  )

  if (bit !== version.arch) {
    throw new Error(`Architecture doesn't match architecture of version.`)
  }

  // Run installer
  core.info(`Running installer ${installer}`)
  await exec.exec(`${installer} /S /v /qn`)

  // Add OpenModelica to PATH and set OPENMODELICAHOME
  const openmodelicahome = fs
    .readdirSync('C:\\Program Files\\')
    .filter(function (file) {
      return (
        fs.lstatSync(path.join('C:\\Program Files\\', file)).isDirectory() &&
        file.startsWith('OpenModelica')
      )
    })
  const pathToOmc = path.join('C:\\Program Files\\', openmodelicahome[0], 'bin')
  core.info(`Adding ${pathToOmc} to PATH`)
  core.addPath(pathToOmc)
  core.exportVariable(
    'OPENMODELICAHOME',
    path.join('C:\\Program Files\\', openmodelicahome[0])
  )

  // Clean up. Failures are non-fatal: Windows may briefly lock the installer file
  // after execution (e.g. antivirus scan), so we warn rather than fail the action.
  try {
    fs.rmSync('tmp', {recursive: true, force: true, maxRetries: 10})
  } catch (err) {
    core.warning(`Failed to remove installer temp directory: ${err}`)
  }
}

/**
 * Install OpenModelica packages (omc, OMSimulator)
 *
 * @param packages            (APT) packages to install.
 * @param version             Version of OpenModelica to be installed.
 * @param architectureInput   64 or 32 bit.
 */
export async function installOM(
  packages: string[],
  version: VersionType,
  architectureInput: string
): Promise<void> {
  switch (osPlat) {
    case 'linux':
      await aptInstallOM(packages, version, architectureInput, true)
      break
    case 'win32':
      await winInstallOM(version, architectureInput)
      break
    default:
      throw new Error(`Platform ${osPlat} is not supported`)
  }
}

/**
 * Test if program has been installed and print the version.
 */
export async function showVersion(program: string): Promise<string> {
  const out = await exec.getExecOutput(program, ['--version'])

  if (out.exitCode !== 0) {
    core.debug(`Error message: ${out.stderr}`)
    core.setFailed(
      Error(
        `${program} could not be installed properly. Exit code: ${out.exitCode}`
      )
    )
  }

  // Output is e.g. "OpenModelica 1.26.3" (Linux release),
  // "OpenModelica v1.26.3 (64-bit)" (Windows) or
  // "v2.0.0-dev.12+gff31008.cmake" (CMake-based nightly)
  const tokens = out.stdout.trim().split(/\s+/)
  const token = tokens.find(t => /^v?\d+\.\d+/.test(t)) ?? tokens[1]
  const version = token?.replace(/^v(?=\d)/, '')
  return version
}

/**
 * Install Modelica libraries with the OpenModelica package manager
 *
 * @param librariesInput  List of Modelica libraries with versions
 */
export async function installLibs(librariesInput: string[]): Promise<void> {
  const filename = genInstallScript(librariesInput)

  // Run install script
  core.info(`Running install script ${filename}`)
  await exec.exec(`omc`, [filename])

  // Clean up
  fs.rmSync(filename)
}

/**
 * Write install script for Modelica libraries
 * @param librariesInput
 */
function genInstallScript(librariesInput: string[]): string {
  const filename = path.join(cwd(), 'installLibs.mos')

  const installPackages: string[] = []
  for (const library of librariesInput) {
    const matches = library.match(/\s*\b(\w+)\b\s*(.*)\b/)
    if (!matches) {
      throw new Error(`Invalid library name ${library}`)
    }
    const name = matches[1]
    const version = matches[2]
    installPackages.push(`if not installPackage(${name}, "${version}", exactMatch=true) then
  print("Failed to install ${library}");
  print(getErrorString());
  exit(1);
else
  print("Installed: ${library}\\n");
end if;\n`)
  }
  const content = `updatePackageIndex(); getErrorString();
${installPackages.join('\n')}`

  // Write file
  core.debug(`Writing ${filename}`)
  fs.writeFile(filename, content, function (err) {
    if (err) {
      core.setFailed(Error(`Failed to write install script ${filename}.`))
    }
  })

  return filename
}

/**
 * Install OpenModelica omc-diff program.
 *
 * @param useSudo       true if root rights are required.
 */
export async function installOmcDiff(useSudo: boolean): Promise<void> {
  switch (osPlat) {
    case 'linux':
      break
    case 'win32':
      core.info(`Windows version of OpenModelica already installs omc-diff.`)
      return
    default:
      throw new Error(
        `omc-diff not available for platform ${osPlat}. Open a feature request on https://github.com/OpenModelica/omc-diff.`
      )
  }

  const sudo: string = useSudo ? 'sudo' : ''

  // Download executable from https://github.com/AnHeuermann/omc-diff/
  const url =
    'https://github.com/AnHeuermann/omc-diff/releases/download/v0.1/linux-64.tar.gz'
  const file = url.split('/').pop()
  if (file === undefined) {
    throw new Error(`Something wrong with the url`)
  }
  await exec.exec(`wget ${url}`)

  // Extract .tar.gz
  await exec.exec(`${sudo} tar -xvf ${file} -C /usr/bin/`)

  // Clean up
  fs.rmSync(file)
}

/**
 * Python packages that OMSimulator needs. Since 2.0, bin/OMSimulator runs the
 * OMSimulator Python package with the python3 (python on Windows) on PATH.
 */
const omsimulatorPythonPackages = ['lxml', 'numpy', 'scipy']

/**
 * @param home  OPENMODELICAHOME of a portable archive, if any.
 * @returns True if OMSimulator is the Python package of OpenModelica 1.28 and
 *          newer, false for the older native OMSimulator executable.
 */
export function omsimulatorIsPython(home?: string): boolean {
  const libDirs = [home ? path.join(home, 'lib') : '', '/usr/lib']
  for (const libDir of libDirs) {
    if (!libDir || !fs.existsSync(libDir)) continue
    for (const triple of fs.readdirSync(libDir)) {
      const init = path.join(
        libDir,
        triple,
        'omc',
        'OMSimulator',
        '__init__.py'
      )
      if (fs.existsSync(init)) return true
    }
  }
  return false
}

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
