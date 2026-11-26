import path from 'node:path';
import type { EnvToolItem, ToolGuidance } from '../../../shared/types.js';

type LinuxManager = 'apt' | 'dnf' | 'pacman' | 'apk' | 'zypper';
export type ToolHost = { platform: string; linuxManager?: LinuxManager; arch: string; brewCellar?: string };

const LINKS: Record<string, [download: string, notes: string]> = {
  node: ['https://nodejs.org/en/download', 'https://nodejs.org/en/blog/release'],
  npm: ['https://docs.npmjs.com/downloading-and-installing-node-js-and-npm/', 'https://github.com/npm/cli/releases'],
  pnpm: ['https://pnpm.io/installation', 'https://github.com/pnpm/pnpm/releases'],
  python: ['https://www.python.org/downloads/', 'https://docs.python.org/3/whatsnew/changelog.html'],
  java: ['https://adoptium.net/temurin/releases/', 'https://adoptium.net/temurin/release-notes/'],
  maven: ['https://maven.apache.org/download.cgi', 'https://maven.apache.org/docs/history.html'],
  git: ['https://git-scm.com/install/', 'https://github.com/git/git/tree/master/Documentation/RelNotes'],
  gh: ['https://cli.github.com/', 'https://github.com/cli/cli/releases'],
  cargo: ['https://rustup.rs/', 'https://doc.rust-lang.org/cargo/CHANGELOG.html'],
  mysql: ['https://dev.mysql.com/downloads/mysql/', 'https://dev.mysql.com/doc/relnotes/mysql/'],
  postgresql: ['https://www.postgresql.org/download/', 'https://www.postgresql.org/docs/release/'],
};

const WIN_PKGS: Record<string, string> = {
  node: 'OpenJS.NodeJS.LTS', python: 'Python.Python.3.15', java: 'EclipseAdoptium.Temurin.25.JDK',
  git: 'Git.Git', gh: 'GitHub.cli', cargo: 'Rustlang.Rustup', mysql: 'Oracle.MySQL',
  postgresql: 'PostgreSQL.PostgreSQL.18',
};

const BREW_PKGS: Record<string, string> = {
  node: 'node', python: 'python', java: 'openjdk', maven: 'maven', git: 'git', gh: 'gh', cargo: 'rustup',
  mysql: 'mysql', postgresql: 'postgresql',
};

const LINUX_PKGS: Record<LinuxManager, Record<string, string>> = {
  apt: { node: 'nodejs', python: 'python3', java: 'default-jdk', maven: 'maven', git: 'git', gh: 'gh', cargo: 'cargo', mysql: 'mysql-server', postgresql: 'postgresql' },
  dnf: { node: 'nodejs', python: 'python3', java: 'java-latest-openjdk-devel', maven: 'maven', git: 'git', gh: 'gh', cargo: 'cargo', mysql: 'mysql-server', postgresql: 'postgresql-server' },
  pacman: { node: 'nodejs', python: 'python', java: 'jdk-openjdk', maven: 'maven', git: 'git', gh: 'github-cli', cargo: 'rust', mysql: 'mysql', postgresql: 'postgresql' },
  apk: { node: 'nodejs', python: 'python3', java: 'openjdk21', maven: 'maven', git: 'git', gh: 'github-cli', cargo: 'cargo', mysql: 'mysql-community-server', postgresql: 'postgresql' },
  zypper: { node: 'nodejs', python: 'python3', java: 'java-21-openjdk-devel', maven: 'maven', git: 'git', gh: 'gh', cargo: 'cargo', mysql: 'mysql-community-server', postgresql: 'postgresql-server' },
};

function linuxCommand(manager: LinuxManager, pkg: string, installed: boolean): string {
  if (manager === 'apt') return `sudo apt install ${installed ? '--only-upgrade ' : ''}${pkg}`;
  if (manager === 'dnf') return `sudo dnf ${installed ? 'upgrade' : 'install'} ${pkg}`;
  if (manager === 'pacman') return `sudo pacman -S ${pkg}`;
  if (manager === 'apk') return `sudo apk ${installed ? 'upgrade' : 'add'} ${pkg}`;
  return `sudo zypper ${installed ? 'update' : 'install'} ${pkg}`;
}

export function getToolGuidance(tool: EnvToolItem, host: ToolHost): ToolGuidance | undefined {
  const { id, installed, service } = tool;
  const links = LINKS[id];
  if (!Object.hasOwn(LINKS, id)) return undefined;
  let [downloadUrl, releaseNotesUrl] = links;
  const parts = tool.version?.match(/^(\d+)\.(\d+)/);
  const major = id === 'java' && parts?.[1] === '1' ? parts[2] : parts?.[1];
  const minor = parts?.[2];
  const versionLine = major && minor ? `${major}.${minor}` : undefined;
  const bin = tool.executablePath?.replace(/\\/g, '/').toLowerCase() ?? '';
  const operation = installed ? 'upgrade' : 'install';
  let command: string | undefined;
  const cellarPath = host.brewCellar && tool.executablePath?.startsWith(host.brewCellar + '/')
    ? tool.executablePath.slice(host.brewCellar.length + 1) : undefined;
  const brewFormula = cellarPath?.match(/^([a-z0-9][a-z0-9_+.@-]*)\//)?.[1];
  if (host.platform === 'darwin' && installed && brewFormula && id !== 'npm') {
    command = `brew upgrade ${brewFormula}`;
  } else if (id === 'npm' || id === 'pnpm') {
    command = id === 'npm' && !installed
      ? undefined
      : bin.includes('/corepack/') || (id === 'pnpm' && bin.includes('/.node/corepack/'))
        ? 'corepack install --global pnpm@latest'
        : id === 'pnpm' && bin.includes('/pnpm/') && !bin.includes('/node_modules/')
          ? 'pnpm self-update'
          : `npm install -g ${id}@latest`;
  } else if (id === 'cargo' && installed && (!bin || bin.includes('/.cargo/bin/'))) {
    command = 'rustup update stable';
  } else if (id === 'node' && /\/(?:\.nvm|nvm|nvm4w)\//.test(bin)) {
    command = host.platform === 'win32'
      ? 'nvm install {version}; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; nvm use {version}'
      : 'nvm install {version}';
  } else if (id === 'node' && /\/(?:fnm_multishells|fnm)\//.test(bin)) {
    command = 'fnm install {version}';
  } else if (id === 'node' && bin.includes('/.volta/')) {
    command = 'volta install node@{version}';
  } else if (id === 'python' && bin.includes('/.pyenv/')) {
    command = 'pyenv install {version}';
  } else if (host.platform === 'win32') {
    const pkg = id === 'java' && major ? `EclipseAdoptium.Temurin.${major}.JDK`
      : id === 'python' && versionLine ? `Python.Python.${versionLine}`
      : id === 'postgresql' && major ? `PostgreSQL.PostgreSQL.${major}`
      : WIN_PKGS[id];
    if (id === 'maven') {
      if (bin.includes('/scoop/')) command = 'scoop update maven';
      else if (bin.includes('/chocolatey/')) command = 'choco upgrade maven';
      else {
        const mavenHome = tool.executablePath && /\/apache-maven-[\d.]+\/bin\//.test(bin)
          ? path.win32.resolve(tool.executablePath, '..', '..', '..')
          : undefined;
        const destination = mavenHome ? `'${mavenHome.replaceAll("'", "''")}'` : "(Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Maven')";
        command = "$mavenZip = Join-Path ([IO.Path]::GetTempPath()) 'apache-maven-{version}-bin.zip'; "
          + "Invoke-WebRequest 'https://dlcdn.apache.org/maven/maven-{major}/{version}/binaries/apache-maven-{version}-bin.zip' -OutFile $mavenZip -ErrorAction Stop; "
          + `Expand-Archive -LiteralPath $mavenZip -DestinationPath ${destination}`;
      }
    } else if (id === 'mysql' && host.arch === 'x64') {
      command = "Start-Process msiexec.exe -Wait -ArgumentList '/i', 'https://cdn.mysql.com/Downloads/MySQL-{line}/mysql-{version}-winx64.msi'";
    } else if (id === 'java' && installed && host.arch === 'x64' && bin.includes('/eclipse adoptium/')) {
      command = "Start-Process msiexec.exe -Wait -ArgumentList '/i', 'https://github.com/adoptium/temurin{major}-binaries/releases/download/jdk-{version}/OpenJDK{major}U-jdk_x64_windows_hotspot_{assetVersion}.msi'";
    } else if (id === 'node' && installed) {
      command = /\/nodejs\/node\.exe$/.test(bin) && ['x64', 'arm64'].includes(host.arch)
        ? `Start-Process msiexec.exe -Wait -ArgumentList '/i', 'https://nodejs.org/dist/v{version}/node-v{version}-${host.arch}.msi'`
        : 'winget upgrade --id OpenJS.NodeJS.LTS -e --version {version}';
    } else if (pkg) {
      command = `winget ${operation} --id ${pkg} -e`;
    }
    if (id === 'node' && !installed) command = 'winget install --id OpenJS.NodeJS.LTS -e';
  } else if (host.platform === 'darwin') {
    const formula = bin.match(/\/(?:cellar|opt)\/([\w-]+(?:@\d+(?:\.\d+)?)?)\//)?.[1];
    const pkg = formula ?? (id === 'java' && major ? `openjdk@${major}`
      : id === 'mysql' && versionLine ? `mysql@${versionLine}`
      : id === 'postgresql' && major ? `postgresql@${major}`
      : id === 'node' && major ? `node@${major}`
      : BREW_PKGS[id]);
    if (pkg && !installed) command = `brew ${operation} ${pkg}`;
    if (id === 'cargo' && !installed) command = 'brew install rustup && rustup default stable';
  } else if (host.platform === 'linux' && host.linuxManager) {
    const manager = host.linuxManager;
    const pkg = manager === 'apt' && id === 'java' && major && major !== '8' ? `openjdk-${major}-jdk`
      : manager === 'apt' && id === 'postgresql' && major ? `postgresql-${major}`
      : LINUX_PKGS[manager][id];
    if (pkg) command = linuxCommand(manager, pkg, installed);
  }

  if (id === 'npm' && !installed) {
    command = host.platform === 'win32' ? 'winget install --id OpenJS.NodeJS.LTS -e'
      : host.platform === 'darwin' ? 'brew install node'
      : host.linuxManager ? linuxCommand(host.linuxManager, 'npm', false)
      : undefined;
  }
  if (id === 'java' && major) {
    downloadUrl += `?version=${major}`;
    releaseNotesUrl = `https://github.com/adoptium/temurin${major}-binaries/releases`;
  }
  if (id === 'mysql' && versionLine) {
    downloadUrl = `https://dev.mysql.com/downloads/mysql/${versionLine}.html`;
    releaseNotesUrl = `https://dev.mysql.com/doc/relnotes/mysql/${versionLine}/en/`;
  }
  if (id === 'postgresql' && major) {
    releaseNotesUrl = `https://www.postgresql.org/docs/${major}/release.html`;
  }

  let restartCommand: string | undefined;
  if (installed && host.platform === 'win32') {
    if (command?.startsWith('winget ') && /\/(?:scoop|chocolatey|msys64|cygwin64|portableapps)\//.test(bin)) command = undefined;
    if (id === 'mysql' && command?.startsWith('Start-Process msiexec') && !/\/mysql\/mysql server [0-9.]+\/bin\/mysql\.exe$/.test(bin)) command = undefined;
    if (command?.startsWith('$mavenZip')) command = undefined;
  }
  if (tool.category === 'database' && service && ['Running', 'Stopped'].includes(service.status) && /^[\w@.-]+$/.test(service.name)) {
    if (host.platform === 'win32') restartCommand = `Restart-Service -Name '${service.name}'`;
    if (host.platform === 'darwin') restartCommand = `brew services restart ${service.name}`;
    if (host.platform === 'linux') restartCommand = `sudo systemctl restart -- ${service.name}`;
  }

  return { downloadUrl, releaseNotesUrl, command, restartCommand };
}
