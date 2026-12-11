import { MakerDeb, debianArch, type MakerDebConfig } from '@electron-forge/maker-deb';
import type { MakerOptions } from '@electron-forge/maker-base';
import fs from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

export interface ExtraFile {
  /** Source path (repo-relative or absolute). */
  src: string;
  /** Destination inside the package, e.g. /usr/share/mime/packages/x.xml */
  dest: string;
  mode?: number;
  /** gzip -9n the file while copying (e.g. changelog.Debian.gz). */
  gzip?: boolean;
}

export interface DebPlusConfig extends MakerDebConfig {
  /** DEP-5 copyright file installed as /usr/share/doc/<name>/copyright. */
  copyrightFile: string;
  extraFiles: ExtraFile[];
}

/**
 * Forge's deb maker plus three things electron-installer-debian cannot do on
 * its own (docs/PLAN.md §13.1):
 * - install extra files outside /usr/lib/<name> (MIME XML, notices, icons),
 * - use our copyright file instead of Electron's LICENSE,
 * - use exactly our Depends list instead of a union with its defaults.
 * Still only needs npm + dpkg-deb.
 */
export class MakerDebPlus extends MakerDeb {
  constructor(private readonly plus: DebPlusConfig) {
    super(plus);
  }

  override async make({ dir, makeDir, targetArch }: MakerOptions): Promise<string[]> {
    // electron-installer-debian ships no types; describe what we use.
    interface InstallerBase {
      stagingDir: string;
      defaults: Record<string, unknown>;
      options: { packagePaths: string[] } & Record<string, unknown>;
      readonly contentFunctions: string[];
      generateDefaults(): Promise<unknown>;
      generateOptions(): Promise<unknown>;
      createStagingDir(): Promise<void>;
      createContents(): Promise<void>;
      createPackage(): Promise<void>;
      movePackage(): Promise<void>;
    }
    // @ts-expect-error: no type declarations
    const mod = (await import('electron-installer-debian')) as {
      Installer: new (data: unknown) => InstallerBase;
    };
    const { Installer } = mod;
    const { copyrightFile, extraFiles } = this.plus;

    class PlusInstaller extends Installer {
      override get contentFunctions(): string[] {
        // These run in parallel (Promise.all); permissions are fixed afterwards.
        return [...super.contentFunctions, 'copyExtraFiles'];
      }

      override async generateDefaults(): Promise<unknown> {
        const defaults = await super.generateDefaults();
        for (const key of ['depends', 'recommends', 'suggests', 'enhances', 'preDepends']) {
          this.defaults[key] = [];
        }
        return defaults;
      }

      async copyLicense(dest: string): Promise<void> {
        await fs.copyFile(path.resolve(copyrightFile), dest);
      }

      /**
       * Electron's release zip carries 0666/0777 modes and extraction does not
       * apply the umask, which would ship world-writable binaries. Normalise to
       * 0644/0755 (directories 0755) and keep chrome-sandbox setuid root.
       */
      async normalizePermissions(): Promise<void> {
        const walk = async (p: string): Promise<void> => {
          const st = await fs.lstat(p);
          if (st.isSymbolicLink()) return;
          if (st.isDirectory()) {
            await fs.chmod(p, 0o755);
            for (const name of await fs.readdir(p)) await walk(path.join(p, name));
            return;
          }
          const name = path.basename(p);
          // Shared libraries are mapped, not executed: 0644 (lintian
          // shared-library-is-executable).
          const exec = (st.mode & 0o111) !== 0 && !/\.so(\.\d+)*$/.test(name);
          await fs.chmod(p, name === 'chrome-sandbox' ? 0o4755 : exec ? 0o755 : 0o644);
        };
        await walk(path.join(this.stagingDir, 'usr'));
      }

      async copyExtraFiles(): Promise<void> {
        for (const f of extraFiles) {
          const target = path.join(this.stagingDir, f.dest);
          await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
          if (f.gzip) {
            // Deterministic gzip (no name/mtime), as Debian policy expects.
            const data = await fs.readFile(path.resolve(f.src));
            await fs.writeFile(target, gzipSync(data, { level: 9 }));
          } else {
            await fs.copyFile(path.resolve(f.src), target);
          }
          await fs.chmod(target, f.mode ?? 0o644);
        }
      }
    }

    const outDir = path.resolve(makeDir, 'deb', targetArch);
    await this.ensureDirectory(outDir);
    const data = {
      ...this.config,
      arch: debianArch(targetArch),
      src: dir,
      dest: outDir,
      rename: (dest: string) =>
        path.join(
          dest,
          '<%= name %>_<%= version %><% if (revision) { %>-<%= revision %><% } %>_<%= arch %>.deb',
        ),
      logger: (msg: string) => (process.env.DEBUG ? console.log(msg) : undefined),
    };
    const installer = new PlusInstaller(data);
    await installer.generateDefaults();
    await installer.generateOptions();
    await installer.createStagingDir();
    await installer.createContents();
    await installer.normalizePermissions();
    await installer.createPackage();
    await installer.movePackage();
    return installer.options.packagePaths;
  }
}
