"""Disconnect only our loopback test app from the hub. Keep the production page in memory."""
import contextlib
import select
import socket
import socketserver
import threading


@contextlib.contextmanager
def test_link():
    offline = threading.Event()

    class Link(socketserver.BaseRequestHandler):
        def handle(self):
            with contextlib.suppress(OSError):
                self.forward()

        def forward(self):
            client = self.request
            client.settimeout(5)
            first = client.recv(4096)
            if not first:
                return
            if first.startswith((b"GET /__ct-fixture/down ", b"GET /__ct-fixture/up ")):
                if first.startswith(b"GET /__ct-fixture/down "):
                    offline.set()
                else:
                    offline.clear()
                client.sendall(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
                return
            hub = first.startswith((b"GET /api/", b"POST /api/"))
            if hub and offline.is_set():
                return
            with socket.create_connection(("127.0.0.1", 8451), timeout=5) as server:
                server.sendall(first)
                while not (hub and offline.is_set()):
                    ready, _, _ = select.select((client, server), (), (), .1)
                    for source in ready:
                        chunk = source.recv(65536)
                        if not chunk:
                            return
                        if source is client and chunk.startswith((b"GET /api/", b"POST /api/")):
                            hub = True
                        (server if source is client else client).sendall(chunk)

    with socketserver.ThreadingTCPServer(("127.0.0.1", 0), Link) as server:
        server.daemon_threads = True
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            yield str(server.server_address[1])
        finally:
            server.shutdown()
            worker.join(timeout=5)
