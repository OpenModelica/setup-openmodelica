import * as archive from '../src/archive.js'
import * as installer from '../src/installer.js'
import * as exec from '@actions/exec'

import * as fs from 'fs'
import * as os from 'os'
import {expect, test} from '@jest/globals'

const osPlat = os.platform()

switch (osPlat) {
  case 'linux':
    linuxTests()
    break
  case 'win32':
    windowsTests()
    break
  default:
    throw new Error(`Platform ${osPlat} is not supported`)
}
commonTests()

/**
 * Uninstall OpenModelica on Linux system using apt-get purge.
 */
async function purgeOMC(): Promise<void> {
  const fileContent = fs.readFileSync('/var/log/apt/history.log').toString()
  const matches = fileContent.match('Install: .*omc.*')
  if (matches != null && matches.length > 0) {
    const toRemove = matches[matches.length - 1]
      .replace('Install: ', '')
      .replace(/:[^)]*\),*/g, '')
    console.log(`Files to remove: ${toRemove}`)
    await exec.exec(
      `/bin/bash -c "sudo apt-get purge ${toRemove} -qy ${'||'} sudo apt-get autoremove -qy"`
    )
  }
}

/**
 * Install the nightly portable archive without the GitHub Actions cache and
 * return the version of its omc. Restores PATH and OPENMODELICAHOME, so that
 * the following tests do not use the archive.
 */
async function installNightlyArchive(): Promise<string> {
  const oldPath = process.env['PATH']
  const oldHome = process.env['OPENMODELICAHOME']
  try {
    const home = await archive.installArchive('nightly', false)
    expect(process.env['OPENMODELICAHOME']).toEqual(home)
    return await installer.showVersion('omc')
  } finally {
    process.env['PATH'] = oldPath
    if (oldHome === undefined) {
      delete process.env['OPENMODELICAHOME']
    } else {
      process.env['OPENMODELICAHOME'] = oldHome
    }
  }
}

/**
 * Tests for Linux.
 */
function linuxTests(): void {
  test('Get Linux versions', async () => {
    installer.getOMVersions()
  })

  test('Get some versions', async () => {
    let outVer: installer.VersionType

    outVer = installer.getOMVersion('1')
    expect(outVer.version).toEqual('1.27.1')

    outVer = installer.getOMVersion('1.18')
    expect(outVer.version).toEqual('1.18.1')

    outVer = installer.getOMVersion('1.18.1')
    expect(outVer.version).toEqual('1.18.1')

    outVer = installer.getOMVersion('1.18.0')
    expect(outVer.version).toEqual('1.18.0')

    outVer = installer.getOMVersion('nightly')
    expect(outVer.type).toEqual('nightly')

    outVer = installer.getOMVersion('stable')
    expect(outVer.type).toEqual('stable')

    outVer = installer.getOMVersion('release')
    expect(outVer.type).toEqual('release')
  })

  test(
    'Install 64 bit OpenModelica release 1.27.1',
    async () => {
      await purgeOMC()
      const version = installer.getOMVersion('1.27.1')
      await installer.installOM(['omc'], version, '64')
      const resVer = await installer.showVersion('omc')
      expect(resVer).toEqual('1.27.1')
    },
    10 * 60000
  )

  test(
    'Try to install 64 bit OpenModelica release 1.22.3 which is not available on noble or newer',
    async () => {
      await purgeOMC()
      const version = installer.getOMVersion('1.22.3')
      expect(version.version).toEqual('1.22.3')
      await expect(installer.installOM(['omc'], version, '64')).rejects.toThrow(
        /^Distribution \w+ not available for OpenModelica version 1\.22\.3\.$/
      )
    },
    10 * 60000
  )

  test(
    'Install 64 bit OpenModelica nightly from the portable archive',
    async () => {
      const resVer = await installNightlyArchive()
      expect(resVer).toMatch(/^2\.0\.0[~-]dev/)
    },
    10 * 60000
  )

  test(
    'Install 64 bit OpenModelica stable',
    async () => {
      await purgeOMC()
      const version = installer.getOMVersion('stable')
      await installer.installOM(['omc'], version, '64')
      const resVer = await installer.showVersion('omc')
      expect(resVer).toMatch(/^1\.28\.0/)
    },
    10 * 60000
  )

  test(
    'Install 64 bit OpenModelica release',
    async () => {
      await purgeOMC()
      const version = installer.getOMVersion('release')
      await installer.installOM(['omc'], version, '64')
      const resVer = await installer.showVersion('omc')
      expect(resVer).toContain('1.27.')
    },
    10 * 60000
  )

  test(
    'Install 64 bit OpenModelica 1.26',
    async () => {
      await purgeOMC()
      const version = installer.getOMVersion('1.26')
      expect(version.version).toEqual('1.26.9')
      await installer.installOM(['omc'], version, '64')
      const resVer = await installer.showVersion('omc')
      expect(resVer).toContain('1.26.9')
    },
    10 * 60000
  )

  test(
    'Install OMSimulator',
    async () => {
      await purgeOMC()
      const version = installer.getOMVersion('release')
      const packages = ['omc', 'omsimulator']
      await installer.installOM(packages, version, '64')
      const resVer = await installer.showVersion('OMSimulator')
      expect(resVer).toContain('2.1.3')
    },
    10 * 60000
  )
}

/**
 * Tests for Windows.
 */
function windowsTests(): void {
  test(
    'Install 64 bit OpenModelica nightly from the portable archive',
    async () => {
      const resVer = await installNightlyArchive()
      expect(resVer).toMatch(/^2\.0\.0[~-]dev/)
    },
    10 * 60000
  )

  test(
    'Install 64 bit OpenModelica release 1.26.3',
    async () => {
      const version = installer.getOMVersion('1.26.3')
      expect(version.version).toEqual('1.26.3')
      await installer.installOM(['omc'], version, '64')
      const resVer = await installer.showVersion('omc')
      expect(resVer).toContain('1.26.3')
    },
    60 * 60000
  )
}

/**
 * Test for Windows and Linux.
 */
function commonTests(): void {
  test('Portable archives in the channel index', () => {
    expect(archive.hasArchive('nightly')).toBe(true)
    expect(archive.hasArchive('release')).toBe(false)
    expect(archive.hasArchive('1.27.1')).toBe(false)

    expect(archive.platformKeys('linux', 'x64')).toEqual([
      'x86_64-linux-cli',
      'x86_64-linux'
    ])
    expect(archive.platformKeys('linux', 'arm64')).toEqual([
      'aarch64-linux-cli',
      'aarch64-linux'
    ])
    expect(archive.platformKeys('win32', 'x64')).toEqual([
      'x86_64-windows-cli',
      'x86_64-windows'
    ])
    expect(archive.platformKeys('darwin', 'arm64')).toEqual([
      'macos-universal-cli',
      'macos-universal'
    ])
    expect(archive.platformKeys('win32', 'ia32')).toEqual([])

    const build = (name: string): archive.Build => ({
      manifest: `${name}.zip.manifest.json`,
      sha256: '0'.repeat(64),
      version: 'v2.0.0-dev-1-gabc'
    })
    const index = {
      format: 2,
      channels: {
        latest: {
          'x86_64-linux-cli': build('linux-cli'),
          'x86_64-linux': build('linux'),
          'x86_64-windows': build('windows')
        }
      }
    }
    expect(
      archive.findBuild(index, 'nightly', 'linux', 'x64').manifest
    ).toEqual('linux-cli.zip.manifest.json')
    expect(
      archive.findBuild(index, 'nightly', 'win32', 'x64').manifest
    ).toEqual('windows.zip.manifest.json')
    expect(() =>
      archive.findBuild(index, 'nightly', 'darwin', 'arm64')
    ).toThrow('No portable archive of OpenModelica nightly for darwin arm64.')
    expect(() => archive.findBuild(index, '1.27.1', 'linux', 'x64')).toThrow(
      'No portable archive for OpenModelica 1.27.1.'
    )
    expect(() =>
      archive.findBuild({...index, format: 3}, 'nightly', 'linux', 'x64')
    ).toThrow('The OpenModelica channel index has format 3, expected 2.')

    expect(
      archive.joinUrl(archive.indexUrl, 'linux/openmodelicaup/latest/a.json')
    ).toEqual(
      'https://build.openmodelica.org/omc/builds/linux/openmodelicaup/latest/a.json'
    )
    expect(
      archive.joinUrl(
        'https://build.openmodelica.org/omc/builds/linux/a.json',
        'a.zip'
      )
    ).toEqual('https://build.openmodelica.org/omc/builds/linux/a.zip')
  })

  test(
    'Install Modelica libraries',
    async () => {
      let output = ''
      const originalWrite = process.stdout.write.bind(process.stdout)

      // Redirect stdout
      process.stdout.write = (chunk: Uint8Array | string): boolean => {
        output += chunk.toString()
        return true
      }

      try {
        const libraries = ['Modelica 4.0.0', 'NeuralNetwork 2.1.0']
        await installer.installLibs(libraries)

        expect(output).toContain('Installed: Modelica 4.0.0')
        expect(output).toContain('Installed: NeuralNetwork 2.1.0')
      } finally {
        // Restore original stdout
        process.stdout.write = originalWrite
      }
    },
    10 * 60000
  )
}
