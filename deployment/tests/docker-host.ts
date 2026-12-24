import net from "net";
import fs from "fs";

const FORWARD_STORE = Symbol.for("for-fabric.docker-port-forwards");

function getForwardStore(): Map<number, net.Server> {
  const scope = globalThis as any;
  if (!scope[FORWARD_STORE]) scope[FORWARD_STORE] = new Map();
  return scope[FORWARD_STORE];
}

function defaultGateway(): string | undefined {
  try {
    const lines = fs.readFileSync("/proc/net/route", "utf8").split("\n");
    for (const line of lines.slice(1)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 4) continue;
      const [, destination, gateway, flags] = cols;
      if (destination !== "00000000" || gateway === "00000000") continue;
      if (parseInt(flags, 16) & 0x2 === 0) continue;
      const bytes = gateway.match(/../g)!.map((b) => parseInt(b, 16));
      return bytes.reverse().join(".");
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function canConnect(host: string, port: number, timeout = 250): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const done = (result: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeout, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/**
 * Ensures a test-only TCP proxy exists on 127.0.0.1:<port> when the Docker
 * daemon runs on a remote host and published ports are only reachable through
 * the default gateway. On a normal Docker host (or CI) localhost already
 * answers and this is a no-op.
 */
export async function ensureLocalPortForward(
  port: number,
  host?: string
): Promise<void> {
  if (await canConnect("127.0.0.1", port)) return;
  const targetHost = host || process.env.DOCKER_HOST_IP || defaultGateway();
  if (!targetHost) return;
  if (!(await canConnect(targetHost, port))) return;
  const store = getForwardStore();
  if (store.has(port)) return;

  const server = net.createServer((client) => {
    const upstream = net.connect(port, targetHost);
    client.unref?.();
    upstream.unref?.();
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
    client.pipe(upstream);
    upstream.pipe(client);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") resolve();
      else reject(err);
    });
    server.listen(port, "127.0.0.1", () => {
      server.unref();
      resolve();
    });
  });
  store.set(port, server);
}

export async function ensureLocalPortForwards(ports: number[]): Promise<void> {
  for (const port of ports) {
    await ensureLocalPortForward(port);
  }
}

export const DEFAULT_FABRIC_PORTS = [
  7000, 7010, 7011, 7020, 7021, 7022, 7040, 7041, 7042, 7050, 7051, 7052,
  7060, 7061, 7062, 7070, 7080, 7110, 7150, 7200, 7210, 7250, 7300, 7310,
  7350,
];

export async function ensureDefaultFabricPortForwards(): Promise<void> {
  await ensureLocalPortForwards(DEFAULT_FABRIC_PORTS);
}
