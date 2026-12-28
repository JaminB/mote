"""CI only: a tracker and a peer for PlayTest, on the runner; nothing asks anybody outside. The films are made by films.sh.
"none" and "lost" are films that no peer has: their tracker names nobody. "slow" and "long" are one large film, sent hardly faster than it plays.

8081  http: /mp4, /webm, /mkv the films, /mp4.torrent and so on their torrents, anything else is an announce and names one peer
6999  that peer, this machine: it has all of each film
"""
import hashlib, http.server, pathlib, socketserver, threading, time

ANNOUNCE = b"http://93.184.216.35/announce"  # playing.sh leads this address here
PEER = bytes([10, 0, 2, 2]) + (6999).to_bytes(2, "big")  # what the emulator calls this machine
PIECE = 16384
NAMES = {"mp4": b"Made-up.Film.2020.720p.mp4", "webm": b"Other.Film.2021.720p.webm", "mkv": b"Third.Film.2022.720p.mkv", "none": b"Fourth.Film.2023.720p.mp4",
         "lost": b"Fifth.Film.2024.720p.mp4", "slow": b"Sixth.Film.2025.720p.mp4", "long": b"Seventh.Film.2026.720p.mp4"}
NOBODY = ("none", "lost")
RATE = {"slow": 360_000, "long": 360_000}  # bytes in a second; it plays with about 260 000


class Film:
    def __init__(self, ext):
        self.data = b"nobody" * 100000 if ext in NOBODY else (pathlib.Path(__file__).parent / "films" / ("film." + ("large" if ext in RATE else ext))).read_bytes()
        self.rate, self.free, self.lock = RATE.get(ext), 0.0, threading.Lock()
        self.pieces = [self.data[i:i + PIECE] for i in range(0, len(self.data), PIECE)]
        name = NAMES[ext]
        info = b"d6:lengthi%de4:name%d:%s12:piece lengthi%de6:pieces%d:%se" % (
            len(self.data), len(name), name, PIECE, 20 * len(self.pieces), b"".join(hashlib.sha1(p).digest() for p in self.pieces))
        announce = ANNOUNCE + (b"/none" if ext in NOBODY else b"")
        self.torrent = b"d8:announce%d:%s4:info%se" % (len(announce), announce, info)
        self.hash = hashlib.sha1(info).digest()


FILMS = {ext: Film(ext) for ext in NAMES}


class Tracker(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        ext, _, torrent = self.path[1:].partition(".")
        if ext in FILMS:
            body = FILMS[ext].torrent if torrent else FILMS[ext].data
        else:
            print("announce", flush=True)
            peers = b"" if self.path.startswith("/announce/none") else PEER
            body = b"d8:intervali3e5:peers%d:%se" % (len(peers), peers)
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Peer(socketserver.BaseRequestHandler):
    def handle(self):
        self.request.settimeout(5)
        try:
            asked = self.take(48)[28:]
            for ext, film in FILMS.items():
                if film.hash == asked and ext not in NOBODY:
                    print("peer", ext, flush=True)
                    self.serve(film)
        except OSError:
            pass

    def wait(self, film, n):
        if film.rate:
            with film.lock:
                film.free = max(film.free, time.monotonic()) + n / film.rate
                left = film.free - time.monotonic()
            time.sleep(max(0, left))

    def take(self, n):
        out = b""
        while len(out) < n:
            more = self.request.recv(n - len(out))
            if not more:
                raise OSError("gone")
            out += more
        return out

    def serve(self, film):
        send, u32 = self.request.sendall, lambda n: n.to_bytes(4, "big")
        self.request.settimeout(300)
        self.take(20)  # its id
        send(b"\x13BitTorrent protocol" + bytes(8) + film.hash + b"-XX0000-abcdefghijkl")
        bits = bytearray((len(film.pieces) + 7) // 8)
        for i in range(len(film.pieces)):
            bits[i // 8] |= 128 >> i % 8
        send(u32(1 + len(bits)) + b"\x05" + bits + u32(1) + b"\x01")
        while True:
            m = self.take(int.from_bytes(self.take(4), "big"))
            if m[:1] == b"\x06":
                i, at, n = (int.from_bytes(m[k:k + 4], "big") for k in (1, 5, 9))
                self.wait(film, n)
                send(u32(9 + n) + b"\x07" + u32(i) + u32(at) + film.pieces[i][at:at + n])


class Threaded(socketserver.ThreadingMixIn, socketserver.TCPServer):
    daemon_threads = True
    allow_reuse_address = True


threading.Thread(target=http.server.ThreadingHTTPServer(("127.0.0.1", 8081), Tracker).serve_forever, daemon=True).start()
Threaded(("127.0.0.1", 6999), Peer).serve_forever()
