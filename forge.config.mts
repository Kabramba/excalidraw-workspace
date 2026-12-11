import type { ForgeConfig } from '@electron-forge/shared-types';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerDebPlus } from './packaging/maker-deb-plus';

const NAME = 'excalidraw-workspace';
const iconSizes = [16, 24, 32, 48, 64, 128, 256, 512];

const config: ForgeConfig = {
  packagerConfig: {
    asar: true,
    name: NAME,
    executableName: NAME,
    // Available at process.resourcesPath at runtime (window icon, Help > Licenses).
    extraResource: ['THIRD_PARTY_NOTICES', 'packaging/icons/png/256.png'],
    // Windows: packager adds the extension (.ico) and embeds it in the .exe.
    icon: 'packaging/icons/excalidraw-workspace',
    win32metadata: {
      CompanyName: 'Kabir Raval',
      ProductName: 'Excalidraw Workspace',
      FileDescription: 'Excalidraw Workspace',
      InternalName: NAME,
      OriginalFilename: `${NAME}.exe`,
    },
  },
  rebuildConfig: {},
  makers: [
    // Windows installer: per-user install to %LOCALAPPDATA%\excalidraw_workspace,
    // no admin rights; shortcuts and the .excalidraw association are set up by
    // the app itself on Squirrel's install/update/uninstall events
    // (src/main/app/squirrel.ts).
    new MakerSquirrel({
      name: 'excalidraw_workspace', // no dashes: Squirrel parses "<id>-<version>-full.nupkg"
      title: 'Excalidraw Workspace',
      authors: 'Kabir Raval',
      description: 'Tabbed desktop editor for .excalidraw files with real autosave',
      exe: `${NAME}.exe`,
      setupExe: 'ExcalidrawWorkspaceSetup.exe',
      setupIcon: 'packaging/icons/excalidraw-workspace.ico',
      nuspecTemplate: 'packaging/windows/squirrel.nuspectemplate',
      noMsi: true,
    }),
    // Portable build: unzip anywhere and run excalidraw-workspace.exe.
    new MakerZIP({}, ['win32']),
    new MakerDebPlus({
      options: {
        name: NAME,
        productName: 'Excalidraw Workspace',
        genericName: 'Diagram Editor',
        description: 'Tabbed desktop editor for .excalidraw files with real autosave',
        productDescription:
          'Opens .excalidraw drawings in tabs with the stock Excalidraw editor, autosaves ' +
          'every change atomically to the original file, keeps rolling backups with a ' +
          'restore dialog, recovers unsaved work after a crash and restores the previous ' +
          'session. Works fully offline.',
        section: 'graphics',
        priority: 'optional',
        version: '0.1.0',
        revision: '1',
        maintainer: 'Kabir Raval <90386971+Kabramba@users.noreply.github.com>',
        homepage: 'https://github.com/Kabramba/excalidraw-workspace',
        bin: NAME,
        // Forge's type only lists main categories; additional ones are valid freedesktop values.
        categories: ['Graphics', '2DGraphics', 'VectorGraphics'] as Array<'Graphics'>,
        mimeType: ['application/vnd.excalidraw+json'],
        // electron-installer-debian accepts a size->file map (hicolor theme);
        // Forge's type only declares a single path.
        icon: {
          scalable: 'packaging/icons/excalidraw-workspace.svg',
          ...Object.fromEntries(
            iconSizes.map((s) => [`${s}x${s}`, `packaging/icons/png/${s}.png`]),
          ),
        } as unknown as string,
        desktopTemplate: 'packaging/deb/desktop.ejs',
        scripts: { postinst: 'packaging/deb/postinst', postrm: 'packaging/deb/postrm' },
        // Exactly the packages providing the libraries the binaries link against
        // (scripts/check-deb-depends.sh verifies this), with t64 alternatives.
        depends: [
          'libasound2t64 | libasound2',
          'libatk-bridge2.0-0t64 | libatk-bridge2.0-0',
          'libatk1.0-0t64 | libatk1.0-0',
          'libatspi2.0-0t64 | libatspi2.0-0',
          'libc6',
          'libcairo2',
          'libcups2t64 | libcups2',
          'libdbus-1-3',
          'libexpat1',
          'libgbm1',
          'libgcc-s1',
          'libglib2.0-0t64 | libglib2.0-0',
          'libgtk-3-0t64 | libgtk-3-0',
          'libnspr4',
          'libnss3',
          'libpango-1.0-0',
          'libudev1',
          'libx11-6',
          'libxcb1',
          'libxcomposite1',
          'libxdamage1',
          'libxext6',
          'libxfixes3',
          'libxkbcommon0',
          'libxrandr2',
          'xdg-utils',
        ],
        recommends: ['shared-mime-info', 'desktop-file-utils'],
        lintianOverrides: [
          // Prebuilt Electron/Chromium binaries.
          'embedded-library',
          'unstripped-binary-or-object',
          'hardening-no-fortify-functions',
          // Chromium's sandbox helper must be setuid root (Ubuntu 24.04 AppArmor).
          'setuid-binary',
          // GUI app without a man page.
          'no-manual-page',
          // Not uploaded to Debian; there is no ITP bug to close.
          'initial-upload-closes-no-bugs',
        ],
      },
      copyrightFile: 'packaging/deb/copyright',
      extraFiles: [
        {
          src: 'packaging/mime/excalidraw-workspace.xml',
          dest: '/usr/share/mime/packages/excalidraw-workspace.xml',
        },
        {
          src: 'THIRD_PARTY_NOTICES',
          dest: '/usr/share/doc/excalidraw-workspace/THIRD_PARTY_NOTICES',
        },
        {
          src: 'packaging/icons/excalidraw-workspace.svg',
          dest: '/usr/share/icons/hicolor/scalable/mimetypes/application-vnd.excalidraw+json.svg',
        },
        {
          src: 'packaging/deb/changelog',
          dest: '/usr/share/doc/excalidraw-workspace/changelog.Debian.gz',
          gzip: true,
        },
      ],
    }),
  ],
  plugins: [
    new VitePlugin({
      build: [
        { entry: 'src/main/main.ts', config: 'vite.main.config.mts', target: 'main' },
        { entry: 'src/preload/preload.ts', config: 'vite.preload.config.mts', target: 'preload' },
      ],
      renderer: [{ name: 'main_window', config: 'vite.renderer.config.mts' }],
    }),
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
      [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
    }),
  ],
};

export default config;
