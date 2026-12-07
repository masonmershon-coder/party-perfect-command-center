"""Start the real Next dev server; isolated fixture credentials and DB; never live POR."""
from concurrent.futures import ThreadPoolExecutor
from http.cookiejar import CookieJar
from urllib.request import Request, build_opener, HTTPCookieProcessor, ProxyHandler
from urllib.error import HTTPError, URLError
from pathlib import Path
import json, os, signal, socket, subprocess, tempfile, time, uuid

with socket.socket() as sock:
    sock.bind(("127.0.0.1",0))
    port = sock.getsockname()[1]
host = f"http://127.0.0.1:{port}"
pilot = "/api/quotes/booking-pilot"
read = pilot + "?view=availability"
environment = {
    **{k:os.environ[k] for k in ("PATH","HOME") if k in os.environ},
    "AUTH_PASSWORD":"fixture-only","SESSION_SECRET":"fixture-only-secret-no-production",
    "NEXT_TELEMETRY_DISABLED":"1","PP_LOCAL_BOOKING_PILOT":"1",
    "PP_LOCAL_BOOKING_LEDGER":uuid.uuid4().hex,
}
base = Path(__file__).resolve().parents[2]
def client():
    return build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar()))
def req(opener,path,payload=None):
    data=json.dumps(payload).encode() if payload is not None else None
    headers={"Content-Type":"application/json","Origin":host} if data else {}
    try: r=opener.open(Request(host+path,data=data,headers=headers),timeout=30)
    except HTTPError as exc: r=exc
    with r:
        raw=r.read().decode()
        return r.status,json.loads(raw) if r.headers.get_content_type()=="application/json" else raw
def launch(log):
    return subprocess.Popen(["node","node_modules/next/dist/bin/next","dev","--webpack","--hostname",
                             "127.0.0.1","--port",str(port)],cwd=base,env=environment,
                            start_new_session=True,stdout=log,stderr=subprocess.STDOUT)
def stop(proc):
    if proc and proc.poll() is None:
        os.killpg(proc.pid,signal.SIGTERM)
        try: proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid,signal.SIGKILL); proc.wait()
def login(c):
    for _ in range(80):
        try:
            status, body=req(c,"/api/auth/session",{"password":"fixture-only"})
            assert status==200,(status,str(body)[:180])
            return
        except URLError: time.sleep(.25)
    raise AssertionError("Dev server never became reachable")
def get_snapshot(c):
    status, data=req(c,pilot); assert status==200,(status,data);return data
def find(s,id):
    return next(q for q in s["quotes"] if q["id"]==id)
if __name__ == "__main__":
    with tempfile.TemporaryFile("w+") as log:
        proc=None
        try:
            proc=launch(log)
            a,b=client(),client()
            login(a); login(b)
            assert req(client(),read)[0]==401
            assert get_snapshot(a)["available"]==10
            assert req(a,read,{"id":"WEB-1","action":"reserve"})[0]==405
            with ThreadPoolExecutor(2) as pool:
                futures=[pool.submit(req,c,pilot,{"id":q,"action":"reserve"}) for c,q in [(a,"WEB-1"),(b,"WEB-2")]]
                assert [f.result()[0] for f in futures]==[200,200]
            snap=get_snapshot(a)
            assert snap["available"]==2,snap
            winner=next(q["id"] for q in snap["quotes"] if q["status"]=="reserved")
            short=next(q for q in snap["quotes"] if q["status"]=="needs_resolution")
            assert short["resolution"]["shortage_now"]==6 and short["resolution"]["alternatives"][0]["available"]==7
            feed=req(b,read)[1]
            assert feed["available"]==2 and "quotes" not in feed
            print("PASS: two signed-in staff sessions; short quote saved, 6 short, dated alternative, readback agrees.",flush=True)
            stop(proc); proc=launch(log)
            login(a); login(b)
            snap=get_snapshot(a)
            assert snap["available"]==2 and find(snap,short["id"])["status"]=="needs_resolution"
            assert req(a,pilot,{"id":winner,"action":"cancel"})[1]["available"]==10
            assert req(b,read)[1]["available"]==10
            assert find(get_snapshot(a),short["id"])["status"]=="needs_resolution"
            assert req(b,pilot,{"id":short["id"],"action":"reserve"})[1]["available"]==2
            print("PASS: actual Next process restarted; request persisted; cancel restored 10; staff recheck reserves.",flush=True)
            assert req(a,"/")[0]==200
        except Exception:
            log.seek(0); print(log.read()[-9000:]); raise
        finally: stop(proc)
