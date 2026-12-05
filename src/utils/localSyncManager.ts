import { isTauri } from './tauriUtils';
import * as tauriFs from '@tauri-apps/plugin-fs';
import { gitignoreCompleto } from './gitignoreDefaults'
import { BaseDirectory, join } from '@tauri-apps/api/path';
import git from 'isomorphic-git';
import http from 'isomorphic-git/http/web';
import { GitConfigManager } from './gitConfigManager';
import {
  GENERATED_MANIFEST, GENERATOR_AUTHOR, filesToRemove, manifestContent, parseManifest, bootstrapGenerated, executablePaths,
  generatedCommitMessage, mergeCommitMessage, reviewCommitMessage, hasConflictMarkers,
} from './syncPlan';

class NodeError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

const handleFsError = (err: any) => {
  const msg = err?.message || String(err);
  if (msg.includes('os error 3') || msg.includes('os error 2') || msg.includes('cannot find') || msg.includes('não pode encontrar') || msg.includes('No such file') || msg.includes('not found') || msg.includes('Failed to get metadata')) {
    throw new NodeError(msg, 'ENOENT');
  }
  throw err;
};

// Create a pseudo-fs adapter that maps isomorphic-git's required fs methods to Tauri's plugin-fs
const tauriFsAdapter = {
  promises: {
    readFile: async (path: string, opts?: any) => {
      try {
        const isUtf8 = opts === 'utf8' || opts?.encoding === 'utf8';
        if (isUtf8) {
          return await tauriFs.readTextFile(path, { baseDir: BaseDirectory.Home });
        }
        return await tauriFs.readFile(path, { baseDir: BaseDirectory.Home });
      } catch (err) {
        handleFsError(err);
      }
    },
    writeFile: async (path: string, data: any, opts?: any) => {
      try {
        if (typeof data === 'string') {
          return await tauriFs.writeTextFile(path, data, { baseDir: BaseDirectory.Home });
        }
        return await tauriFs.writeFile(path, data, { baseDir: BaseDirectory.Home });
      } catch (err) {
        handleFsError(err);
      }
    },
    unlink: async (path: string) => {
      try {
        return await tauriFs.remove(path, { baseDir: BaseDirectory.Home });
      } catch (err) {
        handleFsError(err);
      }
    },
    readdir: async (path: string) => {
      try {
        const entries = await tauriFs.readDir(path, { baseDir: BaseDirectory.Home });
        // Filter out massive ignored directories to prevent isomorphic-git from traversing them and crashing IPC
        return entries
          .map(e => e.name)
          .filter(name => !['node_modules', '.next'].includes(name));
      } catch (err) {
        handleFsError(err);
        return [];
      }
    },
    mkdir: async (path: string) => {
      try {
        return await tauriFs.mkdir(path, { baseDir: BaseDirectory.Home, recursive: true });
      } catch (err) {
        handleFsError(err);
      }
    },
    rmdir: async (path: string) => {
      try {
        return await tauriFs.remove(path, { baseDir: BaseDirectory.Home, recursive: true });
      } catch (err) {
        handleFsError(err);
      }
    },
    stat: async (path: string) => {
      try {
        const stat = await tauriFs.stat(path, { baseDir: BaseDirectory.Home });
        return {
          ...stat,
          mtime: stat.mtime ? new Date(stat.mtime) : new Date(),
          ctime: stat.mtime ? new Date(stat.mtime) : new Date(),
          mode: (stat as any).mode || (stat.isDirectory ? 0o40000 : 0o100644),
          dev: (stat as any).dev || 1,
          ino: (stat as any).ino || 1,
          uid: (stat as any).uid || 0,
          gid: (stat as any).gid || 0,
          size: stat.size || 0,
          isDirectory: () => stat.isDirectory,
          isFile: () => stat.isFile,
          isSymbolicLink: () => stat.isSymlink,
        };
      } catch (err) {
        handleFsError(err);
      }
    },
    lstat: async (path: string) => {
      try {
        const stat = await tauriFs.lstat(path, { baseDir: BaseDirectory.Home });
        return {
          ...stat,
          mtime: stat.mtime ? new Date(stat.mtime) : new Date(),
          ctime: stat.mtime ? new Date(stat.mtime) : new Date(),
          mode: (stat as any).mode || (stat.isDirectory ? 0o40000 : 0o100644),
          dev: (stat as any).dev || 1,
          ino: (stat as any).ino || 1,
          uid: (stat as any).uid || 0,
          gid: (stat as any).gid || 0,
          size: stat.size || 0,
          isDirectory: () => stat.isDirectory,
          isFile: () => stat.isFile,
          isSymbolicLink: () => stat.isSymlink,
        };
      } catch (err) {
        handleFsError(err);
      }
    },
    readlink: async (path: string) => {
      throw new Error("Symlinks not fully supported by this adapter");
    },
    symlink: async (target: string, path: string) => {
      throw new Error("Symlinks not fully supported by this adapter");
    }
  }
};

export class LocalSyncManager {
  private projectId: string;
  private projectSlug: string;
  private projectDir: string;

  constructor(projectId: string, projectSlug: string) {
    this.projectId = projectId;
    this.projectSlug = projectSlug || 'default-project';
    this.projectDir = `AGTech/MetaBuilderPRO/${this.projectSlug}`;
  }

  /** Quem assina os commits do dev (o login do MetaBuilder). Sem identidade, o nome genérico de sempre. */
  private author = { name: 'MetaBuilder Dev', email: 'dev@metabuilder.app' }
  public setAuthor(name: string, email: string) {
    if (name.trim() && email.trim()) this.author = { name: name.trim(), email: email.trim() }
  }

  public async getConfiguredBranches() {
    const configManager = new GitConfigManager(this.projectSlug);
    const config = await configManager.getConfig();
    return {
      local: config.branchLocal || 'local',
      upstream: config.branchUpstream || 'upstream',
      sandbox: config.branchSandbox || 'sync-sandbox'
    };
  }

  /**
   * Initializes the local project directory and git repository if they don't exist.
   */
  public async initLocalProject() {
    if (!isTauri()) throw new Error("Local sync is only available on the Desktop App.");
    
    // Ensure base directory exists
    await tauriFs.mkdir(this.projectDir, { baseDir: BaseDirectory.Home, recursive: true });

    // Check if .git exists
    let gitExists = false;
    try {
      await tauriFs.stat(`${this.projectDir}/.git`, { baseDir: BaseDirectory.Home });
      gitExists = true;
    } catch {
      gitExists = false;
    }

    if (!gitExists) {
      const { local } = await this.getConfiguredBranches();
      // Doesn't exist, init git
      await git.init({ fs: tauriFsAdapter, dir: this.projectDir, defaultBranch: local });
      
      // Create an initial commit so we have a HEAD, preventing branching errors
      await tauriFsAdapter.promises.writeFile(`${this.projectDir}/.metabuilder`, 'Initialized by MetaBuilder PRO');
      const defaultGitIgnore = gitignoreCompleto('');
      await tauriFsAdapter.promises.writeFile(`${this.projectDir}/.gitignore`, defaultGitIgnore);
      
      await git.add({ fs: tauriFsAdapter, dir: this.projectDir, filepath: '.metabuilder' });
      await git.add({ fs: tauriFsAdapter, dir: this.projectDir, filepath: '.gitignore' });
      
      await git.commit({
        fs: tauriFsAdapter,
        dir: this.projectDir,
        author: { name: 'System', email: 'system@metabuilder.app' },
        message: 'Initial project setup'
      });
    } else {
      // .git exists, but let's make sure it has at least one commit
      try {
        await git.log({ fs: tauriFsAdapter, dir: this.projectDir, depth: 1 });
      } catch {
        // Repo exists but no commits yet (maybe it crashed halfway previously)
        await tauriFsAdapter.promises.writeFile(`${this.projectDir}/.metabuilder`, 'Initialized by MetaBuilder PRO');
        const defaultGitIgnore = gitignoreCompleto('');
        await tauriFsAdapter.promises.writeFile(`${this.projectDir}/.gitignore`, defaultGitIgnore);
        
        await git.add({ fs: tauriFsAdapter, dir: this.projectDir, filepath: '.metabuilder' });
        await git.add({ fs: tauriFsAdapter, dir: this.projectDir, filepath: '.gitignore' });
        await git.commit({
          fs: tauriFsAdapter,
          dir: this.projectDir,
          author: { name: 'System', email: 'system@metabuilder.app' },
          message: 'Initial project setup'
        });
      }
    }
  }

  /**
   * Fetches the latest source code from the web, puts it into the upstream branch, and commits it.
   */
  public async syncFromWeb(apiEndpoint: string, authHeader: string, bodyPayload?: Record<string, any>) {
    if (!isTauri()) throw new Error("Local sync is only available on the Desktop App.");

    const res = await fetch(apiEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': authHeader
      },
      body: JSON.stringify(bodyPayload || { projectId: this.projectId })
    });

    if (!res.ok) {
      throw new Error("Failed to fetch project source from web.");
    }

    const fileMap: Record<string, string> = await res.json();

    // Ensure git is initialized
    await this.initLocalProject();
    
    // SAFETY MEASURE: If .gitignore was deleted by a previous abortSync, drop it back in.
    // This prevents isomorphic-git from attempting to stat 50k files in node_modules over IPC,
    // which causes ERR_INSUFFICIENT_RESOURCES and crashes the sync.
    // (e acrescenta as regras padrão que faltam, como target/ do Java, sem apagar o que o dev escreveu)
    try {
      let atual = ''
      try { atual = (await tauriFsAdapter.promises.readFile(`${this.projectDir}/.gitignore`, 'utf8')) as string } catch { /* foi apagado */ }
      await tauriFsAdapter.promises.writeFile(`${this.projectDir}/.gitignore`, gitignoreCompleto(atual));
    } catch(e) {}
    
    const { local, upstream } = await this.getConfiguredBranches();

    // Check if upstream branch exists
    const branches = await git.listBranches({ fs: tauriFsAdapter, dir: this.projectDir });
    let previousBranch = await git.currentBranch({ fs: tauriFsAdapter, dir: this.projectDir });
    if (!previousBranch) previousBranch = local;

    if (!branches.includes(upstream)) {
      await git.branch({ fs: tauriFsAdapter, dir: this.projectDir, ref: upstream });
    }

    // Checkout upstream branch to write the new files
    await git.checkout({ fs: tauriFsAdapter, dir: this.projectDir, ref: upstream, force: true });

    // o que o gerador entregou da última vez (lista versionada no upstream; projeto antigo: deduzida do histórico do ramo)
    let previousGenerated: string[] | null = null
    try { previousGenerated = parseManifest((await tauriFsAdapter.promises.readFile(`${this.projectDir}/${GENERATED_MANIFEST}`, 'utf8')) as string) } catch { /* ainda não existe */ }
    if (!previousGenerated) previousGenerated = await this.bootstrapGeneratedList(upstream)

    // Write files to disk
    for (const [relativePath, content] of Object.entries(fileMap)) {
      const fullPath = `${this.projectDir}/${relativePath}`;
      
      // Ensure subdirectories exist
      const parts = relativePath.split('/');
      if (parts.length > 1) {
        const dirParts = parts.slice(0, -1).join('/');
        await tauriFs.mkdir(`${this.projectDir}/${dirParts}`, { baseDir: BaseDirectory.Home, recursive: true });
      }

      await tauriFsAdapter.promises.writeFile(fullPath, content);
    }

    // Add all files (o que o .gitignore ignora — .env.local, local.properties — fica no disco, fora do Git e fora da lista do gerador)
    const tracked: string[] = []
    for (const relativePath of Object.keys(fileMap)) {
      if (await git.isIgnored({ fs: tauriFsAdapter, dir: this.projectDir, filepath: relativePath })) continue
      await git.add({ fs: tauriFsAdapter, dir: this.projectDir, filepath: relativePath });
      tracked.push(relativePath)
    }

    // deixou de ser gerado: sai do upstream (só o que o gerador tinha entregue; a mesclagem com o ramo do dev decide o resto)
    const removed: string[] = []
    for (const filepath of filesToRemove(previousGenerated, tracked)) {
      try {
        await git.remove({ fs: tauriFsAdapter, dir: this.projectDir, filepath })
        try { await tauriFsAdapter.promises.unlink(`${this.projectDir}/${filepath}`) } catch { /* já não estava no disco */ }
        removed.push(filepath)
      } catch { /* não estava no índice */ }
    }

    // bit de execução no Git (o Windows não guarda no disco): mvnw e scripts .sh rodam direto no Linux, no Docker e no CI
    for (const filepath of executablePaths(tracked)) {
      const content = fileMap[filepath]
      const blob = typeof content === 'string' ? new TextEncoder().encode(content) : (content as unknown as Uint8Array)
      const oid = await git.writeBlob({ fs: tauriFsAdapter, dir: this.projectDir, blob })
      await git.updateIndex({ fs: tauriFsAdapter, dir: this.projectDir, filepath, oid, mode: 0o100755, add: true })
    }

    // a lista do que foi gerado agora (a próxima sincronização compara com ela)
    await tauriFsAdapter.promises.writeFile(`${this.projectDir}/${GENERATED_MANIFEST}`, manifestContent(tracked));
    await git.add({ fs: tauriFsAdapter, dir: this.projectDir, filepath: GENERATED_MANIFEST });

    // Commit to upstream: autor é o gerador (nunca a identidade de uma pessoa)
    await git.commit({
      fs: tauriFsAdapter,
      dir: this.projectDir,
      author: GENERATOR_AUTHOR,
      message: generatedCommitMessage(this.projectSlug, { written: tracked.length, removed: removed.length })
    });

    // Return back to previous branch
    await git.checkout({ fs: tauriFsAdapter, dir: this.projectDir, ref: previousBranch, force: true });
  }

  /**
   * Projeto sincronizado antes da lista do gerador: o que veio do gerador é o que o upstream tem e o ponto de onde o ramo saiu não tinha.
   * O ponto de partida é o commit mais novo do upstream que não é do gerador. Sem ele, não apaga nada (melhor sobrar do que perder).
   */
  private async bootstrapGeneratedList(upstream: string): Promise<string[]> {
    try {
      const commits = await git.log({ fs: tauriFsAdapter, dir: this.projectDir, ref: upstream })
      const generator = new Set(['MetaBuilder Web', GENERATOR_AUTHOR.name])
      const fork = commits.find(c => !generator.has(c.commit.author.name))
      if (!fork) return []
      const [upFiles, forkFiles] = await Promise.all([
        git.listFiles({ fs: tauriFsAdapter, dir: this.projectDir, ref: upstream }),
        git.listFiles({ fs: tauriFsAdapter, dir: this.projectDir, ref: fork.oid }),
      ])
      return bootstrapGenerated(upFiles, forkFiles)
    } catch {
      return []
    }
  }

  /**
   * Starts the sandbox merge process (creates sync-sandbox branch from local and merges upstream).
   */
  public async startSyncSandbox() {
    if (!isTauri()) throw new Error("Local sync is only available on the Desktop App.");

    const { local, upstream, sandbox } = await this.getConfiguredBranches();

    const currentBranch = await git.currentBranch({ fs: tauriFsAdapter, dir: this.projectDir });
    if (currentBranch !== local) {
      await git.checkout({ fs: tauriFsAdapter, dir: this.projectDir, ref: local });
    }

    // Create and checkout sandbox branch from local
    await git.branch({ fs: tauriFsAdapter, dir: this.projectDir, ref: sandbox, force: true });
    await git.checkout({ fs: tauriFsAdapter, dir: this.projectDir, ref: sandbox });

    // Merge upstream into sandbox
    const mergeResult = await git.merge({
      fs: tauriFsAdapter,
      dir: this.projectDir,
      ours: sandbox,
      theirs: upstream,
      author: this.author,
      message: mergeCommitMessage(this.projectSlug),
      abortOnConflict: false
    });

    // isomorphic-git merge does not update the working tree, we must checkout manually
    await git.checkout({ fs: tauriFsAdapter, dir: this.projectDir, ref: sandbox, force: true });

    return mergeResult; // Can contain conflicts
  }

  /**
   * Confirms the sync, merging sandbox into local.
   */
  public async confirmSync() {
    const { local, sandbox, upstream } = await this.getConfiguredBranches();

    // o que mudou na revisão (em relação ao sandbox). Nada mudou = nenhum commit extra (antes saía um "manual diff" sem edição de ninguém)
    const changed = await this.getChangedFiles()
    // conflito que sobrou com as marcas <<<<<<< ======= >>>>>>>: não confirma (iria para o código do dev)
    const pending: string[] = []
    for (const f of changed) {
      if (f.status === 'deleted') continue
      try {
        const text = (await tauriFsAdapter.promises.readFile(`${this.projectDir}/${f.filepath}`, 'utf8')) as string
        if (hasConflictMarkers(text)) pending.push(f.filepath)
      } catch { /* binário ou ilegível */ }
    }
    if (pending.length) throw new Error('Ainda há conflitos sem resolver (marcas <<<<<<< e >>>>>>>) em: ' + pending.slice(0, 5).join(', ') + (pending.length > 5 ? '...' : ''))

    if (changed.length > 0) {
      // a mesclagem parou num conflito (sem commit de mesclagem): este commit a completa, com os dois pais
      const head = await git.resolveRef({ fs: tauriFsAdapter, dir: this.projectDir, ref: sandbox })
      const theirs = await git.resolveRef({ fs: tauriFsAdapter, dir: this.projectDir, ref: upstream })
      const merged = head === theirs || await git.isDescendent({ fs: tauriFsAdapter, dir: this.projectDir, oid: head, ancestor: theirs, depth: -1 })
      await this.commitAll(
        merged ? reviewCommitMessage(changed.map(c => c.filepath)) : mergeCommitMessage(this.projectSlug) + '\n\nConflitos resolvidos na revisão:\n' + changed.map(c => '- ' + c.filepath).join('\n'),
        merged ? undefined : [head, theirs],
      )
    }

    // Checkout local with force: true to safely move HEAD and working tree to local 
    // without complaining about conflicts, since we just committed everything to sandbox.
    await git.checkout({ fs: tauriFsAdapter, dir: this.projectDir, ref: local, force: true });
    
    // Merge sandbox into local (should be fast-forward)
    await git.merge({
      fs: tauriFsAdapter,
      dir: this.projectDir,
      ours: local,
      theirs: sandbox,
      author: this.author,
      fastForward: true
    });

    // isomorphic-git merge does not update the working tree, we must checkout manually
    await git.checkout({ fs: tauriFsAdapter, dir: this.projectDir, ref: local, force: true });

    // Delete sandbox branch
    await git.deleteBranch({ fs: tauriFsAdapter, dir: this.projectDir, ref: sandbox });
  }

  /**
   * Cleans up the sandbox branch and reverts working tree to local without deleting any env files.
   */
  public async cleanUpSandbox() {
    if (!isTauri()) return;
    const { local, sandbox } = await this.getConfiguredBranches();

    // Revert to local
    await git.checkout({ fs: tauriFsAdapter, dir: this.projectDir, ref: local, force: true });
    
    // Delete sandbox branch
    try {
      await git.deleteBranch({ fs: tauriFsAdapter, dir: this.projectDir, ref: sandbox });
    } catch (e) {}

    // Clean up empty directories left by isomorphic-git
    await this.cleanupEmptyDirectories(this.projectDir);
  }

  /**
   * Aborts the sync, destroying the sandbox and returning to local.
   */
  public async abortSync() {
    await this.cleanUpSandbox();
  }

  /**
   * Completely wipes the local project directory and re-initializes it as a fresh/clean project.
   */
  public async resetProjectToCleanState() {
    if (!isTauri()) throw new Error("Local sync is only available on the Desktop App.");

    // 1. Force kill any running processes on ports 3000 (Next.js) and 8080 (Spring Boot) via Tauri
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('stopcli');
      await invoke('stop_spring_boot');
    } catch (_) {}

    // 2. Pequeno delay para o Windows liberar os file handles
    await new Promise(r => setTimeout(r, 600));

    // 3. Tentar remoção via PowerShell com -Recurse -Force (elimina processos presos nas portas 3000/8080 e ignora readonly)
    try {
      const { homeDir } = await import('@tauri-apps/api/path');
      const { Command } = await import('@tauri-apps/plugin-shell');
      const home = await homeDir();
      const targetDir = `${home}/${this.projectDir}`.replace(/\//g, '\\');
      const safeTargetDir = targetDir.replace(/'/g, "''");

      const psCommand = Command.create('powershell', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `
        Get-NetTCPConnection -LocalPort 3000, 8080 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }
        if (Test-Path -LiteralPath '${safeTargetDir}') {
          Get-ChildItem -LiteralPath '${safeTargetDir}' -Force | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
          Remove-Item -LiteralPath '${safeTargetDir}' -Recurse -Force -ErrorAction SilentlyContinue
        }
        `
      ]);
      await psCommand.execute();
    } catch (err) {
      console.warn('PowerShell clean error (fallback to fs):', err);
    }

    // 4. Limpeza explícita das subpastas caso alguma ainda tenha sobrado (ex: backend/frontend)
    for (const sub of ['backend', 'frontend', '.git', '.trash', '.metabuilder']) {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await tauriFs.remove(`${this.projectDir}/${sub}`, { recursive: true, baseDir: BaseDirectory.Home });
          break;
        } catch (_) {
          await new Promise(r => setTimeout(r, 150));
        }
      }
    }

    // 5. Limpeza do diretório raiz do projeto
    try {
      await tauriFs.remove(this.projectDir, { recursive: true, baseDir: BaseDirectory.Home });
    } catch (e) {
      // Ignora erro se pasta já tiver sido completamente removida
    }

    // 6. Varredura final de segurança: se sobrou algo no diretório além dos arquivos base, remove
    try {
      const entries = await tauriFs.readDir(this.projectDir, { baseDir: BaseDirectory.Home });
      for (const entry of entries) {
        if (entry.name !== '.metabuilder' && entry.name !== '.gitignore' && entry.name !== '.git') {
          try {
            await tauriFs.remove(`${this.projectDir}/${entry.name}`, { recursive: true, baseDir: BaseDirectory.Home });
          } catch (_) {}
        }
      }
    } catch (_) {}

    // 7. Recria o projeto local virgem
    await this.initLocalProject();
  }

  /**
   * Recursively deletes empty directories inside a given path
   */
  private async cleanupEmptyDirectories(path: string) {
    if (!isTauri()) return;
    try {
      const entries = await tauriFs.readDir(path, { baseDir: BaseDirectory.Home });
      let isEmpty = true;

      for (const entry of entries) {
        if (entry.name === '.git') {
          isEmpty = false;
          continue;
        }
        
        const fullPath = `${path}/${entry.name}`;
        if (entry.isDirectory) {
          const isDirEmpty = await this.cleanupEmptyDirectories(fullPath);
          if (isDirEmpty) {
            await tauriFs.remove(fullPath, { baseDir: BaseDirectory.Home });
          } else {
            isEmpty = false;
          }
        } else {
          isEmpty = false;
        }
      }
      return isEmpty;
    } catch (e) {
      return false;
    }
  }

    /**
     * Retrieves the list of local branches
     */
    public async getBranches() {
      if (!isTauri()) return { branches: [], currentBranch: 'local' };
      try {
        const { local } = await this.getConfiguredBranches();
        const branches = await git.listBranches({ fs: tauriFsAdapter, dir: this.projectDir });
        const currentBranch = await git.currentBranch({ fs: tauriFsAdapter, dir: this.projectDir }) || local;
        return { branches, currentBranch };
      } catch {
        return { branches: [], currentBranch: 'local' };
      }
    }

    /**
     * Creates a new branch from the current branch
     */
    public async createBranch(branchName: string) {
      if (!isTauri()) return;
      await git.branch({ fs: tauriFsAdapter, dir: this.projectDir, ref: branchName });
      await git.checkout({ fs: tauriFsAdapter, dir: this.projectDir, ref: branchName });
    }

    /**
     * Checks out an existing branch
     */
    public async checkoutBranch(branchName: string) {
      if (!isTauri()) return;
      await git.checkout({ fs: tauriFsAdapter, dir: this.projectDir, ref: branchName });
    }

    /**
     * Commits all changes in the working directory
     */
    /**
     * Depois do npm install: versiona o package-lock.json (o README do app manda versionar; sem ele cada máquina instala versões diferentes).
     * Só ele, no ramo atual, e só quando mudou. Devolve os arquivos commitados.
     */
    public async commitLockfiles(paths: string[] = ['package-lock.json', 'frontend/package-lock.json']): Promise<string[]> {
      if (!isTauri()) return [];
      const changed: string[] = [];
      for (const filepath of paths) {
        try {
          if (await git.isIgnored({ fs: tauriFsAdapter, dir: this.projectDir, filepath })) continue;
          const status = await git.status({ fs: tauriFsAdapter, dir: this.projectDir, filepath });
          // absent / unmodified: nada a fazer; *added, *modified ou novo: entra no commit
          if (status === 'absent' || status === 'unmodified' || status === 'ignored' || status.startsWith('*deleted') || status === 'deleted') continue;
          await git.add({ fs: tauriFsAdapter, dir: this.projectDir, filepath });
          changed.push(filepath);
        } catch { /* sem o arquivo: segue */ }
      }
      if (changed.length === 0) return [];
      await git.commit({
        fs: tauriFsAdapter,
        dir: this.projectDir,
        author: this.author,
        message: 'chore(deps): package-lock.json do npm install',
      });
      return changed;
    }

    /** `parent`: os pais do commit (dois quando completa uma mesclagem que parou em conflito). */
    public async commitAll(message: string, parent?: string[]) {
      if (!isTauri()) return;
      
      // Get all files in the working directory
      const allFiles = await git.statusMatrix({ fs: tauriFsAdapter, dir: this.projectDir });
      
      let hasChanges = false;
      // Staged files are those that have modifications (not identical to HEAD)
      for (const [filepath, headStatus, workdirStatus, stageStatus] of allFiles) {
        // workdirStatus === 0 means deleted
        // workdirStatus === 1 means unmodified (if headStatus is 1)
        // workdirStatus === 2 means modified or added
        if (workdirStatus !== headStatus) {
          hasChanges = true;
          if (workdirStatus === 0) {
            await git.remove({ fs: tauriFsAdapter, dir: this.projectDir, filepath });
          } else {
            await git.add({ fs: tauriFsAdapter, dir: this.projectDir, filepath });
          }
        }
      }

      if (hasChanges) {
        // Commit the staged changes
        await git.commit({
          fs: tauriFsAdapter,
          dir: this.projectDir,
          message,
          author: this.author,
          ...(parent ? { parent } : {}),
        });
      }
    }

    public async getMergeDiffFiles(): Promise<{filepath: string, status: 'added'|'modified'|'deleted'}[]> {
      if (!isTauri()) return [];
      
      const { local } = await this.getConfiguredBranches();
      const allFiles = await git.statusMatrix({ fs: tauriFsAdapter, dir: this.projectDir, ref: local });
      
      const changes: {filepath: string, status: 'added'|'modified'|'deleted'}[] = [];
      
      for (const [filepath, headStatus, workdirStatus, stageStatus] of allFiles) {
        if (workdirStatus !== headStatus) {
          let status: 'added' | 'modified' | 'deleted' = 'modified';
          if (headStatus === 0 && workdirStatus === 2) status = 'added';
          else if (headStatus === 1 && workdirStatus === 0) status = 'deleted';
          else if (headStatus === 1 && workdirStatus === 2) status = 'modified';
          
          changes.push({ filepath, status });
        }
      }
      return changes;
    }

    public async getChangedFiles(): Promise<{filepath: string, status: 'added'|'modified'|'deleted'}[]> {
      if (!isTauri()) return [];
      const allFiles = await git.statusMatrix({ fs: tauriFsAdapter, dir: this.projectDir });
      const changedFiles: {filepath: string, status: 'added'|'modified'|'deleted'}[] = [];
      
      for (const [filepath, headStatus, workdirStatus, stageStatus] of allFiles) {
        if (workdirStatus !== headStatus) {
          let status: 'added' | 'modified' | 'deleted' = 'modified';
          if (headStatus === 0 && workdirStatus === 2) status = 'added';
          else if (headStatus === 1 && workdirStatus === 0) status = 'deleted';
          else if (headStatus === 1 && workdirStatus === 2) status = 'modified';
          
          changedFiles.push({ filepath, status });
        }
      }
      return changedFiles;
    }

    public async getFileHeadContent(filepath: string, targetRef: string = 'HEAD'): Promise<string> {
      if (!isTauri()) return '';
      try {
        const oid = await git.resolveRef({ fs: tauriFsAdapter, dir: this.projectDir, ref: targetRef });
        const { blob } = await git.readBlob({ fs: tauriFsAdapter, dir: this.projectDir, oid, filepath });
        return new TextDecoder().decode(blob);
      } catch (err) {
        console.error("Error in getFileHeadContent:", err);
        return '';
      }
    }

    public async getFileLocalContent(filepath: string): Promise<string> {
      if (!isTauri()) return '';
      try {
        const fullPath = await join(this.projectDir, filepath);
        return await tauriFsAdapter.promises.readFile(fullPath, 'utf8') as string;
      } catch (err) {
        console.error("Error in getFileLocalContent:", err);
        return '';
      }
    }

    public async saveFileLocalContent(filepath: string, content: string): Promise<void> {
      if (!isTauri()) return;
      try {
        const fullPath = await join(this.projectDir, filepath);
        await tauriFsAdapter.promises.writeFile(fullPath, content, 'utf8');
      } catch (err) {
        console.error("Error in saveFileLocalContent:", err);
        throw err;
      }
    }

    public async revertFile(filepath: string, targetRef: string = 'HEAD'): Promise<void> {
      if (!isTauri()) return;
      try {
        let existsInRef = false;
        try {
          const oid = await git.resolveRef({ fs: tauriFsAdapter, dir: this.projectDir, ref: targetRef });
          const { blob } = await git.readBlob({ fs: tauriFsAdapter, dir: this.projectDir, oid, filepath });
          existsInRef = !!blob;
        } catch(e) {}
        
        if (!existsInRef) {
          // File was added locally, revert means delete
          const fullPath = await join(this.projectDir, filepath);
          try { await tauriFsAdapter.promises.unlink(fullPath); } catch (e) {}
        } else {
          // File was modified or deleted, restore from targetRef
          await git.checkout({
            fs: tauriFsAdapter,
            dir: this.projectDir,
            ref: targetRef,
            filepaths: [filepath],
            force: true
          });
        }
      } catch (err) {
        console.error("Failed to revert file:", err);
        throw err;
      }
    }

    public async commitSelected(message: string, selectedFiles: string[]) {
      if (!isTauri() || selectedFiles.length === 0) return;
      
      const allFiles = await git.statusMatrix({ fs: tauriFsAdapter, dir: this.projectDir });
      const selectedSet = new Set(selectedFiles);
      
      for (const [filepath, headStatus, workdirStatus, stageStatus] of allFiles) {
        if (selectedSet.has(filepath) && workdirStatus !== headStatus) {
          if (workdirStatus === 0) {
            await git.remove({ fs: tauriFsAdapter, dir: this.projectDir, filepath });
          } else {
            await git.add({ fs: tauriFsAdapter, dir: this.projectDir, filepath });
          }
        }
      }

      await git.commit({
        fs: tauriFsAdapter,
        dir: this.projectDir,
        message,
        author: this.author
      });
    }

    /**
     * Pushes the current branch to a remote repository
     */
    public async pushToRemote(remoteUrl: string, token: string, branchName: string) {
      if (!isTauri()) return;
      await git.push({
        fs: tauriFsAdapter,
        http,
        dir: this.projectDir,
        url: remoteUrl,
        ref: branchName,
        remoteRef: branchName,
        onAuth: () => ({ username: token })
      });
    }

    /**
     * Pulls the branch from a remote repository
     */
    public async pullFromRemote(remoteUrl: string, token: string, branchName: string) {
      if (!isTauri()) return;
      await git.pull({
        fs: tauriFsAdapter,
        http,
        dir: this.projectDir,
        url: remoteUrl,
        ref: branchName,
        singleBranch: true,
        author: this.author,
        onAuth: () => ({ username: token })
      });
    }

    /**
     * Retrieves the commit log for a given branch or current branch.
     */
    public async getLog(depth: number = 50, ref?: string) {
      if (!isTauri()) return [];
      try {
        const commits = await git.log({ fs: tauriFsAdapter, dir: this.projectDir, depth, ref });
        return commits.map(c => ({
          oid: c.oid,
          message: c.commit.message,
          author: c.commit.author.name,
          timestamp: new Date(c.commit.author.timestamp * 1000).toLocaleString()
        }));
      } catch (e) {
        return [];
      }
    }

  /**
   * Reverts the current branch to a specific commit.
   */
  public async revertToCommit(oid: string) {
    if (!isTauri()) return;
    const { local } = await this.getConfiguredBranches();
    const currentBranch = await git.currentBranch({ fs: tauriFsAdapter, dir: this.projectDir }) || local;
    
    // Update branch pointer to the target commit
    await git.writeRef({
      fs: tauriFsAdapter,
      dir: this.projectDir,
      ref: `refs/heads/${currentBranch}`,
      value: oid,
      force: true
    });

    // Checkout files matching the new branch head
    await git.checkout({
      fs: tauriFsAdapter,
      dir: this.projectDir,
      ref: currentBranch,
      force: true
    });
    
    // Cleanup any empty directories left by the checkout
    await this.cleanupEmptyDirectories(this.projectDir);
  }
}
