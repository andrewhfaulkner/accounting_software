const { spawn } = require('child_process');
const fs = require('fs');
const https = require('https');
const net = require('net');
const path = require('path');

function pythonRoot() {
  if (process.resourcesPath && fs.existsSync(path.join(process.resourcesPath, 'python', 'versa', 'api.py'))) {
    return path.join(process.resourcesPath, 'python');
  }
  return path.join(__dirname, '..', 'python');
}

function bundledPython() {
  if (!process.resourcesPath) return '';
  const runtime = path.join(process.resourcesPath, 'python-runtime');
  const names = process.platform === 'win32' ? ['python.exe'] : ['bin/python3', 'python3', 'python.exe'];
  for (const name of names) {
    const candidate = path.join(runtime, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return '';
}

function packagedBooksService() {
  return Boolean(
    process.resourcesPath && fs.existsSync(path.join(process.resourcesPath, 'python', 'versa', 'api.py'))
  );
}

function pythonCandidates() {
  const named = String(process.env.VERSA_PYTHON || '').trim();
  return [...new Set([named, 'python3', 'python'].filter(Boolean))];
}

function canRun(command) {
  return new Promise((resolve) => {
    const child = spawn(command, ['-c', 'import sys; print(sys.executable)'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.on('error', () => resolve(''));
    child.on('close', (code) => resolve(code === 0 ? out.trim() || command : ''));
  });
}

async function findPython() {
  const bundled = bundledPython();
  if (bundled) {
    const found = await canRun(bundled);
    if (found) return bundled;
    throw new Error('Versa could not start the bundled local books service.');
  }
  if (packagedBooksService()) {
    throw new Error('This copy of Versa is missing its bundled Python runtime.');
  }
  for (const command of pythonCandidates()) {
    const found = await canRun(command);
    if (found) return command;
  }
  throw new Error(
    'Versa needs Python 3 on this computer to start the local books service. Install Python 3, then open Versa again.'
  );
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && address.port;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
    server.on('error', reject);
  });
}

function healthCheck(port) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/health',
        method: 'GET',
        rejectUnauthorized: false,
        timeout: 1500,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            if (res.statusCode === 200 && body.ok) resolve(body);
            else reject(new Error(body.error || `Local books service health check failed (${res.statusCode}).`));
          } catch (error) {
            reject(error);
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Local books service health check timed out.'));
    });
    req.end();
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startLocalApi({ booksPath, userData, accessLog } = {}) {
  const pythonDir = pythonRoot();
  if (!fs.existsSync(path.join(pythonDir, 'versa', 'api.py'))) {
    throw new Error('Versa could not find the local books service files.');
  }
  const python = await findPython();
  const port = await freePort();
  const certDir = path.join(userData || path.dirname(booksPath), 'api-certs');
  fs.mkdirSync(certDir, { recursive: true });
  fs.mkdirSync(path.dirname(booksPath), { recursive: true });

  const env = {
    ...process.env,
    PYTHONPATH: pythonDir,
    PYTHONUNBUFFERED: '1',
    PYTHONNOUSERSITE: '1',
  };
  if (path.isAbsolute(python)) {
    const runtimeDir = path.dirname(python);
    env.PATH = `${runtimeDir}${path.delimiter}${env.PATH || ''}`;
  }
  if (accessLog) env.VERSA_API_ACCESS_LOG = accessLog;

  const child = spawn(
    python,
    ['-m', 'versa.api', booksPath, '--host', '127.0.0.1', '--port', String(port), '--cert-dir', certDir],
    {
      cwd: pythonDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  let exited = false;
  const exitPromise = new Promise((resolve) => {
    child.on('exit', (code, signal) => {
      exited = true;
      resolve({ code, signal });
    });
    child.on('error', (error) => {
      exited = true;
      resolve({ code: 1, signal: '', error });
    });
  });

  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < 60000) {
    if (exited) {
      const detail = (stderr || stdout || 'The local books service stopped before it was ready.').trim();
      throw new Error(`Versa could not start the local books service. ${detail}`);
    }
    try {
      await healthCheck(port);
      return {
        child,
        port,
        booksPath,
        python,
        stop: () => stopLocalApi(child),
      };
    } catch (error) {
      lastError = error;
      await wait(150);
    }
  }
  await stopLocalApi(child);
  const detail = (stderr || stdout || (lastError && lastError.message) || 'Timed out waiting for the local books service.').trim();
  throw new Error(`Versa could not start the local books service. ${detail}`);
}

function stopLocalApi(child) {
  return new Promise((resolve) => {
    if (!child || child.killed || child.exitCode != null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch (_) {}
    }, 4000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill('SIGTERM');
    } catch (_) {
      clearTimeout(timer);
      resolve();
    }
  });
}

module.exports = {
  startLocalApi,
  stopLocalApi,
  findPython,
  pythonRoot,
  bundledPython,
};
