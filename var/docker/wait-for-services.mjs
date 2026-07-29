import net from 'node:net';

const attempts = parsePositiveInteger('STARTUP_WAIT_ATTEMPTS', 60);
const intervalMilliseconds = parsePositiveInteger(
  'STARTUP_WAIT_INTERVAL_MS',
  2000
);
const connectionTimeoutMilliseconds = parsePositiveInteger(
  'STARTUP_CONNECT_TIMEOUT_MS',
  3000
);

function parsePositiveInteger(name, fallback) {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  if (!/^\d+$/.test(value)) {
    throw new Error(`${name} must be a positive integer.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 600_000) {
    throw new Error(`${name} is outside the supported range.`);
  }
  return parsed;
}

function targetFromUrl(name, value, defaultPort) {
  if (!value) {
    throw new Error(`${name} connection variable is missing.`);
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} connection variable is not a valid URL.`);
  }
  const port = parsed.port ? Number(parsed.port) : defaultPort;
  if (!parsed.hostname || !Number.isInteger(port)) {
    throw new Error(`${name} connection variable has an invalid host or port.`);
  }
  return { name, host: parsed.hostname, port };
}

function temporalTarget(value) {
  const address = value || 'localhost:7233';
  let parsed;
  try {
    parsed = new URL(address.includes('://') ? address : `tcp://${address}`);
  } catch {
    throw new Error('TEMPORAL_ADDRESS has an invalid host or port.');
  }
  const port = parsed.port ? Number(parsed.port) : 7233;
  if (!parsed.hostname || !Number.isInteger(port)) {
    throw new Error('TEMPORAL_ADDRESS has an invalid host or port.');
  }
  return { name: 'Temporal', host: parsed.hostname, port };
}

function connect(target) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({
      host: target.host,
      port: target.port,
    });
    const finish = (error) => {
      socket.removeAllListeners();
      socket.destroy();
      error ? reject(error) : resolve();
    };
    socket.setTimeout(connectionTimeoutMilliseconds);
    socket.once('connect', () => finish());
    socket.once('timeout', () => finish(new Error('connection timed out')));
    socket.once('error', finish);
  });
}

const targets = [
  targetFromUrl('PostgreSQL', process.env.DATABASE_URL, 5432),
  targetFromUrl('Redis', process.env.REDIS_URL, 6379),
  temporalTarget(process.env.TEMPORAL_ADDRESS),
];
const pending = new Map(targets.map((target) => [target.name, target]));

for (let attempt = 1; attempt <= attempts && pending.size > 0; attempt += 1) {
  const currentTargets = [...pending.values()];
  const results = await Promise.allSettled(currentTargets.map(connect));
  results.forEach((result, index) => {
    const target = currentTargets[index];
    if (result.status === 'fulfilled') {
      pending.delete(target.name);
      console.log(
        `${target.name} is reachable at ${target.host}:${target.port}.`
      );
    }
  });

  if (pending.size === 0) {
    break;
  }
  if (attempt < attempts) {
    console.log(
      `Waiting for ${[...pending.keys()].join(', ')} ` +
        `(attempt ${attempt}/${attempts})...`
    );
    await new Promise((resolve) => setTimeout(resolve, intervalMilliseconds));
  }
}

if (pending.size > 0) {
  console.error(
    `Startup wait expired; unavailable services: ${[...pending.keys()].join(
      ', '
    )}.`
  );
  process.exit(1);
}
