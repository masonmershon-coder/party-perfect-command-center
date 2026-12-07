"""Optional browser acceptance against the actual Command Center Quoting page."""
from pathlib import Path
from importlib.util import module_from_spec, spec_from_file_location
from playwright.sync_api import sync_playwright, expect
import os, tempfile

spec=spec_from_file_location("quote_http_smoke",Path(__file__).with_name("http-smoke.py"))
helper=module_from_spec(spec)
spec.loader.exec_module(helper)
with tempfile.TemporaryFile("w+") as log:
    proc=None
    try:
        proc=helper.launch(log)
        helper.login(helper.client())  # readiness only; use separate browser sessions below
        with sync_playwright() as p:
            browser=p.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE") or None,
                                       args=["--disable-dev-shm-usage"])
            a=browser.new_page(viewport={"width":1280,"height":900})
            b=browser.new_page(viewport={"width":1280,"height":900})
            for page in (a,b):
                login=page.request.post(helper.host+"/api/auth/session",data={"password":"fixture-only"})
                assert login.ok, login.status
                page.goto(helper.host+"/?section=quoting",wait_until="domcontentloaded",timeout=60000)
                expect(page.get_by_role("region",name="Fictional booking pilot")).to_be_visible(timeout=40000)
            a.get_by_role("button",name="Reserve WEB-1",exact=True).click()
            expect(a.get_by_role("button",name="Cancel WEB-1",exact=True)).to_be_visible()
            b.get_by_role("button",name="Reserve WEB-2",exact=True).click()
            panel=b.get_by_role("region",name="Fictional booking pilot")
            expect(panel.get_by_text("6 short for these dates.",exact=False)).to_be_visible()
            expect(panel.get_by_text("Fictional resin folding chair: 7 available")).to_be_visible()
            path=os.environ.get("PP_PILOT_SCREENSHOT")
            if path: panel.screenshot(path=path,animations="disabled")
            a.get_by_role("button",name="Cancel WEB-1",exact=True).click()
            expect(a.get_by_text("10 of 10 available",exact=False)).to_be_visible()
            b.get_by_role("button",name="Refresh test stock",exact=True).click()
            expect(panel.get_by_text("Enough stock is now available.",exact=False)).to_be_visible()
            b.get_by_role("button",name="Recheck and reserve WEB-2",exact=True).click()
            expect(b.get_by_role("button",name="Cancel WEB-2",exact=True)).to_be_visible()
            assert b.request.get(helper.host+helper.read).json()["available"]==2
            print("PASS: two browser sessions in Command Center: shortage, substitute, cancel, recheck, reserve.")
            browser.close()
    except Exception:
        log.seek(0); print(log.read()[-9000:]); raise
    finally: helper.stop(proc)
