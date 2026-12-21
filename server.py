import os
import json, re
from pathlib import Path
from urllib.request import urlopen
from urllib.error import HTTPError
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.split("?")[0] in ("/simulator", "/simulator/"):
            return self.reply(200, Path(__file__).with_name("simulator.html").read_bytes(), "text/html")
        if self.path.split('?')[0] in ('/', '/discord', '/discord/'):
            return self.reply(200, Path(__file__).with_name('index.html').read_bytes(), 'text/html')
        if not re.fullmatch(r'/api/[a-zA-Z0-9][a-zA-Z0-9_]{1,3}[a-zA-Z0-9]', self.path):
            return self.reply(400)
        uid = self.path[5:]
        try:
            url = ('https://auth.roblox.com/v1/usernames/validate?request.username='
                   + uid + '&request.birthday=2000-01-01&request.context=Signup')
            with urlopen(url, timeout=8) as res:
                data = json.load(res)
            if type(data.get('code')) is not int:
                return self.reply(502)
        except HTTPError as err:
            if err.code == 429:
                self.retry_after = err.headers.get('Retry-After', '60')
            err.close()
            return self.reply(err.code if err.code in (400,404,429) else 502)
        except (OSError, ValueError, KeyError, TypeError):
            return self.reply(502)
        self.reply(200,json.dumps(data).encode())

    def reply(self, status, body=b'{}', mime='application/json'):
        self.send_response(status)
        self.send_header('Content-Type',mime+'; charset=utf-8')
        self.send_header('Content-Length',str(len(body)))
        self.send_header('Cache-Control','no-store')
        if status == 429:
            self.send_header('Retry-After', self.retry_after)
        self.end_headers()
        self.wfile.write(body)

if __name__ == '__main__':
    ThreadingHTTPServer(('0.0.0.0',int(os.getenv('PORT', '3000'))),Handler).serve_forever()
