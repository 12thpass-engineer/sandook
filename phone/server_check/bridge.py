# Stands in for Sandook's bridge: it gives a photo sign-in to anyone, and says yes to the rest.
import http.server
import json


class Bridge(http.server.BaseHTTPRequestHandler):
    def answer(self):
        self.rfile.read(int(self.headers.get('content-length', 0)))
        body = json.dumps({'token': 'check-token', 'files': [], 'folders': []}).encode()
        self.send_response(200)
        self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = do_PUT = do_DELETE = answer


http.server.ThreadingHTTPServer(('0.0.0.0', 8290), Bridge).serve_forever()
