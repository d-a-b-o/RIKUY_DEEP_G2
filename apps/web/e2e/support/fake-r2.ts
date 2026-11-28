import { createServer, type Server } from "node:http";

/**
 * R2 de imágenes simulado para Playwright (HU35): acepta el PUT del navegador
 * con CORS y responde al HEAD con el que el servidor comprueba que la foto
 * existe. No valida firmas. `failNextPuts` hace fallar los siguientes PUT para
 * probar el reintento.
 */
export type FakeR2 = { objects: Map<string, number>; failNextPuts: number; close(): Promise<void> };

export async function startFakeR2(port: number): Promise<FakeR2> {
  const state = { objects: new Map<string, number>(), failNextPuts: 0 };
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "PUT, HEAD, GET",
    "access-control-allow-headers": "content-type",
  };
  const server: Server = createServer((request, response) => {
    const key = new URL(request.url ?? "/", "http://r2").pathname;
    if (request.method === "OPTIONS") return void response.writeHead(204, cors).end();
    if (request.method === "PUT") {
      let size = 0;
      request.on("data", (chunk: Buffer) => (size += chunk.length));
      request.on("end", () => {
        if (state.failNextPuts > 0) {
          state.failNextPuts -= 1;
          return void response.writeHead(503, cors).end();
        }
        state.objects.set(key, size);
        response.writeHead(200, cors).end();
      });
      return;
    }
    response.writeHead(state.objects.has(key) ? 200 : 404, cors).end();
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return Object.assign(state, {
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  });
}
