import { execSync } from 'child_process';
import { existsSync, mkdirSync, writeFileSync } from 'fs';

const HOME = '/tmp/user-home';

const BLOCKED: RegExp[] = [
  /rm\s+(-[rf]{1,2}\s+)?\/\s*$/i,
  /rm\s+-[rf]{1,2}\s+\//i,
  /rm\s+-[rf]{1,2}\s+~/i,
  /dd\s+if=\/dev\//i,
  /mkfs/i,
  /:(){ :|:& };:/,
  /shutdown/i,
  /reboot/i,
  /halt/i,
  /poweroff/i,
  /init\s+0/i,
];

function ensureHome(): void {
  if (!existsSync(HOME)) {
    mkdirSync(HOME, { recursive: true });
    mkdirSync(`${HOME}/Documents`, { recursive: true });
    mkdirSync(`${HOME}/Downloads`, { recursive: true });
    writeFileSync(
      `${HOME}/README.txt`,
      'Welcome to Ubuntu Terminal!\nThis is your home directory.\nTry: ls, pwd, echo, date, uname -a\n',
    );
  }
}

function resolvePath(base: string, target: string): string {
  if (!target || target === '~') return HOME;
  if (target === '-') return HOME;
  if (target.startsWith('~/')) return HOME + target.slice(1);
  if (target.startsWith('/')) return target;

  const parts = base.split('/').filter(Boolean);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return '/' + parts.join('/');
}

export default async (req: Request) => {
  if (req.method !== 'POST') {
    return new Response('Method not allowed', { status: 405 });
  }

  let body: { command?: string; cwd?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'Invalid JSON\n', cwd: HOME });
  }

  const command = (body.command || '').trim();
  const requestedCwd = body.cwd || HOME;

  if (!command) {
    return Response.json({ output: '', cwd: requestedCwd });
  }

  // Intercept sudo and package manager commands to return user-friendly explanations
  if (/^sudo\b/i.test(command)) {
    return Response.json({
      error: 'bash: sudo: permission denied\n\nInfo: Privilege escalation (sudo/root) is disabled in this simulated environment.\nThis terminal runs on Netlify Serverless Functions, which execute in a highly restricted, non-root, read-only container environment.\n',
      cwd: requestedCwd,
    });
  }

  if (/^(apt|apt-get|dpkg)\b/i.test(command)) {
    return Response.json({
      error: 'bash: apt: command not found\n\nInfo: Package installation (apt/apt-get) is not supported in this environment.\nThis is an ephemeral, serverless environment running on Netlify Functions with a read-only root filesystem.\n',
      cwd: requestedCwd,
    });
  }

  for (const pattern of BLOCKED) {
    if (pattern.test(command)) {
      return Response.json({ error: 'bash: Operation not permitted\n', cwd: requestedCwd });
    }
  }

  ensureHome();
  const cwd = existsSync(requestedCwd) ? requestedCwd : HOME;

  // Handle cd
  const cdMatch = command.match(/^cd(?:\s+(.*))?$/);
  if (cdMatch) {
    const target = (cdMatch[1] || '').trim();
    const newPath = resolvePath(cwd, target);

    if (existsSync(newPath)) {
      return Response.json({ output: '', cwd: newPath });
    }
    return Response.json({
      error: `bash: cd: ${target || HOME}: No such file or directory\n`,
      cwd,
    });
  }

  try {
    const output = execSync(command, {
      cwd,
      timeout: 10000,
      maxBuffer: 512 * 1024,
      encoding: 'utf8',
      env: {
        HOME,
        PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        USER: 'user',
        LOGNAME: 'user',
        HOSTNAME: 'ubuntu',
        SHELL: '/bin/bash',
        PWD: cwd,
        LANG: 'en_US.UTF-8',
        LS_COLORS: 'rs=0:di=01;34:ln=01;36:mh=00:pi=40;33:so=01;35:do=01;35:bd=40;33;01:cd=40;33;01:or=40;31;01:mi=00:su=37;41:sg=30;43:ca=30;41:tw=30;42:ow=34;42:st=37;44:ex=01;32',
      },
    });

    return Response.json({ output, cwd });
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; status?: number; message?: string; killed?: boolean };

    if (e.killed) {
      return Response.json({ error: 'bash: command timed out\n', cwd });
    }

    return Response.json({
      output: e.stdout || '',
      error: e.stderr || e.message || 'Command failed\n',
      exitCode: e.status,
      cwd,
    });
  }
};
